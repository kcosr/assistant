// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiFetch } from './api';
import { bindListReminderFocusCheckbox } from './listReminderFocusSetting';
import { PluginSettingsClient } from './pluginSettingsClient';

vi.mock('./api', () => ({ apiFetch: vi.fn() }));

const request = vi.mocked(apiFetch);

function setup() {
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  document.body.appendChild(checkbox);
  const reportError = vi.fn();
  const refresh = bindListReminderFocusCheckbox(checkbox, new PluginSettingsClient(), reportError);
  return { checkbox, refresh, reportError };
}

describe('reminder Focus checkbox', () => {
  beforeEach(() => {
    request.mockReset();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('defaults on and saves the selected value to the Lists settings API', async () => {
    request.mockResolvedValueOnce(Response.json({ settings: {} }));
    request.mockResolvedValueOnce(Response.json({ settings: { focusRemindedItems: false } }));
    const { checkbox, refresh, reportError } = setup();

    expect(checkbox.disabled).toBe(true);
    await refresh();
    expect(checkbox.checked).toBe(true);
    expect(checkbox.disabled).toBe(false);

    checkbox.click();
    expect(checkbox.disabled).toBe(true);
    expect(request).toHaveBeenLastCalledWith('/api/plugins/lists/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { focusRemindedItems: false } }),
    });
    await vi.waitFor(() => expect(checkbox.disabled).toBe(false));
    expect(checkbox.checked).toBe(false);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('restores the saved setting when the server rejects the change', async () => {
    request.mockResolvedValueOnce(Response.json({ settings: { focusRemindedItems: false } }));
    request.mockResolvedValueOnce(new Response(null, { status: 500 }));
    const { checkbox, refresh, reportError } = setup();

    await refresh();
    expect(checkbox.checked).toBe(false);
    checkbox.click();

    await vi.waitFor(() => expect(reportError).toHaveBeenCalledOnce());
    expect(checkbox.disabled).toBe(false);
    expect(checkbox.checked).toBe(false);
  });
});
