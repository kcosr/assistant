import { describe, expect, it } from 'vitest';
import { ListReminderTimeSchema } from './listReminders';

describe('ListReminderTimeSchema', () => {
  it.each(['2030-05-02T15:00:00Z', '2030-05-02T10:00:00-05:00'])(
    'accepts an absolute reminder time %s',
    (timestamp) => {
      expect(ListReminderTimeSchema.parse(timestamp)).toBe(timestamp);
    },
  );

  it.each(['2030-05-02T10:00:00', '2030-05-02T10:00:00+99:99', '9999-12-31T23:59:59-01:00'])(
    'rejects an ambiguous or unrepresentable reminder time %s',
    (timestamp) => {
      expect(ListReminderTimeSchema.safeParse(timestamp).success).toBe(false);
    },
  );
});
