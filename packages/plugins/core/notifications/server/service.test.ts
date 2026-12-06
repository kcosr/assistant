import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { NotificationTarget } from '@assistant/shared';

describe('notifications service', () => {
  afterEach(() => {
    vi.resetModules();
  });

  it('shares initialized store across isolated module instances', async () => {
    const tempDir = path.join(
      os.tmpdir(),
      `notifications-service-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    await mkdir(tempDir, { recursive: true });

    try {
      const sourceA = (await import('./service?instance=source-a')) as typeof import('./service');
      const sourceB = (await import('./service?instance=source-b')) as typeof import('./service');

      expect(sourceA.isNotificationsServiceInitialized()).toBe(false);
      sourceA.initializeNotificationsService(tempDir);
      expect(sourceB.isNotificationsServiceInitialized()).toBe(true);
      await sourceB.createNotificationRecord({
        input: {
          kind: 'session_attention',
          title: 'Latest assistant reply',
          body: 'Final answer',
          sessionId: 'sess-1',
          tts: true,
          voiceMode: 'speak_then_listen',
          ttsText: 'Final answer',
          sourceEventId: 'response-1',
          turnOriginId: 'android-process-1',
          turnSource: 'scheduled_wakeup',
        },
        source: 'system',
      });

      const { notifications, total } = await sourceA.getNotificationsStore().list();
      expect(total).toBe(1);
      expect(notifications[0]).toMatchObject({
        kind: 'session_attention',
        sessionId: 'sess-1',
        sourceEventId: 'response-1',
        turnOriginId: 'android-process-1',
        turnSource: 'scheduled_wakeup',
      });

      sourceB.shutdownNotificationsService();
      expect(sourceA.isNotificationsServiceInitialized()).toBe(false);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('publishes a reminder once across concurrent delivery, dismissal, and restart', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'reminder-delivery-test-'));
    const service = await import('./service');
    const broadcastToAll = vi.fn();
    const target = {
      type: 'list_item',
      instanceId: 'work',
      listId: 'today',
      itemId: 'task-1',
    } as const;
    const deliver = (idempotencyKey: string, notificationTarget: NotificationTarget = target) =>
      service.createNotificationRecord({
        input: {
          kind: 'notification',
          title: 'Reminder',
          body: 'Send the report',
          sourceEventId: idempotencyKey,
          voiceMode: 'speak',
          target: notificationTarget,
        },
        source: 'system',
        idempotencyKey,
        sessionHub: { broadcastToAll } as never,
      });

    try {
      service.initializeNotificationsService(tempDir);
      const results = await Promise.all([deliver('occurrence-1'), deliver('occurrence-1')]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(broadcastToAll).toHaveBeenCalledTimes(1);
      expect(broadcastToAll).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({
            event: 'created',
            notification: expect.objectContaining({ target, sourceEventId: 'occurrence-1' }),
          }),
        }),
      );
      expect(await service.getNotificationsStore().removeAll()).toBe(1);
      service.shutdownNotificationsService();
      service.initializeNotificationsService(tempDir);

      expect(await deliver('occurrence-1', { ...target, instanceId: 'personal' })).toBeNull();
      expect(await service.getNotificationDeliveryTarget('occurrence-1')).toEqual(target);
      expect((await service.getNotificationsStore().list()).total).toBe(0);
      expect(broadcastToAll).toHaveBeenCalledTimes(1);

      expect(await deliver('occurrence-2')).toMatchObject({
        notification: { target, sourceEventId: 'occurrence-2', sessionId: null },
      });
      service.shutdownNotificationsService();
      service.initializeNotificationsService(tempDir);
      expect((await service.getNotificationsStore().list()).notifications).toMatchObject([
        { target, sourceEventId: 'occurrence-2' },
      ]);
      const previousSnapshot = await service.getNotificationsStore().snapshot();
      expect(await service.getNotificationDeliveryKeys('occurrence-')).toEqual([
        'occurrence-1',
        'occurrence-2',
      ]);
      await service.acknowledgeNotificationDeliveries(['occurrence-2']);
      expect(await service.getNotificationDeliveryKeys('occurrence-')).toEqual(['occurrence-1']);
      expect(await service.getNotificationsStore().snapshot()).toEqual(previousSnapshot);
      expect(broadcastToAll).toHaveBeenCalledTimes(2);
      service.shutdownNotificationsService();
      service.initializeNotificationsService(tempDir);
      expect(await service.getNotificationDeliveryTarget('occurrence-1')).toEqual(target);
      expect(await service.getNotificationDeliveryTarget('occurrence-2')).toBeUndefined();
    } finally {
      service.shutdownNotificationsService();
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
