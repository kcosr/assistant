// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createListReminderField } from './listReminderField';

describe('list reminder field', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('keeps an unchanged reminder occurrence and clears it explicitly', () => {
    const field = createListReminderField({
      id: 'occurrence',
      runAt: '2025-11-02T01:30:49.000-06:00',
    });
    expect(field.input.value).not.toBe('');
    expect(field.readChange()).toEqual({});

    field.element.querySelector<HTMLButtonElement>('[aria-label="Clear reminder"]')!.click();
    expect(field.input.value).toBe('');
    expect(field.readChange()).toEqual({ runAt: null });
  });

  it('rejects a local time in the daylight-saving gap', () => {
    vi.stubEnv('TZ', 'America/Chicago');
    const field = createListReminderField();
    field.input.value = '2099-03-08T02:30';

    expect(field.readChange()).toBeNull();
    expect(field.element.querySelector('[role="alert"]')?.textContent).toMatch(/local time zone/);
  });
});
