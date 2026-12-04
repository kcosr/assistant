const MAX_TIMEOUT_MS = 2_147_483_647;
export const REMINDER_RETRY_BASE_MS = 60_000;
const REMINDER_RETRY_MAX_MS = 60 * 60_000;

export class ReminderTimers {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly retryAttempts = new Map<string, number>();

  constructor(private readonly onDue: (id: string) => void) {}

  schedule(id: string, runAtMs: number): void {
    this.retryAttempts.delete(id);
    const delay = Math.max(0, runAtMs - Date.now());
    this.arm(id, Math.min(delay, MAX_TIMEOUT_MS), () => {
      if (delay > MAX_TIMEOUT_MS) {
        this.schedule(id, runAtMs);
        return;
      }
      this.onDue(id);
    });
  }

  retry(id: string): void {
    const attempt = (this.retryAttempts.get(id) ?? 0) + 1;
    this.retryAttempts.set(id, attempt);
    const delay = Math.min(REMINDER_RETRY_BASE_MS * 2 ** (attempt - 1), REMINDER_RETRY_MAX_MS);
    this.arm(id, delay, () => this.onDue(id));
  }

  cancel(id: string): void {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.retryAttempts.delete(id);
  }

  clear(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.retryAttempts.clear();
  }

  private arm(id: string, delay: number, callback: () => void): void {
    clearTimeout(this.timers.get(id));
    const timer = setTimeout(() => {
      if (this.timers.get(id) !== timer) return;
      this.timers.delete(id);
      callback();
    }, delay);
    this.timers.set(id, timer);
  }
}
