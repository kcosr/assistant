import type { NotificationTarget } from '@assistant/shared';
import type { ContextMenuManager } from '../controllers/contextMenu';
import type { DialogManager } from '../controllers/dialogManager';
import type { SessionComposerOpenOptions } from '../controllers/sessionComposerController';
import type { SessionPickerOpenOptions } from '../controllers/panelSessionPicker';
import type { ListColumnPreferencesClient } from './listColumnPreferences';
import type { KeyboardShortcutService } from './keyboardShortcuts';

export const CORE_PANEL_SERVICES_CONTEXT_KEY = 'core.services';

export interface PanelCoreServices {
  dialogManager: DialogManager;
  contextMenuManager: ContextMenuManager;
  listColumnPreferencesClient: ListColumnPreferencesClient;
  keyboardShortcuts?: KeyboardShortcutService;
  focusInput: () => void;
  setStatus: (text: string) => void;
  isMobileViewport: () => boolean;
  notifyContextAvailabilityChange: () => void;
  openCommandPalette?: () => void;
  /** Request the active panel to clear any text/item selection */
  clearContextSelection?: () => void;
  openSessionPicker?: (options: SessionPickerOpenOptions) => void;
  openSessionComposer?: (options?: SessionComposerOpenOptions) => void;
  openNotificationTarget?: (target: NotificationTarget) => boolean;
}
