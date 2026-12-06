import {
  isListReminderFocusEnabled,
  type ListReminder,
  type NotificationTarget,
} from '@assistant/shared';
import { ZodError } from 'zod';

import type { PluginSettingsStore } from '../plugins/pluginSettingsStore';
import type { SessionHub } from '../sessionHub';
import {
  acknowledgeNotificationDeliveries,
  getNotificationDeliveryKeys,
  getNotificationDeliveryTarget,
  isNotificationsServiceInitialized,
} from '../../../plugins/core/notifications/server/service';
import { publishReminderNotification } from './reminderNotification';
import { REMINDER_RETRY_BASE_MS, ReminderTimers } from './reminderTimers';

const DELIVERY_KEY_PREFIX = 'list-reminder:';

export interface ListReminderSource {
  list(): Promise<{ reminders: ListReminder[]; retryNeeded: boolean }>;
  subscribe(onChange: () => void): () => void;
  /** Recheck the occurrence, publish it, and clear it after successful delivery. */
  deliver(options: {
    id: string;
    sessionHub: SessionHub;
    publish: (delivery: {
      target: NotificationTarget;
      title: string;
    }) => Promise<NotificationTarget | undefined>;
    isFocusPromotionEnabled: () => Promise<boolean>;
  }): Promise<void>;
}

export class ListReminderService {
  private readonly scheduled = new Map<string, string>();
  private readonly timers = new ReminderTimers((id) => void this.deliver(id));
  private unsubscribe: (() => void) | undefined;
  private refreshNeeded = false;
  private refreshTask: Promise<void> | undefined;
  private refreshRetry: NodeJS.Timeout | undefined;

  constructor(
    private readonly source: ListReminderSource,
    private readonly sessionHub: SessionHub,
    private readonly pluginSettingsStore: Pick<PluginSettingsStore, 'getSettings'>,
  ) {}

  async initialize(): Promise<void> {
    if (this.unsubscribe) return;
    this.unsubscribe = this.source.subscribe(() => void this.refresh());
    await this.refresh();
  }

  shutdown(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.refreshNeeded = false;
    clearTimeout(this.refreshRetry);
    this.refreshRetry = undefined;
    this.timers.clear();
    this.scheduled.clear();
  }

  private refresh(): Promise<void> {
    if (!this.unsubscribe) return Promise.resolve();
    this.refreshNeeded = true;
    this.refreshTask ??= this.refreshWhileNeeded().finally(() => {
      this.refreshTask = undefined;
      if (this.refreshNeeded) void this.refresh();
    });
    return this.refreshTask;
  }

  private async refreshWhileNeeded(): Promise<void> {
    while (this.unsubscribe && this.refreshNeeded) {
      this.refreshNeeded = false;
      try {
        // Capture candidates before reading the list state, so a new publication
        // after that snapshot cannot be acknowledged early.
        const deliveryKeys = await this.readDeliveryKeys();
        const { reminders, retryNeeded } = await this.source.list();
        if (!this.unsubscribe) return;
        this.reconcile(reminders);
        if (retryNeeded || !deliveryKeys) {
          this.scheduleRefreshRetry();
          continue;
        }
        if (deliveryKeys.length > 0) {
          const pendingKeys = new Set(reminders.map(({ id }) => DELIVERY_KEY_PREFIX + id));
          const clearedKeys = deliveryKeys.filter((key) => !pendingKeys.has(key));
          if (clearedKeys.length > 0) await acknowledgeNotificationDeliveries(clearedKeys);
        }
        clearTimeout(this.refreshRetry);
        this.refreshRetry = undefined;
      } catch (error) {
        if (!this.unsubscribe) return;
        console.error('[list-reminders] Could not refresh reminder state', error);
        this.scheduleRefreshRetry();
      }
    }
  }

  private async readDeliveryKeys(): Promise<string[] | undefined> {
    if (!isNotificationsServiceInitialized()) return [];
    try {
      return await getNotificationDeliveryKeys(DELIVERY_KEY_PREFIX);
    } catch (error) {
      console.warn('[list-reminders] Could not read reminder delivery receipts', error);
      return undefined;
    }
  }

  private scheduleRefreshRetry(): void {
    this.refreshRetry ??= setTimeout(() => {
      this.refreshRetry = undefined;
      void this.refresh();
    }, REMINDER_RETRY_BASE_MS);
  }

  private reconcile(reminders: ListReminder[]): void {
    const pending = new Map(reminders.map(({ id, runAt }) => [id, runAt]));
    for (const id of this.scheduled.keys()) {
      if (!pending.has(id)) {
        this.timers.cancel(id);
        this.scheduled.delete(id);
      }
    }
    for (const [id, runAt] of pending) {
      if (this.scheduled.get(id) === runAt) continue;
      this.scheduled.set(id, runAt);
      this.timers.schedule(id, Date.parse(runAt));
    }
  }

  private async isFocusPromotionEnabled(): Promise<boolean> {
    try {
      const { settings } = await this.pluginSettingsStore.getSettings('lists');
      return isListReminderFocusEnabled(settings);
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof ZodError) {
        console.warn('[list-reminders] Invalid plugin-settings.json. Skipping Focus promotion.');
        return false;
      }
      throw error;
    }
  }

  private async deliver(id: string): Promise<void> {
    if (!this.unsubscribe || !this.scheduled.has(id)) return;
    try {
      const deliveryKey = DELIVERY_KEY_PREFIX + id;
      await this.source.deliver({
        id,
        sessionHub: this.sessionHub,
        isFocusPromotionEnabled: () => this.isFocusPromotionEnabled(),
        publish: async ({ target, title }) => {
          await publishReminderNotification({
            reminderId: id,
            idempotencyKey: deliveryKey,
            target,
            text: target.type === 'list' ? `Review ${title}` : title,
            sessionHub: this.sessionHub,
          });
          return getNotificationDeliveryTarget(deliveryKey);
        },
      });
      this.timers.cancel(id);
      this.scheduled.delete(id);
      await this.refresh();
    } catch (error) {
      console.error(`[list-reminders] Could not deliver reminder ${id}`, error);
      if (this.scheduled.has(id)) {
        this.timers.retry(id);
      }
    }
  }
}
