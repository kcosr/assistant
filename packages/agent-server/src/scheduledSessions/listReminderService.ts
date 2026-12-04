import type { ListReminder, NotificationTarget } from '@assistant/shared';
import type { SessionHub } from '../sessionHub';
import { acknowledgeNotificationDelivery } from '../../../plugins/core/notifications/server/service';
import { publishReminderNotification } from './reminderNotification';
import { REMINDER_RETRY_BASE_MS, ReminderTimers } from './reminderTimers';

export interface ListReminderSource {
  list(): Promise<{ reminders: ListReminder[]; retryNeeded: boolean }>;
  subscribe(onChange: () => void): () => void;
  /** Publish and clear the occurrence. Return true when all copies were cleared. */
  deliver(options: {
    id: string;
    sessionHub: SessionHub;
    publish: (delivery: { target: NotificationTarget; title: string }) => Promise<void>;
  }): Promise<boolean>;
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
        const { reminders, retryNeeded } = await this.source.list();
        if (!this.unsubscribe) return;
        this.reconcile(reminders);
        if (retryNeeded) {
          this.scheduleRefreshRetry();
        } else {
          clearTimeout(this.refreshRetry);
          this.refreshRetry = undefined;
        }
      } catch (error) {
        if (!this.unsubscribe) return;
        console.error('[list-reminders] Could not load pending reminders', error);
        this.scheduleRefreshRetry();
      }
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

  private async deliver(id: string): Promise<void> {
    if (!this.unsubscribe || !this.scheduled.has(id)) return;
    try {
      const cleared = await this.source.deliver({
        id,
        sessionHub: this.sessionHub,
        publish: async ({ target, title }) => {
          await publishReminderNotification({
            reminderId: id,
            idempotencyKey: id,
            target,
            text: target.type === 'list' ? `Review ${title}` : title,
            sessionHub: this.sessionHub,
          });
        },
      });
      this.timers.cancel(id);
      this.scheduled.delete(id);
      if (cleared) {
        await acknowledgeNotificationDelivery(id).catch((error: unknown) => {
          console.warn(`[list-reminders] Could not remove delivery receipt ${id}`, error);
        });
      }
      await this.refresh();
    } catch (error) {
      console.error(`[list-reminders] Could not deliver reminder ${id}`, error);
      if (this.scheduled.has(id)) {
        this.timers.retry(id);
      }
    }
  }
}
