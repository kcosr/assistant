import path from 'node:path';

import type { CombinedPluginManifest } from '@assistant/shared';
import { evaluateAql, normalizeTags, parseAql, sortItemsByOrderBy } from '@assistant/shared';

import type { ToolContext } from '../../../../agent-server/src/tools';
import { ToolError } from '../../../../agent-server/src/tools';
import type {
  PluginModule,
  SearchProvider,
  SearchResult,
} from '../../../../agent-server/src/plugins/types';
import type { ListReminderSource } from '../../../../agent-server/src/scheduledSessions/listReminderService';
import {
  DEFAULT_PLUGIN_INSTANCE_ID,
  normalizePluginInstanceId,
  resolvePluginInstanceDataDir,
  resolvePluginInstances,
  type PluginInstanceDefinition,
} from '../../../../agent-server/src/plugins/instances';
import { isNotificationsServiceInitialized } from '../../../core/notifications/server/service';
import { ListsStore } from './store';
import type { ListCustomFieldDefinition, ListDefinition, ListItem } from './types';

type PluginFactoryArgs = { manifest: CombinedPluginManifest };

const LIST_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FOCUS_LIST_ID = '__focus__';
const PINNED_LIST_ID = '__pinned__';

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ToolError('invalid_arguments', 'Arguments must be an object');
  }
  return value as Record<string, unknown>;
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new ToolError('invalid_arguments', `${field} is required and must be a string`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new ToolError('invalid_arguments', `${field} cannot be empty`);
  }
  return trimmed;
}

function parseOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new ToolError('invalid_arguments', `${field} must be a string`);
  }
  return value;
}

function parseReminderAt(value: unknown): string | null | undefined {
  if (value === null) {
    return null;
  }
  const reminderAt = parseOptionalString(value, 'reminder_at');
  if (reminderAt !== undefined && !isNotificationsServiceInitialized()) {
    throw new ToolError(
      'invalid_arguments',
      'The notifications plugin must be enabled before setting reminders',
    );
  }
  return reminderAt;
}

function parseOptionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'boolean') {
    throw new ToolError('invalid_arguments', `${field} must be a boolean`);
  }
  return value;
}

function parseOptionalTags(value: unknown): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new ToolError('invalid_arguments', 'tags must be an array of strings');
  }
  return normalizeTags(value);
}

function parseRequiredTags(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new ToolError('invalid_arguments', 'tags must be an array of strings');
  }
  const normalized = normalizeTags(value);
  if (normalized.length === 0) {
    throw new ToolError('invalid_arguments', 'tags cannot be empty');
  }
  return normalized;
}

function parseTagMatch(value: unknown): 'all' | 'any' | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === 'all' || value === 'any') {
    return value;
  }
  throw new ToolError('invalid_arguments', "tagMatch must be 'all' or 'any'");
}

function trimOptionalString(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function slugify(raw: string): string {
  const normalized = raw.normalize('NFKD').toLowerCase();
  return normalized.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function safeSlugify(raw: string): string | null {
  const slug = slugify(raw);
  if (!slug || !LIST_ID_PATTERN.test(slug)) {
    return null;
  }
  return slug;
}

const TAG_QUERY_PATTERN = /^(?:tag|tags):(.+)$/i;
const FAVORITE_QUERY_PATTERN = /^(?:favorite|favorites):true$/i;

function parseTagQuery(query: string): string | null {
  const trimmed = query.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith('#')) {
    const normalized = normalizeTags([trimmed.slice(1)])[0];
    return normalized ?? null;
  }
  const match = TAG_QUERY_PATTERN.exec(trimmed);
  if (!match) {
    return null;
  }
  const normalized = normalizeTags([match[1] ?? ''])[0];
  return normalized ?? null;
}

function parseFavoriteQuery(query: string): boolean {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    return false;
  }
  return FAVORITE_QUERY_PATTERN.test(trimmed);
}

function toScore(value?: string): number {
  if (!value) {
    return 0;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function requireSessionHub(ctx: ToolContext) {
  const sessionHub = ctx.sessionHub;
  if (!sessionHub) {
    throw new ToolError('session_hub_unavailable', 'Session hub is not available');
  }
  return sessionHub;
}

type ListsUpdateAction =
  | 'list_created'
  | 'list_updated'
  | 'list_deleted'
  | 'item_added'
  | 'item_updated'
  | 'item_removed'
  | 'focus_updated';

type ListsPanelUpdate = {
  instance_id: string;
  listId: string;
  action: ListsUpdateAction;
  list?: ListDefinition;
  item?: ListItem;
  itemId?: string;
  refresh?: boolean;
};

function broadcastListsUpdate(ctx: Pick<ToolContext, 'sessionHub'>, update: ListsPanelUpdate): void {
  const sessionHub = ctx.sessionHub;
  if (!sessionHub) {
    return;
  }
  sessionHub.broadcastToAll({
    type: 'panel_event',
    panelId: '*',
    panelType: 'lists',
    sessionId: '*',
    payload: {
      type: 'panel_update',
      instance_id: update.instance_id,
      listId: update.listId,
      action: update.action,
      ...(update.list ? { list: update.list } : {}),
      ...(update.item ? { item: update.item } : {}),
      ...(update.itemId ? { itemId: update.itemId } : {}),
      ...(update.refresh ? { refresh: true } : {}),
    },
  });
}

function broadcastListsUpdateForAll(
  ctx: ToolContext,
  listIds: Array<string | undefined>,
  update: Omit<ListsPanelUpdate, 'listId'>,
): void {
  const unique = Array.from(new Set(listIds.filter((id): id is string => !!id)));
  for (const listId of unique) {
    broadcastListsUpdate(ctx, { ...update, listId });
  }
}

function broadcastFocusUpdate(ctx: Pick<ToolContext, 'sessionHub'>, instanceId: string): void {
  broadcastListsUpdate(ctx, {
    instance_id: instanceId,
    listId: FOCUS_LIST_ID,
    action: 'focus_updated',
    refresh: true,
  });
}

export function createPlugin(_options: PluginFactoryArgs): PluginModule {
  let baseDataDir = '';
  let instances: PluginInstanceDefinition[] = [];
  let instanceById = new Map<string, PluginInstanceDefinition>();
  const stores = new Map<string, ListsStore>();
  const reminderListeners = new Set<() => void>();
  const unreadableReminderInstances = new Set<string>();
  let operationQueue: Promise<unknown> = Promise.resolve();
  let saved = false;

  const withListsState = <T>(operation: () => Promise<T>): Promise<T> => {
    // A due reminder and a user edit must see a definite order, including a move
    // that writes two instance stores.
    const pending = operationQueue.then(async () => {
      try {
        return await operation();
      } finally {
        if (saved) {
          saved = false;
          for (const onChange of reminderListeners) {
            try {
              onChange();
            } catch (error) {
              console.error('[lists] Failed to notify reminder listener', error);
            }
          }
        }
      }
    });
    operationQueue = pending.catch(() => undefined);
    return pending;
  };

  const serializeOperations = (
    operations: NonNullable<PluginModule['operations']>,
  ): NonNullable<PluginModule['operations']> =>
    Object.fromEntries(
      Object.entries(operations).map(([name, operation]) => [
        name,
        (args: Record<string, unknown>, ctx: ToolContext) =>
          withListsState(() => operation(args, ctx)),
      ]),
    );

  const resolveInstanceId = (value: unknown): string => {
    if (value === undefined) {
      return DEFAULT_PLUGIN_INSTANCE_ID;
    }
    if (typeof value !== 'string') {
      throw new ToolError('invalid_arguments', 'instance_id must be a string');
    }
    const normalized = normalizePluginInstanceId(value);
    if (!normalized) {
      throw new ToolError(
        'invalid_arguments',
        'instance_id must be a slug (letters, numbers, hyphens, underscores)',
      );
    }
    if (!instanceById.has(normalized)) {
      throw new ToolError('invalid_arguments', `Unknown instance_id: ${normalized}`);
    }
    return normalized;
  };

  const resolveTargetInstanceId = (value: unknown): string => {
    if (value === undefined) {
      throw new ToolError('invalid_arguments', 'target_instance_id is required');
    }
    if (typeof value !== 'string') {
      throw new ToolError('invalid_arguments', 'target_instance_id must be a string');
    }
    const normalized = normalizePluginInstanceId(value);
    if (!normalized) {
      throw new ToolError(
        'invalid_arguments',
        'target_instance_id must be a slug (letters, numbers, hyphens, underscores)',
      );
    }
    if (!instanceById.has(normalized)) {
      throw new ToolError('invalid_arguments', `Unknown target_instance_id: ${normalized}`);
    }
    return normalized;
  };

  const getStore = async (instanceId: string): Promise<ListsStore> => {
    const existing = stores.get(instanceId);
    if (existing) {
      return existing;
    }
    if (!baseDataDir) {
      throw new ToolError('plugin_not_initialized', 'Lists plugin has not been initialized');
    }
    const instanceDir = resolvePluginInstanceDataDir(baseDataDir, instanceId);
    const filePath = path.join(instanceDir, 'lists.json');
    const store = new ListsStore(filePath, () => {
      saved = true;
    });
    stores.set(instanceId, store);
    return store;
  };

  const reminderEntries = async () => {
    let retryNeeded = false;
    const byInstance = await Promise.all(
      instances.map(async ({ id: instanceId }) => {
        try {
          const store = await getStore(instanceId);
          const entries = await store.getReminderEntries();
          if (unreadableReminderInstances.delete(instanceId)) {
            console.info(`[lists] Reminder data is readable again for instance "${instanceId}"`);
          }
          return entries.map((entry) => ({ instanceId, store, entry }));
        } catch (error) {
          retryNeeded = true;
          if (!unreadableReminderInstances.has(instanceId)) {
            unreadableReminderInstances.add(instanceId);
            console.warn(`[lists] Could not read reminder data for instance "${instanceId}"`, error);
          }
          return [];
        }
      }),
    );
    return { entries: byInstance.flat(), retryNeeded };
  };

  const listReminders: ListReminderSource = {
    list: () =>
      withListsState(async () => {
        const { entries, retryNeeded } = await reminderEntries();
        const byId = new Map(entries.map(({ entry }) => [entry.reminder.id, entry.reminder]));
        return { reminders: Array.from(byId.values()), retryNeeded };
      }),
    subscribe(onChange) {
      reminderListeners.add(onChange);
      return () => {
        reminderListeners.delete(onChange);
      };
    },
    deliver: ({ id, sessionHub, publish, isFocusPromotionEnabled }) =>
      withListsState(async () => {
        const { entries } = await reminderEntries();
        const matches = entries.filter(({ entry }) => entry.reminder.id === id);
        const now = Date.now();
        const due = matches.find(({ entry }) => Date.parse(entry.reminder.runAt) <= now);
        if (!due) {
          return;
        }
        const { instanceId, entry } = due;
        const deliveredTarget =
          entry.type === 'list'
            ? await publish({
                title: entry.list.name.trim() || 'Untitled list',
                target: { type: 'list', instanceId, listId: entry.list.id },
              })
            : await publish({
                title: entry.item.title.trim() || 'Untitled task',
                target: {
                  type: 'list_item',
                  instanceId,
                  listId: entry.item.listId,
                  itemId: entry.item.id,
                },
              });

        // A copy from an interrupted move can surface after the original delivery.
        // Only the item the notification actually targets can be promoted.
        const focusTarget =
          deliveredTarget?.type === 'list_item' &&
          matches.some(
            ({ instanceId, entry }) =>
              instanceId === deliveredTarget.instanceId &&
              entry.type === 'list_item' &&
              entry.item.id === deliveredTarget.itemId &&
              Date.parse(entry.reminder.runAt) <= now,
          ) &&
          (await isFocusPromotionEnabled())
            ? deliveredTarget
            : undefined;
        const affected = new Map(matches.map(({ instanceId, store }) => [instanceId, store]));
        for (const [affectedInstanceId, store] of affected) {
          const promotedItemId =
            focusTarget?.instanceId === affectedInstanceId ? focusTarget.itemId : undefined;
          const cleared = await store.clearReminder(id, promotedItemId);
          for (const clearedEntry of cleared) {
            if (clearedEntry.type === 'list') {
              broadcastListsUpdate(
                { sessionHub },
                {
                  instance_id: affectedInstanceId,
                  listId: clearedEntry.list.id,
                  action: 'list_updated',
                  list: clearedEntry.list,
                },
              );
            } else {
              broadcastListsUpdate(
                { sessionHub },
                {
                  instance_id: affectedInstanceId,
                  listId: clearedEntry.item.listId,
                  action: 'item_updated',
                  item: clearedEntry.item,
                  itemId: clearedEntry.item.id,
                  ...(clearedEntry.item.id === promotedItemId ? { refresh: true } : {}),
                },
              );
            }
          }
          if (cleared.some((clearedEntry) => clearedEntry.type === 'list_item')) {
            broadcastFocusUpdate({ sessionHub }, affectedInstanceId);
          }
        }
      }),
  };

  const truncateSnippet = (value: string, limit = 140): string => {
    const trimmed = value.replace(/\s+/g, ' ').trim();
    if (trimmed.length <= limit) {
      return trimmed;
    }
    return `${trimmed.slice(0, Math.max(0, limit - 3))}...`;
  };

  const searchProvider: SearchProvider = {
    async search(query, options) {
      const trimmed = query.trim();
      const { instanceId, limit = 10 } = options;
      const targetInstances = instanceId ? [instanceId] : Array.from(instanceById.keys());
      const results: SearchResult[] = [];
      const favoriteQuery = parseFavoriteQuery(trimmed);
      const tagQuery = parseTagQuery(trimmed);

      if (favoriteQuery) {
        for (const instId of targetInstances) {
          if (!instanceById.has(instId)) {
            continue;
          }
          const store = await getStore(instId);
          const allLists = await store.listLists();
          const listResults = allLists
            .filter((list) => list.favorite === true)
            .map<SearchResult>((list) => ({
              id: `list:${list.id}`,
              title: list.name,
              subtitle: list.id,
              snippet: list.description ? truncateSnippet(list.description) : undefined,
              score: toScore(list.updatedAt),
              launch: {
                panelType: 'lists',
                payload: {
                  type: 'lists_show',
                  instance_id: instId,
                  listId: list.id,
                },
              },
            }));
          results.push(...listResults);
        }
        results.sort((a, b) => {
          const scoreA = typeof a.score === 'number' ? a.score : 0;
          const scoreB = typeof b.score === 'number' ? b.score : 0;
          return scoreB - scoreA;
        });
        return results.slice(0, limit);
      }

      if (tagQuery) {
        for (const instId of targetInstances) {
          if (!instanceById.has(instId)) {
            continue;
          }
          const store = await getStore(instId);
          const allLists = await store.listLists();
          const listLookup = new Map(allLists.map((list) => [list.id, list.name]));
          const listResults = allLists
            .filter((list) => normalizeTags(list.tags).includes(tagQuery))
            .map<SearchResult>((list) => ({
              id: `list:${list.id}`,
              title: list.name,
              subtitle: list.id,
              snippet: list.description ? truncateSnippet(list.description) : undefined,
              score: toScore(list.updatedAt),
              launch: {
                panelType: 'lists',
                payload: {
                  type: 'lists_show',
                  instance_id: instId,
                  listId: list.id,
                },
              },
            }));

          const itemResults: SearchResult[] = [];
          for (const list of allLists) {
            const items = await store.listItems({
              listId: list.id,
              tags: [tagQuery],
              tagMatch: 'all',
              limit: 0,
            });
            for (const item of items) {
              const subtitle = listLookup.get(item.listId) ?? item.listId;
              const snippetSource = item.notes?.trim() || item.url?.trim() || '';
              itemResults.push({
                id: item.id,
                title: item.title,
                subtitle,
                snippet: snippetSource ? truncateSnippet(snippetSource) : undefined,
                score: toScore(item.updatedAt ?? item.addedAt),
                launch: {
                  panelType: 'lists',
                  payload: {
                    type: 'lists_show',
                    instance_id: instId,
                    listId: item.listId,
                    itemId: item.id,
                  },
                },
              });
            }
          }
          results.push(...listResults, ...itemResults);
        }

        results.sort((a, b) => {
          const scoreA = typeof a.score === 'number' ? a.score : 0;
          const scoreB = typeof b.score === 'number' ? b.score : 0;
          return scoreB - scoreA;
        });

        return results.slice(0, limit);
      }

      if (!trimmed) {
        for (const instId of targetInstances) {
          if (!instanceById.has(instId)) {
            continue;
          }
          const store = await getStore(instId);
          const lists = await store.listLists();
          for (const list of lists) {
            results.push({
              id: `list:${list.id}`,
              title: list.name,
              subtitle: list.id,
              snippet: list.description ? truncateSnippet(list.description) : undefined,
              launch: {
                panelType: 'lists',
                payload: {
                  type: 'lists_show',
                  instance_id: instId,
                  listId: list.id,
                },
              },
            });
          }
          if (results.length >= limit) {
            break;
          }
        }
        return results.slice(0, limit);
      }

      const normalizedQuery = trimmed.toLowerCase();
      for (const instId of targetInstances) {
        if (!instanceById.has(instId)) {
          continue;
        }
        const store = await getStore(instId);
        const lists = await store.listLists();
        const listLookup = new Map(lists.map((list) => [list.id, list.name]));
        const listResults = lists
          .filter((list) => {
            const name = list.name.toLowerCase();
            const id = list.id.toLowerCase();
            const description = list.description?.toLowerCase() ?? '';
            return (
              name.includes(normalizedQuery) ||
              id.includes(normalizedQuery) ||
              description.includes(normalizedQuery)
            );
          })
          .map<SearchResult>((list) => ({
            id: `list:${list.id}`,
            title: list.name,
            subtitle: list.id,
            snippet: list.description ? truncateSnippet(list.description) : undefined,
            launch: {
              panelType: 'lists',
              payload: {
                type: 'lists_show',
                instance_id: instId,
                listId: list.id,
              },
            },
          }));

        const itemLimit = Math.max(limit - listResults.length, 0);
        const items =
          itemLimit > 0 ? await store.searchItems({ query: trimmed, limit: itemLimit }) : [];
        const itemResults: SearchResult[] = [];
        for (const item of items) {
          const subtitle = listLookup.get(item.listId) ?? item.listId;
          const snippetSource = item.notes?.trim() || item.url?.trim() || '';
          itemResults.push({
            id: item.id,
            title: item.title,
            subtitle,
            snippet: snippetSource ? truncateSnippet(snippetSource) : undefined,
            launch: {
              panelType: 'lists',
              payload: {
                type: 'lists_show',
                instance_id: instId,
                listId: item.listId,
                itemId: item.id,
              },
            },
          });
        }

        results.push(...listResults, ...itemResults);
      }

      return results.slice(0, limit);
    },
  };

  const resolveStore = async (
    parsed: Record<string, unknown>,
  ): Promise<{ instanceId: string; store: ListsStore }> => {
    const instanceId = resolveInstanceId(parsed['instance_id']);
    return { instanceId, store: await getStore(instanceId) };
  };

  return {
    searchProvider: {
      search: (query, options) => withListsState(() => searchProvider.search(query, options)),
    },
    listReminders,
    operations: serializeOperations({
      instance_list: async (): Promise<PluginInstanceDefinition[]> => instances,
      list: async (args): Promise<unknown> => {
        const parsed = asObject(args);
        const { store: listsStore } = await resolveStore(parsed);
        const tags = parseOptionalTags(parsed['tags']);
        const tagMatch = parseTagMatch(parsed['tagMatch']);
        return listsStore.listLists({ ...(tags ? { tags } : {}), tagMatch });
      },
      get: async (args): Promise<unknown> => {
        const parsed = asObject(args);
        const { store: listsStore } = await resolveStore(parsed);
        const id = requireNonEmptyString(parsed['id'], 'id');
        const list = await listsStore.getList(id);
        if (!list) {
          throw new ToolError('list_not_found', `List not found: ${id}`);
        }
        return list;
      },
      'focus-get': async (args): Promise<unknown> => {
        const parsed = asObject(args);
        const { store: listsStore } = await resolveStore(parsed);
        return listsStore.getFocusList();
      },
      'focus-items': async (args): Promise<unknown> => {
        const parsed = asObject(args);
        const { store: listsStore } = await resolveStore(parsed);
        return listsStore.listFocusItems();
      },
      'pinned-get': async (args): Promise<unknown> => {
        const parsed = asObject(args);
        const { store: listsStore } = await resolveStore(parsed);
        return listsStore.getPinnedList();
      },
      'pinned-items': async (args): Promise<unknown> => {
        const parsed = asObject(args);
        const { store: listsStore } = await resolveStore(parsed);
        return listsStore.listPinnedItems();
      },
      'focus-add': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const itemId = requireNonEmptyString(parsed['itemId'], 'itemId');
        const position = parsed['position'];
        if (position !== undefined && typeof position !== 'number') {
          throw new ToolError('invalid_arguments', 'position must be a number');
        }
        const entry = await listsStore.addFocusItem({
          itemId,
          ...(position !== undefined ? { position: position as number } : {}),
        });
        broadcastFocusUpdate(ctx, instanceId);
        return entry;
      },
      'focus-update': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const itemId = requireNonEmptyString(parsed['itemId'], 'itemId');
        const position = parsed['position'];
        if (position !== undefined && typeof position !== 'number') {
          throw new ToolError('invalid_arguments', 'position must be a number');
        }
        const entry = await listsStore.updateFocusItem({
          itemId,
          ...(position !== undefined ? { position: position as number } : {}),
        });
        broadcastFocusUpdate(ctx, instanceId);
        return entry;
      },
      'focus-remove': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const itemId = requireNonEmptyString(parsed['itemId'], 'itemId');
        await listsStore.removeFocusItem(itemId);
        broadcastFocusUpdate(ctx, instanceId);
        return { ok: true };
      },
      show: async (args, ctx): Promise<{ ok: true; panelId: string }> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const id = requireNonEmptyString(parsed['id'], 'id');
        const panelId = requireNonEmptyString(parsed['panelId'], 'panelId');
        if (id !== FOCUS_LIST_ID && id !== PINNED_LIST_ID) {
          const list = await listsStore.getList(id);
          if (!list) {
            throw new ToolError('list_not_found', `List not found: ${id}`);
          }
        }
        const sessionHub = requireSessionHub(ctx);
        sessionHub.broadcastToAll({
          type: 'panel_event',
          panelId,
          panelType: 'lists',
          payload: {
            type: 'lists_show',
            instance_id: instanceId,
            listId: id,
          },
        });
        return { ok: true, panelId };
      },
      create: async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const name = requireNonEmptyString(parsed['name'], 'name');
        const idRaw = parseOptionalString(parsed['id'], 'id');
        const idSource = idRaw && idRaw.trim().length > 0 ? idRaw : name;
        const id = safeSlugify(idSource);
        if (!id) {
          throw new ToolError('invalid_arguments', 'List id cannot be slugified into a valid id');
        }
        const description = parseOptionalString(parsed['description'], 'description');
        const tags = parseOptionalTags(parsed['tags']);
        const favorite = parseOptionalBoolean(parsed['favorite'], 'favorite');
        const reminderAt = parseReminderAt(parsed['reminder_at']);
        const defaultTags = parseOptionalTags(parsed['defaultTags']);
        const customFieldsRaw = parsed['customFields'];
        let customFields: Array<ListCustomFieldDefinition> | undefined;
        if (customFieldsRaw !== undefined) {
          if (!Array.isArray(customFieldsRaw)) {
            throw new ToolError('invalid_arguments', 'customFields must be an array');
          }
          customFields = customFieldsRaw as Array<ListCustomFieldDefinition>;
        }
        const result = await listsStore.createList({
          id,
          name,
          ...(description !== undefined ? { description } : {}),
          ...(tags !== undefined ? { tags } : {}),
          ...(favorite !== undefined ? { favorite } : {}),
          ...(reminderAt !== undefined ? { reminderAt } : {}),
          ...(defaultTags !== undefined ? { defaultTags } : {}),
          ...(customFields !== undefined ? { customFields } : {}),
        });
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId: result.id,
          action: 'list_created',
          list: result,
        });
        return result;
      },
      update: async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const id = requireNonEmptyString(parsed['id'], 'id');
        const name = parseOptionalString(parsed['name'], 'name');
        const description = parseOptionalString(parsed['description'], 'description');
        const tags = parseOptionalTags(parsed['tags']);
        const favorite = parseOptionalBoolean(parsed['favorite'], 'favorite');
        const reminderAt = parseReminderAt(parsed['reminder_at']);
        const defaultTags = parseOptionalTags(parsed['defaultTags']);
        const customFieldsRaw = parsed['customFields'];
        let customFields: Array<ListCustomFieldDefinition> | null | undefined;
        if (customFieldsRaw !== undefined) {
          if (customFieldsRaw !== null && !Array.isArray(customFieldsRaw)) {
            throw new ToolError('invalid_arguments', 'customFields must be an array or null');
          }
          customFields = customFieldsRaw as Array<ListCustomFieldDefinition> | null;
        }
        if (
          name === undefined &&
          description === undefined &&
          tags === undefined &&
          favorite === undefined &&
          reminderAt === undefined &&
          defaultTags === undefined &&
          customFields === undefined
        ) {
          throw new ToolError('invalid_arguments', 'No updates provided');
        }
        const result = await listsStore.updateList({
          id,
          ...(name !== undefined ? { name } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(tags !== undefined ? { tags } : {}),
          ...(favorite !== undefined ? { favorite } : {}),
          ...(reminderAt !== undefined ? { reminderAt } : {}),
          ...(defaultTags !== undefined ? { defaultTags } : {}),
          ...(customFields !== undefined ? { customFields } : {}),
        });
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId: id,
          action: 'list_updated',
          list: result,
        });
        return result;
      },
      move: async (args, ctx): Promise<ListDefinition> => {
        const parsed = asObject(args);
        const instanceId = resolveInstanceId(parsed['instance_id']);
        const targetInstanceId = resolveTargetInstanceId(parsed['target_instance_id']);
        if (targetInstanceId === instanceId) {
          throw new ToolError(
            'invalid_arguments',
            'target_instance_id must be different from instance_id',
          );
        }
        const id = requireNonEmptyString(parsed['id'], 'id');
        const overwriteRaw = parsed['overwrite'];
        let overwrite = false;
        if (overwriteRaw !== undefined) {
          if (typeof overwriteRaw !== 'boolean') {
            throw new ToolError('invalid_arguments', 'overwrite must be a boolean');
          }
          overwrite = overwriteRaw;
        }

        const sourceStore = await getStore(instanceId);
        let snapshot: { list: ListDefinition; items: ListItem[] };
        try {
          snapshot = await sourceStore.getListWithItems(id);
        } catch (err) {
          const error = err as NodeJS.ErrnoException;
          if (error.message?.includes('List not found')) {
            throw new ToolError('list_not_found', `List not found: ${id}`);
          }
          throw err;
        }

        const targetStore = await getStore(targetInstanceId);
        if (!overwrite) {
          const existing = await targetStore.getList(id);
          if (existing) {
            throw new ToolError(
              'invalid_arguments',
              `List already exists in target instance: ${id}`,
            );
          }
        }

        const moved = await targetStore.replaceListWithItems({
          list: snapshot.list,
          items: snapshot.items,
          overwrite,
        });

        await sourceStore.deleteList(id);

        broadcastListsUpdate(ctx, {
          instance_id: targetInstanceId,
          listId: id,
          action: 'list_created',
          list: moved,
        });
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId: id,
          action: 'list_deleted',
        });

        return moved;
      },
      delete: async (args, ctx): Promise<{ ok: true }> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const id = requireNonEmptyString(parsed['id'], 'id');
        await listsStore.deleteList(id);
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId: id,
          action: 'list_deleted',
        });
        return { ok: true };
      },
      'tags-add': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const id = requireNonEmptyString(parsed['id'], 'id');
        const tags = parseRequiredTags(parsed['tags']);
        const existing = await listsStore.getList(id);
        if (!existing) {
          throw new ToolError('list_not_found', `List not found: ${id}`);
        }
        const combined = normalizeTags([...(existing.tags ?? []), ...tags]);
        const result = await listsStore.updateList({ id, tags: combined });
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId: id,
          action: 'list_updated',
          list: result,
        });
        return result;
      },
      'tags-remove': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const id = requireNonEmptyString(parsed['id'], 'id');
        const tags = parseRequiredTags(parsed['tags']);
        const existing = await listsStore.getList(id);
        if (!existing) {
          throw new ToolError('list_not_found', `List not found: ${id}`);
        }
        const removeNormalized = normalizeTags(tags);
        const current = normalizeTags(existing.tags);
        const remaining = current.filter((tag) => !removeNormalized.includes(tag));
        const result = await listsStore.updateList({ id, tags: remaining });
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId: id,
          action: 'list_updated',
          list: result,
        });
        return result;
      },
      'aql-query-list': async (args): Promise<unknown> => {
        const parsed = asObject(args);
        const { store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        return listsStore.listSavedQueries(listId);
      },
      'aql-query-save': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        const name = requireNonEmptyString(parsed['name'], 'name');
        const query = requireNonEmptyString(parsed['query'], 'query');
        const overwrite = parsed['overwrite'];
        if (overwrite !== undefined && typeof overwrite !== 'boolean') {
          throw new ToolError('invalid_arguments', 'overwrite must be a boolean');
        }
        const makeDefault = parsed['makeDefault'];
        if (makeDefault !== undefined && typeof makeDefault !== 'boolean') {
          throw new ToolError('invalid_arguments', 'makeDefault must be a boolean');
        }
        const saved = await listsStore.saveSavedQuery({
          listId,
          name,
          query,
          ...(overwrite !== undefined ? { overwrite } : {}),
          ...(makeDefault !== undefined ? { makeDefault } : {}),
        });
        const updated = await listsStore.getList(listId);
        if (updated) {
          broadcastListsUpdate(ctx, {
            instance_id: instanceId,
            listId,
            action: 'list_updated',
            list: updated,
          });
        }
        return saved;
      },
      'aql-query-delete': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        const id = requireNonEmptyString(parsed['id'], 'id');
        const saved = await listsStore.deleteSavedQuery({ listId, id });
        const updated = await listsStore.getList(listId);
        if (updated) {
          broadcastListsUpdate(ctx, {
            instance_id: instanceId,
            listId,
            action: 'list_updated',
            list: updated,
          });
        }
        return saved;
      },
      'aql-query-default': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        const id = parseOptionalString(parsed['id'], 'id');
        const saved = await listsStore.setDefaultSavedQuery({ listId, id: id ?? null });
        const updated = await listsStore.getList(listId);
        if (updated) {
          broadcastListsUpdate(ctx, {
            instance_id: instanceId,
            listId,
            action: 'list_updated',
            list: updated,
          });
        }
        return saved;
      },
      'items-aql': async (args): Promise<unknown> => {
        const parsed = asObject(args);
        const { store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        const queryRaw = parsed['query'];
        if (typeof queryRaw !== 'string') {
          throw new ToolError('invalid_arguments', 'query is required and must be a string');
        }
        const limit = parsed['limit'];
        if (limit !== undefined && typeof limit !== 'number') {
          throw new ToolError('invalid_arguments', 'limit must be a number');
        }
        const list = await listsStore.getList(listId);
        if (!list) {
          throw new ToolError('list_not_found', `List not found: ${listId}`);
        }
        const result = parseAql(queryRaw, { customFields: list.customFields ?? [] });
        if (!result.ok) {
          throw new ToolError('invalid_arguments', result.error);
        }
        const baseItems = await listsStore.listItems({ listId, limit: 0, sort: 'position' });
        const filtered = baseItems.filter((item) => evaluateAql(result.query, item));
        const sorted =
          result.query.orderBy.length > 0
            ? sortItemsByOrderBy(filtered, result.query.orderBy, list.customFields ?? [])
            : filtered;
        const max = limit ?? 0;
        return max > 0 ? sorted.slice(0, max) : sorted;
      },
      'aql-apply': async (args, ctx): Promise<{ ok: true; panelId: string }> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        const panelId = requireNonEmptyString(parsed['panelId'], 'panelId');
        const queryRaw = parsed['query'];
        if (typeof queryRaw !== 'string') {
          throw new ToolError('invalid_arguments', 'query is required and must be a string');
        }
        const list = await listsStore.getList(listId);
        if (!list) {
          throw new ToolError('list_not_found', `List not found: ${listId}`);
        }
        const result = parseAql(queryRaw, { customFields: list.customFields ?? [] });
        if (!result.ok) {
          throw new ToolError('invalid_arguments', result.error);
        }
        const sessionHub = requireSessionHub(ctx);
        sessionHub.broadcastToAll({
          type: 'panel_event',
          panelId,
          panelType: 'lists',
          payload: {
            type: 'lists_aql_apply',
            instance_id: instanceId,
            listId,
            query: queryRaw,
          },
        });
        return { ok: true, panelId };
      },
      'items-list': async (args): Promise<unknown> => {
        const parsed = asObject(args);
        const { store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        const limitValue = parsed['limit'];
        if (limitValue !== undefined && typeof limitValue !== 'number') {
          throw new ToolError('invalid_arguments', 'limit must be a number');
        }
        const limit = (limitValue as number | undefined) ?? 100;
        const sort = parsed['sort'];
        if (sort !== undefined && sort !== 'position' && sort !== 'newest' && sort !== 'oldest') {
          throw new ToolError('invalid_arguments', 'sort must be position, newest, or oldest');
        }
        const tags = parseOptionalTags(parsed['tags']);
        const tagMatch = parseTagMatch(parsed['tagMatch']);
        return listsStore.listItems({
          listId,
          limit,
          ...(sort !== undefined ? { sort: sort as 'position' | 'newest' | 'oldest' } : {}),
          ...(tags !== undefined ? { tags } : {}),
          tagMatch,
        });
      },
      'items-search': async (args): Promise<unknown> => {
        const parsed = asObject(args);
        const { store: listsStore } = await resolveStore(parsed);
        const query = trimOptionalString(parseOptionalString(parsed['query'], 'query'));
        const listId = trimOptionalString(parseOptionalString(parsed['listId'], 'listId'));
        const limit = parsed['limit'];
        if (limit !== undefined && typeof limit !== 'number') {
          throw new ToolError('invalid_arguments', 'limit must be a number');
        }
        const tags = parseOptionalTags(parsed['tags']);
        const tagMatch = parseTagMatch(parsed['tagMatch']);
        if (!query && !listId && (!tags || tags.length === 0)) {
          throw new ToolError(
            'invalid_arguments',
            'items-search requires query text, listId, or at least one tag',
          );
        }
        return listsStore.searchItems({
          ...(query !== undefined ? { query } : {}),
          ...(listId ? { listId } : {}),
          ...(limit !== undefined ? { limit: limit as number } : {}),
          ...(tags !== undefined ? { tags } : {}),
          tagMatch,
        });
      },
      'item-get': async (args): Promise<unknown> => {
        const parsed = asObject(args);
        const { store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        const id = parseOptionalString(parsed['id'], 'id');
        const title = parseOptionalString(parsed['title'], 'title');
        if (!id && !title) {
          throw new ToolError('invalid_arguments', 'Either id or title must be provided');
        }
        if (id) {
          const item = await listsStore.getItem(id);
          if (!item || item.listId !== listId) {
            throw new ToolError('item_not_found', `Item not found in list: ${id}`);
          }
          return item;
        }
        const item = await listsStore.findItemByTitle(listId, title ?? '');
        if (!item) {
          throw new ToolError('item_not_found', `Item with title "${title}" not found`);
        }
        return item;
      },
      'item-add': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        const title = requireNonEmptyString(parsed['title'], 'title');
        const position = parsed['position'];
        if (position !== undefined && typeof position !== 'number') {
          throw new ToolError('invalid_arguments', 'position must be a number');
        }
        const url = parseOptionalString(parsed['url'], 'url');
        const notes = parseOptionalString(parsed['notes'], 'notes');
        const reminderAt = parseReminderAt(parsed['reminder_at']);
        const tags = parseOptionalTags(parsed['tags']);
        const customFieldsRaw = parsed['customFields'];
        let customFields: Record<string, unknown> | undefined;
        if (customFieldsRaw !== undefined) {
          if (
            !customFieldsRaw ||
            typeof customFieldsRaw !== 'object' ||
            Array.isArray(customFieldsRaw)
          ) {
            throw new ToolError('invalid_arguments', 'customFields must be an object');
          }
          customFields = customFieldsRaw as Record<string, unknown>;
        }
        const item = await listsStore.addItem({
          listId,
          title,
          ...(position !== undefined ? { position: position as number } : {}),
          ...(url !== undefined ? { url } : {}),
          ...(notes !== undefined ? { notes } : {}),
          ...(reminderAt !== undefined ? { reminderAt } : {}),
          ...(tags !== undefined ? { tags } : {}),
          ...(customFields !== undefined ? { customFields } : {}),
        });
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId,
          action: 'item_added',
          item,
          itemId: item.id,
          refresh: true,
        });
        return item;
      },
      'item-update': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        const id = parseOptionalString(parsed['id'], 'id');
        const lookupTitle = parseOptionalString(parsed['lookupTitle'], 'lookupTitle');
        if (!id && !lookupTitle) {
          throw new ToolError('invalid_arguments', 'Either id or lookupTitle must be provided');
        }
        let itemId: string;
        if (id) {
          const item = await listsStore.getItem(id);
          if (!item || item.listId !== listId) {
            throw new ToolError('item_not_found', `Item not found in list: ${id}`);
          }
          itemId = item.id;
        } else {
          const item = await listsStore.findItemByTitle(listId, lookupTitle ?? '');
          if (!item) {
            throw new ToolError('item_not_found', `Item with title "${lookupTitle}" not found`);
          }
          itemId = item.id;
        }
        const rawTitle = parsed['title'];
        const title = typeof rawTitle === 'string' ? rawTitle : undefined;
        const rawPosition = parsed['position'];
        const position = typeof rawPosition === 'number' ? rawPosition : undefined;
        const rawUrl = parsed['url'];
        const url = rawUrl === null ? '' : typeof rawUrl === 'string' ? rawUrl : undefined;
        const rawNotes = parsed['notes'];
        const notes = rawNotes === null ? '' : typeof rawNotes === 'string' ? rawNotes : undefined;
        const rawTags = parsed['tags'];
        const tags =
          rawTags === null ? [] : Array.isArray(rawTags) ? (rawTags as string[]) : undefined;
        const rawCompleted = parsed['completed'];
        const completed =
          rawCompleted === null
            ? false
            : typeof rawCompleted === 'boolean'
              ? rawCompleted
              : undefined;
        const rawCustomFields = parsed['customFields'];
        const customFields =
          rawCustomFields === null
            ? null
            : rawCustomFields &&
                typeof rawCustomFields === 'object' &&
                !Array.isArray(rawCustomFields)
              ? (rawCustomFields as Record<string, unknown>)
              : undefined;
        const rawTouchedAt = parsed['touchedAt'];
        const touchedAt =
          rawTouchedAt === null
            ? null
            : typeof rawTouchedAt === 'string'
              ? rawTouchedAt
              : undefined;
        const reminderAt = parseReminderAt(parsed['reminder_at']);
        const updated = await listsStore.updateItem({
          id: itemId,
          ...(title !== undefined ? { title } : {}),
          ...(position !== undefined ? { position } : {}),
          ...(url !== undefined ? { url } : {}),
          ...(notes !== undefined ? { notes } : {}),
          ...(tags !== undefined ? { tags } : {}),
          ...(completed !== undefined ? { completed } : {}),
          ...(customFields !== undefined ? { customFields } : {}),
          ...(touchedAt !== undefined ? { touchedAt } : {}),
          ...(reminderAt !== undefined ? { reminderAt } : {}),
        });
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId,
          action: 'item_updated',
          item: updated,
          itemId: updated.id,
          ...(position !== undefined ? { refresh: true } : {}),
        });
        broadcastFocusUpdate(ctx, instanceId);
        return updated;
      },
      'item-remove': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        const id = parseOptionalString(parsed['id'], 'id');
        const title = parseOptionalString(parsed['title'], 'title');
        if (!id && !title) {
          throw new ToolError('invalid_arguments', 'Either id or title must be provided');
        }
        let itemId: string;
        if (id) {
          const item = await listsStore.getItem(id);
          if (!item || item.listId !== listId) {
            throw new ToolError('item_not_found', `Item not found in list: ${id}`);
          }
          itemId = item.id;
        } else {
          const item = await listsStore.findItemByTitle(listId, title ?? '');
          if (!item) {
            throw new ToolError('item_not_found', `Item with title "${title}" not found`);
          }
          itemId = item.id;
        }
        await listsStore.removeItem(itemId);
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId,
          action: 'item_removed',
          itemId,
          refresh: true,
        });
        broadcastFocusUpdate(ctx, instanceId);
        return { ok: true };
      },
      'item-touch': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        const id = parseOptionalString(parsed['id'], 'id');
        const lookupTitle = parseOptionalString(parsed['lookupTitle'], 'lookupTitle');
        if (!id && !lookupTitle) {
          throw new ToolError('invalid_arguments', 'Either id or lookupTitle must be provided');
        }
        let itemId: string;
        if (id) {
          const item = await listsStore.getItem(id);
          if (!item || item.listId !== listId) {
            throw new ToolError('item_not_found', `Item not found in list: ${id}`);
          }
          itemId = item.id;
        } else {
          const item = await listsStore.findItemByTitle(listId, lookupTitle ?? '');
          if (!item) {
            throw new ToolError('item_not_found', `Item with title "${lookupTitle}" not found`);
          }
          itemId = item.id;
        }
        const updated = await listsStore.touchItem(itemId);
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId,
          action: 'item_updated',
          item: updated,
          itemId: updated.id,
        });
        broadcastFocusUpdate(ctx, instanceId);
        return updated;
      },
      'item-tags-add': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        const id = parseOptionalString(parsed['id'], 'id');
        const lookupTitle = parseOptionalString(parsed['lookupTitle'], 'lookupTitle');
        const tags = parseRequiredTags(parsed['tags']);
        if (!id && !lookupTitle) {
          throw new ToolError('invalid_arguments', 'Either id or lookupTitle must be provided');
        }
        let itemId: string;
        if (id) {
          const item = await listsStore.getItem(id);
          if (!item || item.listId !== listId) {
            throw new ToolError('item_not_found', `Item not found in list: ${id}`);
          }
          itemId = item.id;
        } else {
          const item = await listsStore.findItemByTitle(listId, lookupTitle ?? '');
          if (!item) {
            throw new ToolError('item_not_found', `Item with title "${lookupTitle}" not found`);
          }
          itemId = item.id;
        }
        const existing = await listsStore.getItem(itemId);
        if (!existing || existing.listId !== listId) {
          throw new ToolError('item_not_found', `Item not found in list: ${itemId}`);
        }
        const combined = normalizeTags([...(existing.tags ?? []), ...tags]);
        const updated = await listsStore.updateItem({ id: itemId, tags: combined });
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId,
          action: 'item_updated',
          item: updated,
          itemId: updated.id,
        });
        broadcastFocusUpdate(ctx, instanceId);
        return updated;
      },
      'item-tags-remove': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        const id = parseOptionalString(parsed['id'], 'id');
        const lookupTitle = parseOptionalString(parsed['lookupTitle'], 'lookupTitle');
        const tags = parseRequiredTags(parsed['tags']);
        if (!id && !lookupTitle) {
          throw new ToolError('invalid_arguments', 'Either id or lookupTitle must be provided');
        }
        let itemId: string;
        if (id) {
          const item = await listsStore.getItem(id);
          if (!item || item.listId !== listId) {
            throw new ToolError('item_not_found', `Item not found in list: ${id}`);
          }
          itemId = item.id;
        } else {
          const item = await listsStore.findItemByTitle(listId, lookupTitle ?? '');
          if (!item) {
            throw new ToolError('item_not_found', `Item with title "${lookupTitle}" not found`);
          }
          itemId = item.id;
        }
        const existing = await listsStore.getItem(itemId);
        if (!existing || existing.listId !== listId) {
          throw new ToolError('item_not_found', `Item not found in list: ${itemId}`);
        }
        const removeNormalized = normalizeTags(tags);
        const current = normalizeTags(existing.tags);
        const remaining = current.filter((tag) => !removeNormalized.includes(tag));
        const updated = await listsStore.updateItem({ id: itemId, tags: remaining });
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId,
          action: 'item_updated',
          item: updated,
          itemId: updated.id,
        });
        broadcastFocusUpdate(ctx, instanceId);
        return updated;
      },
      'item-copy': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const id = parseOptionalString(parsed['id'], 'id');
        const lookupTitle = parseOptionalString(parsed['lookupTitle'], 'lookupTitle');
        const sourceListId = requireNonEmptyString(parsed['sourceListId'], 'sourceListId');
        const targetListId = requireNonEmptyString(parsed['targetListId'], 'targetListId');
        const position = parsed['position'];
        if (position !== undefined && typeof position !== 'number') {
          throw new ToolError('invalid_arguments', 'position must be a number');
        }
        if (!id && !lookupTitle) {
          throw new ToolError('invalid_arguments', 'Either id or lookupTitle must be provided');
        }
        let itemId: string;
        if (id) {
          const item = await listsStore.getItem(id);
          if (!item || item.listId !== sourceListId) {
            throw new ToolError('item_not_found', `Item not found in list: ${id}`);
          }
          itemId = item.id;
        } else {
          const item = await listsStore.findItemByTitle(sourceListId, lookupTitle ?? '');
          if (!item) {
            throw new ToolError('item_not_found', `Item with title "${lookupTitle}" not found`);
          }
          itemId = item.id;
        }
        const copied = await listsStore.copyItem({
          id: itemId,
          sourceListId,
          targetListId,
          ...(position !== undefined ? { position: position as number } : {}),
        });
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId: targetListId,
          action: 'item_added',
          item: copied,
          itemId: copied.id,
          refresh: true,
        });
        return copied;
      },
      'item-move': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const id = requireNonEmptyString(parsed['id'], 'id');
        const targetListId = requireNonEmptyString(parsed['targetListId'], 'targetListId');
        const position = parsed['position'];
        if (position !== undefined && typeof position !== 'number') {
          throw new ToolError('invalid_arguments', 'position must be a number');
        }
        const existing = await listsStore.getItem(id);
        if (!existing) {
          throw new ToolError('item_not_found', `Item not found: ${id}`);
        }
        const sourceListId = existing.listId;
        const moved = await listsStore.moveItem(id, targetListId, position as number | undefined);
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId: sourceListId,
          action: 'item_removed',
          itemId: moved.id,
          refresh: true,
        });
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId: targetListId,
          action: 'item_added',
          item: moved,
          itemId: moved.id,
          refresh: true,
        });
        broadcastFocusUpdate(ctx, instanceId);
        return moved;
      },
      'items-bulk-update-tags': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        const rawItems = Array.isArray(parsed['items']) ? (parsed['items'] as unknown[]) : [];
        const results: Array<{ index: number; itemId?: string; ok: boolean; error?: string }> = [];
        for (let index = 0; index < rawItems.length; index += 1) {
          const op = rawItems[index] as Record<string, unknown>;
          try {
            const id = parseOptionalString(op['id'], 'id');
            const lookupTitle = parseOptionalString(op['lookupTitle'], 'lookupTitle');
            if (!id && !lookupTitle) {
              results.push({
                index,
                ok: false,
                error: 'Either id or lookupTitle must be provided',
              });
              continue;
            }
            let itemId: string | undefined;
            if (id) {
              const item = await listsStore.getItem(id);
              if (!item || item.listId !== listId) {
                results.push({ index, ok: false, error: `Item not found in list: ${id}` });
                continue;
              }
              itemId = item.id;
            } else {
              const item = await listsStore.findItemByTitle(listId, lookupTitle ?? '');
              if (!item) {
                results.push({
                  index,
                  ok: false,
                  error: `Item with title "${lookupTitle}" not found in list`,
                });
                continue;
              }
              itemId = item.id;
            }
            if (!itemId) {
              results.push({ index, ok: false, error: 'Item not found' });
              continue;
            }
            const existing = await listsStore.getItem(itemId);
            if (!existing || existing.listId !== listId) {
              results.push({ index, ok: false, error: `Item not found in list: ${itemId}` });
              continue;
            }
            let nextTags = normalizeTags(existing.tags);
            const setTags = op['setTags'];
            if (Array.isArray(setTags)) {
              nextTags = normalizeTags(setTags as string[]);
            }
            const addTags = op['addTags'];
            if (Array.isArray(addTags)) {
              nextTags = normalizeTags([...nextTags, ...(addTags as string[])]);
            }
            const removeTags = op['removeTags'];
            if (Array.isArray(removeTags)) {
              const removeNormalized = normalizeTags(removeTags as string[]);
              nextTags = nextTags.filter((tag) => !removeNormalized.includes(tag));
            }
            const updated = await listsStore.updateItem({ id: itemId, tags: nextTags });
            results.push({ index, itemId, ok: true });
            broadcastListsUpdate(ctx, {
              instance_id: instanceId,
              listId,
              action: 'item_updated',
              item: updated,
              itemId: updated.id,
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            results.push({ index, ok: false, error: message });
          }
        }
        broadcastFocusUpdate(ctx, instanceId);
        return { results };
      },
      'items-bulk-move': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const rawOps = Array.isArray(parsed['operations'])
          ? (parsed['operations'] as unknown[])
          : [];
        const results: Array<{
          index: number;
          itemId?: string;
          sourceListId?: string;
          targetListId?: string;
          ok: boolean;
          error?: string;
        }> = [];
        for (let index = 0; index < rawOps.length; index += 1) {
          const op = rawOps[index] as Record<string, unknown>;
          try {
            const id = requireNonEmptyString(op['id'], 'id');
            const targetListId = requireNonEmptyString(op['targetListId'], 'targetListId');
            const position = op['position'];
            if (position !== undefined && typeof position !== 'number') {
              throw new ToolError('invalid_arguments', 'position must be a number');
            }
            const existing = await listsStore.getItem(id);
            if (!existing) {
              results.push({ index, ok: false, error: `Item not found: ${id}` });
              continue;
            }
            const sourceListId = existing.listId;
            const moved = await listsStore.moveItem(
              id,
              targetListId,
              position as number | undefined,
            );
            results.push({
              index,
              itemId: moved.id,
              sourceListId,
              targetListId,
              ok: true,
            });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            results.push({ index, ok: false, error: message });
          }
        }
        const affected = results.flatMap((r) => [r.sourceListId, r.targetListId]);
        broadcastListsUpdateForAll(ctx, affected, {
          instance_id: instanceId,
          action: 'item_updated',
          refresh: true,
        });
        broadcastFocusUpdate(ctx, instanceId);
        return { results };
      },
      'items-bulk-copy': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const sourceListId = requireNonEmptyString(parsed['sourceListId'], 'sourceListId');
        const targetListId = requireNonEmptyString(parsed['targetListId'], 'targetListId');
        const rawItems = Array.isArray(parsed['items']) ? (parsed['items'] as unknown[]) : [];
        const results: Array<{
          index: number;
          itemId?: string;
          copiedItemId?: string;
          ok: boolean;
          error?: string;
        }> = [];
        for (let index = 0; index < rawItems.length; index += 1) {
          const entry = rawItems[index] as Record<string, unknown>;
          try {
            const id = requireNonEmptyString(entry['id'], 'id');
            const existing = await listsStore.getItem(id);
            if (!existing || existing.listId !== sourceListId) {
              results.push({ index, ok: false, error: `Item not found in list: ${id}` });
              continue;
            }
            const copied = await listsStore.copyItem({ id, sourceListId, targetListId });
            results.push({ index, itemId: id, copiedItemId: copied.id, ok: true });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            results.push({ index, ok: false, error: message });
          }
        }
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId: targetListId,
          action: 'item_added',
          refresh: true,
        });
        return { results };
      },
      'items-bulk-update-fields': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        const rawUpdates = Array.isArray(parsed['updates']) ? (parsed['updates'] as unknown[]) : [];
        const results: Array<{ index: number; itemId?: string; ok: boolean; error?: string }> = [];
        for (let index = 0; index < rawUpdates.length; index += 1) {
          const update = rawUpdates[index] as Record<string, unknown>;
          try {
            const id = parseOptionalString(update['id'], 'id');
            const lookupTitle = parseOptionalString(update['lookupTitle'], 'lookupTitle');
            if (!id && !lookupTitle) {
              results.push({
                index,
                ok: false,
                error: 'Either id or lookupTitle must be provided',
              });
              continue;
            }
            let itemId: string | undefined;
            if (id) {
              const item = await listsStore.getItem(id);
              if (!item || item.listId !== listId) {
                results.push({ index, ok: false, error: `Item not found in list: ${id}` });
                continue;
              }
              itemId = item.id;
            } else {
              const item = await listsStore.findItemByTitle(listId, lookupTitle ?? '');
              if (!item) {
                results.push({
                  index,
                  ok: false,
                  error: `Item with title "${lookupTitle}" not found in list`,
                });
                continue;
              }
              itemId = item.id;
            }
            const rawCustomFields = update['customFields'];
            const rawTouchedAt = update['touchedAt'];
            if (rawCustomFields === undefined && rawTouchedAt === undefined) {
              results.push({ index, ok: false, error: 'customFields or touchedAt is required' });
              continue;
            }
            const updateParams: {
              id: string;
              customFields?: Record<string, unknown> | null;
              touchedAt?: string | null;
            } = { id: itemId ?? '' };
            if (rawCustomFields !== undefined) {
              if (rawCustomFields === null) {
                updateParams.customFields = null;
              } else if (typeof rawCustomFields !== 'object' || Array.isArray(rawCustomFields)) {
                results.push({ index, ok: false, error: 'customFields must be an object or null' });
                continue;
              } else {
                updateParams.customFields = rawCustomFields as Record<string, unknown>;
              }
            }
            if (rawTouchedAt !== undefined) {
              if (rawTouchedAt === null) {
                updateParams.touchedAt = null;
              } else if (typeof rawTouchedAt === 'string') {
                updateParams.touchedAt = rawTouchedAt;
              } else {
                results.push({ index, ok: false, error: 'touchedAt must be a string or null' });
                continue;
              }
            }
            await listsStore.updateItem(updateParams);
            results.push({ index, itemId, ok: true });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            results.push({ index, ok: false, error: message });
          }
        }
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId,
          action: 'item_updated',
          refresh: true,
        });
        broadcastFocusUpdate(ctx, instanceId);
        return { results };
      },
      'items-bulk-update-completed': async (args, ctx): Promise<unknown> => {
        const parsed = asObject(args);
        const { instanceId, store: listsStore } = await resolveStore(parsed);
        const listId = requireNonEmptyString(parsed['listId'], 'listId');
        const itemIds = Array.isArray(parsed['itemIds']) ? (parsed['itemIds'] as unknown[]) : [];
        const completed = parsed['completed'];
        if (typeof completed !== 'boolean') {
          throw new ToolError('invalid_arguments', 'completed must be a boolean');
        }
        const results: Array<{ index: number; itemId?: string; ok: boolean; error?: string }> = [];
        for (let index = 0; index < itemIds.length; index += 1) {
          const rawId = itemIds[index];
          try {
            if (typeof rawId !== 'string' || rawId.trim().length === 0) {
              results.push({ index, ok: false, error: 'Item id is required' });
              continue;
            }
            const item = await listsStore.getItem(rawId);
            if (!item || item.listId !== listId) {
              results.push({ index, ok: false, error: `Item not found in list: ${rawId}` });
              continue;
            }
            const updated = await listsStore.updateItem({ id: item.id, completed });
            results.push({ index, itemId: updated.id, ok: true });
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            results.push({ index, ok: false, error: message });
          }
        }
        broadcastListsUpdate(ctx, {
          instance_id: instanceId,
          listId,
          action: 'item_updated',
          refresh: true,
        });
        broadcastFocusUpdate(ctx, instanceId);
        return { results };
      },
    }),
    async initialize(dataDir, pluginConfig): Promise<void> {
      baseDataDir = dataDir;
      instances = resolvePluginInstances('lists', pluginConfig);
      instanceById = new Map(instances.map((instance) => [instance.id, instance]));
    },
    shutdown: () =>
      withListsState(async () => {
        reminderListeners.clear();
        unreadableReminderInstances.clear();
        stores.clear();
        instances = [];
        instanceById.clear();
        baseDataDir = '';
      }),
  };
}
