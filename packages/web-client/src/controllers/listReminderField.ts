import type { ListReminder } from '@assistant/shared';

function toLocalInputValue(date: Date): string {
  const time = date.getTime();
  if (!Number.isFinite(time)) {
    return '';
  }
  const localTime = new Date(time - date.getTimezoneOffset() * 60_000);
  return localTime.toISOString().slice(0, 16);
}

export function formatListReminderTime(runAt: string): string {
  const date = new Date(runAt);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    : '';
}

export function createListReminderField(reminder?: ListReminder): {
  element: HTMLElement;
  input: HTMLInputElement;
  displayValue: () => string;
  readChange: () => { runAt?: string | null } | null;
} {
  const element = document.createElement('div');
  element.className = 'list-item-form-label';

  const input = document.createElement('input');
  input.type = 'datetime-local';
  input.className = 'list-item-form-input';
  input.id = 'list-reminder-' + Math.random().toString(36).slice(2);
  const initialValue = reminder ? toLocalInputValue(new Date(reminder.runAt)) : '';
  input.value = initialValue;

  const label = document.createElement('label');
  label.className = 'list-item-form-label-text';
  label.id = input.id + '-label';
  label.htmlFor = input.id;
  label.textContent = 'Reminder';
  input.setAttribute('aria-labelledby', label.id);

  const clearButton = document.createElement('button');
  clearButton.type = 'button';
  clearButton.className = 'confirm-dialog-button list-reminder-clear';
  clearButton.textContent = 'Clear';
  clearButton.setAttribute('aria-label', 'Clear reminder');

  const inputGroup = document.createElement('div');
  inputGroup.className = 'list-reminder-input-group';
  inputGroup.append(input, clearButton);

  const error = document.createElement('p');
  error.className = 'list-reminder-error';
  error.id = input.id + '-error';
  error.hidden = true;
  error.setAttribute('role', 'alert');
  input.setAttribute('aria-describedby', error.id);
  element.append(label, inputGroup, error);

  const syncClearButton = (): void => {
    clearButton.hidden = !input.value && !input.validity.badInput;
  };
  syncClearButton();

  input.addEventListener('input', () => {
    error.hidden = true;
    error.textContent = '';
    input.removeAttribute('aria-invalid');
    syncClearButton();
  });
  clearButton.addEventListener('click', () => {
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
  });

  const invalid = (message: string): null => {
    error.textContent = message;
    error.hidden = false;
    input.setAttribute('aria-invalid', 'true');
    return null;
  };

  return {
    element,
    input,
    displayValue: () => {
      syncClearButton();
      if (!input.value) {
        return '';
      }
      if (input.value === initialValue && reminder) {
        return formatListReminderTime(reminder.runAt);
      }
      const date = new Date(input.value);
      return toLocalInputValue(date) === input.value
        ? formatListReminderTime(date.toISOString())
        : input.value;
    },
    readChange: () => {
      if (input.validity.badInput) {
        return invalid('Enter a complete reminder date and time.');
      }
      if (input.value === initialValue) {
        return {};
      }
      if (!input.value) {
        return { runAt: null };
      }
      const date = new Date(input.value);
      if (toLocalInputValue(date) !== input.value) {
        return invalid('Choose a valid reminder time in your local time zone.');
      }
      if (date.getTime() <= Date.now()) {
        return invalid('Choose a reminder time in the future.');
      }
      return { runAt: date.toISOString() };
    },
  };
}
