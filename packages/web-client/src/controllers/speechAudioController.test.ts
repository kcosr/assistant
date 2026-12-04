// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../utils/audio', () => {
  class MockTtsAudioPlayer {
    setMuted = vi.fn();
    setEnabled = vi.fn();
    stop = vi.fn();
    stopForBargeIn = vi.fn(() => 0);
    handleIncomingFrame = vi.fn();
    getRemainingPlaybackMs = vi.fn(() => 0);

    constructor(_options: unknown) {}
  }

  return {
    TtsAudioPlayer: MockTtsAudioPlayer,
  };
});

import type { AssistantNativeVoiceBridgeTarget } from './speechAudioController';
import { AssistantNativeVoiceBridge, SpeechAudioController } from './speechAudioController';
import {
  normalizeVoiceSettingsDraft,
  SPEECH_SERVER_URL_ERROR,
  type VoiceSettings,
} from '../utils/voiceSettings';

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

function ensureWebSocketGlobal(): void {
  if (typeof globalThis.WebSocket === 'undefined') {
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = { OPEN: 1 };
  }
}

function createAudioModeSelect(): HTMLSelectElement {
  const select = document.createElement('select');
  for (const value of ['off', 'manual', 'tool', 'response']) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value;
    select.appendChild(option);
  }
  return select;
}

function createVoiceSettingsInputs(): {
  audioModeSelectEl: HTMLSelectElement;
  autoListenCheckboxEl: HTMLInputElement;
  voiceMediaButtonsCheckboxEl: HTMLInputElement;
  localResponseVoiceOnlyCheckboxEl: HTMLInputElement;
  standaloneNotificationPlaybackCheckboxEl: HTMLInputElement;
  notificationTitlePlaybackCheckboxEl: HTMLInputElement;
  speechServerBaseUrlInputEl: HTMLInputElement;
  speechVoiceInputEl: HTMLInputElement;
  speechSynthesisModelInputEl: HTMLInputElement;
  speechRecognitionModelInputEl: HTMLInputElement;
  voiceMicInputSelectEl: HTMLSelectElement;
  voiceRecognitionStartTimeoutInputEl: HTMLInputElement;
  voiceRecognitionCompletionTimeoutInputEl: HTMLInputElement;
  voiceRecognitionEndSilenceInputEl: HTMLInputElement;
  voiceRecognizeStopCommandCheckboxEl: HTMLInputElement;
  voiceRecognitionCueCheckboxEl: HTMLInputElement;
  voiceRecognitionCueGainSliderEl: HTMLInputElement;
  voiceRecognitionCueGainValueEl: HTMLElement;
  voiceStartupPreRollSliderEl: HTMLInputElement;
  voiceStartupPreRollValueEl: HTMLElement;
  voiceTtsGainSliderEl: HTMLInputElement;
  voiceTtsGainValueEl: HTMLElement;
} {
  const voiceMicInputSelectEl = document.createElement('select');
  const defaultOption = document.createElement('option');
  defaultOption.value = '';
  defaultOption.textContent = 'System default';
  voiceMicInputSelectEl.appendChild(defaultOption);
  const voiceTtsGainSliderEl = document.createElement('input');
  voiceTtsGainSliderEl.type = 'range';
  voiceTtsGainSliderEl.min = '25';
  voiceTtsGainSliderEl.max = '500';
  voiceTtsGainSliderEl.step = '1';
  voiceTtsGainSliderEl.value = '100';
  const voiceRecognitionCueGainSliderEl = document.createElement('input');
  voiceRecognitionCueGainSliderEl.type = 'range';
  voiceRecognitionCueGainSliderEl.min = '25';
  voiceRecognitionCueGainSliderEl.max = '500';
  voiceRecognitionCueGainSliderEl.step = '1';
  voiceRecognitionCueGainSliderEl.value = '100';
  const voiceStartupPreRollSliderEl = document.createElement('input');
  voiceStartupPreRollSliderEl.type = 'range';
  voiceStartupPreRollSliderEl.min = '0';
  voiceStartupPreRollSliderEl.max = '4096';
  voiceStartupPreRollSliderEl.step = '1';
  voiceStartupPreRollSliderEl.value = '512';
  return {
    audioModeSelectEl: createAudioModeSelect(),
    autoListenCheckboxEl: document.createElement('input'),
    voiceMediaButtonsCheckboxEl: document.createElement('input'),
    localResponseVoiceOnlyCheckboxEl: document.createElement('input'),
    standaloneNotificationPlaybackCheckboxEl: document.createElement('input'),
    notificationTitlePlaybackCheckboxEl: document.createElement('input'),
    speechServerBaseUrlInputEl: document.createElement('input'),
    speechVoiceInputEl: document.createElement('input'),
    speechSynthesisModelInputEl: document.createElement('input'),
    speechRecognitionModelInputEl: document.createElement('input'),
    voiceMicInputSelectEl,
    voiceRecognitionStartTimeoutInputEl: document.createElement('input'),
    voiceRecognitionCompletionTimeoutInputEl: document.createElement('input'),
    voiceRecognitionEndSilenceInputEl: document.createElement('input'),
    voiceRecognizeStopCommandCheckboxEl: document.createElement('input'),
    voiceRecognitionCueCheckboxEl: document.createElement('input'),
    voiceRecognitionCueGainSliderEl,
    voiceRecognitionCueGainValueEl: document.createElement('span'),
    voiceStartupPreRollSliderEl,
    voiceStartupPreRollValueEl: document.createElement('span'),
    voiceTtsGainSliderEl,
    voiceTtsGainValueEl: document.createElement('span'),
  };
}

function createInitialVoiceSettings(overrides?: Partial<VoiceSettings>): VoiceSettings {
  return {
    voiceRuntimeMode: 'thread',
    realtimeConversationId: '',
    realtimeMuteOnStart: false,
    realtimeSpeakerphone: true,
    realtimeListsInstanceId: 'default',
    audioMode: 'off',
    autoListenEnabled: false,
    mediaButtonsEnabled: false,
    localResponseVoiceOnlyEnabled: false,
    standaloneNotificationPlaybackEnabled: false,
    notificationTitlePlaybackEnabled: false,
    speechServerBaseUrl: 'https://assistant/speech/v1',
    speechRecognitionModel: 'parakeet-local',
    speechSynthesisModel: 'kokoro-local',
    speechVoice: 'af_heart',
    preferredVoiceSessionId: '',
    ttsPreferredSessionOnly: false,
    selectedMicDeviceId: '',
    recognitionStartTimeoutMs: 30000,
    recognitionCompletionTimeoutMs: 60000,
    recognitionEndSilenceMs: 1200,
    recognizeStopCommandEnabled: true,
    ttsGain: 1,
    recognitionCueEnabled: true,
    recognitionCueGain: 1,
    startupPreRollMs: 512,
    ...overrides,
  };
}

function dispatchPointerEvent(
  target: HTMLElement,
  type: string,
  options: { pointerType?: string; button?: number } = {},
): void {
  const event = new Event(type, { bubbles: true }) as PointerEvent;
  Object.defineProperty(event, 'pointerType', { value: options.pointerType ?? 'mouse' });
  Object.defineProperty(event, 'button', { value: options.button ?? 0 });
  target.dispatchEvent(event);
}

describe('AssistantNativeVoiceBridge', () => {
  it('preserves an invalid endpoint draft through unrelated settings and native acknowledgments', () => {
    ensureWebSocketGlobal();
    const inputs = createVoiceSettingsInputs();
    const initialSettings = createInitialVoiceSettings({
      speechServerBaseUrl: 'https://custom/speech/v1',
    });
    const controller = new SpeechAudioController({
      speechFeaturesEnabled: false,
      speechInputController: null,
      micButtonEl: document.createElement('button'),
      ...inputs,
      inputEl: document.createElement('textarea'),
      getSocket: () => null,
      getSessionId: () => 'session-a',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'endpoint-draft-test',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: initialSettings,
      useNativeVoiceRuntime: true,
    });
    inputs.speechServerBaseUrlInputEl.value = 'https://host/v1?token=secret';
    const draft = normalizeVoiceSettingsDraft(initialSettings, {
      speechServerBaseUrl: inputs.speechServerBaseUrlInputEl.value,
      audioMode: 'manual',
      voiceRuntimeMode: 'realtime',
    });
    inputs.speechServerBaseUrlInputEl.setCustomValidity(
      draft.speechServerUrlInvalid ? SPEECH_SERVER_URL_ERROR : '',
    );
    controller.setVoiceSettings(draft.settings);
    controller.setVoiceSettingsFromExternal(draft.settings);
    expect(controller.voiceSettings.audioMode).toBe('manual');
    expect(controller.voiceSettings.voiceRuntimeMode).toBe('realtime');
    expect(controller.voiceSettings.speechServerBaseUrl).toBe('https://custom/speech/v1');
    expect(inputs.speechServerBaseUrlInputEl.value).toBe('https://host/v1?token=secret');
    expect(inputs.speechServerBaseUrlInputEl.validity.customError).toBe(true);
    expect(localStorage.getItem('endpoint-draft-test')).not.toContain('secret');
    inputs.speechServerBaseUrlInputEl.setCustomValidity('');
    controller.setVoiceSettings({
      ...draft.settings,
      speechServerBaseUrl: 'https://fixed/speech/v1',
    });
    expect(inputs.speechServerBaseUrlInputEl.value).toBe('https://fixed/speech/v1');
    localStorage.removeItem('endpoint-draft-test');
  });

  it('calls the direct AssistantNativeVoice bridge when available', async () => {
    const target = {
      setVoiceSettings: vi.fn(),
      setSelectedSession: vi.fn(),
      retargetActiveRecognition: vi.fn(),
      setSessionTitles: vi.fn(),
      setAssistantBaseUrl: vi.fn(),
      playText: vi.fn(),
    };

    const bridge = new AssistantNativeVoiceBridge(() => ({
      AssistantNativeVoice: target,
    }));

    await expect(
      bridge.setVoiceSettings(
        createInitialVoiceSettings({
          audioMode: 'tool',
          autoListenEnabled: true,
        }),
      ),
    ).resolves.toBe(true);
    await expect(
      bridge.setSelectedSession({ panelId: 'panel-1', sessionId: 'session-1' }),
    ).resolves.toBe(true);
    await expect(bridge.retargetActiveRecognition('session-2')).resolves.toBe(true);
    await expect(bridge.setSessionTitles({ 'session-1': 'Daily Assistant' })).resolves.toBe(true);
    await expect(bridge.setAssistantBaseUrl('https://assistant')).resolves.toBe(true);
    expect(
      bridge.playText({
        sessionId: 'session-1',
        text: 'Read this',
        title: 'Daily Assistant',
        sourceEventId: 'turn:1',
      }),
    ).toBe(true);
    expect(target.setVoiceSettings).toHaveBeenCalledWith({
      settings: createInitialVoiceSettings({
        audioMode: 'tool',
        autoListenEnabled: true,
      }),
    });
    expect(target.setSelectedSession).toHaveBeenCalledWith({
      selection: {
        panelId: 'panel-1',
        sessionId: 'session-1',
      },
    });
    expect(target.retargetActiveRecognition).toHaveBeenCalledWith({
      sessionId: 'session-2',
    });
    expect(target.setSessionTitles).toHaveBeenCalledWith({
      sessionTitles: {
        'session-1': 'Daily Assistant',
      },
    });
    expect(target.setAssistantBaseUrl).toHaveBeenCalledWith({ url: 'https://assistant' });
    expect(target.playText).toHaveBeenCalledWith({
      sessionId: 'session-1',
      text: 'Read this',
      title: 'Daily Assistant',
      sourceEventId: 'turn:1',
    });
  });

  it('passes null selected session through the direct bridge', async () => {
    const target = {
      setSelectedSession: vi.fn(),
    };

    const bridge = new AssistantNativeVoiceBridge(() => ({
      AssistantNativeVoice: target,
    }));

    await expect(bridge.setSelectedSession(null)).resolves.toBe(true);
    expect(target.setSelectedSession).toHaveBeenCalledWith({ selection: null });
  });

  it('calls the Capacitor plugin bridge surface with the final contract methods', async () => {
    const target = {
      setVoiceSettings: vi.fn(),
      setSelectedSession: vi.fn(),
      retargetActiveRecognition: vi.fn(),
      setSessionTitles: vi.fn(),
      setAssistantBaseUrl: vi.fn(),
    };

    const bridge = new AssistantNativeVoiceBridge(() => ({
      Capacitor: {
        Plugins: {
          AssistantNativeVoice: target,
        },
      },
    }));

    const settings = createInitialVoiceSettings({ mediaButtonsEnabled: true });
    await expect(bridge.setVoiceSettings(settings)).resolves.toBe(true);
    await expect(bridge.setSelectedSession(null)).resolves.toBe(true);
    await expect(bridge.retargetActiveRecognition(null)).resolves.toBe(true);
    await expect(bridge.setSessionTitles({ 'session-1': 'Daily Assistant' })).resolves.toBe(true);
    await expect(bridge.setAssistantBaseUrl('https://assistant')).resolves.toBe(true);
    expect(target.setVoiceSettings).toHaveBeenCalledWith({
      settings,
    });
    expect(target.setSelectedSession).toHaveBeenCalledWith({ selection: null });
    expect(target.retargetActiveRecognition).toHaveBeenCalledWith({ sessionId: null });
    expect(target.setSessionTitles).toHaveBeenCalledWith({
      sessionTitles: {
        'session-1': 'Daily Assistant',
      },
    });
    expect(target.setAssistantBaseUrl).toHaveBeenCalledWith({ url: 'https://assistant' });
  });

  it('does not support alternate plugin names', async () => {
    const legacyTarget = {
      setVoiceSettings: vi.fn(),
    };

    const plugins: { AssistantNativeVoice?: AssistantNativeVoiceBridgeTarget } & Record<
      string,
      unknown
    > = {};
    plugins['AssistantVoice'] = legacyTarget;

    const bridge = new AssistantNativeVoiceBridge(() => ({
      Capacitor: {
        Plugins: plugins,
      },
    }));

    await expect(bridge.setVoiceSettings(createInitialVoiceSettings())).resolves.toBe(false);
    expect(legacyTarget.setVoiceSettings).not.toHaveBeenCalled();
  });

  it('returns false when no native voice bridge is installed', async () => {
    const bridge = new AssistantNativeVoiceBridge(() => ({}));

    await expect(bridge.setVoiceSettings(createInitialVoiceSettings())).resolves.toBe(false);
    await expect(bridge.setSelectedSession(null)).resolves.toBe(false);
    await expect(bridge.setSessionTitles({ 'session-1': 'Daily Assistant' })).resolves.toBe(false);
  });

  it('returns false when an async native setter rejects', async () => {
    const target = {
      setVoiceSettings: vi.fn(async () => {
        throw new Error('boom');
      }),
    };
    const bridge = new AssistantNativeVoiceBridge(() => ({
      AssistantNativeVoice: target,
    }));

    await expect(bridge.setVoiceSettings(createInitialVoiceSettings())).resolves.toBe(false);
  });

  it('waits for an async native setter to resolve successfully', async () => {
    let resolveCall!: () => void;
    const target = {
      setAssistantBaseUrl: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveCall = resolve;
          }),
      ),
    };
    const bridge = new AssistantNativeVoiceBridge(() => ({
      AssistantNativeVoice: target,
    }));

    const result = bridge.setAssistantBaseUrl('https://assistant');
    await Promise.resolve();
    expect(target.setAssistantBaseUrl).toHaveBeenCalledWith({ url: 'https://assistant' });
    resolveCall();

    await expect(result).resolves.toBe(true);
  });

  it('supports native state queries, listeners, and control methods', async () => {
    const remove = vi.fn();
    const target = {
      getState: vi.fn(async () => ({ state: 'listening' })),
      listInputDevices: vi.fn(async () => [{ id: '7', label: 'USB mic [id:7]' }]),
      skipCurrentPlayback: vi.fn(),
      stopCurrentInteraction: vi.fn(),
      startManualListen: vi.fn(),
      addListener: vi.fn((_eventName: string, _listener: (payload: unknown) => void) => ({
        remove,
      })),
    };

    const bridge = new AssistantNativeVoiceBridge(() => ({
      AssistantNativeVoice: target,
    }));

    const state = await bridge.getState();
    const inputDevices = await bridge.listInputDevices();
    const offState = bridge.addStateChangedListener(() => {});
    const offVoiceSettings = bridge.addVoiceSettingsChangedListener(() => {});
    const offError = bridge.addRuntimeErrorListener(() => {});

    expect(state).toEqual({ state: 'listening' });
    expect(inputDevices).toEqual([{ id: '7', label: 'USB mic [id:7]' }]);
    expect(bridge.skipCurrentPlayback()).toBe(true);
    expect(bridge.stopCurrentInteraction()).toBe(true);
    expect(bridge.startManualListen('session-a')).toBe(true);
    expect(target.skipCurrentPlayback).toHaveBeenCalledTimes(1);
    expect(target.stopCurrentInteraction).toHaveBeenCalledTimes(1);
    expect(target.startManualListen).toHaveBeenCalledWith({ sessionId: 'session-a' });
    expect(target.addListener).toHaveBeenCalledTimes(3);
    expect(target.addListener).toHaveBeenCalledWith('voiceSettingsChanged', expect.any(Function));

    offState?.();
    offVoiceSettings?.();
    offError?.();
    expect(remove).toHaveBeenCalledTimes(3);
  });

  it('accepts validated list targets from native notification taps', () => {
    const target = {
      addListener: vi.fn((_eventName: string, _listener: (payload: unknown) => void) => ({
        remove: vi.fn(),
      })),
    };
    const bridge = new AssistantNativeVoiceBridge(() => ({ AssistantNativeVoice: target }));
    const openTarget = vi.fn();
    const unsubscribe = bridge.addOpenNotificationTargetListener(openTarget);
    const [eventName, listener] = target.addListener.mock.calls[0]!;
    expect(eventName).toBe('openNotificationTarget');
    listener({ type: 'list_item', instanceId: 'work', listId: 'today' });
    listener({ type: 'list_item', instanceId: 'work', listId: 'today', itemId: 'task-1' });
    expect(openTarget).toHaveBeenCalledTimes(1);
    expect(openTarget).toHaveBeenCalledWith({
      type: 'list_item',
      instanceId: 'work',
      listId: 'today',
      itemId: 'task-1',
    });
    unsubscribe?.();
  });

  it('populates native mic input options and persists selection changes', async () => {
    ensureWebSocketGlobal();

    const nativeVoiceBridge = {
      listInputDevices: vi.fn(async () => [
        { id: '7', label: 'USB mic [id:7]' },
        { id: '11', label: 'Bluetooth headset mic [id:11]' },
      ]),
    } as unknown as AssistantNativeVoiceBridge;

    const inputs = createVoiceSettingsInputs();
    const controller = new SpeechAudioController({
      speechFeaturesEnabled: false,
      speechInputController: null,
      micButtonEl: document.createElement('button'),
      ...inputs,
      inputEl: document.createElement('textarea'),
      getSocket: () => null,
      getSessionId: () => 'session-a',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
      useNativeVoiceRuntime: true,
      nativeVoiceBridge,
    });

    controller.attach();
    await controller.refreshNativeInputDevices();

    expect(inputs.voiceMicInputSelectEl.options).toHaveLength(3);
    expect(inputs.voiceMicInputSelectEl.options[1]?.value).toBe('7');
    expect(inputs.voiceMicInputSelectEl.options[2]?.value).toBe('11');
    expect(inputs.localResponseVoiceOnlyCheckboxEl.checked).toBe(false);
    expect(inputs.localResponseVoiceOnlyCheckboxEl.disabled).toBe(false);

    controller.setVoiceSettings({
      ...controller.voiceSettings,
      selectedMicDeviceId: '11',
      localResponseVoiceOnlyEnabled: true,
    });

    expect(controller.voiceSettings.selectedMicDeviceId).toBe('11');
    expect(controller.voiceSettings.localResponseVoiceOnlyEnabled).toBe(true);
    expect(inputs.voiceMicInputSelectEl.value).toBe('11');
    expect(inputs.localResponseVoiceOnlyCheckboxEl.checked).toBe(true);
    expect(JSON.parse(localStorage.getItem('test-voice-settings') ?? '{}')).toMatchObject({
      selectedMicDeviceId: '11',
      localResponseVoiceOnlyEnabled: true,
    });
  });

  it.each([true, false])(
    'syncs headset control with native runtime %s',
    (useNativeVoiceRuntime) => {
      ensureWebSocketGlobal();
      const inputs = createVoiceSettingsInputs();
      const controller = new SpeechAudioController({
        speechFeaturesEnabled: false,
        speechInputController: null,
        micButtonEl: document.createElement('button'),
        ...inputs,
        inputEl: document.createElement('textarea'),
        getSocket: () => null,
        getSessionId: () => 'session-a',
        setStatus: vi.fn(),
        setTtsStatus: vi.fn(),
        sendUserText: vi.fn(),
        updateInputPresentation: vi.fn(),
        sendModesUpdate: vi.fn(),
        supportsAudioOutput: () => true,
        isOutputActive: () => false,
        updateScrollButtonVisibility: vi.fn(),
        voiceSettingsStorageKey: 'test-voice-settings',
        continuousListeningLongPressMs: 250,
        initialVoiceSettings: createInitialVoiceSettings({ mediaButtonsEnabled: true }),
        useNativeVoiceRuntime,
        nativeVoiceBridge: {} as AssistantNativeVoiceBridge,
      });
      controller.attach();
      expect(inputs.voiceMediaButtonsCheckboxEl.checked).toBe(true);
      expect(inputs.voiceMediaButtonsCheckboxEl.disabled).toBe(!useNativeVoiceRuntime);

      const handler = vi.fn();
      controller.setVoiceSettingsChangeHandler(handler);
      for (const enabled of [false, true]) {
        controller.setVoiceSettings({ ...controller.voiceSettings, mediaButtonsEnabled: enabled });
        expect(inputs.voiceMediaButtonsCheckboxEl.checked).toBe(enabled);
        expect(handler).toHaveBeenLastCalledWith(
          expect.objectContaining({ mediaButtonsEnabled: enabled }),
        );
        expect(
          JSON.parse(localStorage.getItem('test-voice-settings') ?? '{}').mediaButtonsEnabled,
        ).toBe(enabled);
      }
      expect(handler).toHaveBeenCalledTimes(2);
    },
  );

  it('syncs the native tts gain slider and persists gain changes', () => {
    ensureWebSocketGlobal();

    const inputs = createVoiceSettingsInputs();
    const controller = new SpeechAudioController({
      speechFeaturesEnabled: false,
      speechInputController: null,
      micButtonEl: document.createElement('button'),
      ...inputs,
      inputEl: document.createElement('textarea'),
      getSocket: () => null,
      getSessionId: () => 'session-a',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
      useNativeVoiceRuntime: true,
      nativeVoiceBridge: {} as AssistantNativeVoiceBridge,
    });

    controller.attach();
    controller.setVoiceSettings({
      ...controller.voiceSettings,
      ttsGain: 1.75,
    });

    expect(controller.voiceSettings.ttsGain).toBe(1.75);
    expect(inputs.voiceTtsGainSliderEl.value).toBe('175');
    expect(inputs.voiceTtsGainValueEl.textContent).toBe('175%');
    expect(JSON.parse(localStorage.getItem('test-voice-settings') ?? '{}')).toMatchObject({
      ttsGain: 1.75,
    });
  });

  it('syncs the native recognition cue controls and persists cue changes', () => {
    ensureWebSocketGlobal();

    const inputs = createVoiceSettingsInputs();
    const controller = new SpeechAudioController({
      speechFeaturesEnabled: false,
      speechInputController: null,
      micButtonEl: document.createElement('button'),
      ...inputs,
      inputEl: document.createElement('textarea'),
      getSocket: () => null,
      getSessionId: () => 'session-a',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
      useNativeVoiceRuntime: true,
      nativeVoiceBridge: {} as AssistantNativeVoiceBridge,
    });

    controller.attach();
    controller.setVoiceSettings({
      ...controller.voiceSettings,
      recognitionCueEnabled: false,
      recognitionCueGain: 1.75,
    });

    expect(controller.voiceSettings.recognitionCueEnabled).toBe(false);
    expect(controller.voiceSettings.recognitionCueGain).toBe(1.75);
    expect(inputs.voiceRecognitionCueCheckboxEl.checked).toBe(false);
    expect(inputs.voiceRecognitionCueGainSliderEl.value).toBe('175');
    expect(inputs.voiceRecognitionCueGainValueEl.textContent).toBe('175%');
    expect(inputs.voiceRecognitionCueGainSliderEl.disabled).toBe(true);
    expect(JSON.parse(localStorage.getItem('test-voice-settings') ?? '{}')).toMatchObject({
      recognitionCueEnabled: false,
      recognitionCueGain: 1.75,
    });
  });

  it('syncs the native startup pre-roll control and persists changes', () => {
    ensureWebSocketGlobal();

    const inputs = createVoiceSettingsInputs();
    const controller = new SpeechAudioController({
      speechFeaturesEnabled: false,
      speechInputController: null,
      micButtonEl: document.createElement('button'),
      ...inputs,
      inputEl: document.createElement('textarea'),
      getSocket: () => null,
      getSessionId: () => 'session-a',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
      useNativeVoiceRuntime: true,
      nativeVoiceBridge: {} as AssistantNativeVoiceBridge,
    });

    controller.attach();
    controller.setVoiceSettings({
      ...controller.voiceSettings,
      startupPreRollMs: 768,
    });

    expect(controller.voiceSettings.startupPreRollMs).toBe(768);
    expect(inputs.voiceStartupPreRollSliderEl.value).toBe('768');
    expect(inputs.voiceStartupPreRollValueEl.textContent).toBe('768 ms');
    expect(JSON.parse(localStorage.getItem('test-voice-settings') ?? '{}')).toMatchObject({
      startupPreRollMs: 768,
    });
  });

  it('skips rewriting mic input options when the native device list is unchanged', async () => {
    ensureWebSocketGlobal();

    const nativeDevices = [
      { id: '7', label: 'USB mic [id:7]' },
      { id: '11', label: 'Bluetooth headset mic [id:11]' },
    ];
    const nativeVoiceBridge = {
      listInputDevices: vi.fn(async () => nativeDevices),
    } as unknown as AssistantNativeVoiceBridge;

    const inputs = createVoiceSettingsInputs();
    const replaceChildrenSpy = vi.spyOn(inputs.voiceMicInputSelectEl, 'replaceChildren');
    const controller = new SpeechAudioController({
      speechFeaturesEnabled: false,
      speechInputController: null,
      micButtonEl: document.createElement('button'),
      ...inputs,
      inputEl: document.createElement('textarea'),
      getSocket: () => null,
      getSessionId: () => 'session-a',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
      useNativeVoiceRuntime: true,
      nativeVoiceBridge,
    });

    await controller.refreshNativeInputDevices();
    replaceChildrenSpy.mockClear();
    await controller.refreshNativeInputDevices();

    expect(replaceChildrenSpy).not.toHaveBeenCalled();
  });
});

describe('SpeechAudioController.cancelAllActiveOperations', () => {
  it('does not remove pending assistant bubble that already contains tool output', () => {
    ensureWebSocketGlobal();

    const chatLogEl = document.createElement('div');
    document.body.appendChild(chatLogEl);

    const pendingBubble = document.createElement('div');
    pendingBubble.className = 'message assistant';
    pendingBubble.dataset['typing'] = 'true';

    const toolBlock = document.createElement('div');
    toolBlock.className = 'tool-output-block';
    pendingBubble.appendChild(toolBlock);

    const typingIndicator = document.createElement('span');
    typingIndicator.className = 'typing-indicator';
    pendingBubble.appendChild(typingIndicator);

    chatLogEl.appendChild(pendingBubble);

    const send = vi.fn();
    const socket = { readyState: WebSocket.OPEN, send } as unknown as WebSocket;

    let pending: HTMLDivElement | null = pendingBubble;

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: false,
      speechInputController: null,
      micButtonEl: document.createElement('button'),
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => pending,
      setPendingAssistantBubble: (bubble) => {
        pending = bubble;
      },
      getSocket: () => socket,
      getSessionId: () => 'session-a',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => false,
      isOutputActive: () => true,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
    });

    const cancelled = controller.cancelAllActiveOperations();
    expect(cancelled).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(chatLogEl.contains(pendingBubble)).toBe(true);
    expect(pending).toBeNull();
  });

  it('removes an empty pending assistant bubble on cancel', () => {
    ensureWebSocketGlobal();

    const chatLogEl = document.createElement('div');
    document.body.appendChild(chatLogEl);

    const pendingBubble = document.createElement('div');
    pendingBubble.className = 'message assistant';
    pendingBubble.dataset['typing'] = 'true';

    const typingIndicator = document.createElement('span');
    typingIndicator.className = 'typing-indicator';
    pendingBubble.appendChild(typingIndicator);

    chatLogEl.appendChild(pendingBubble);

    const send = vi.fn();
    const socket = { readyState: WebSocket.OPEN, send } as unknown as WebSocket;

    let pending: HTMLDivElement | null = pendingBubble;

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: false,
      speechInputController: null,
      micButtonEl: document.createElement('button'),
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => pending,
      setPendingAssistantBubble: (bubble) => {
        pending = bubble;
      },
      getSocket: () => socket,
      getSessionId: () => 'session-a',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => false,
      isOutputActive: () => true,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
    });

    const cancelled = controller.cancelAllActiveOperations();
    expect(cancelled).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(chatLogEl.contains(pendingBubble)).toBe(false);
    expect(pending).toBeNull();
  });

  it('sends output cancel when TTS is playing without active text streaming', () => {
    ensureWebSocketGlobal();

    const send = vi.fn();
    const socket = { readyState: WebSocket.OPEN, send } as unknown as WebSocket;
    const stopForBargeIn = vi.fn(() => 123);

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: false,
      speechInputController: null,
      micButtonEl: document.createElement('button'),
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getSocket: () => socket,
      getSessionId: () => 'session-a',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => false,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
    });

    const controllerState = controller as unknown as {
      ttsPlayer: { stopForBargeIn: () => number } | null;
      isTtsPlaying: boolean;
    };
    controllerState.ttsPlayer = { stopForBargeIn };
    controllerState.isTtsPlaying = true;

    const cancelled = controller.cancelAllActiveOperations();
    expect(cancelled).toBe(true);
    expect(stopForBargeIn).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(send.mock.calls[0]?.[0] as string) as {
      type: string;
      action: string;
      target: string;
      sessionId: string;
      audioEndMs: number;
    };
    expect(payload).toMatchObject({
      type: 'control',
      action: 'cancel',
      target: 'output',
      sessionId: 'session-a',
      audioEndMs: 123,
    });
  });
});

describe('SpeechAudioController.micButtonState', () => {
  it('toggles the stop state when streaming output', () => {
    let isStreaming = true;
    const micButton = document.createElement('button');

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController: null,
      micButtonEl: micButton,
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => null,
      getSessionId: () => null,
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => false,
      isOutputActive: () => isStreaming,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
    });

    controller.syncMicButtonState();
    expect(micButton.classList.contains('stopping')).toBe(true);
    expect(micButton.getAttribute('aria-label')).toBe('Stop output');

    isStreaming = false;
    controller.syncMicButtonState();
    expect(micButton.classList.contains('stopping')).toBe(false);
    expect(micButton.getAttribute('aria-label')).toBe('Voice input');
  });

  it('clears stale stop and interrupting classes on connection cleanup', () => {
    const micButton = document.createElement('button');
    micButton.classList.add('stopping', 'interrupting', 'recording');

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController: null,
      micButtonEl: micButton,
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => null,
      getSessionId: () => null,
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => false,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
    });

    controller.onConnectionLostCleanup();

    expect(micButton.classList.contains('recording')).toBe(false);
    expect(micButton.classList.contains('interrupting')).toBe(false);
    expect(micButton.classList.contains('stopping')).toBe(false);
    expect(micButton.getAttribute('aria-label')).toBe('Voice input');
  });

  it('notifies listeners when audio mode changes', () => {
    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController: null,
      micButtonEl: document.createElement('button'),
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => null,
      getSessionId: () => null,
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
    });
    const handler = vi.fn();

    controller.setVoiceSettingsChangeHandler(handler);
    controller.setAudioMode('response');
    controller.setAudioMode('off');

    expect(handler).toHaveBeenNthCalledWith(1, expect.objectContaining({ audioMode: 'response' }));
    expect(handler).toHaveBeenNthCalledWith(2, expect.objectContaining({ audioMode: 'off' }));
  });

  it('notifies listeners when auto-listen changes and persists the value', () => {
    const autoListenCheckbox = document.createElement('input');
    autoListenCheckbox.type = 'checkbox';
    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController: null,
      micButtonEl: document.createElement('button'),
      audioModeSelectEl: createAudioModeSelect(),
      autoListenCheckboxEl: autoListenCheckbox,
      voiceMediaButtonsCheckboxEl: document.createElement('input'),
      localResponseVoiceOnlyCheckboxEl: document.createElement('input'),
      standaloneNotificationPlaybackCheckboxEl: document.createElement('input'),
      notificationTitlePlaybackCheckboxEl: document.createElement('input'),
      speechServerBaseUrlInputEl: document.createElement('input'),
      speechVoiceInputEl: document.createElement('input'),
      speechSynthesisModelInputEl: document.createElement('input'),
      speechRecognitionModelInputEl: document.createElement('input'),
      voiceMicInputSelectEl: document.createElement('select'),
      voiceRecognitionStartTimeoutInputEl: document.createElement('input'),
      voiceRecognitionCompletionTimeoutInputEl: document.createElement('input'),
      voiceRecognitionEndSilenceInputEl: document.createElement('input'),
      voiceRecognizeStopCommandCheckboxEl: document.createElement('input'),
      voiceRecognitionCueCheckboxEl: document.createElement('input'),
      voiceRecognitionCueGainSliderEl: document.createElement('input'),
      voiceRecognitionCueGainValueEl: document.createElement('span'),
      voiceStartupPreRollSliderEl: document.createElement('input'),
      voiceStartupPreRollValueEl: document.createElement('span'),
      voiceTtsGainSliderEl: document.createElement('input'),
      voiceTtsGainValueEl: document.createElement('span'),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => null,
      getSessionId: () => null,
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
    });
    const handler = vi.fn();

    controller.setVoiceSettingsChangeHandler(handler);
    controller.setAutoListenEnabled(true);
    controller.setAutoListenEnabled(false);

    expect(handler).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ autoListenEnabled: true }),
    );
    expect(handler).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ autoListenEnabled: false }),
    );
    expect(JSON.parse(localStorage.getItem('test-voice-settings') ?? '{}')).toMatchObject({
      autoListenEnabled: false,
    });
    expect(autoListenCheckbox.checked).toBe(false);
  });

  it('uses native speaking and listening states for the mic button when native voice runtime is active', () => {
    const micButton = document.createElement('button');
    micButton.innerHTML =
      '<svg class="mic-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"></svg>';
    const bridge = new AssistantNativeVoiceBridge(() => ({
      AssistantNativeVoice: {
        startManualListen: vi.fn(),
        stopCurrentInteraction: vi.fn(),
      },
    }));

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController: null,
      micButtonEl: micButton,
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => null,
      getSessionId: () => null,
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => true,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
      useNativeVoiceRuntime: true,
      nativeVoiceBridge: bridge,
    });

    controller.setAudioMode('tool');
    controller.setNativeRuntimeState('speaking');

    expect(micButton.classList.contains('native-speaking')).toBe(true);
    expect(micButton.classList.contains('stopping')).toBe(false);
    expect(micButton.getAttribute('aria-label')).toBe('Stop playback');
    expect(micButton.querySelector<SVGElement>('.mic-icon')?.dataset['mode']).toBe('speaker');

    controller.setNativeRuntimeState('listening');

    expect(micButton.classList.contains('native-listening')).toBe(true);
    expect(micButton.classList.contains('stopping')).toBe(true);
    expect(micButton.getAttribute('aria-label')).toBe('Stop listening');
    expect(micButton.querySelector<SVGElement>('.mic-icon')?.dataset['mode']).toBe('stop');
  });

  it('prefers the stop icon once native listening starts even if playback cleanup is still finishing', () => {
    const micButton = document.createElement('button');
    micButton.innerHTML =
      '<svg class="mic-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"></svg>';
    const bridge = new AssistantNativeVoiceBridge(() => ({
      AssistantNativeVoice: {
        startManualListen: vi.fn(),
        stopCurrentInteraction: vi.fn(),
      },
    }));

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController: null,
      micButtonEl: micButton,
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => null,
      getSessionId: () => null,
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => true,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
      useNativeVoiceRuntime: true,
      nativeVoiceBridge: bridge,
    });

    controller.setAudioMode('tool');
    (controller as unknown as { ttsPlayer: object | null }).ttsPlayer = {};
    controller.setNativeRuntimeState('listening');

    expect(micButton.classList.contains('native-listening')).toBe(true);
    expect(micButton.classList.contains('stopping')).toBe(true);
    expect(micButton.querySelector<SVGElement>('.mic-icon')?.dataset['mode']).toBe('stop');
  });

  it('uses a stop-only chat button for native mobile output control', () => {
    let isOutputActive = false;
    const micButton = document.createElement('button');
    micButton.innerHTML =
      '<svg class="mic-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"></svg>';

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController: null,
      micButtonEl: micButton,
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => null,
      getSessionId: () => 'session-1',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => isOutputActive,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      buttonMode: 'stop-only',
      initialVoiceSettings: createInitialVoiceSettings(),
      useNativeVoiceRuntime: true,
      nativeVoiceBridge: new AssistantNativeVoiceBridge(() => ({
        AssistantNativeVoice: {
          stopCurrentInteraction: vi.fn(),
        },
      })),
    });

    controller.attach();
    expect(micButton.classList.contains('stop-only')).toBe(true);
    expect(micButton.classList.contains('stop-only-hidden')).toBe(true);
    expect(micButton.disabled).toBe(true);
    expect(micButton.getAttribute('aria-hidden')).toBe('true');
    expect(micButton.getAttribute('aria-label')).toBe('No active turn');
    expect(micButton.querySelector<SVGElement>('.mic-icon')?.dataset['mode']).toBe('stop');

    isOutputActive = true;
    controller.syncMicButtonState();
    expect(micButton.classList.contains('stop-only-active')).toBe(true);
    expect(micButton.classList.contains('stop-only-hidden')).toBe(false);
    expect(micButton.disabled).toBe(false);
    expect(micButton.getAttribute('aria-hidden')).toBe('false');
    expect(micButton.getAttribute('aria-label')).toBe('Stop turn');
    expect(micButton.querySelector<SVGElement>('.mic-icon')?.dataset['mode']).toBe('stop');
  });
});

describe('SpeechAudioController.nativeFabControl', () => {
  it('starts native voice and routes the speaking FAB to skip while listening uses stop', async () => {
    const startManualListen = vi.fn();
    const skipCurrentPlayback = vi.fn();
    const stopCurrentInteraction = vi.fn();
    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController: null,
      micButtonEl: document.createElement('button'),
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => null,
      getSessionId: () => 'session-123',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings({ audioMode: 'tool' }),
      useNativeVoiceRuntime: true,
      nativeVoiceBridge: new AssistantNativeVoiceBridge(() => ({
        AssistantNativeVoice: {
          startManualListen,
          skipCurrentPlayback,
          stopCurrentInteraction,
        },
      })),
    });

    controller.setAudioMode('tool');
    await expect(controller.startVoiceFromFab()).resolves.toBe(true);
    expect(startManualListen).toHaveBeenCalledWith({ sessionId: 'session-123' });

    controller.setNativeRuntimeState('speaking');
    expect(controller.getVoiceFabState()).toEqual({ enabled: true, mode: 'speaking' });
    expect(controller.stopVoiceFromFab()).toBe(true);
    expect(skipCurrentPlayback).toHaveBeenCalledTimes(1);
    expect(stopCurrentInteraction).not.toHaveBeenCalled();

    controller.setNativeRuntimeState('listening');
    expect(controller.getVoiceFabState()).toEqual({ enabled: true, mode: 'listening' });
    expect(controller.isNativeListeningActive()).toBe(true);
    expect(controller.stopVoiceFromFab()).toBe(true);
    expect(stopCurrentInteraction).toHaveBeenCalledTimes(1);
  });

  it('uses an explicit selected session for the floating button helpers', async () => {
    const startManualListen = vi.fn();
    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController: null,
      micButtonEl: document.createElement('button'),
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => null,
      getSessionId: () => 'session-bound-panel',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings({ audioMode: 'tool' }),
      useNativeVoiceRuntime: true,
      nativeVoiceBridge: new AssistantNativeVoiceBridge(() => ({
        AssistantNativeVoice: {
          startManualListen,
        },
      })),
    });

    controller.setAudioMode('tool');

    await expect(controller.startVoiceFromFabForSession('session-selected')).resolves.toBe(true);
    expect(startManualListen).toHaveBeenCalledWith({ sessionId: 'session-selected' });
    expect(controller.getVoiceFabStateForSession('session-selected')).toEqual({
      enabled: true,
      mode: 'idle',
    });
  });
});

describe('SpeechAudioController.longPress', () => {
  it('arms continuous listening when the long-press threshold is reached', async () => {
    ensureWebSocketGlobal();
    vi.useFakeTimers();

    const micButton = document.createElement('button');
    const speechInputController = {
      isActive: false,
      isMobile: false,
      start: vi.fn(),
      stop: vi.fn(),
    };
    const socket = { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket;

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController,
      micButtonEl: micButton,
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => socket,
      getSessionId: () => null,
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => false,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
    });

    controller.attach();

    dispatchPointerEvent(micButton, 'pointerdown', { pointerType: 'touch', button: 0 });
    vi.advanceTimersByTime(249);
    await Promise.resolve();
    expect(speechInputController.start).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    await Promise.resolve();
    expect(speechInputController.start).toHaveBeenCalledTimes(1);

    dispatchPointerEvent(micButton, 'pointerup', { pointerType: 'touch', button: 0 });
    expect(speechInputController.stop).not.toHaveBeenCalled();

    vi.useRealTimers();
  });
});

describe('SpeechAudioController.startPushToTalk', () => {
  it('delegates manual listen to the native voice runtime when enabled', async () => {
    const startManualListen = vi.fn();
    const bridge = new AssistantNativeVoiceBridge(() => ({
      AssistantNativeVoice: {
        startManualListen,
      },
    }));

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController: null,
      micButtonEl: document.createElement('button'),
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => null,
      getSessionId: () => 'session-a',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings({ audioMode: 'tool' }),
      useNativeVoiceRuntime: true,
      nativeVoiceBridge: bridge,
    });

    await controller.startPushToTalk();

    expect(startManualListen).toHaveBeenCalledTimes(1);
    expect(startManualListen).toHaveBeenCalledWith({ sessionId: 'session-a' });
  });

  it('auto-submits final speech text on desktop', async () => {
    ensureWebSocketGlobal();

    let callbacks:
      | {
          onPartial: (text: string) => void;
          onFinal: (text: string) => void;
          onError: (error: unknown) => void;
          onEnd: () => void;
        }
      | undefined;

    const speechInputController = {
      isActive: false,
      isMobile: false,
      start: (options: {
        onPartial: (text: string) => void;
        onFinal: (text: string) => void;
        onError: (error: unknown) => void;
        onEnd: () => void;
      }) => {
        callbacks = options;
      },
      stop: vi.fn(),
    };

    const sendUserText = vi.fn();
    const socket = { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket;

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController,
      micButtonEl: document.createElement('button'),
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => socket,
      getSessionId: () => 'session-a',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText,
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => false,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
    });

    await controller.startPushToTalk();

    expect(callbacks).toBeDefined();
    callbacks?.onFinal('hello world');

    expect(sendUserText).toHaveBeenCalledWith('hello world');
  });

  it('does not submit when stopped manually', async () => {
    ensureWebSocketGlobal();

    let callbacks:
      | {
          onPartial: (text: string) => void;
          onFinal: (text: string) => void;
          onError: (error: unknown) => void;
          onEnd: () => void;
        }
      | undefined;

    const speechInputController = {
      isActive: false,
      isMobile: false,
      start: (options: {
        onPartial: (text: string) => void;
        onFinal: (text: string) => void;
        onError: (error: unknown) => void;
        onEnd: () => void;
      }) => {
        callbacks = options;
      },
      stop: vi.fn(),
    };

    const sendUserText = vi.fn();
    const socket = { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket;

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController,
      micButtonEl: document.createElement('button'),
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => socket,
      getSessionId: () => 'session-a',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText,
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => false,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
    });

    await controller.startPushToTalk();
    controller.stopPushToTalk();

    callbacks?.onFinal('should not send');
    callbacks?.onEnd();

    expect(sendUserText).not.toHaveBeenCalled();
  });

  it('disables speech input when permission is denied', async () => {
    ensureWebSocketGlobal();

    let callbacks:
      | {
          onPartial: (text: string) => void;
          onFinal: (text: string) => void;
          onError: (error: unknown) => void;
          onEnd: () => void;
        }
      | undefined;

    const speechInputController = {
      isActive: false,
      isMobile: false,
      start: (options: {
        onPartial: (text: string) => void;
        onFinal: (text: string) => void;
        onError: (error: unknown) => void;
        onEnd: () => void;
      }) => {
        callbacks = options;
      },
      stop: vi.fn(),
    };

    const micButton = document.createElement('button');
    const socket = { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket;

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController,
      micButtonEl: micButton,
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => socket,
      getSessionId: () => 'session-a',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => false,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
    });

    await controller.startPushToTalk();

    expect(callbacks).toBeDefined();
    callbacks?.onError(new Error('Speech recognition error: not-allowed'));
    callbacks?.onEnd();

    expect(micButton.disabled).toBe(true);
    expect(micButton.getAttribute('title')).toMatch(/microphone permissions/i);
    expect(controller.hasSpeechInput).toBe(false);
  });

  it('keeps the mic button enabled in manual audio mode for explicit input', () => {
    const micButton = document.createElement('button');
    micButton.innerHTML =
      '<svg class="mic-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"></svg>';
    const speechInputController = {
      isActive: false,
      start: vi.fn(),
      stop: vi.fn(),
    };

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController: speechInputController as any,
      micButtonEl: micButton,
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => null,
      getSessionId: () => null,
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
    });

    controller.setAudioMode('manual');
    controller.syncMicButtonState();

    expect(micButton.disabled).toBe(false);
    expect(micButton.getAttribute('aria-label')).toBe('Voice input');
  });

  it('keeps the mic button enabled after leaving manual audio mode', () => {
    const micButton = document.createElement('button');
    micButton.innerHTML =
      '<svg class="mic-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"></svg>';
    const speechInputController = {
      isActive: false,
      start: vi.fn(),
      stop: vi.fn(),
    };

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController: speechInputController as any,
      micButtonEl: micButton,
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => null,
      getSessionId: () => null,
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
    });

    controller.setAudioMode('manual');
    controller.syncMicButtonState();
    expect(micButton.disabled).toBe(false);

    controller.setAudioMode('tool');
    controller.syncMicButtonState();

    expect(micButton.disabled).toBe(false);
    expect(micButton.getAttribute('aria-label')).toBe('Voice input');
  });

  it('re-enables the mic button during manual native playback so tapping can stop speech', () => {
    const micButton = document.createElement('button');
    micButton.innerHTML =
      '<svg class="mic-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"></svg>';
    let isOutputActive = false;
    const bridge = new AssistantNativeVoiceBridge(() => ({
      AssistantNativeVoice: {
        startManualListen: vi.fn(),
        stopCurrentInteraction: vi.fn(),
      },
    }));

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController: null,
      micButtonEl: micButton,
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => null,
      getSessionId: () => null,
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => isOutputActive,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      useNativeVoiceRuntime: true,
      nativeVoiceBridge: bridge,
      initialVoiceSettings: createInitialVoiceSettings({ audioMode: 'manual' }),
    });

    controller.syncMicButtonState();
    expect(micButton.disabled).toBe(false);

    isOutputActive = true;
    controller.setNativeRuntimeState('speaking');

    expect(micButton.disabled).toBe(false);
    expect(micButton.getAttribute('aria-label')).toBe('Stop playback');
  });

  it('keeps the mic button enabled on attach when native voice runtime is available', () => {
    const micButton = document.createElement('button');
    const bridge = new AssistantNativeVoiceBridge(() => ({
      AssistantNativeVoice: {
        startManualListen: vi.fn(),
        stopCurrentInteraction: vi.fn(),
      },
    }));

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController: null,
      micButtonEl: micButton,
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => null,
      getSessionId: () => null,
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      useNativeVoiceRuntime: true,
      nativeVoiceBridge: bridge,
      initialVoiceSettings: createInitialVoiceSettings({ audioMode: 'tool' }),
    });

    controller.attach();

    expect(micButton.disabled).toBe(false);
    expect(micButton.getAttribute('aria-label')).toBe('Voice input');
  });

  it('notifies listeners when switching to manual mode', () => {
    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController: null,
      micButtonEl: document.createElement('button'),
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => null,
      getSessionId: () => null,
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      initialVoiceSettings: createInitialVoiceSettings(),
    });
    const handler = vi.fn();

    controller.setVoiceSettingsChangeHandler(handler);
    controller.setAudioMode('manual');

    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ audioMode: 'manual' }));
  });

  it('uses native voice runtime for explicit mic input in manual mode', async () => {
    const startManualListen = vi.fn();
    const bridge = new AssistantNativeVoiceBridge(() => ({
      AssistantNativeVoice: {
        startManualListen,
        stopCurrentInteraction: vi.fn(),
      },
    }));

    const controller = new SpeechAudioController({
      speechFeaturesEnabled: true,
      speechInputController: null,
      micButtonEl: document.createElement('button'),
      ...createVoiceSettingsInputs(),
      inputEl: document.createElement('textarea'),
      getPendingAssistantBubble: () => null,
      setPendingAssistantBubble: () => {},
      getSocket: () => null,
      getSessionId: () => 'session-manual',
      setStatus: vi.fn(),
      setTtsStatus: vi.fn(),
      sendUserText: vi.fn(),
      updateInputPresentation: vi.fn(),
      sendModesUpdate: vi.fn(),
      supportsAudioOutput: () => true,
      isOutputActive: () => false,
      updateScrollButtonVisibility: vi.fn(),
      voiceSettingsStorageKey: 'test-voice-settings',
      continuousListeningLongPressMs: 250,
      useNativeVoiceRuntime: true,
      nativeVoiceBridge: bridge,
      initialVoiceSettings: createInitialVoiceSettings({ audioMode: 'manual' }),
    });

    controller.syncMicButtonState();
    const micButton = (controller as any).options.micButtonEl as HTMLButtonElement;
    expect(micButton.disabled).toBe(false);
    expect(micButton.getAttribute('aria-label')).toBe('Voice input');

    await controller.startPushToTalk();

    expect(startManualListen).toHaveBeenCalledWith({ sessionId: 'session-manual' });
  });
});
