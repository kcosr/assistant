import { z } from 'zod';

export const LIST_REMINDER_FOCUS_SETTING = 'focusRemindedItems';

export function isListReminderFocusEnabled(settings?: Record<string, unknown>): boolean {
  return settings?.[LIST_REMINDER_FOCUS_SETTING] !== false;
}

export const ListReminderTimeSchema = z
  .string()
  .datetime({ offset: true })
  .refine((value) => {
    const utcYear = new Date(value).getUTCFullYear();
    return utcYear >= 0 && utcYear <= 9999;
  }, 'Timestamp must have a valid timezone offset and a four-digit UTC year');

export const ListReminderSchema = z.object({
  id: z.string().uuid(),
  runAt: ListReminderTimeSchema,
});

export type ListReminder = z.infer<typeof ListReminderSchema>;
