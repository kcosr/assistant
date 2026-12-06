import { isListReminderFocusEnabled, LIST_REMINDER_FOCUS_SETTING } from '@assistant/shared';

import type { PluginSettings, PluginSettingsClient } from './pluginSettingsClient';

export function bindListReminderFocusCheckbox(
  checkbox: HTMLInputElement,
  client: Pick<PluginSettingsClient, 'get' | 'load' | 'update'>,
  reportError: (message: string) => void,
): () => Promise<void> {
  const pluginId = 'lists';
  let savedSettings = client.get(pluginId);
  let pending = false;

  const render = (settings: PluginSettings | null): void => {
    if (settings) {
      checkbox.checked = isListReminderFocusEnabled(settings.settings);
    }
    checkbox.disabled = settings === null;
  };
  render(savedSettings);

  checkbox.addEventListener('change', async () => {
    if (checkbox.disabled) {
      return;
    }
    pending = true;
    checkbox.disabled = true;
    const updated = await client.update(pluginId, {
      settings: { [LIST_REMINDER_FOCUS_SETTING]: checkbox.checked },
    });
    savedSettings = updated ?? savedSettings;
    pending = false;
    render(savedSettings);
    if (!updated) {
      reportError('Could not save reminder Focus setting');
    }
  });

  return async () => {
    if (pending) {
      return;
    }
    pending = true;
    checkbox.disabled = true;
    const settings = await client.load(pluginId);
    savedSettings = settings ?? savedSettings;
    pending = false;
    render(settings);
    if (!settings) {
      reportError('Could not load reminder Focus setting');
    }
  };
}
