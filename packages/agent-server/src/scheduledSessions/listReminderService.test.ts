import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListReminder, NotificationTarget } from '@assistant/shared';
import type { SessionHub } from '../sessionHub';
import {
  acknowledgeNotificationDeliveries,
  getNotificationDeliveryKeys,
} from '../../../plugins/core/notifications/server/service';
import { ListReminderService, type ListReminderSource } from './listReminderService';
import { publishReminderNotification } from './reminderNotification';
import { REMINDER_RETRY_BASE_MS } from './reminderTimers';

vi.mock('./reminderNotification', () => ({ publishReminderNotification: vi.fn() }));
vi.mock('../../../plugins/core/notifications/server/service', () => ({
  acknowledgeNotificationDeliveries: vi.fn(async () => {}),
  getNotificationDeliveryKeys: vi.fn(async () => []),
  isNotificationsServiceInitialized: vi.fn(() => true),
}));

const taskTarget = {
  type: 'list_item',
  instanceId: 'default',
  listId: 'daily',
  itemId: 'task',
} satisfies NotificationTarget;
const listTarget = {
  type: 'list',
  instanceId: 'default',
  listId: 'daily',
} satisfies NotificationTarget;

function createService() {
  const pending = new Map<string, ListReminder & { target: NotificationTarget; title: string }>();
  let onChange: (() => void) | undefined;
  const list = vi.fn<ListReminderSource['list']>(async () => ({
    reminders: [...pending.values()].map(({ id, runAt }) => ({ id, runAt })),
    retryNeeded: false,
  }));
  const deliver = vi.fn<ListReminderSource['deliver']>(async ({ id, publish }) => {
    const current = pending.get(id);
    if (!current || Date.parse(current.runAt) > Date.now()) return;
    await publish({ target: current.target, title: current.title });
    pending.delete(id);
    onChange?.();
  });
  const source: ListReminderSource = {
    list,
    subscribe(listener) {
      onChange = listener;
      return () => {
        onChange = undefined;
      };
    },
    deliver,
  };
  const sessionHub = {} as SessionHub;
  const service = new ListReminderService(source, sessionHub);
  return {
    service,
    list,
    deliver,
    set(
      id: string,
      delayMs: number,
      title = 'Finish draft',
      target: NotificationTarget = taskTarget,
    ) {
      pending.set(id, { id, runAt: new Date(Date.now() + delayMs).toISOString(), title, target });
      onChange?.();
    },
    remove(id: string) {
      pending.delete(id);
      onChange?.();
    },
  };
}

describe('ListReminderService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));
    vi.mocked(publishReminderNotification).mockReset();
    vi.mocked(getNotificationDeliveryKeys).mockReset().mockResolvedValue([]);
    vi.mocked(acknowledgeNotificationDeliveries).mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('delivers an overdue list reminder at startup with its navigation target', async () => {
    const { service, set } = createService();
    set('overdue', -60_000, 'Daily tasks', listTarget);
    await service.initialize();
    await vi.advanceTimersByTimeAsync(0);
    expect(publishReminderNotification).toHaveBeenCalledTimes(1);
    expect(publishReminderNotification).toHaveBeenCalledWith({
      reminderId: 'overdue',
      idempotencyKey: 'list-reminder:overdue',
      target: listTarget,
      text: 'Review Daily tasks',
      sessionHub: expect.any(Object),
    });
    service.shutdown();
  });

  it('updates pending timers when reminders are cleared or replaced', async () => {
    const { service, set, remove, deliver } = createService();
    set('original', 1_000);
    set('cleared', 1_500);
    await service.initialize();
    remove('original');
    remove('cleared');
    set('replacement', 2_000);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(deliver).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(publishReminderNotification).toHaveBeenCalledTimes(1);
    expect(publishReminderNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        reminderId: 'replacement',
        target: taskTarget,
        text: 'Finish draft',
      }),
    );
    service.shutdown();
  });

  it('retries an interrupted delivery with the same occurrence ID', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(publishReminderNotification).mockRejectedValueOnce(new Error('unavailable'));
    const { service, set, deliver } = createService();
    set('retry', 1);
    await service.initialize();
    await vi.advanceTimersByTimeAsync(1);
    expect(deliver).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(REMINDER_RETRY_BASE_MS - 1);
    expect(deliver).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(
      vi.mocked(publishReminderNotification).mock.calls.map(([call]) => call.idempotencyKey),
    ).toEqual(['list-reminder:retry', 'list-reminder:retry']);
    service.shutdown();
  });

  it('recovers if the list data is temporarily unavailable during startup', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { service, list, set } = createService();
    set('recover', -60_000);
    list.mockRejectedValueOnce(new Error('unavailable'));
    await service.initialize();
    await vi.advanceTimersByTimeAsync(REMINDER_RETRY_BASE_MS - 1);
    expect(publishReminderNotification).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(publishReminderNotification).toHaveBeenCalledTimes(1);
    service.shutdown();
  });

  it('rescans incomplete list data and schedules a recovered overdue reminder', async () => {
    const { service, list, set } = createService();
    set('recover', -60_000);
    list.mockResolvedValueOnce({ reminders: [], retryNeeded: true });
    await service.initialize();
    await vi.advanceTimersByTimeAsync(REMINDER_RETRY_BASE_MS - 1);
    expect(publishReminderNotification).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(publishReminderNotification).toHaveBeenCalledTimes(1);
    service.shutdown();
  });

  it('captures potential receipts before a complete scan and keeps pending ones', async () => {
    const { service, list, set } = createService();
    set('pending', 30_000);
    vi.mocked(getNotificationDeliveryKeys).mockResolvedValue([
      'list-reminder:pending',
      'list-reminder:cleared',
    ]);
    await service.initialize();
    expect(getNotificationDeliveryKeys).toHaveBeenCalledWith('list-reminder:');
    expect(vi.mocked(getNotificationDeliveryKeys).mock.invocationCallOrder[0]).toBeLessThan(
      list.mock.invocationCallOrder[0]!,
    );
    expect(acknowledgeNotificationDeliveries).toHaveBeenCalledWith(['list-reminder:cleared']);
    service.shutdown();
  });

  it('cleans leftover receipts only after an unavailable profile recovers', async () => {
    const { service, list } = createService();
    list.mockResolvedValueOnce({ reminders: [], retryNeeded: true });
    vi.mocked(getNotificationDeliveryKeys).mockResolvedValue(['list-reminder:partial']);
    await service.initialize();
    expect(acknowledgeNotificationDeliveries).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(REMINDER_RETRY_BASE_MS);
    expect(acknowledgeNotificationDeliveries).toHaveBeenCalledWith(['list-reminder:partial']);
    service.shutdown();
  });

  it('retries failed receipt cleanup on the next complete scan', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { service } = createService();
    vi.mocked(getNotificationDeliveryKeys).mockResolvedValue(['list-reminder:cleared']);
    vi.mocked(acknowledgeNotificationDeliveries).mockRejectedValueOnce(new Error('unavailable'));
    await service.initialize();
    expect(acknowledgeNotificationDeliveries).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(REMINDER_RETRY_BASE_MS);
    expect(acknowledgeNotificationDeliveries).toHaveBeenCalledTimes(2);
    service.shutdown();
  });

  it('cancels pending timers when the server shuts down', async () => {
    const { service, deliver, set } = createService();
    set('pending', 1_000);
    await service.initialize();
    service.shutdown();
    set('after-shutdown', 1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(deliver).not.toHaveBeenCalled();
  });
});
