import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  ListReminderSchema,
  ListReminderTimeSchema,
  matchesTags,
  normalizeTags,
  type ListReminder,
} from '@assistant/shared';

import { ToolError } from '../../../../agent-server/src/tools/errors';
import type {
  FocusEntry,
  FocusListItem,
  ListCustomFieldDefinition,
  ListDefinition,
  ListItem,
  ListReminderEntry,
  ListsData,
  ListSavedQuery,
  PinnedListItem,
} from './types';
import { repositionItem, reflowPositions } from './positions';

const LIST_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PINNED_LIST_ID = '__pinned__';
const PINNED_TAG = 'pinned';

export type ItemSortOrder = 'position' | 'newest' | 'oldest';
type TagMatchMode = 'all' | 'any';

export class ListsStore {
  private readonly filePath: string;
  private data: ListsData = { lists: [], items: [] };
  private loading: Promise<void> | undefined;

  constructor(filePath: string, private readonly onSaved?: () => void) {
    this.filePath = filePath;
  }

  private normalizeTags(tags: string[] | undefined): string[] {
    return normalizeTags(tags);
  }

  private matchesTags(
    valueTags: string[] | undefined,
    filterTags: string[] | undefined,
    tagMatch: TagMatchMode | undefined,
  ): boolean {
    return matchesTags({
      ...(valueTags ? { valueTags } : {}),
      ...(filterTags ? { filterTags } : {}),
      ...(tagMatch ? { tagMatch } : {}),
    });
  }

  private hasPinnedTag(tags: string[] | undefined): boolean {
    return Array.isArray(tags) && tags.some((tag) => tag.trim().toLowerCase() === PINNED_TAG);
  }

  private ensureLoaded(): Promise<void> {
    this.loading ??= this.load().catch((error: unknown) => {
      this.loading = undefined;
      this.data = { lists: [], items: [] };
      throw error;
    });
    return this.loading;
  }

  private async load(): Promise<void> {
    try {
      const content = await readFile(this.filePath, 'utf-8');
      const parsed = JSON.parse(content) as ListsData;
      if (!parsed || !Array.isArray(parsed.lists) || !Array.isArray(parsed.items)) {
        throw new Error('Invalid lists data file. Expected lists and items arrays.');
      }
      this.data = parsed;
      // Normalize tags on load so existing data gets consistent casing and structure.
      this.data.lists.forEach((list) => {
        list.tags = this.normalizeTags(list.tags);
        list.defaultTags = this.normalizeTags(list.defaultTags);
        this.normalizeSavedQueries(list);
        this.normalizeStoredReminder(list);
      });
      this.data.items.forEach((item) => {
        item.tags = this.normalizeTags(item.tags);
        this.normalizeStoredReminder(item);
        if (typeof item.updatedAt !== 'string' || !item.updatedAt.trim()) {
          item.updatedAt = item.addedAt ?? new Date().toISOString();
        }
        if (item.touchedAt !== undefined) {
          if (typeof item.touchedAt !== 'string' || !item.touchedAt.trim()) {
            delete item.touchedAt;
          }
        }
      });
      this.normalizeFocusEntries(parsed.focusEntries);
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      if (error.code !== 'ENOENT') {
        throw err;
      }
      // File doesn't exist, start with empty data
    }
  }

  private async save(): Promise<void> {
    const contents = JSON.stringify(this.data, null, 2);
    const nextFile = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(this.filePath), { recursive: true });
      await writeFile(nextFile, contents, 'utf-8');
      await rename(nextFile, this.filePath);
    } catch (error) {
      await unlink(nextFile).catch(() => undefined);
      this.loading = undefined;
      this.data = { lists: [], items: [] };
      throw error;
    }
    this.onSaved?.();
  }

  private normalizeStoredReminder(entity: ListDefinition | ListItem): void {
    if (entity.reminder === undefined) {
      return;
    }
    const parsed = ListReminderSchema.safeParse(entity.reminder);
    if (!parsed.success || ('completed' in entity && entity.completed)) {
      delete entity.reminder;
      return;
    }
    entity.reminder = { ...parsed.data, runAt: new Date(parsed.data.runAt).toISOString() };
  }

  private resolveReminder(
    reminderAt: string | null | undefined,
    current?: ListReminder,
  ): ListReminder | undefined {
    if (reminderAt === undefined) {
      return current;
    }
    if (reminderAt === null) {
      return undefined;
    }
    const parsed = ListReminderTimeSchema.safeParse(reminderAt);
    if (!parsed.success) {
      throw new ToolError(
        'invalid_arguments',
        'reminder_at must be an ISO date-time with an offset or Z',
      );
    }
    const runAt = new Date(parsed.data).toISOString();
    if (current?.runAt === runAt) {
      return current;
    }
    if (Date.parse(runAt) <= Date.now()) {
      throw new ToolError('invalid_arguments', 'reminder_at must be in the future');
    }
    return { id: randomUUID(), runAt };
  }

  async getReminderEntries(): Promise<ListReminderEntry[]> {
    await this.ensureLoaded();
    const entries: ListReminderEntry[] = [];
    for (const list of this.data.lists) {
      if (list.reminder) {
        entries.push({ type: 'list', reminder: list.reminder, list });
      }
    }
    for (const item of this.data.items) {
      if (item.reminder && !item.completed) {
        entries.push({ type: 'list_item', reminder: item.reminder, item });
      }
    }
    return entries;
  }

  async clearReminder(occurrenceId: string, focusItemId?: string): Promise<ListReminderEntry[]> {
    const entries = (await this.getReminderEntries()).filter(
      ({ reminder }) => reminder.id === occurrenceId,
    );
    if (!entries.length) {
      return entries;
    }
    for (const entry of entries) {
      if (entry.type === 'list') {
        delete entry.list.reminder;
      } else {
        delete entry.item.reminder;
        if (entry.item.id === focusItemId) {
          this.placeFocusItem(focusItemId, 0);
        }
      }
    }
    await this.save();
    return entries;
  }

  private validateListId(id: string): void {
    if (!LIST_ID_PATTERN.test(id)) {
      throw new Error(`Invalid list ID: ${id}. Must be lowercase alphanumeric with hyphens.`);
    }
  }

  private normalizeSavedQueries(list: ListDefinition): void {
    const now = new Date().toISOString();
    if (!Array.isArray(list.savedQueries)) {
      list.savedQueries = [];
      return;
    }
    const result: ListSavedQuery[] = [];
    let hasDefault = false;
    for (const entry of list.savedQueries) {
      if (!entry || typeof entry !== 'object') continue;
      const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : randomUUID();
      const name = typeof entry.name === 'string' ? entry.name.trim() : '';
      const query = typeof entry.query === 'string' ? entry.query.trim() : '';
      if (!name || !query) continue;
      const createdAt =
        typeof entry.createdAt === 'string' && entry.createdAt.trim()
          ? entry.createdAt
          : now;
      const updatedAt =
        typeof entry.updatedAt === 'string' && entry.updatedAt.trim()
          ? entry.updatedAt
          : createdAt;
      const isDefault = entry.isDefault === true && !hasDefault;
      if (isDefault) {
        hasDefault = true;
      }
      result.push({
        id,
        name,
        query,
        ...(isDefault ? { isDefault: true } : {}),
        createdAt,
        updatedAt,
      });
    }
    list.savedQueries = result;
  }

  private touchList(listId: string, timestamp?: string): void {
    const list = this.data.lists.find((l) => l.id === listId);
    if (!list) {
      return;
    }
    list.updatedAt = timestamp ?? new Date().toISOString();
  }

  private reflowPositions(listId: string): void {
    reflowPositions(this.data.items, listId);
  }

  private normalizeFocusEntries(rawEntries: unknown): void {
    if (!Array.isArray(rawEntries)) {
      this.data.focusEntries = [];
      return;
    }
    const validItemIds = new Set(this.data.items.map((item) => item.id));
    const seenItemIds = new Set<string>();
    const now = new Date().toISOString();
    const entries: FocusEntry[] = [];
    for (const rawEntry of rawEntries) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        continue;
      }
      const entry = rawEntry as Record<string, unknown>;
      const itemId = typeof entry['itemId'] === 'string' ? entry['itemId'].trim() : '';
      if (!itemId || !validItemIds.has(itemId) || seenItemIds.has(itemId)) {
        continue;
      }
      seenItemIds.add(itemId);
      const position =
        typeof entry['position'] === 'number' && Number.isFinite(entry['position'])
          ? Math.max(0, Math.floor(entry['position']))
          : entries.length;
      const addedAt =
        typeof entry['addedAt'] === 'string' && entry['addedAt'].trim()
          ? entry['addedAt']
          : now;
      const updatedAt =
        typeof entry['updatedAt'] === 'string' && entry['updatedAt'].trim()
          ? entry['updatedAt']
          : addedAt;
      entries.push({ itemId, position, addedAt, updatedAt });
    }
    this.data.focusEntries = entries;
    this.reflowFocusPositions();
  }

  private ensureFocusEntries(): FocusEntry[] {
    if (!Array.isArray(this.data.focusEntries)) {
      this.data.focusEntries = [];
    }
    return this.data.focusEntries;
  }

  private reflowFocusPositions(): void {
    const entries = this.ensureFocusEntries();
    entries.sort((a, b) => {
      const aPos = typeof a.position === 'number' ? a.position : 0;
      const bPos = typeof b.position === 'number' ? b.position : 0;
      return aPos - bPos;
    });
    this.assignFocusPositions(entries);
  }

  private assignFocusPositions(entries = this.ensureFocusEntries()): void {
    entries.forEach((entry, index) => {
      entry.position = index;
    });
  }

  private repositionFocusEntry(itemId: string, position?: number): void {
    const entries = this.ensureFocusEntries();
    const index = entries.findIndex((entry) => entry.itemId === itemId);
    if (index === -1) {
      return;
    }
    const [entry] = entries.splice(index, 1);
    if (!entry) {
      return;
    }
    const targetPosition =
      typeof position === 'number' && Number.isFinite(position)
        ? Math.max(0, Math.min(entries.length, Math.floor(position)))
        : entries.length;
    entries.splice(targetPosition, 0, entry);
    this.assignFocusPositions(entries);
  }

  private removeFocusEntriesForItemIds(itemIds: Set<string>): void {
    if (!Array.isArray(this.data.focusEntries) || itemIds.size === 0) {
      return;
    }
    this.data.focusEntries = this.data.focusEntries.filter((entry) => !itemIds.has(entry.itemId));
    this.reflowFocusPositions();
  }

  private repositionItem(listId: string, itemId: string, position?: number): void {
    repositionItem(this.data.items, listId, itemId, position);
  }

  // List operations

  async createList(params: {
    id: string;
    name: string;
    description?: string;
    tags?: string[];
    favorite?: boolean;
    defaultTags?: string[];
    customFields?: ListCustomFieldDefinition[];
    reminderAt?: string | null;
  }): Promise<ListDefinition> {
    await this.ensureLoaded();

    this.validateListId(params.id);

    const existing = this.data.lists.find((l) => l.id === params.id);
    if (existing) {
      throw new Error(`List already exists: ${params.id}`);
    }

    const now = new Date().toISOString();
    const reminder = this.resolveReminder(params.reminderAt);
    const list: ListDefinition = {
      id: params.id,
      name: params.name,
      tags: this.normalizeTags(params.tags),
      ...(reminder ? { reminder } : {}),
      ...(params.favorite === true ? { favorite: true } : {}),
      defaultTags: this.normalizeTags(params.defaultTags),
      ...(params.customFields ? { customFields: params.customFields } : {}),
      savedQueries: [],
      createdAt: now,
      updatedAt: now,
      ...(params.description ? { description: params.description } : {}),
    };

    this.data.lists.push(list);
    await this.save();
    return list;
  }

  async getList(id: string): Promise<ListDefinition | undefined> {
    await this.ensureLoaded();
    return this.data.lists.find((l) => l.id === id);
  }

  async getListWithItems(id: string): Promise<{ list: ListDefinition; items: ListItem[] }> {
    await this.ensureLoaded();
    const list = this.data.lists.find((l) => l.id === id);
    if (!list) {
      throw new Error(`List not found: ${id}`);
    }
    const items = this.data.items.filter((item) => item.listId === id);
    return {
      list: {
        ...list,
        tags: [...(list.tags ?? [])],
        defaultTags: [...(list.defaultTags ?? [])],
        savedQueries: [...(list.savedQueries ?? [])],
      },
      items: items.map((item) => ({
        ...item,
        tags: [...(item.tags ?? [])],
        ...(item.customFields ? { customFields: { ...item.customFields } } : {}),
      })),
    };
  }

  async replaceListWithItems(params: {
    list: ListDefinition;
    items: ListItem[];
    overwrite?: boolean;
  }): Promise<ListDefinition> {
    await this.ensureLoaded();

    const listId = params.list.id;
    this.validateListId(listId);

    const existingIndex = this.data.lists.findIndex((l) => l.id === listId);
    if (existingIndex !== -1) {
      if (!params.overwrite) {
        throw new Error(`List already exists: ${listId}`);
      }
      this.data.lists.splice(existingIndex, 1);
      this.data.items = this.data.items.filter((item) => item.listId !== listId);
    }

    const normalizedList: ListDefinition = {
      ...params.list,
      tags: this.normalizeTags(params.list.tags),
      defaultTags: this.normalizeTags(params.list.defaultTags),
    };
    this.normalizeSavedQueries(normalizedList);

    this.data.lists.push(normalizedList);

    for (const item of params.items) {
      const normalizedItem: ListItem = {
        ...item,
        listId,
        tags: this.normalizeTags(item.tags),
        ...(item.customFields ? { customFields: { ...item.customFields } } : {}),
      };
      this.data.items.push(normalizedItem);
    }

    this.reflowPositions(listId);
    await this.save();
    return normalizedList;
  }

  async listLists(params?: {
    tags?: string[];
    tagMatch?: TagMatchMode;
  }): Promise<ListDefinition[]> {
    await this.ensureLoaded();

    let lists = [...this.data.lists];

    if (params?.tags && params.tags.length > 0) {
      lists = lists.filter((list) => this.matchesTags(list.tags, params.tags, params.tagMatch));
    }

    return lists;
  }

  async updateList(params: {
    id: string;
    name?: string;
    description?: string;
    tags?: string[];
    favorite?: boolean;
    defaultTags?: string[];
    customFields?: ListCustomFieldDefinition[] | null;
    reminderAt?: string | null;
  }): Promise<ListDefinition> {
    await this.ensureLoaded();

    const list = this.data.lists.find((l) => l.id === params.id);
    if (!list) {
      throw new Error(`List not found: ${params.id}`);
    }

    const reminder = this.resolveReminder(params.reminderAt, list.reminder);
    if (reminder) {
      list.reminder = reminder;
    } else {
      delete list.reminder;
    }

    if (params.name !== undefined) {
      list.name = params.name;
    }

    if (params.description !== undefined) {
      if (params.description === '') {
        delete list.description;
      } else {
        list.description = params.description;
      }
    }

    if (params.tags !== undefined) {
      list.tags = this.normalizeTags(params.tags);
    }

    if (params.favorite !== undefined) {
      if (params.favorite) {
        list.favorite = true;
      } else {
        delete list.favorite;
      }
    }

    if (params.defaultTags !== undefined) {
      list.defaultTags = this.normalizeTags(params.defaultTags);
    }

    if (params.customFields !== undefined) {
      if (params.customFields === null) {
        delete list.customFields;
      } else {
        list.customFields = params.customFields;
      }
    }

    list.updatedAt = new Date().toISOString();
    await this.save();
    return list;
  }

  async listSavedQueries(listId: string): Promise<ListSavedQuery[]> {
    await this.ensureLoaded();
    const list = this.data.lists.find((l) => l.id === listId);
    if (!list) {
      throw new Error(`List not found: ${listId}`);
    }
    return [...(list.savedQueries ?? [])];
  }

  async saveSavedQuery(params: {
    listId: string;
    name: string;
    query: string;
    overwrite?: boolean;
    makeDefault?: boolean;
  }): Promise<ListSavedQuery[]> {
    await this.ensureLoaded();
    const list = this.data.lists.find((l) => l.id === params.listId);
    if (!list) {
      throw new Error(`List not found: ${params.listId}`);
    }
    const name = params.name.trim();
    const query = params.query.trim();
    if (!name) {
      throw new Error('Query name is required');
    }
    if (!query) {
      throw new Error('Query text is required');
    }
    const savedQueries = list.savedQueries ?? [];
    const normalizedName = name.toLowerCase();
    const existingIndex = savedQueries.findIndex(
      (entry) => entry.name.trim().toLowerCase() === normalizedName,
    );
    if (existingIndex !== -1 && !params.overwrite) {
      throw new Error(`Saved query already exists: ${name}`);
    }
    const now = new Date().toISOString();
    if (existingIndex !== -1) {
      const existing = savedQueries[existingIndex]!;
      savedQueries[existingIndex] = {
        ...existing,
        name,
        query,
        updatedAt: now,
        ...(params.makeDefault ? { isDefault: true } : {}),
      };
    } else {
      savedQueries.push({
        id: randomUUID(),
        name,
        query,
        ...(params.makeDefault ? { isDefault: true } : {}),
        createdAt: now,
        updatedAt: now,
      });
    }
    if (params.makeDefault) {
      const latestId = savedQueries[existingIndex]?.id ?? savedQueries[savedQueries.length - 1]?.id;
      for (const entry of savedQueries) {
        if (entry.id !== latestId && entry.isDefault) {
          delete entry.isDefault;
        }
      }
    }
    list.savedQueries = savedQueries;
    this.touchList(params.listId, now);
    await this.save();
    return [...savedQueries];
  }

  async deleteSavedQuery(params: { listId: string; id: string }): Promise<ListSavedQuery[]> {
    await this.ensureLoaded();
    const list = this.data.lists.find((l) => l.id === params.listId);
    if (!list) {
      throw new Error(`List not found: ${params.listId}`);
    }
    const savedQueries = list.savedQueries ?? [];
    const nextQueries = savedQueries.filter((entry) => entry.id !== params.id);
    list.savedQueries = nextQueries;
    this.touchList(params.listId);
    await this.save();
    return [...nextQueries];
  }

  async setDefaultSavedQuery(params: {
    listId: string;
    id: string | null;
  }): Promise<ListSavedQuery[]> {
    await this.ensureLoaded();
    const list = this.data.lists.find((l) => l.id === params.listId);
    if (!list) {
      throw new Error(`List not found: ${params.listId}`);
    }
    const savedQueries = list.savedQueries ?? [];
    if (!params.id) {
      for (const entry of savedQueries) {
        if (entry.isDefault) {
          delete entry.isDefault;
        }
      }
      list.savedQueries = savedQueries;
      await this.save();
      return [...savedQueries];
    }
    const match = savedQueries.find((entry) => entry.id === params.id);
    if (!match) {
      throw new Error(`Saved query not found: ${params.id}`);
    }
    for (const entry of savedQueries) {
      if (entry.id === params.id) {
        entry.isDefault = true;
      } else if (entry.isDefault) {
        delete entry.isDefault;
      }
    }
    list.savedQueries = savedQueries;
    this.touchList(params.listId);
    await this.save();
    return [...savedQueries];
  }

  async deleteList(id: string): Promise<void> {
    await this.ensureLoaded();

    const index = this.data.lists.findIndex((l) => l.id === id);
    if (index === -1) {
      throw new Error(`List not found: ${id}`);
    }

    this.data.lists.splice(index, 1);
    const removedItemIds = new Set(
      this.data.items.filter((item) => item.listId === id).map((item) => item.id),
    );
    this.data.items = this.data.items.filter((item) => item.listId !== id);
    this.removeFocusEntriesForItemIds(removedItemIds);
    await this.save();
  }

  // Item operations

  async addItem(params: {
    listId: string;
    title: string;
    url?: string;
    notes?: string;
    tags?: string[];
    position?: number;
    customFields?: Record<string, unknown>;
    reminderAt?: string | null;
  }): Promise<ListItem> {
    await this.ensureLoaded();

    const list = this.data.lists.find((l) => l.id === params.listId);
    if (!list) {
      throw new Error(`List not found: ${params.listId}`);
    }

    const now = new Date().toISOString();
    const reminder = this.resolveReminder(params.reminderAt);
    const defaultTags = this.normalizeTags(list.defaultTags);
    const itemTags = this.normalizeTags(params.tags);
    const combinedTags = this.normalizeTags([...defaultTags, ...itemTags]);

    // Filter out null values from customFields (null is used for removal in updates)
    let filteredCustomFields: Record<string, unknown> | undefined;
    if (params.customFields) {
      const filtered: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(params.customFields)) {
        if (value !== null) {
          filtered[key] = value;
        }
      }
      if (Object.keys(filtered).length > 0) {
        filteredCustomFields = filtered;
      }
    }

    const item: ListItem = {
      id: randomUUID(),
      listId: params.listId,
      title: params.title,
      ...(params.url ? { url: params.url } : {}),
      ...(params.notes ? { notes: params.notes } : {}),
      ...(reminder ? { reminder } : {}),
      tags: combinedTags,
      addedAt: now,
      updatedAt: now,
      ...(filteredCustomFields ? { customFields: filteredCustomFields } : {}),
      position: 0,
    };

    this.data.items.push(item);
    this.repositionItem(params.listId, item.id, params.position);
    this.touchList(params.listId, now);
    await this.save();
    return item;
  }

  async getItem(id: string): Promise<ListItem | undefined> {
    await this.ensureLoaded();
    return this.data.items.find((i) => i.id === id);
  }

  async findItemByTitle(listId: string, title: string): Promise<ListItem | undefined> {
    await this.ensureLoaded();
    const normalizedTitle = title.trim().toLowerCase();
    return this.data.items.find(
      (i) => i.listId === listId && i.title.trim().toLowerCase() === normalizedTitle,
    );
  }

  async updateItem(params: {
    id: string;
    title?: string;
    url?: string;
    notes?: string;
    tags?: string[];
    position?: number;
    completed?: boolean;
    customFields?: Record<string, unknown> | null;
    touchedAt?: string | null;
    reminderAt?: string | null;
  }): Promise<ListItem> {
    await this.ensureLoaded();

    const item = this.data.items.find((i) => i.id === params.id);
    if (!item) {
      throw new Error(`Item not found: ${params.id}`);
    }

    const now = new Date().toISOString();
    let updatedContent = false;

    const completed = params.completed ?? item.completed;
    if (completed && typeof params.reminderAt === 'string') {
      throw new ToolError('invalid_arguments', 'Reopen the task before setting a reminder');
    }
    const reminder = completed ? undefined : this.resolveReminder(params.reminderAt, item.reminder);
    if (reminder !== item.reminder) {
      if (reminder) {
        item.reminder = reminder;
      } else {
        delete item.reminder;
      }
      updatedContent = true;
    }

    if (params.title !== undefined) {
      item.title = params.title;
      updatedContent = true;
    }

    if (params.url !== undefined) {
      if (params.url === '') {
        delete item.url;
      } else {
        item.url = params.url;
      }
      updatedContent = true;
    }

    if (params.notes !== undefined) {
      if (params.notes === '') {
        delete item.notes;
      } else {
        item.notes = params.notes;
      }
      updatedContent = true;
    }

    if (params.tags !== undefined) {
      item.tags = this.normalizeTags(params.tags);
      updatedContent = true;
    }

    if (params.customFields !== undefined) {
      if (params.customFields === null) {
        // Explicit null clears all custom fields
        delete item.customFields;
      } else {
        // Merge: update/add fields, null values remove individual fields
        const existing = item.customFields ?? {};
        const merged: Record<string, unknown> = { ...existing };
        for (const [key, value] of Object.entries(params.customFields)) {
          if (value === null) {
            delete merged[key];
          } else {
            merged[key] = value;
          }
        }
        if (Object.keys(merged).length > 0) {
          item.customFields = merged;
        } else {
          delete item.customFields;
        }
      }
      updatedContent = true;
    }

    if (params.completed !== undefined) {
      if (params.completed) {
        item.completed = true;
        item.completedAt = now;
      } else {
        delete item.completed;
        delete item.completedAt;
      }
      updatedContent = true;
    }

    if (params.position !== undefined) {
      this.repositionItem(item.listId, item.id, params.position);
      updatedContent = true;
    }

    if (params.touchedAt !== undefined) {
      if (params.touchedAt === null) {
        delete item.touchedAt;
      } else if (typeof params.touchedAt === 'string') {
        const trimmed = params.touchedAt.trim();
        if (trimmed) {
          item.touchedAt = trimmed;
        } else {
          delete item.touchedAt;
        }
      }
    }

    if (updatedContent) {
      item.updatedAt = now;
      this.touchList(item.listId, now);
    }
    await this.save();
    return item;
  }

  async touchItem(id: string, timestamp?: string): Promise<ListItem> {
    await this.ensureLoaded();

    const item = this.data.items.find((i) => i.id === id);
    if (!item) {
      throw new Error(`Item not found: ${id}`);
    }

    item.touchedAt = timestamp ?? new Date().toISOString();
    await this.save();
    return item;
  }

  async removeItem(id: string): Promise<void> {
    await this.ensureLoaded();

    const index = this.data.items.findIndex((i) => i.id === id);
    if (index === -1) {
      throw new Error(`Item not found: ${id}`);
    }

    const [item] = this.data.items.splice(index, 1);
    if (item) {
      this.reflowPositions(item.listId);
      this.removeFocusEntriesForItemIds(new Set([item.id]));
      this.touchList(item.listId);
    }
    await this.save();
  }

  async moveItem(id: string, targetListId: string, position?: number): Promise<ListItem> {
    await this.ensureLoaded();

    const item = this.data.items.find((i) => i.id === id);
    if (!item) {
      throw new Error(`Item not found: ${id}`);
    }

    const targetList = this.data.lists.find((l) => l.id === targetListId);
    if (!targetList) {
      throw new Error(`List not found: ${targetListId}`);
    }

    const originalListId = item.listId;
    item.listId = targetListId;

    const now = new Date().toISOString();
    this.reflowPositions(originalListId);
    this.repositionItem(targetListId, item.id, position);
    item.updatedAt = now;
    this.touchList(originalListId, now);
    this.touchList(targetListId, now);

    await this.save();
    return item;
  }

  async copyItem(params: {
    id: string;
    targetListId: string;
    position?: number;
    sourceListId?: string;
  }): Promise<ListItem> {
    await this.ensureLoaded();

    const item = this.data.items.find((i) => i.id === params.id);
    if (!item) {
      throw new Error(`Item not found: ${params.id}`);
    }

    if (params.sourceListId && item.listId !== params.sourceListId) {
      throw new Error(`Item not found in list: ${params.id}`);
    }

    const targetList = this.data.lists.find((l) => l.id === params.targetListId);
    if (!targetList) {
      throw new Error(`List not found: ${params.targetListId}`);
    }

    const now = new Date().toISOString();
    const copied: ListItem = {
      id: randomUUID(),
      listId: params.targetListId,
      title: item.title,
      tags: this.normalizeTags(item.tags),
      addedAt: now,
      updatedAt: now,
      position: 0,
      ...(item.url ? { url: item.url } : {}),
      ...(item.notes ? { notes: item.notes } : {}),
      ...(item.customFields ? { customFields: { ...item.customFields } } : {}),
      ...(item.touchedAt ? { touchedAt: item.touchedAt } : {}),
      ...(item.completed ? { completed: true, completedAt: item.completedAt ?? now } : {}),
    };

    this.data.items.push(copied);
    this.repositionItem(params.targetListId, copied.id, params.position);
    this.touchList(params.targetListId, now);
    await this.save();
    return copied;
  }

  async getFocusList(): Promise<ListDefinition> {
    await this.ensureLoaded();
    const entries = this.ensureFocusEntries();
    const now = new Date().toISOString();
    const updatedAt =
      entries.reduce((latest, entry) => {
        const latestMs = Date.parse(latest);
        const entryMs = Date.parse(entry.updatedAt);
        return Number.isFinite(entryMs) && (!Number.isFinite(latestMs) || entryMs > latestMs)
          ? entry.updatedAt
          : latest;
      }, '') || now;
    const createdAt =
      entries.reduce((earliest, entry) => {
        const earliestMs = Date.parse(earliest);
        const entryMs = Date.parse(entry.addedAt);
        return Number.isFinite(entryMs) && (!Number.isFinite(earliestMs) || entryMs < earliestMs)
          ? entry.addedAt
          : earliest;
      }, '') || now;
    return {
      id: '__focus__',
      name: 'Focus',
      description: 'Focused items from multiple lists.',
      tags: [],
      defaultTags: [],
      savedQueries: [],
      createdAt,
      updatedAt,
    };
  }

  async listFocusItems(): Promise<FocusListItem[]> {
    await this.ensureLoaded();
    const entries = this.ensureFocusEntries();
    const itemById = new Map(this.data.items.map((item) => [item.id, item]));
    const listById = new Map(this.data.lists.map((list) => [list.id, list]));
    const validEntries: FocusEntry[] = [];
    const result: FocusListItem[] = [];
    let changed = false;

    for (const entry of entries) {
      const item = itemById.get(entry.itemId);
      const list = item ? listById.get(item.listId) : undefined;
      if (!item || !list) {
        changed = true;
        continue;
      }
      validEntries.push(entry);
      result.push({
        ...item,
        tags: [...(item.tags ?? [])],
        ...(item.customFields ? { customFields: { ...item.customFields } } : {}),
        position: entry.position,
        sourceListId: item.listId,
        sourceListName: list.name,
        focusEntryId: entry.itemId,
      });
    }

    if (changed) {
      this.data.focusEntries = validEntries;
      this.reflowFocusPositions();
      await this.save();
    }

    return result.sort((a, b) => {
      const aPos = typeof a.position === 'number' ? a.position : 0;
      const bPos = typeof b.position === 'number' ? b.position : 0;
      return aPos - bPos;
    });
  }

  async addFocusItem(params: { itemId: string; position?: number }): Promise<FocusEntry> {
    await this.ensureLoaded();
    const item = this.data.items.find((candidate) => candidate.id === params.itemId);
    if (!item) {
      throw new Error(`Item not found: ${params.itemId}`);
    }
    const { entry, changed } = this.placeFocusItem(params.itemId, params.position);
    if (changed) {
      await this.save();
    }
    return entry;
  }

  private placeFocusItem(
    itemId: string,
    position?: number,
  ): { entry: FocusEntry; changed: boolean } {
    const entries = this.ensureFocusEntries();
    const existing = entries.find((entry) => entry.itemId === itemId);
    if (existing && position === undefined) {
      return { entry: existing, changed: false };
    }
    const now = new Date().toISOString();
    const entry = existing ?? {
      itemId,
      position: entries.length,
      addedAt: now,
      updatedAt: now,
    };
    entry.updatedAt = now;
    if (!existing) {
      entries.push(entry);
    }
    this.repositionFocusEntry(itemId, position);
    return { entry, changed: true };
  }

  async updateFocusItem(params: { itemId: string; position?: number }): Promise<FocusEntry> {
    await this.ensureLoaded();
    const entry = this.ensureFocusEntries().find((candidate) => candidate.itemId === params.itemId);
    if (!entry) {
      throw new Error(`Focus item not found: ${params.itemId}`);
    }
    entry.updatedAt = new Date().toISOString();
    this.repositionFocusEntry(params.itemId, params.position);
    await this.save();
    return entry;
  }

  async removeFocusItem(itemId: string): Promise<void> {
    await this.ensureLoaded();
    const entries = this.ensureFocusEntries();
    const nextEntries = entries.filter((entry) => entry.itemId !== itemId);
    if (nextEntries.length === entries.length) {
      return;
    }
    this.data.focusEntries = nextEntries;
    this.assignFocusPositions();
    await this.save();
  }

  async getPinnedList(): Promise<ListDefinition> {
    await this.ensureLoaded();
    const pinnedItems = this.data.items.filter((item) => this.hasPinnedTag(item.tags));
    const now = new Date().toISOString();
    const updatedAt =
      pinnedItems.reduce((latest, item) => {
        const latestMs = Date.parse(latest);
        const itemMs = Date.parse(item.updatedAt);
        return Number.isFinite(itemMs) && (!Number.isFinite(latestMs) || itemMs > latestMs)
          ? item.updatedAt
          : latest;
      }, '') || now;
    const createdAt =
      pinnedItems.reduce((earliest, item) => {
        const earliestMs = Date.parse(earliest);
        const itemMs = Date.parse(item.addedAt);
        return Number.isFinite(itemMs) && (!Number.isFinite(earliestMs) || itemMs < earliestMs)
          ? item.addedAt
          : earliest;
      }, '') || now;
    return {
      id: PINNED_LIST_ID,
      name: 'Pinned',
      description: 'Pinned items from multiple lists.',
      tags: [],
      defaultTags: [],
      savedQueries: [],
      createdAt,
      updatedAt,
    };
  }

  async listPinnedItems(): Promise<PinnedListItem[]> {
    await this.ensureLoaded();
    const listById = new Map(this.data.lists.map((list) => [list.id, list]));
    const result: PinnedListItem[] = [];

    for (const item of this.data.items) {
      if (!this.hasPinnedTag(item.tags)) {
        continue;
      }
      const list = listById.get(item.listId);
      if (!list) {
        continue;
      }
      result.push({
        ...item,
        tags: [...(item.tags ?? [])],
        ...(item.customFields ? { customFields: { ...item.customFields } } : {}),
        position: result.length,
        sourceListId: item.listId,
        sourceListName: list.name,
      });
    }

    return result;
  }

  // Query operations

  async listItems(params: {
    listId: string;
    limit?: number;
    sort?: ItemSortOrder;
    tags?: string[];
    tagMatch?: TagMatchMode;
  }): Promise<ListItem[]> {
    await this.ensureLoaded();

    let items = this.data.items.filter((item) => item.listId === params.listId);

    if (params.tags && params.tags.length > 0) {
      items = items.filter((item) => this.matchesTags(item.tags, params.tags, params.tagMatch));
    }

    const sort = params.sort ?? 'position';
    items.sort((a, b) => {
      if (sort === 'position') {
        const aPos = typeof a.position === 'number' ? a.position : 0;
        const bPos = typeof b.position === 'number' ? b.position : 0;
        return aPos - bPos;
      }

      const aTime = new Date(a.addedAt).getTime();
      const bTime = new Date(b.addedAt).getTime();
      return sort === 'newest' ? bTime - aTime : aTime - bTime;
    });

    const limit = params.limit ?? 100;
    if (limit > 0) {
      items = items.slice(0, limit);
    }

    return items;
  }

  async getItemsByIds(ids: string[]): Promise<ListItem[]> {
    await this.ensureLoaded();
    const idSet = new Set(ids);
    return this.data.items.filter((item) => idSet.has(item.id));
  }

  async searchItems(params: {
    query?: string;
    listId?: string;
    limit?: number;
    tags?: string[];
    tagMatch?: TagMatchMode;
  }): Promise<ListItem[]> {
    await this.ensureLoaded();

    const listId = params.listId?.trim() || undefined;
    const query = params.query?.trim().toLowerCase() ?? '';
    const hasTagFilter = (params.tags?.length ?? 0) > 0;
    if (!query && !listId && !hasTagFilter) {
      return [];
    }

    let items = [...this.data.items];

    if (listId) {
      items = items.filter((item) => item.listId === listId);
    }

    if (query) {
      items = items.filter((item) => {
        const title = item.title.toLowerCase();
        const url = item.url?.toLowerCase() ?? '';
        const notes = item.notes?.toLowerCase() ?? '';
        return title.includes(query) || url.includes(query) || notes.includes(query);
      });
    }

    if (params.tags && params.tags.length > 0) {
      items = items.filter((item) => this.matchesTags(item.tags, params.tags, params.tagMatch));
    }

    // Default sort: newest first
    items.sort((a, b) => {
      const aTime = new Date(a.addedAt).getTime();
      const bTime = new Date(b.addedAt).getTime();
      return bTime - aTime;
    });

    const limit = params.limit ?? 100;
    if (limit > 0) {
      items = items.slice(0, limit);
    }

    return items;
  }
}
