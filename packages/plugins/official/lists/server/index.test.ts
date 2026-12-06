import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { CombinedPluginManifest, NotificationTarget } from '@assistant/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionHub } from '../../../../agent-server/src/sessionHub';
import type { ToolContext } from '../../../../agent-server/src/tools';
import {
  initializeNotificationsService,
  shutdownNotificationsService,
} from '../../../core/notifications/server/service';
import manifestJson from '../manifest.json';
import { createPlugin } from './index';
import type { FocusListItem, ListDefinition, ListItem, PinnedListItem } from './types';

function createTempDataDir(): string {
  return path.join(os.tmpdir(), `lists-plugin-test-${Date.now()}-${Math.random().toString(16)}`);
}

function createTestContext(): ToolContext {
  return {
    sessionId: 'session-1',
    signal: new AbortController().signal,
  };
}

function createTestPlugin() {
  return createPlugin({ manifest: manifestJson as CombinedPluginManifest });
}

describe('list reminders', () => {
  let dataDir: string;
  const initialTime = '2030-05-01T10:00:00.000Z';
  const reminderTime = '2030-05-02T10:00:00.000Z';
  const laterTime = '2030-05-03T10:00:00.000Z';
  const config = { instances: ['work', 'personal'] };

  beforeEach(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'list-reminders-test-'));
    initializeNotificationsService(path.join(dataDir, 'notifications'));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(initialTime));
  });

  afterEach(async () => {
    shutdownNotificationsService();
    vi.restoreAllMocks();
    vi.useRealTimers();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  async function initialize() {
    const plugin = createTestPlugin();
    await plugin.initialize?.(dataDir, config);
    const { operations, listReminders } = plugin;
    if (!operations || !listReminders) {
      throw new Error('Expected list operations and reminder delivery');
    }
    return { operations, listReminders };
  }

  function createDelivery(isFocusPromotionEnabled = async () => true) {
    const broadcastToAll = vi.fn();
    const sessionHub = { broadcastToAll } as unknown as SessionHub;
    const publish = vi.fn(async ({ target }: { target: NotificationTarget }) => target);
    return { broadcastToAll, publish, options: { sessionHub, publish, isFocusPromotionEnabled } };
  }

  it('sets, reschedules and clears an optional list reminder through list operations', async () => {
    const { operations, listReminders } = await initialize();
    const ctx = createTestContext();
    const listener = vi.fn();
    const unsubscribe = listReminders.subscribe(listener);
    const list = (await operations.create(
      { name: 'Weekly review', reminder_at: '2030-05-02T12:00:00+02:00' },
      ctx,
    )) as ListDefinition;
    const first = { id: expect.any(String), runAt: reminderTime };
    expect(list.reminder).toEqual(first);
    const originalId = list.reminder?.id;

    await operations.update({ id: list.id, name: 'Review' }, ctx);
    await operations.update({ id: list.id, reminder_at: reminderTime }, ctx);
    expect(await listReminders.list()).toEqual({
      reminders: [{ ...first, id: originalId }],
      retryNeeded: false,
    });
    expect(listener).toHaveBeenCalledTimes(3);

    for (const reminder_at of [
      '2030-05-03T10:00:00',
      '2030-04-30T10:00:00Z',
      '2030-05-03T10:00:00+99:99',
      '9999-12-31T23:59:59-01:00',
    ]) {
      await expect(
        operations.update({ id: list.id, name: 'Invalid update', reminder_at }, ctx),
      ).rejects.toMatchObject({ code: 'invalid_arguments' });
    }
    expect(listener).toHaveBeenCalledTimes(3);
    await expect(operations.get({ id: list.id }, ctx)).resolves.toMatchObject({ name: 'Review' });

    const updated = (await operations.update(
      { id: list.id, reminder_at: laterTime },
      ctx,
    )) as ListDefinition;
    expect(updated.reminder).toEqual({ id: expect.any(String), runAt: laterTime });
    expect(updated.reminder?.id).not.toBe(originalId);

    unsubscribe();
    await operations.update({ id: list.id, reminder_at: null }, ctx);
    expect((await listReminders.list()).reminders).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it('preserves reminders across moves and clears them on task completion or removal', async () => {
    const { operations, listReminders } = await initialize();
    const ctx = createTestContext();
    await operations.create({ id: 'inbox', name: 'Inbox' }, ctx);
    await operations.create({ id: 'review', name: 'Review' }, ctx);
    const task = (await operations['item-add'](
      { listId: 'inbox', title: 'Apply changes', reminder_at: reminderTime },
      ctx,
    )) as ListItem;
    const reminder = task.reminder;

    const copy = (await operations['item-copy'](
      { sourceListId: 'inbox', id: task.id, targetListId: 'review' },
      ctx,
    )) as ListItem;
    expect(copy.reminder).toBeUndefined();
    await expect(
      operations['item-move']({ id: task.id, targetListId: 'review' }, ctx),
    ).resolves.toMatchObject({ id: task.id, listId: 'review', reminder });

    await operations['items-bulk-update-completed'](
      { listId: 'review', itemIds: [task.id], completed: true },
      ctx,
    );
    await expect(
      operations['item-update']({ id: task.id, listId: 'review', reminder_at: laterTime }, ctx),
    ).rejects.toMatchObject({ code: 'invalid_arguments' });
    expect((await listReminders.list()).reminders).toEqual([]);

    await operations['item-update'](
      { id: task.id, listId: 'review', completed: false, reminder_at: laterTime },
      ctx,
    );
    expect((await listReminders.list()).reminders).toHaveLength(1);
    await operations['item-remove']({ id: task.id, listId: 'review' }, ctx);
    expect((await listReminders.list()).reminders).toEqual([]);
  });

  it('rechecks due reminders, using current names and destinations after a restart', async () => {
    const { operations } = await initialize();
    const ctx = createTestContext();
    const list = (await operations.create(
      { instance_id: 'work', name: 'Inbox', reminder_at: reminderTime },
      ctx,
    )) as ListDefinition & { reminder: NonNullable<ListDefinition['reminder']> };
    const task = (await operations['item-add'](
      { instance_id: 'work', listId: list.id, title: 'Pay bill', reminder_at: reminderTime },
      ctx,
    )) as ListItem & { reminder: NonNullable<ListItem['reminder']> };
    await operations.update({ instance_id: 'work', id: list.id, name: 'Bills' }, ctx);
    await operations['item-update'](
      { instance_id: 'work', listId: list.id, id: task.id, title: 'Pay rent' },
      ctx,
    );
    await operations.move(
      { instance_id: 'work', target_instance_id: 'personal', id: list.id },
      ctx,
    );

    vi.setSystemTime(new Date(laterTime));
    const restarted = await initialize();
    expect((await restarted.listReminders.list()).reminders).toEqual([
      list.reminder,
      task.reminder,
    ]);
    const { broadcastToAll, publish, options } = createDelivery();
    publish.mockRejectedValueOnce(new Error('Could not publish'));
    const deliver = (id: string) => restarted.listReminders.deliver({ id, ...options });
    await expect(deliver(task.reminder.id)).rejects.toThrow('Could not publish');
    expect((await restarted.listReminders.list()).reminders).toEqual([
      list.reminder,
      task.reminder,
    ]);
    expect(broadcastToAll).not.toHaveBeenCalled();
    await expect(
      restarted.operations['focus-items']({ instance_id: 'personal' }, ctx),
    ).resolves.toEqual([]);

    await deliver(task.reminder.id);
    expect(publish).toHaveBeenLastCalledWith({
      title: 'Pay rent',
      target: { type: 'list_item', instanceId: 'personal', listId: list.id, itemId: task.id },
    });
    expect(broadcastToAll).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          instance_id: 'personal',
          action: 'item_updated',
          item: expect.objectContaining({ id: task.id }),
          refresh: true,
        }),
      }),
    );
    expect(broadcastToAll).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ instance_id: 'personal', action: 'focus_updated' }),
      }),
    );
    await expect(
      restarted.operations['item-get'](
        { instance_id: 'personal', listId: list.id, id: task.id },
        ctx,
      ),
    ).resolves.not.toHaveProperty('reminder');
    await deliver(list.reminder.id);
    expect(publish).toHaveBeenLastCalledWith({
      title: 'Bills',
      target: { type: 'list', instanceId: 'personal', listId: list.id },
    });
    await deliver(list.reminder.id);
    expect(publish).toHaveBeenCalledTimes(3);
    const reloaded = await initialize();
    expect(await reloaded.listReminders.list()).toEqual({
      reminders: [],
      retryNeeded: false,
    });
    await expect(reloaded.operations['focus-items']({ instance_id: 'work' }, ctx)).resolves.toEqual(
      [],
    );
    await expect(
      reloaded.operations['focus-items']({ instance_id: 'personal' }, ctx),
    ).resolves.toMatchObject([{ id: task.id, position: 0, sourceListId: list.id }]);
  });

  it.each([
    { name: 'adds a reminded item to the top', enabled: true, alreadyFocused: false },
    { name: 'moves a focused item to the top', enabled: true, alreadyFocused: true },
    { name: 'keeps Focus membership when promotion is off', enabled: false, alreadyFocused: false },
    { name: 'keeps Focus order when promotion is off', enabled: false, alreadyFocused: true },
  ])('$name', async ({ enabled, alreadyFocused }) => {
    const { operations, listReminders } = await initialize();
    const ctx = createTestContext();
    const list = (await operations.create({ name: 'Inbox' }, ctx)) as ListDefinition;
    const first = (await operations['item-add'](
      { listId: list.id, title: 'First task' },
      ctx,
    )) as ListItem;
    const due = (await operations['item-add'](
      { listId: list.id, title: 'Due task', reminder_at: reminderTime },
      ctx,
    )) as ListItem & { reminder: NonNullable<ListItem['reminder']> };
    await operations['focus-add']({ itemId: first.id }, ctx);
    if (alreadyFocused) {
      await operations['focus-add']({ itemId: due.id }, ctx);
    }

    vi.setSystemTime(new Date(reminderTime));
    const { publish, options } = createDelivery(async () => enabled);
    await listReminders.deliver({ id: due.reminder.id, ...options });

    const previousOrder = alreadyFocused ? [first.id, due.id] : [first.id];
    const expectedOrder = enabled ? [due.id, first.id] : previousOrder;
    await expect(operations['focus-items']({}, ctx)).resolves.toMatchObject(
      expectedOrder.map((id, position) => ({ id, position })),
    );
    expect(publish).toHaveBeenCalledOnce();
    expect((await listReminders.list()).reminders).toEqual([]);
  });

  it('retries Focus promotion after a settings read fails', async () => {
    const { operations, listReminders } = await initialize();
    const ctx = createTestContext();
    const list = (await operations.create({ name: 'Inbox' }, ctx)) as ListDefinition;
    const task = (await operations['item-add'](
      { listId: list.id, title: 'Pay rent', reminder_at: reminderTime },
      ctx,
    )) as ListItem & { reminder: NonNullable<ListItem['reminder']> };

    vi.setSystemTime(new Date(reminderTime));
    const readSetting = vi
      .fn(async () => true)
      .mockRejectedValueOnce(new Error('Unreadable settings'));
    const { options } = createDelivery(readSetting);
    const deliver = () => listReminders.deliver({ id: task.reminder.id, ...options });
    await expect(deliver()).rejects.toThrow('Unreadable settings');
    expect((await listReminders.list()).reminders).toEqual([task.reminder]);
    await expect(operations['focus-items']({}, ctx)).resolves.toEqual([]);

    await deliver();
    expect((await listReminders.list()).reminders).toEqual([]);
    await expect(operations['focus-items']({}, ctx)).resolves.toMatchObject([
      { id: task.id, position: 0 },
    ]);
  });

  it('does not deliver an occurrence after a queued reschedule', async () => {
    const { operations, listReminders } = await initialize();
    const ctx = createTestContext();
    const list = (await operations.create(
      { name: 'Inbox', reminder_at: reminderTime },
      ctx,
    )) as ListDefinition & { reminder: NonNullable<ListDefinition['reminder']> };
    vi.setSystemTime(new Date(reminderTime));
    const reschedule = operations.update({ id: list.id, reminder_at: laterTime }, ctx);
    const { publish, options } = createDelivery();
    const deliver = listReminders.deliver({ id: list.reminder.id, ...options });
    await Promise.all([reschedule, deliver]);
    expect(publish).not.toHaveBeenCalled();
    expect((await listReminders.list()).reminders).toEqual([
      { id: expect.any(String), runAt: laterTime },
    ]);
  });

  it('consumes duplicate occurrences after an interrupted list move', async () => {
    const { operations } = await initialize();
    const ctx = createTestContext();
    const list = (await operations.create(
      { instance_id: 'work', name: 'Inbox', reminder_at: reminderTime },
      ctx,
    )) as ListDefinition & { reminder: NonNullable<ListDefinition['reminder']> };
    await fs.mkdir(path.join(dataDir, 'personal'), { recursive: true });
    await fs.copyFile(
      path.join(dataDir, 'work', 'lists.json'),
      path.join(dataDir, 'personal', 'lists.json'),
    );

    vi.setSystemTime(new Date(reminderTime));
    const restarted = await initialize();
    expect(await restarted.listReminders.list()).toEqual({
      reminders: [list.reminder],
      retryNeeded: false,
    });
    const { publish, options } = createDelivery();
    await restarted.listReminders.deliver({ id: list.reminder.id, ...options });
    expect(publish).toHaveBeenCalledTimes(1);
    expect((await (await initialize()).listReminders.list()).reminders).toEqual([]);
  });

  it.each(['{broken', '{}'])('delivers healthy reminders while a profile contains %s', async (invalid) => {
    const { operations } = await initialize();
    const ctx = createTestContext();
    const list = (await operations.create(
      { instance_id: 'work', name: 'Inbox', reminder_at: reminderTime },
      ctx,
    )) as ListDefinition & { reminder: NonNullable<ListDefinition['reminder']> };
    const personalDir = path.join(dataDir, 'personal');
    const personalFile = path.join(personalDir, 'lists.json');
    const movedSnapshot = await fs.readFile(path.join(dataDir, 'work', 'lists.json'), 'utf-8');
    await fs.mkdir(personalDir, { recursive: true });
    await fs.writeFile(personalFile, invalid, 'utf-8');

    vi.setSystemTime(new Date(reminderTime));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { listReminders } = await initialize();
    expect(await listReminders.list()).toEqual({
      reminders: [list.reminder],
      retryNeeded: true,
    });

    const { publish, options } = createDelivery();
    const deliver = () => listReminders.deliver({ id: list.reminder.id, ...options });
    await deliver();
    expect(publish).toHaveBeenLastCalledWith({
      title: 'Inbox',
      target: { type: 'list', instanceId: 'work', listId: list.id },
    });
    expect(await listReminders.list()).toEqual({ reminders: [], retryNeeded: true });
    expect(warn).toHaveBeenCalledTimes(1);

    await fs.writeFile(personalFile, movedSnapshot, 'utf-8');
    expect(await listReminders.list()).toEqual({
      reminders: [list.reminder],
      retryNeeded: false,
    });
    await deliver();
    expect(publish).toHaveBeenLastCalledWith({
      title: 'Inbox',
      target: { type: 'list', instanceId: 'personal', listId: list.id },
    });
    expect(info).toHaveBeenCalledTimes(1);
    expect(await (await initialize()).listReminders.list()).toEqual({
      reminders: [],
      retryNeeded: false,
    });
  });

  it('promotes a healthy item once when an unreadable profile contains a duplicate', async () => {
    const { operations } = await initialize();
    const ctx = createTestContext();
    const list = (await operations.create(
      { instance_id: 'personal', name: 'Inbox' },
      ctx,
    )) as ListDefinition;
    const task = (await operations['item-add'](
      { instance_id: 'personal', listId: list.id, title: 'Pay rent', reminder_at: reminderTime },
      ctx,
    )) as ListItem & { reminder: NonNullable<ListItem['reminder']> };
    const workDir = path.join(dataDir, 'work');
    const workFile = path.join(workDir, 'lists.json');
    const movedSnapshot = await fs.readFile(path.join(dataDir, 'personal', 'lists.json'), 'utf-8');
    await fs.mkdir(workDir, { recursive: true });
    await fs.writeFile(workFile, '{broken', 'utf-8');

    vi.setSystemTime(new Date(reminderTime));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const restarted = await initialize();
    const { publish, options } = createDelivery();
    const deliver = () => restarted.listReminders.deliver({ id: task.reminder.id, ...options });
    const originalTarget: NotificationTarget = {
      type: 'list_item',
      instanceId: 'personal',
      listId: list.id,
      itemId: task.id,
    };
    await deliver();
    expect(publish).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledWith({ title: task.title, target: originalTarget });
    expect(await restarted.listReminders.list()).toEqual({ reminders: [], retryNeeded: true });
    await expect(
      restarted.operations['focus-items']({ instance_id: 'personal' }, ctx),
    ).resolves.toMatchObject([{ id: task.id, position: 0 }]);

    const first = (await restarted.operations['item-add'](
      { instance_id: 'personal', listId: list.id, title: 'First task' },
      ctx,
    )) as ListItem;
    await restarted.operations['focus-add'](
      { instance_id: 'personal', itemId: first.id, position: 0 },
      ctx,
    );

    await fs.writeFile(workFile, movedSnapshot, 'utf-8');
    publish.mockResolvedValueOnce(originalTarget);
    await deliver();
    expect(publish).toHaveBeenLastCalledWith({
      title: task.title,
      target: { ...originalTarget, instanceId: 'work' },
    });
    expect((await restarted.listReminders.list()).reminders).toEqual([]);
    await expect(
      restarted.operations['focus-items']({ instance_id: 'work' }, ctx),
    ).resolves.toEqual([]);
    await expect(
      restarted.operations['focus-items']({ instance_id: 'personal' }, ctx),
    ).resolves.toMatchObject([
      { id: first.id, position: 0 },
      { id: task.id, position: 1 },
    ]);
  });

  it('allows clearing but blocks setting reminders while notifications are disabled', async () => {
    const { operations, listReminders } = await initialize();
    const ctx = createTestContext();
    const list = (await operations.create(
      { name: 'Inbox', reminder_at: reminderTime },
      ctx,
    )) as ListDefinition;
    const task = (await operations['item-add'](
      { listId: list.id, title: 'Check inbox', reminder_at: reminderTime },
      ctx,
    )) as ListItem;
    shutdownNotificationsService();

    const reminder_at = laterTime;
    const setReminders = [
      () => operations.create({ name: 'Another list', reminder_at }, ctx),
      () => operations.update({ id: list.id, reminder_at }, ctx),
      () => operations['item-add']({ listId: list.id, title: 'New task', reminder_at }, ctx),
      () => operations['item-update']({ id: task.id, listId: list.id, reminder_at }, ctx),
    ];
    for (const setReminder of setReminders) {
      await expect(setReminder()).rejects.toMatchObject({
        code: 'invalid_arguments',
        message: expect.stringContaining('notifications plugin must be enabled'),
      });
    }
    expect((await listReminders.list()).reminders).toHaveLength(2);

    await operations.update({ id: list.id, reminder_at: null }, ctx);
    await operations['item-update']({ id: task.id, listId: list.id, reminder_at: null }, ctx);
    expect((await listReminders.list()).reminders).toEqual([]);
  });
});

describe('lists plugin operations', () => {
  it('manages lists and items', async () => {
    const dataDir = createTempDataDir();
    const plugin = createTestPlugin();

    await plugin.initialize(dataDir);

    const ctx = createTestContext();
    const ops = plugin.operations;
    if (!ops) {
      throw new Error('Expected operations to be defined');
    }

    // Lists: create, list, update, get, delete
    const created = (await ops.create(
      {
        id: 'reading',
        name: 'Reading List',
        tags: ['personal'],
      },
      ctx,
    )) as ListDefinition;
    expect(created.id).toBe('reading');
    expect(created.name).toBe('Reading List');
    expect(created.tags).toEqual(['personal']);

    const allLists = (await ops.list({}, ctx)) as ListDefinition[];
    expect(allLists.map((list) => list.id)).toContain('reading');

    const filteredLists = (await ops.list(
      {
        tags: ['PERSONAL'],
        tagMatch: 'all',
      },
      ctx,
    )) as ListDefinition[];
    expect(filteredLists.map((list) => list.id)).toEqual(['reading']);

    const updatedList = (await ops.update(
      {
        id: 'reading',
        name: 'Updated Reading',
        description: 'Updated description',
        tags: ['updated'],
      },
      ctx,
    )) as ListDefinition;
    expect(updatedList.name).toBe('Updated Reading');
    expect(updatedList.description).toBe('Updated description');
    expect(updatedList.tags).toEqual(['updated']);

    const fetchedList = (await ops.get({ id: 'reading' }, ctx)) as ListDefinition;
    expect(fetchedList.id).toBe('reading');

    // Items: add, list, search, get, update, move, remove
    await ops.create({ id: 'shopping', name: 'Shopping' }, ctx);

    const firstItem = (await ops['item-add'](
      {
        listId: 'reading',
        title: 'First Item',
        notes: 'Buy milk',
        tags: ['shopping', 'DAIRY'],
      },
      ctx,
    )) as ListItem;
    expect(firstItem.id).toBeDefined();
    expect(firstItem.tags).toEqual(['shopping', 'dairy']);

    const secondItem = (await ops['item-add'](
      {
        listId: 'reading',
        title: 'Second Item',
        url: 'https://example.com',
        tags: ['other'],
        customFields: { priority: 'High' },
      },
      ctx,
    )) as ListItem;
    expect(secondItem.id).toBeDefined();

    await ops['item-update'](
      {
        id: secondItem.id,
        listId: 'reading',
        completed: true,
      },
      ctx,
    );

    const listedItems = (await ops['items-list'](
      {
        listId: 'reading',
        limit: 1,
        sort: 'position',
      },
      ctx,
    )) as ListItem[];
    expect(listedItems).toHaveLength(1);

    const listByTag = (await ops['items-list'](
      {
        listId: 'reading',
        tags: ['shopping'],
        tagMatch: 'all',
      },
      ctx,
    )) as ListItem[];
    expect(listByTag.map((item) => item.title)).toEqual(['First Item']);

    const searchItems = (await ops['items-search']({ query: 'milk' }, ctx)) as ListItem[];
    expect(searchItems.length).toBe(1);
    expect(searchItems[0]?.title).toBe('First Item');

    const searchWithTags = (await ops['items-search'](
      {
        query: 'milk',
        tags: ['DAIRY'],
        tagMatch: 'all',
      },
      ctx,
    )) as ListItem[];
    expect(searchWithTags.length).toBe(1);
    expect(searchWithTags[0]?.title).toBe('First Item');

    const searchByTagsOnly = (await ops['items-search'](
      {
        tags: ['shopping'],
        tagMatch: 'all',
      },
      ctx,
    )) as ListItem[];
    expect(searchByTagsOnly.length).toBe(1);
    expect(searchByTagsOnly[0]?.title).toBe('First Item');

    const searchByBlankQueryAndTags = (await ops['items-search'](
      {
        query: '   ',
        tags: ['shopping'],
      },
      ctx,
    )) as ListItem[];
    expect(searchByBlankQueryAndTags.length).toBe(1);
    expect(searchByBlankQueryAndTags[0]?.title).toBe('First Item');

    const searchByListOnly = (await ops['items-search'](
      {
        listId: 'reading',
      },
      ctx,
    )) as ListItem[];
    expect(searchByListOnly.map((item) => item.title).sort()).toEqual(['First Item', 'Second Item']);

    await expect(ops['items-search']({}, ctx)).rejects.toThrowError(
      /items-search requires query text, listId, or at least one tag/,
    );
    await expect(ops['items-search']({ query: '   ' }, ctx)).rejects.toThrowError(
      /items-search requires query text, listId, or at least one tag/,
    );

    const fetchedItem = (await ops['item-get'](
      {
        id: firstItem.id,
        listId: 'reading',
      },
      ctx,
    )) as ListItem;
    expect(fetchedItem.id).toBe(firstItem.id);

    const updatedItem = (await ops['item-update'](
      {
        id: firstItem.id,
        listId: 'reading',
        url: '',
        notes: 'Updated notes',
        tags: ['updated'],
      },
      ctx,
    )) as ListItem;
    expect(updatedItem.id).toBe(firstItem.id);
    expect(updatedItem.url).toBeUndefined();
    expect(updatedItem.notes).toBe('Updated notes');
    expect(updatedItem.tags).toEqual(['updated']);

    const touchedItem = (await ops['item-touch'](
      {
        id: firstItem.id,
        listId: 'reading',
      },
      ctx,
    )) as ListItem;
    expect(typeof touchedItem.touchedAt).toBe('string');

    const clearedTouch = (await ops['item-update'](
      {
        id: firstItem.id,
        listId: 'reading',
        touchedAt: null,
      },
      ctx,
    )) as ListItem;
    expect(clearedTouch.touchedAt).toBeUndefined();

    const nullClearItem = (await ops['item-add'](
      {
        listId: 'reading',
        title: 'Null Clear Item',
        url: 'https://example.com',
        notes: 'Some notes',
        tags: ['one', 'two'],
        customFields: { time: '10m', duration: '30m' },
      },
      ctx,
    )) as ListItem;
    await ops['item-update'](
      {
        id: nullClearItem.id,
        listId: 'reading',
        completed: true,
      },
      ctx,
    );
    const nullCleared = (await ops['item-update'](
      {
        id: nullClearItem.id,
        listId: 'reading',
        url: null,
        notes: null,
        tags: null,
        completed: null,
        customFields: { time: null },
      },
      ctx,
    )) as ListItem;
    expect(nullCleared.url).toBeUndefined();
    expect(nullCleared.notes).toBeUndefined();
    expect(nullCleared.tags).toEqual([]);
    expect(nullCleared.completed).toBeUndefined();
    expect(nullCleared.customFields).toEqual({ duration: '30m' });

    const bulkFieldItem = (await ops['item-add'](
      {
        listId: 'reading',
        title: 'Bulk Field Item',
        customFields: { time: '5m', duration: '15m' },
      },
      ctx,
    )) as ListItem;
    await ops['items-bulk-update-fields'](
      {
        listId: 'reading',
        updates: [{ id: bulkFieldItem.id, customFields: { time: null } }],
      },
      ctx,
    );
    const bulkUpdated = (await ops['item-get'](
      {
        id: bulkFieldItem.id,
        listId: 'reading',
      },
      ctx,
    )) as ListItem;
    expect(bulkUpdated.customFields).toEqual({ duration: '15m' });

    await ops['items-bulk-update-fields'](
      {
        listId: 'reading',
        updates: [{ id: bulkFieldItem.id, customFields: null }],
      },
      ctx,
    );
    const bulkCleared = (await ops['item-get'](
      {
        id: bulkFieldItem.id,
        listId: 'reading',
      },
      ctx,
    )) as ListItem;
    expect(bulkCleared.customFields).toBeUndefined();

    const tagsAdded = (await ops['item-tags-add'](
      {
        id: firstItem.id,
        listId: 'reading',
        tags: ['Extra', 'extra'],
      },
      ctx,
    )) as ListItem;
    expect(tagsAdded.tags).toEqual(['updated', 'extra']);

    const tagsRemoved = (await ops['item-tags-remove'](
      {
        id: firstItem.id,
        listId: 'reading',
        tags: ['UPDATED'],
      },
      ctx,
    )) as ListItem;
    expect(tagsRemoved.tags).toEqual(['extra']);

    const thirdItem = (await ops['item-add'](
      {
        listId: 'reading',
        title: 'Third Item',
      },
      ctx,
    )) as ListItem;
    expect(thirdItem.id).toBeDefined();

    const bulkCopyResult = (await ops['items-bulk-copy'](
      {
        sourceListId: 'reading',
        targetListId: 'shopping',
        items: [{ id: firstItem.id }, { id: thirdItem.id }],
      },
      ctx,
    )) as {
      results: Array<{ index: number; itemId?: string; copiedItemId?: string; ok: boolean }>;
    };
    expect(bulkCopyResult.results).toHaveLength(2);
    expect(bulkCopyResult.results.filter((entry) => entry.ok)).toHaveLength(2);

    const copiedItem = (await ops['item-copy'](
      {
        id: secondItem.id,
        sourceListId: 'reading',
        targetListId: 'shopping',
      },
      ctx,
    )) as ListItem;
    expect(copiedItem.id).not.toBe(secondItem.id);
    expect(copiedItem.listId).toBe('shopping');
    expect(copiedItem.title).toBe(secondItem.title);
    expect(copiedItem.url).toBe(secondItem.url);
    expect(copiedItem.tags).toEqual(secondItem.tags);
    expect(copiedItem.customFields).toEqual(secondItem.customFields);
    expect(copiedItem.completed).toBe(true);

    const movedItem = (await ops['item-move'](
      {
        id: firstItem.id,
        targetListId: 'shopping',
      },
      ctx,
    )) as ListItem;
    expect(movedItem.id).toBe(firstItem.id);
    expect(movedItem.listId).toBe('shopping');

    const removeResult = (await ops['item-remove'](
      { id: firstItem.id, listId: 'shopping' },
      ctx,
    )) as { ok: boolean };
    expect(removeResult.ok).toBe(true);

    await expect(ops['item-get']({ id: firstItem.id, listId: 'shopping' }, ctx)).rejects.toThrow(
      /Item not found in list/,
    );

    const broadcastToAll = vi.fn();
    const showCtx: ToolContext = {
      ...ctx,
      sessionHub: { broadcastToAll } as ToolContext['sessionHub'],
    };
    const showResult = (await ops.show({ id: 'reading', panelId: 'lists-1' }, showCtx)) as {
      ok: true;
      panelId: string;
    };
    expect(showResult).toEqual({ ok: true, panelId: 'lists-1' });
    expect(broadcastToAll).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'panel_event',
        panelId: 'lists-1',
        panelType: 'lists',
        payload: { type: 'lists_show', instance_id: 'default', listId: 'reading' },
      }),
    );

    await expect(ops.show({ id: 'nonexistent', panelId: 'lists-1' }, showCtx)).rejects.toThrow(
      /List not found: nonexistent/,
    );

    if (plugin.shutdown) {
      await plugin.shutdown();
    }
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('search provider returns list and item matches', async () => {
    const dataDir = createTempDataDir();
    const plugin = createTestPlugin();

    await plugin.initialize(dataDir);

    const ctx = createTestContext();
    const ops = plugin.operations;
    if (!ops) {
      throw new Error('Expected operations to be defined');
    }

    await ops.create(
      {
        id: 'reading',
        name: 'Reading List',
        description: 'Books to read soon',
      },
      ctx,
    );

    const item = (await ops['item-add'](
      {
        listId: 'reading',
        title: 'Reading Dune',
      },
      ctx,
    )) as ListItem;

    const searchProvider = plugin.searchProvider;
    if (!searchProvider) {
      throw new Error('Expected searchProvider to be defined');
    }

    const results = await searchProvider.search('reading', { limit: 10 });
    const listResult = results.find((result) => result.id === 'list:reading');
    expect(listResult?.title).toBe('Reading List');
    expect(listResult?.launch.payload).toMatchObject({
      type: 'lists_show',
      listId: 'reading',
    });

    const itemResult = results.find((result) => result.id === item.id);
    expect(itemResult?.subtitle).toBe('Reading List');
    expect(itemResult?.launch.payload).toMatchObject({
      type: 'lists_show',
      listId: 'reading',
      itemId: item.id,
    });
  });

  it('exposes a virtual focus list backed by source list items', async () => {
    const dataDir = createTempDataDir();
    const plugin = createTestPlugin();

    await plugin.initialize(dataDir);

    const broadcastToAll = vi.fn();
    const ctx: ToolContext = {
      ...createTestContext(),
      sessionHub: { broadcastToAll } as ToolContext['sessionHub'],
    };
    const ops = plugin.operations;
    if (!ops) {
      throw new Error('Expected operations to be defined');
    }

    await ops.create({ id: 'work', name: 'Work' }, ctx);
    await ops.create({ id: 'home', name: 'Home' }, ctx);
    const workItem = (await ops['item-add'](
      { listId: 'work', title: 'Ship feature' },
      ctx,
    )) as ListItem;
    const homeItem = (await ops['item-add'](
      { listId: 'home', title: 'Pay bills' },
      ctx,
    )) as ListItem;

    const focusList = (await ops['focus-get']({}, ctx)) as ListDefinition;
    expect(focusList).toMatchObject({
      id: '__focus__',
      name: 'Focus',
    });

    await ops['focus-add']({ itemId: homeItem.id }, ctx);
    await ops['focus-add']({ itemId: workItem.id, position: 0 }, ctx);

    let focusItems = (await ops['focus-items']({}, ctx)) as FocusListItem[];
    expect(focusItems.map((item) => item.id)).toEqual([workItem.id, homeItem.id]);
    expect(focusItems.map((item) => item.sourceListName)).toEqual(['Work', 'Home']);

    await ops['focus-update']({ itemId: homeItem.id, position: 0 }, ctx);

    focusItems = (await ops['focus-items']({}, ctx)) as FocusListItem[];
    expect(focusItems.map((item) => item.id)).toEqual([homeItem.id, workItem.id]);
    expect(focusItems[0]).toMatchObject({
      id: homeItem.id,
      listId: 'home',
      sourceListId: 'home',
      position: 0,
    });

    await ops['focus-remove']({ itemId: homeItem.id }, ctx);
    expect((await ops['focus-items']({}, ctx)) as FocusListItem[]).toHaveLength(1);
    expect(
      (await ops['item-get']({ id: homeItem.id, listId: 'home' }, ctx)) as ListItem,
    ).toMatchObject({
      id: homeItem.id,
      title: 'Pay bills',
    });

    const showResult = (await ops.show({ id: '__focus__', panelId: 'lists-1' }, ctx)) as {
      ok: true;
      panelId: string;
    };
    expect(showResult).toEqual({ ok: true, panelId: 'lists-1' });

    await ops['item-tags-add']({ listId: 'home', id: homeItem.id, tags: ['pinned'] }, ctx);
    const pinnedList = (await ops['pinned-get']({}, ctx)) as ListDefinition;
    expect(pinnedList).toMatchObject({
      id: '__pinned__',
      name: 'Pinned',
    });
    const pinnedItems = (await ops['pinned-items']({}, ctx)) as PinnedListItem[];
    expect(pinnedItems).toHaveLength(1);
    expect(pinnedItems[0]).toMatchObject({
      id: homeItem.id,
      listId: 'home',
      sourceListId: 'home',
      sourceListName: 'Home',
      tags: expect.arrayContaining(['pinned']),
    });

    const pinnedShowResult = (await ops.show({ id: '__pinned__', panelId: 'lists-1' }, ctx)) as {
      ok: true;
      panelId: string;
    };
    expect(pinnedShowResult).toEqual({ ok: true, panelId: 'lists-1' });
    expect(broadcastToAll).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'panel_event',
        panelId: '*',
        panelType: 'lists',
        payload: expect.objectContaining({
          type: 'panel_update',
          listId: '__focus__',
          action: 'focus_updated',
          refresh: true,
        }),
      }),
    );

    if (plugin.shutdown) {
      await plugin.shutdown();
    }
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('defaults items-list to 100 items', async () => {
    const dataDir = createTempDataDir();
    const plugin = createTestPlugin();

    await plugin.initialize(dataDir);

    const ctx = createTestContext();
    const ops = plugin.operations;
    if (!ops) {
      throw new Error('Expected operations to be defined');
    }

    await ops.create({ id: 'reading', name: 'Reading List' }, ctx);
    for (let index = 0; index < 105; index += 1) {
      await ops['item-add'](
        {
          listId: 'reading',
          title: `Item ${index + 1}`,
        },
        ctx,
      );
    }

    const listedItems = (await ops['items-list'](
      {
        listId: 'reading',
      },
      ctx,
    )) as ListItem[];

    expect(listedItems).toHaveLength(100);
    expect(listedItems[0]?.title).toBe('Item 1');
    expect(listedItems[99]?.title).toBe('Item 100');

    if (plugin.shutdown) {
      await plugin.shutdown();
    }
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('search provider returns list titles for empty query', async () => {
    const dataDir = createTempDataDir();
    const plugin = createTestPlugin();

    await plugin.initialize(dataDir);

    const ctx = createTestContext();
    const ops = plugin.operations;
    if (!ops) {
      throw new Error('Expected operations to be defined');
    }

    await ops.create(
      {
        id: 'reading',
        name: 'Reading List',
        description: 'Books to read soon',
      },
      ctx,
    );

    const item = (await ops['item-add'](
      {
        listId: 'reading',
        title: 'Reading Dune',
      },
      ctx,
    )) as ListItem;

    const searchProvider = plugin.searchProvider;
    if (!searchProvider) {
      throw new Error('Expected searchProvider to be defined');
    }

    const results = await searchProvider.search('', { limit: 10 });
    const listResult = results.find((result) => result.id === 'list:reading');
    expect(listResult?.title).toBe('Reading List');

    const itemResult = results.find((result) => result.id === item.id);
    expect(itemResult).toBeUndefined();
  });

  it('manages saved AQL queries', async () => {
    const dataDir = createTempDataDir();
    const plugin = createTestPlugin();

    await plugin.initialize(dataDir);

    const ctx = createTestContext();
    const ops = plugin.operations;
    if (!ops) {
      throw new Error('Expected operations to be defined');
    }

    await ops.create({ id: 'work', name: 'Work' }, ctx);

    const saved = (await ops['aql-query-save'](
      {
        listId: 'work',
        name: 'Ready',
        query: 'status = "Ready"',
        makeDefault: true,
      },
      ctx,
    )) as Array<{ id: string; name: string; isDefault?: boolean }>;
    expect(saved).toHaveLength(1);
    expect(saved[0]?.isDefault).toBe(true);

    const listed = (await ops['aql-query-list']({ listId: 'work' }, ctx)) as Array<{
      id: string;
      name: string;
    }>;
    expect(listed.map((entry) => entry.name)).toEqual(['Ready']);

    const cleared = (await ops['aql-query-default']({ listId: 'work' }, ctx)) as Array<{
      id: string;
      isDefault?: boolean;
    }>;
    expect(cleared.some((entry) => entry.isDefault)).toBe(false);

    const afterDelete = (await ops['aql-query-delete'](
      { listId: 'work', id: saved[0]!.id },
      ctx,
    )) as Array<{ id: string }>;
    expect(afterDelete).toHaveLength(0);
  });

  it('supports multiple instances and isolates data', async () => {
    const dataDir = createTempDataDir();
    const plugin = createTestPlugin();

    await plugin.initialize(dataDir, {
      enabled: true,
      instances: ['work', 'personal'],
    });

    const ctx = createTestContext();
    const ops = plugin.operations;
    if (!ops) {
      throw new Error('Expected operations to be defined');
    }

    const instances = (await ops.instance_list({}, ctx)) as Array<{ id?: string }>;
    const ids = instances.map((instance) => instance.id);
    expect(ids).toContain('default');
    expect(ids).toContain('work');
    expect(ids).toContain('personal');

    await ops.create({ instance_id: 'work', id: 'work-list', name: 'Work' }, ctx);

    const workLists = (await ops.list({ instance_id: 'work' }, ctx)) as ListDefinition[];
    expect(workLists.map((list) => list.id)).toContain('work-list');

    const personalLists = (await ops.list({ instance_id: 'personal' }, ctx)) as ListDefinition[];
    expect(personalLists).toEqual([]);

    if (plugin.shutdown) {
      await plugin.shutdown();
    }
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('runs server-side AQL queries and applies them to panels', async () => {
    const dataDir = createTempDataDir();
    const plugin = createTestPlugin();

    await plugin.initialize(dataDir);

    const ctx = createTestContext();
    const ops = plugin.operations;
    if (!ops) {
      throw new Error('Expected operations to be defined');
    }

    await ops.create(
      {
        id: 'work',
        name: 'Work',
        customFields: [{ key: 'priority', label: 'Priority', type: 'number' }],
      },
      ctx,
    );

    await ops['item-add'](
      {
        listId: 'work',
        title: 'First',
        customFields: { priority: 2 },
      },
      ctx,
    );
    await ops['item-add'](
      {
        listId: 'work',
        title: 'Second',
        customFields: { priority: 1 },
      },
      ctx,
    );
    await ops['item-add'](
      {
        listId: 'work',
        title: 'Third',
        customFields: { priority: 3 },
      },
      ctx,
    );

    const filtered = (await ops['items-aql'](
      {
        listId: 'work',
        query: 'priority >= 2 ORDER BY priority ASC',
      },
      ctx,
    )) as ListItem[];
    expect(filtered.map((item) => item.title)).toEqual(['First', 'Third']);

    await expect(
      ops['items-aql']({ listId: 'work', query: 'unknown_field = 1' }, ctx),
    ).rejects.toThrow(/Unknown field/);

    const broadcastToAll = vi.fn();
    const applyCtx: ToolContext = {
      ...ctx,
      sessionHub: { broadcastToAll } as ToolContext['sessionHub'],
    };
    const applyResult = (await ops['aql-apply'](
      {
        listId: 'work',
        panelId: 'lists-2',
        query: 'priority >= 2',
      },
      applyCtx,
    )) as { ok: true; panelId: string };
    expect(applyResult).toEqual({ ok: true, panelId: 'lists-2' });
    expect(broadcastToAll).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'panel_event',
        panelId: 'lists-2',
        panelType: 'lists',
        payload: {
          type: 'lists_aql_apply',
          instance_id: 'default',
          listId: 'work',
          query: 'priority >= 2',
        },
      }),
    );

    if (plugin.shutdown) {
      await plugin.shutdown();
    }
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('stores data under the default instance directory', async () => {
    const dataDir = createTempDataDir();
    const plugin = createTestPlugin();

    await plugin.initialize(dataDir);

    const ctx = createTestContext();
    const ops = plugin.operations;
    if (!ops) {
      throw new Error('Expected operations to be defined');
    }

    await ops.create({ id: 'daily', name: 'Daily' }, ctx);

    const defaultPath = path.join(dataDir, 'default', 'lists.json');
    await expect(fs.stat(defaultPath)).resolves.toBeDefined();

    const legacyPath = path.join(dataDir, 'lists.json');
    await expect(fs.stat(legacyPath)).rejects.toThrow(/ENOENT/);

    if (plugin.shutdown) {
      await plugin.shutdown();
    }
    await fs.rm(dataDir, { recursive: true, force: true });
  });
});
