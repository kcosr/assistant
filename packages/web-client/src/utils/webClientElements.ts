export interface WebClientElements {
  status: HTMLElement;
  controlsToggleButton: HTMLButtonElement;
  voiceSettingsButton: HTMLButtonElement;
  voiceSettingsModal: HTMLElement;
  voiceSettingsCloseButton: HTMLButtonElement;
  voiceRuntimeModeSelect: HTMLSelectElement;
  audioModeSelect: HTMLSelectElement;
  autoListenCheckbox: HTMLInputElement;
  voiceMediaButtonsControl: HTMLElement;
  voiceMediaButtonsCheckbox: HTMLInputElement;
  localResponseVoiceOnlyCheckbox: HTMLInputElement;
  standaloneNotificationPlaybackCheckbox: HTMLInputElement;
  notificationTitlePlaybackCheckbox: HTMLInputElement;
  speechServerBaseUrlInput: HTMLInputElement;
  speechVoiceInput: HTMLInputElement;
  speechSynthesisModelInput: HTMLInputElement;
  speechRecognitionModelInput: HTMLInputElement;
  voicePreferredSessionButton: HTMLButtonElement;
  voicePreferredSessionLabel: HTMLElement;
  voiceTtsPreferredSessionOnlyCheckbox: HTMLInputElement;
  voiceMicInputSelect: HTMLSelectElement;
  voiceRecognitionStartTimeoutInput: HTMLInputElement;
  voiceRecognitionCompletionTimeoutInput: HTMLInputElement;
  voiceRecognitionEndSilenceInput: HTMLInputElement;
  voiceRecognizeStopCommandControl: HTMLElement;
  voiceRecognizeStopCommandCheckbox: HTMLInputElement;
  voiceRecognitionCueControl: HTMLElement;
  voiceRecognitionCueCheckbox: HTMLInputElement;
  voiceRecognitionCueGainControl: HTMLElement;
  voiceRecognitionCueGainSlider: HTMLInputElement;
  voiceRecognitionCueGainValue: HTMLElement;
  voiceStartupPreRollControl: HTMLElement;
  voiceStartupPreRollSlider: HTMLInputElement;
  voiceStartupPreRollValue: HTMLElement;
  voiceTtsGainControl: HTMLElement;
  voiceTtsGainSlider: HTMLInputElement;
  voiceTtsGainValue: HTMLElement;
  includeContextCheckbox: HTMLInputElement | null;
  showContextCheckbox: HTMLInputElement | null;
  listInsertAtTopCheckbox: HTMLInputElement | null;
  listReminderFocusCheckbox: HTMLInputElement | null;
  listItemSingleClickSelect: HTMLSelectElement | null;
  globalAqlTagChipClickBehaviorSelect: HTMLSelectElement | null;
  listInlineCustomFieldEditingCheckbox: HTMLInputElement | null;
  listItemEditorModeSelect: HTMLSelectElement | null;
  autoFocusChatCheckbox: HTMLInputElement;
  keyboardShortcutsCheckbox: HTMLInputElement;
  rightOptionFocusChatCheckbox: HTMLInputElement;
  autoScrollCheckbox: HTMLInputElement;
  selectedPanelOutlinesCheckbox: HTMLInputElement;
  synthesizedPanelTitlesCheckbox: HTMLInputElement;
  interactionModeCheckbox: HTMLInputElement | null;
  panelWorkspace: HTMLElement | null;
  windowDropdownButton: HTMLButtonElement | null;
  windowDropdown: HTMLElement | null;
  windowSlotList: HTMLElement | null;
  windowSlotNewButton: HTMLButtonElement | null;
  windowSlotResetButton: HTMLButtonElement | null;
  settingsDropdown: HTMLElement | null;
  themeSelect: HTMLSelectElement | null;
  uiFontSelect: HTMLSelectElement | null;
  codeFontSelect: HTMLSelectElement | null;
  tagColorsSettingsButton: HTMLButtonElement | null;
  resetLayoutButton: HTMLButtonElement | null;
  resetPanelStateButton: HTMLButtonElement | null;
  layoutDropdownButton: HTMLButtonElement | null;
  layoutDropdown: HTMLElement | null;
  panelLauncherButton: HTMLButtonElement | null;
  panelLauncher: HTMLElement | null;
  panelLauncherList: HTMLElement | null;
  panelLauncherSearch: HTMLInputElement | null;
  panelLauncherCloseButton: HTMLButtonElement | null;
  panelHeaderDock: HTMLElement | null;
  globalAqlHeader: HTMLElement | null;
  globalAqlToggleButton: HTMLButtonElement | null;
  commandPaletteButton: HTMLButtonElement | null;
  commandPaletteFab: HTMLButtonElement | null;
  commandPalette: HTMLElement | null;
  commandPalettePanel: HTMLElement | null;
  commandPaletteInput: HTMLInputElement | null;
  commandPaletteGhost: HTMLElement | null;
  commandPaletteResults: HTMLElement | null;
  commandPaletteSortButton: HTMLButtonElement | null;
  commandPaletteCloseButton: HTMLButtonElement | null;
}

function getElement<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

export function getWebClientElements(): WebClientElements | null {
  const status = getElement<HTMLElement>('status');
  const controlsToggleButton = getElement<HTMLButtonElement>('controls-toggle-button');
  const voiceSettingsButton = getElement<HTMLButtonElement>('voice-settings-button');
  const voiceSettingsModal = getElement<HTMLElement>('voice-settings-modal');
  const voiceSettingsCloseButton = getElement<HTMLButtonElement>('voice-settings-close-button');
  const voiceRuntimeModeSelect = getElement<HTMLSelectElement>('voice-runtime-mode-select');
  const audioModeSelect = getElement<HTMLSelectElement>('audio-mode-select');
  const autoListenCheckbox = getElement<HTMLInputElement>('auto-listen-checkbox');
  const voiceMediaButtonsControl = getElement<HTMLElement>('voice-media-buttons-control');
  const voiceMediaButtonsCheckbox = getElement<HTMLInputElement>('voice-media-buttons-checkbox');
  const localResponseVoiceOnlyCheckbox = getElement<HTMLInputElement>(
    'local-response-voice-only-checkbox',
  );
  const standaloneNotificationPlaybackCheckbox = getElement<HTMLInputElement>(
    'standalone-notification-playback-checkbox',
  );
  const notificationTitlePlaybackCheckbox = getElement<HTMLInputElement>(
    'notification-title-playback-checkbox',
  );
  const speechServerBaseUrlInput = getElement<HTMLInputElement>('speech-server-base-url-input');
  const speechRecognitionModelInput = getElement<HTMLInputElement>(
    'speech-recognition-model-input',
  );
  const speechSynthesisModelInput = getElement<HTMLInputElement>('speech-synthesis-model-input');
  const speechVoiceInput = getElement<HTMLInputElement>('speech-voice-input');
  const voicePreferredSessionButton = getElement<HTMLButtonElement>(
    'voice-preferred-session-button',
  );
  const voicePreferredSessionLabel = getElement<HTMLElement>('voice-preferred-session-label');
  const voiceTtsPreferredSessionOnlyCheckbox = getElement<HTMLInputElement>(
    'voice-tts-preferred-session-only-checkbox',
  );
  const voiceMicInputSelect = getElement<HTMLSelectElement>('voice-mic-input-select');
  const voiceRecognitionStartTimeoutInput = getElement<HTMLInputElement>(
    'voice-recognition-start-timeout-input',
  );
  const voiceRecognitionCompletionTimeoutInput = getElement<HTMLInputElement>(
    'voice-recognition-completion-timeout-input',
  );
  const voiceRecognitionEndSilenceInput = getElement<HTMLInputElement>(
    'voice-recognition-end-silence-input',
  );
  const voiceRecognizeStopCommandControl = getElement<HTMLElement>(
    'voice-recognize-stop-command-control',
  );
  const voiceRecognizeStopCommandCheckbox = getElement<HTMLInputElement>(
    'voice-recognize-stop-command-checkbox',
  );
  const voiceRecognitionCueControl = getElement<HTMLElement>('voice-recognition-cue-control');
  const voiceRecognitionCueCheckbox = getElement<HTMLInputElement>(
    'voice-recognition-cue-checkbox',
  );
  const voiceRecognitionCueGainControl = getElement<HTMLElement>(
    'voice-recognition-cue-gain-control',
  );
  const voiceRecognitionCueGainSlider = getElement<HTMLInputElement>(
    'voice-recognition-cue-gain-slider',
  );
  const voiceRecognitionCueGainValue = getElement<HTMLElement>('voice-recognition-cue-gain-value');
  const voiceStartupPreRollControl = getElement<HTMLElement>('voice-startup-pre-roll-control');
  const voiceStartupPreRollSlider = getElement<HTMLInputElement>('voice-startup-pre-roll-slider');
  const voiceStartupPreRollValue = getElement<HTMLElement>('voice-startup-pre-roll-value');
  const voiceTtsGainControl = getElement<HTMLElement>('voice-tts-gain-control');
  const voiceTtsGainSlider = getElement<HTMLInputElement>('voice-tts-gain-slider');
  const voiceTtsGainValue = getElement<HTMLElement>('voice-tts-gain-value');
  const includeContextCheckbox = getElement<HTMLInputElement>('include-context-checkbox');
  const showContextCheckbox = getElement<HTMLInputElement>('show-context-checkbox');
  const listInsertAtTopCheckbox = getElement<HTMLInputElement>('list-insert-at-top-checkbox');
  const listReminderFocusCheckbox = getElement<HTMLInputElement>('list-reminder-focus-checkbox');
  const listItemSingleClickSelect = getElement<HTMLSelectElement>('list-item-single-click-select');
  const globalAqlTagChipClickBehaviorSelect = getElement<HTMLSelectElement>(
    'global-aql-tag-chip-click-select',
  );
  const listInlineCustomFieldEditingCheckbox = getElement<HTMLInputElement>(
    'list-inline-custom-field-editing-checkbox',
  );
  const listItemEditorModeSelect = getElement<HTMLSelectElement>('list-item-editor-mode-select');
  const autoFocusChatCheckbox = getElement<HTMLInputElement>('autofocus-chat-checkbox');
  const keyboardShortcutsCheckbox = getElement<HTMLInputElement>('keyboard-shortcuts-checkbox');
  const rightOptionFocusChatCheckbox = getElement<HTMLInputElement>(
    'right-option-focus-chat-checkbox',
  );
  const autoScrollCheckbox = getElement<HTMLInputElement>('auto-scroll-checkbox');
  const selectedPanelOutlinesCheckbox = getElement<HTMLInputElement>(
    'selected-panel-outlines-checkbox',
  );
  const synthesizedPanelTitlesCheckbox = getElement<HTMLInputElement>(
    'synthesized-panel-titles-checkbox',
  );
  const interactionModeCheckbox = getElement<HTMLInputElement>('interaction-mode-checkbox');
  const panelWorkspace = getElement<HTMLElement>('panel-workspace');

  if (
    !status ||
    !controlsToggleButton ||
    !voiceSettingsButton ||
    !voiceSettingsModal ||
    !voiceSettingsCloseButton ||
    !voiceRuntimeModeSelect ||
    !audioModeSelect ||
    !autoListenCheckbox ||
    !voiceMediaButtonsControl ||
    !voiceMediaButtonsCheckbox ||
    !localResponseVoiceOnlyCheckbox ||
    !standaloneNotificationPlaybackCheckbox ||
    !notificationTitlePlaybackCheckbox ||
    !speechServerBaseUrlInput ||
    !speechVoiceInput ||
    !speechSynthesisModelInput ||
    !speechRecognitionModelInput ||
    !voicePreferredSessionButton ||
    !voicePreferredSessionLabel ||
    !voiceTtsPreferredSessionOnlyCheckbox ||
    !voiceMicInputSelect ||
    !voiceRecognitionStartTimeoutInput ||
    !voiceRecognitionCompletionTimeoutInput ||
    !voiceRecognitionEndSilenceInput ||
    !voiceRecognizeStopCommandControl ||
    !voiceRecognizeStopCommandCheckbox ||
    !voiceRecognitionCueControl ||
    !voiceRecognitionCueCheckbox ||
    !voiceRecognitionCueGainControl ||
    !voiceRecognitionCueGainSlider ||
    !voiceRecognitionCueGainValue ||
    !voiceStartupPreRollControl ||
    !voiceStartupPreRollSlider ||
    !voiceStartupPreRollValue ||
    !voiceTtsGainControl ||
    !voiceTtsGainSlider ||
    !voiceTtsGainValue ||
    !autoFocusChatCheckbox ||
    !keyboardShortcutsCheckbox ||
    !rightOptionFocusChatCheckbox ||
    !autoScrollCheckbox ||
    !selectedPanelOutlinesCheckbox ||
    !synthesizedPanelTitlesCheckbox ||
    !panelWorkspace
  ) {
    console.error('Core UI elements not found');
    return null;
  }

  return {
    status,
    controlsToggleButton,
    voiceSettingsButton,
    voiceSettingsModal,
    voiceSettingsCloseButton,
    voiceRuntimeModeSelect,
    audioModeSelect,
    autoListenCheckbox,
    voiceMediaButtonsControl,
    voiceMediaButtonsCheckbox,
    localResponseVoiceOnlyCheckbox,
    standaloneNotificationPlaybackCheckbox,
    notificationTitlePlaybackCheckbox,
    speechServerBaseUrlInput,
    speechVoiceInput,
    speechSynthesisModelInput,
    speechRecognitionModelInput,
    voicePreferredSessionButton,
    voicePreferredSessionLabel,
    voiceTtsPreferredSessionOnlyCheckbox,
    voiceMicInputSelect,
    voiceRecognitionStartTimeoutInput,
    voiceRecognitionCompletionTimeoutInput,
    voiceRecognitionEndSilenceInput,
    voiceRecognizeStopCommandControl,
    voiceRecognizeStopCommandCheckbox,
    voiceRecognitionCueControl,
    voiceRecognitionCueCheckbox,
    voiceRecognitionCueGainControl,
    voiceRecognitionCueGainSlider,
    voiceRecognitionCueGainValue,
    voiceStartupPreRollControl,
    voiceStartupPreRollSlider,
    voiceStartupPreRollValue,
    voiceTtsGainControl,
    voiceTtsGainSlider,
    voiceTtsGainValue,
    includeContextCheckbox,
    showContextCheckbox,
    listInsertAtTopCheckbox,
    listReminderFocusCheckbox,
    listItemSingleClickSelect,
    globalAqlTagChipClickBehaviorSelect,
    listInlineCustomFieldEditingCheckbox,
    listItemEditorModeSelect,
    autoFocusChatCheckbox,
    keyboardShortcutsCheckbox,
    rightOptionFocusChatCheckbox,
    autoScrollCheckbox,
    selectedPanelOutlinesCheckbox,
    synthesizedPanelTitlesCheckbox,
    interactionModeCheckbox,
    panelWorkspace,
    windowDropdownButton: getElement<HTMLButtonElement>('window-dropdown-button'),
    windowDropdown: getElement<HTMLElement>('window-dropdown'),
    windowSlotList: getElement<HTMLElement>('window-slot-list'),
    windowSlotNewButton: getElement<HTMLButtonElement>('window-slot-new'),
    windowSlotResetButton: getElement<HTMLButtonElement>('window-slot-reset'),
    settingsDropdown: getElement<HTMLElement>('settings-dropdown'),
    themeSelect: getElement<HTMLSelectElement>('theme-select'),
    uiFontSelect: getElement<HTMLSelectElement>('ui-font-select'),
    codeFontSelect: getElement<HTMLSelectElement>('code-font-select'),
    tagColorsSettingsButton: getElement<HTMLButtonElement>('tag-colors-settings-button'),
    resetLayoutButton: getElement<HTMLButtonElement>('reset-layout-button'),
    resetPanelStateButton: getElement<HTMLButtonElement>('reset-panel-state-button'),
    layoutDropdownButton: getElement<HTMLButtonElement>('layout-dropdown-button'),
    layoutDropdown: getElement<HTMLElement>('layout-dropdown'),
    panelLauncherButton: getElement<HTMLButtonElement>('panel-launcher-button'),
    panelLauncher: getElement<HTMLElement>('panel-launcher'),
    panelLauncherList: getElement<HTMLElement>('panel-launcher-list'),
    panelLauncherSearch: getElement<HTMLInputElement>('panel-launcher-search'),
    panelLauncherCloseButton: getElement<HTMLButtonElement>('panel-launcher-close'),
    panelHeaderDock: getElement<HTMLElement>('panel-header-dock'),
    globalAqlHeader: getElement<HTMLElement>('global-aql-header'),
    globalAqlToggleButton: getElement<HTMLButtonElement>('global-aql-toggle'),
    commandPaletteButton: getElement<HTMLButtonElement>('command-palette-button'),
    commandPaletteFab: getElement<HTMLButtonElement>('command-palette-fab'),
    commandPalette: getElement<HTMLElement>('command-palette'),
    commandPalettePanel: getElement<HTMLElement>('command-palette-panel'),
    commandPaletteInput: getElement<HTMLInputElement>('command-palette-input'),
    commandPaletteGhost: getElement<HTMLElement>('command-palette-ghost'),
    commandPaletteResults: getElement<HTMLElement>('command-palette-results'),
    commandPaletteSortButton: getElement<HTMLButtonElement>('command-palette-sort'),
    commandPaletteCloseButton: getElement<HTMLButtonElement>('command-palette-close'),
  };
}
