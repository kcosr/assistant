import {
  NotificationTargetSchema,
  type ClientControlMessage,
  type NotificationTarget,
} from '@assistant/shared';
import { TtsAudioPlayer } from '../utils/audio';
import type { AudioMode } from '../utils/audioMode';
import {
  areVoiceSettingsEqual,
  formatStartupPreRollMsLabel,
  formatRecognitionCueGainPercentLabel,
  formatTtsGainPercentLabel,
  normalizeStartupPreRollMs,
  normalizeVoiceSettings,
  recognitionCueGainToPercent,
  ttsGainToPercent,
  type VoiceSettings,
} from '../utils/voiceSettings';
import { syncNativeInputDeviceSelect } from '../utils/nativeVoiceInputDevices';
import type { SpeechInputController } from './speechInput';

export interface AssistantNativeVoiceSelection {
  panelId: string;
  sessionId: string;
}

export interface AssistantNativeVoiceSessionTitles {
  sessionTitles: Record<string, string>;
}

export interface AssistantNativeVoiceInputDevice {
  id: string;
  label: string;
}

export interface AssistantNativeVoiceSettingsArgs {
  settings: VoiceSettings;
}

export interface AssistantNativeVoiceInputContext {
  enabled: boolean;
  contextLine: string;
}

export interface AssistantNativeVoiceInputContextArgs {
  inputContext: AssistantNativeVoiceInputContext;
}

export interface AssistantNativeVoiceSelectionArgs {
  selection: AssistantNativeVoiceSelection | null;
}

export interface AssistantNativeVoiceSessionTitlesArgs {
  sessionTitles: Record<string, string>;
}

export interface AssistantNativeVoiceUrlArgs {
  url: string;
}

export interface AssistantNativeVoiceStartListenArgs {
  sessionId?: string | null;
}

export interface AssistantNativeVoicePlayTextArgs {
  sessionId?: string | null;
  text: string;
  title?: string | null;
  sourceEventId?: string | null;
}

export type AssistantNativeVoiceRuntimeState =
  | 'disabled'
  | 'connecting'
  | 'idle'
  | 'speaking'
  | 'listening'
  | 'realtime_connecting'
  | 'realtime_active'
  | 'error';

export interface AssistantNativeVoiceStatePayload {
  state?: string;
  turnOriginId?: string;
  /** Live Realtime uplink mute (persisted by the native service). */
  realtimeMuted?: boolean;
  activeSessionId?: string | null;
  activeDisplayTitle?: string | null;
  voiceSettings?: VoiceSettings;
  inputContext?: AssistantNativeVoiceInputContext;
  assistantBaseUrl?: string;
  selectedSession?: AssistantNativeVoiceSelection | null;
  sessionTitles?: Record<string, string>;
  effectiveTtsGain?: number;
  effectiveRecognitionCueGain?: number;
  lastError?: string;
}

export interface AssistantNativeVoiceRuntimeErrorPayload {
  message?: string;
}

interface AssistantNativeVoiceListenerHandle {
  remove?: () => void | Promise<void>;
}

export interface AssistantSpeechDiscoveryResult {
  credentialConfigured: boolean;
  catalog?: { object: string; data: unknown[] };
  error?: string;
}

export interface AssistantNativeVoiceBridgeTarget {
  manageSpeechCredential?: () =>
    | AssistantSpeechDiscoveryResult
    | Promise<AssistantSpeechDiscoveryResult>;
  discoverSpeechModels?: () =>
    | AssistantSpeechDiscoveryResult
    | Promise<AssistantSpeechDiscoveryResult>;
  setVoiceSettings?: (args: AssistantNativeVoiceSettingsArgs) => void | Promise<void>;
  setInputContext?: (args: AssistantNativeVoiceInputContextArgs) => void | Promise<void>;
  setSelectedSession?: (args: AssistantNativeVoiceSelectionArgs) => void | Promise<void>;
  retargetActiveRecognition?: (args: AssistantNativeVoiceStartListenArgs) => void | Promise<void>;
  setSessionTitles?: (args: AssistantNativeVoiceSessionTitlesArgs) => void | Promise<void>;
  setAssistantBaseUrl?: (args: AssistantNativeVoiceUrlArgs) => void | Promise<void>;
  skipCurrentPlayback?: () => void | Promise<void>;
  stopCurrentInteraction?: () => void | Promise<void>;
  startManualListen?: (args?: AssistantNativeVoiceStartListenArgs) => void | Promise<void>;
  startRealtime?: () => void | Promise<void>;
  stopRealtime?: () => void | Promise<void>;
  setRealtimeMuted?: (args: { muted: boolean }) => void | Promise<void>;
  playText?: (args: AssistantNativeVoicePlayTextArgs) => void | Promise<void>;
  listInputDevices?: () =>
    | AssistantNativeVoiceInputDevice[]
    | Promise<AssistantNativeVoiceInputDevice[]>;
  getState?: () => AssistantNativeVoiceStatePayload | Promise<AssistantNativeVoiceStatePayload>;
  addListener?: (
    eventName: AssistantNativeVoiceEvent,
    listener: (payload: unknown) => void,
  ) => AssistantNativeVoiceListenerHandle | Promise<AssistantNativeVoiceListenerHandle>;
}

type AssistantNativeVoiceEvent =
  | 'stateChanged'
  | 'voiceSettingsChanged'
  | 'runtimeError'
  | 'openSession'
  | 'openNotificationTarget';

interface AssistantNativeVoiceBridgeHost {
  AssistantNativeVoice?: AssistantNativeVoiceBridgeTarget;
  Capacitor?: {
    Plugins?: {
      AssistantNativeVoice?: AssistantNativeVoiceBridgeTarget;
    };
  };
}

export class AssistantNativeVoiceBridge {
  constructor(
    private readonly getHost: () => AssistantNativeVoiceBridgeHost | null = () => {
      if (typeof window === 'undefined') {
        return null;
      }
      return window as unknown as AssistantNativeVoiceBridgeHost;
    },
  ) {}

  setSelectedSession(selection: AssistantNativeVoiceSelection | null): Promise<boolean> {
    return this.invokeAsync('setSelectedSession', { selection });
  }

  retargetActiveRecognition(sessionId?: string | null): Promise<boolean> {
    return this.invokeAsync('retargetActiveRecognition', { sessionId: sessionId ?? null });
  }

  setSessionTitles(sessionTitles: Record<string, string>): Promise<boolean> {
    return this.invokeAsync('setSessionTitles', { sessionTitles });
  }

  setVoiceSettings(settings: VoiceSettings): Promise<boolean> {
    return this.invokeAsync('setVoiceSettings', { settings });
  }

  setInputContext(inputContext: AssistantNativeVoiceInputContext): Promise<boolean> {
    return this.invokeAsync('setInputContext', { inputContext });
  }

  setAssistantBaseUrl(url: string): Promise<boolean> {
    return this.invokeAsync('setAssistantBaseUrl', { url });
  }

  manageSpeechCredential(): Promise<AssistantSpeechDiscoveryResult> {
    return this.speechRequest('manageSpeechCredential');
  }

  discoverSpeechModels(): Promise<AssistantSpeechDiscoveryResult> {
    return this.speechRequest('discoverSpeechModels');
  }

  private async speechRequest(
    method: 'manageSpeechCredential' | 'discoverSpeechModels',
  ): Promise<AssistantSpeechDiscoveryResult> {
    const target = this.getTarget();
    if (!target?.[method])
      return { credentialConfigured: false, error: 'Native speech settings are unavailable.' };
    try {
      return await target[method]();
    } catch {
      return { credentialConfigured: false, error: 'Could not access speech settings.' };
    }
  }

  async listInputDevices(): Promise<AssistantNativeVoiceInputDevice[]> {
    const target = this.getTarget();
    if (!target || typeof target.listInputDevices !== 'function') {
      const targetKeys = target ? Object.keys(target) : [];
      console.warn(
        `[client] AssistantNativeVoice.listInputDevices unavailable ${JSON.stringify({
          hasTarget: Boolean(target),
          targetKeys,
        })}`,
      );
      return [];
    }
    try {
      const result = target.listInputDevices();
      const resolved = await Promise.resolve(result);
      const entries = Array.isArray(resolved)
        ? resolved
        : resolved &&
            typeof resolved === 'object' &&
            Array.isArray((resolved as { devices?: unknown }).devices)
          ? (resolved as { devices: unknown[] }).devices
          : [];
      return entries
        .map((entry) => {
          if (!entry || typeof entry !== 'object') {
            return null;
          }
          const record = entry as Record<string, unknown>;
          const id = typeof record['id'] === 'string' ? record['id'].trim() : '';
          const label = typeof record['label'] === 'string' ? record['label'].trim() : '';
          if (!id || !label) {
            return null;
          }
          return { id, label };
        })
        .filter((entry): entry is AssistantNativeVoiceInputDevice => entry !== null);
    } catch (error) {
      console.warn('[client] AssistantNativeVoice.listInputDevices failed', error);
      return [];
    }
  }

  stopCurrentInteraction(): boolean {
    return this.invoke('stopCurrentInteraction');
  }

  skipCurrentPlayback(): boolean {
    return this.invoke('skipCurrentPlayback');
  }

  startManualListen(sessionId?: string | null): boolean {
    return this.invoke('startManualListen', { sessionId: sessionId ?? null });
  }

  startRealtime(): boolean {
    return this.invoke('startRealtime');
  }

  stopRealtime(): boolean {
    return this.invoke('stopRealtime');
  }

  setRealtimeMuted(muted: boolean): boolean {
    return this.invoke('setRealtimeMuted', { muted });
  }

  playText(args: AssistantNativeVoicePlayTextArgs): boolean {
    return this.invoke('playText', {
      sessionId: args.sessionId ?? null,
      text: args.text,
      title: args.title ?? null,
      sourceEventId: args.sourceEventId ?? null,
    });
  }

  isAvailable(): boolean {
    return this.getTarget() !== null;
  }

  async getState(): Promise<AssistantNativeVoiceStatePayload | null> {
    const target = this.getTarget();
    if (!target || typeof target.getState !== 'function') {
      return null;
    }
    try {
      const result = target.getState();
      return (await Promise.resolve(result)) ?? null;
    } catch (error) {
      console.warn('[client] AssistantNativeVoice.getState failed', error);
      return null;
    }
  }

  addStateChangedListener(
    listener: (payload: AssistantNativeVoiceStatePayload) => void,
  ): (() => void) | null {
    return this.addListener('stateChanged', (payload) => {
      listener((payload as AssistantNativeVoiceStatePayload | null) ?? {});
    });
  }

  addVoiceSettingsChangedListener(
    listener: (payload: AssistantNativeVoiceStatePayload) => void,
  ): (() => void) | null {
    return this.addListener('voiceSettingsChanged', (payload) => {
      listener((payload as AssistantNativeVoiceStatePayload | null) ?? {});
    });
  }

  addRuntimeErrorListener(
    listener: (payload: AssistantNativeVoiceRuntimeErrorPayload) => void,
  ): (() => void) | null {
    return this.addListener('runtimeError', (payload) => {
      listener((payload as AssistantNativeVoiceRuntimeErrorPayload | null) ?? {});
    });
  }

  addOpenSessionListener(listener: (payload: { sessionId: string }) => void): (() => void) | null {
    return this.addListener('openSession', (payload) => {
      const sessionId =
        typeof (payload as { sessionId?: unknown } | null)?.sessionId === 'string'
          ? ((payload as { sessionId: string }).sessionId ?? '').trim()
          : '';
      if (sessionId) {
        listener({ sessionId });
      }
    });
  }

  addOpenNotificationTargetListener(
    listener: (target: NotificationTarget) => void,
  ): (() => void) | null {
    return this.addListener('openNotificationTarget', (payload) => {
      const target = NotificationTargetSchema.safeParse(payload);
      if (target.success) {
        listener(target.data);
      }
    });
  }

  private getTarget(): AssistantNativeVoiceBridgeTarget | null {
    const host = this.getHost();
    if (!host) {
      return null;
    }
    return host.AssistantNativeVoice ?? host.Capacitor?.Plugins?.AssistantNativeVoice ?? null;
  }

  private addListener(
    eventName: AssistantNativeVoiceEvent,
    listener: (payload: unknown) => void,
  ): (() => void) | null {
    const target = this.getTarget();
    const method = target?.addListener;
    if (typeof method !== 'function') {
      return null;
    }

    let removed = false;
    let handle: AssistantNativeVoiceListenerHandle | null = null;
    const removeHandle = (): void => {
      removed = true;
      if (handle && typeof handle.remove === 'function') {
        void Promise.resolve(handle.remove()).catch((error: unknown) => {
          console.warn(`[client] AssistantNativeVoice.${eventName}.remove failed`, error);
        });
      }
    };

    try {
      const result = method(eventName, listener);
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result)
          .then((resolved) => {
            handle = (resolved as AssistantNativeVoiceListenerHandle | null) ?? null;
            if (removed && handle && typeof handle.remove === 'function') {
              void Promise.resolve(handle.remove()).catch((error: unknown) => {
                console.warn(`[client] AssistantNativeVoice.${eventName}.remove failed`, error);
              });
            }
          })
          .catch((error: unknown) => {
            console.warn(`[client] AssistantNativeVoice.${eventName} listener failed`, error);
          });
      } else {
        handle = (result as AssistantNativeVoiceListenerHandle | null) ?? null;
      }
      return removeHandle;
    } catch (error) {
      console.warn(`[client] AssistantNativeVoice.${eventName} listener failed`, error);
      return null;
    }
  }

  private invoke<K extends keyof AssistantNativeVoiceBridgeTarget>(
    methodName: K,
    ...args: Parameters<NonNullable<AssistantNativeVoiceBridgeTarget[K]>>
  ): boolean {
    const target = this.getTarget();
    const method = target?.[methodName] as
      | ((...methodArgs: Parameters<NonNullable<AssistantNativeVoiceBridgeTarget[K]>>) => unknown)
      | undefined;
    if (typeof method !== 'function') {
      return false;
    }

    try {
      const result = method(...args);
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).catch((error: unknown) => {
          console.warn(`[client] AssistantNativeVoice.${String(methodName)} failed`, error);
        });
      }
      return true;
    } catch (error) {
      console.warn(`[client] AssistantNativeVoice.${String(methodName)} failed`, error);
      return false;
    }
  }

  private async invokeAsync<K extends keyof AssistantNativeVoiceBridgeTarget>(
    methodName: K,
    ...args: Parameters<NonNullable<AssistantNativeVoiceBridgeTarget[K]>>
  ): Promise<boolean> {
    const target = this.getTarget();
    const method = target?.[methodName] as
      | ((...methodArgs: Parameters<NonNullable<AssistantNativeVoiceBridgeTarget[K]>>) => unknown)
      | undefined;
    if (typeof method !== 'function') {
      return false;
    }

    try {
      const result = method(...args);
      await Promise.resolve(result);
      return true;
    } catch (error) {
      console.warn(`[client] AssistantNativeVoice.${String(methodName)} failed`, error);
      return false;
    }
  }
}

export interface SpeechAudioControllerOptions {
  speechFeaturesEnabled: boolean;
  speechInputController: SpeechInputController | null;
  micButtonEl: HTMLButtonElement;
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
  inputEl: HTMLTextAreaElement;
  getSocket: () => WebSocket | null;
  getSessionId: () => string | null;
  setStatus: (text: string) => void;
  setTtsStatus: (text: string) => void;
  sendUserText: (text: string) => void;
  updateInputPresentation: () => void;
  sendModesUpdate: () => void;
  supportsAudioOutput: () => boolean;
  isOutputActive: () => boolean;
  updateScrollButtonVisibility: () => void;
  getPendingAssistantBubble?: () => HTMLDivElement | null;
  setPendingAssistantBubble?: (bubble: HTMLDivElement | null) => void;
  voiceSettingsStorageKey: string;
  continuousListeningLongPressMs: number;
  buttonMode?: 'voice' | 'stop-only';
  initialVoiceSettings: VoiceSettings;
  useNativeVoiceRuntime?: boolean | undefined;
  nativeVoiceBridge?: AssistantNativeVoiceBridge | null | undefined;
}

export class SpeechAudioController {
  private static readonly AUTO_REARM_GRACE_MS = 300;
  private isSpeechInputActive = false;
  private speechInputDisabledReason: string | null = null;
  private speechStartToken = 0;
  private currentAudioMode: AudioMode;
  private currentAutoListenEnabled: boolean;
  private continuousListeningMode = false;
  private micPressStartTime: number | null = null;
  private micPressTimer: ReturnType<typeof setTimeout> | null = null;
  private micPressHandled = false;
  private speechInputBaseText: string | null = null;
  private speechInputCancelled = false;
  private ttsPlayer: TtsAudioPlayer | null = null;
  private isTtsPlaying = false;
  private mediaSessionAttached = false;
  private chimeContext: AudioContext | null = null;
  private autoRearmTimer: ReturnType<typeof setTimeout> | null = null;
  private autoRearmToken = 0;
  private voiceSettingsChangeHandler: ((settings: VoiceSettings) => void) | null = null;
  private nativeRuntimeState: AssistantNativeVoiceRuntimeState | null = null;
  private currentVoiceSettings: VoiceSettings;
  private availableNativeInputDevices: AssistantNativeVoiceInputDevice[] = [];

  constructor(private readonly options: SpeechAudioControllerOptions) {
    this.currentVoiceSettings = normalizeVoiceSettings(options.initialVoiceSettings);
    this.currentAudioMode = this.currentVoiceSettings.audioMode;
    this.currentAutoListenEnabled = this.currentVoiceSettings.autoListenEnabled;
  }

  private get buttonMode(): 'voice' | 'stop-only' {
    return this.options.buttonMode ?? 'voice';
  }

  get voiceSettings(): VoiceSettings {
    return { ...this.currentVoiceSettings };
  }

  get audioMode(): AudioMode {
    return this.currentAudioMode;
  }

  get autoListenEnabled(): boolean {
    return this.currentAutoListenEnabled;
  }

  setVoiceSettingsChangeHandler(handler: ((settings: VoiceSettings) => void) | null): void {
    this.voiceSettingsChangeHandler = handler;
  }

  setNativeRuntimeState(state: AssistantNativeVoiceRuntimeState | null): void {
    this.nativeRuntimeState = state;
    this.syncMicButtonState();
  }

  async refreshNativeInputDevices(): Promise<void> {
    if (!this.options.useNativeVoiceRuntime) {
      if (this.availableNativeInputDevices.length > 0) {
        this.availableNativeInputDevices = [];
        this.syncNativeInputDeviceOptions();
      }
      return;
    }
    const devices = await (this.options.nativeVoiceBridge?.listInputDevices() ??
      Promise.resolve([]));
    this.setNativeInputDevices(devices);
  }

  setNativeInputDevices(devices: readonly AssistantNativeVoiceInputDevice[]): void {
    if (this.areNativeInputDevicesEqual(this.availableNativeInputDevices, devices)) {
      return;
    }
    this.availableNativeInputDevices = [...devices];
    console.log(
      `[client] SpeechAudio native input devices refreshed ${JSON.stringify({
        count: this.availableNativeInputDevices.length,
        devices: this.availableNativeInputDevices,
      })}`,
    );
    this.syncNativeInputDeviceOptions();
  }

  private logState(event: string, details: Record<string, unknown> = {}): void {
    console.log('[client] SpeechAudio', event, {
      speechActive: this.isSpeechInputActive,
      ttsPlaying: this.isTtsPlaying,
      outputActive: this.options.isOutputActive(),
      continuousListening: this.continuousListeningMode,
      ...details,
    });
  }

  private attachMediaSessionHandlers(): void {
    if (this.mediaSessionAttached || !this.hasSpeechInput || this.isUsingNativeVoiceRuntime()) {
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaSession) {
      return;
    }

    const mediaSession = navigator.mediaSession;
    const handleToggle = (action: string) => {
      this.logState('media-session-action', { action });
      if (this.isSpeechInputActive || this.isNativeInteractionActive()) {
        this.logState('media-session-step', { step: 'cancel-recording' });
        if (this.isUsingNativeVoiceRuntime()) {
          this.options.nativeVoiceBridge?.stopCurrentInteraction();
        } else {
          this.cancelSpeechInput('media-session');
        }
        this.syncMicButtonState();
        return;
      }
      if (this.cancelAllActiveOperations()) {
        this.logState('media-session-step', { step: 'cancel-output' });
        return;
      }
      this.logState('media-session-step', { step: 'start-recording' });
      this.continuousListeningMode = false;
      void this.startPushToTalk();
    };

    const registerHandler = (action: MediaSessionAction, handler: () => void) => {
      try {
        mediaSession.setActionHandler(action, handler);
      } catch (err) {
        console.warn(`[client] MediaSession handler not supported: ${action}`, err);
      }
    };

    registerHandler('nexttrack', () => handleToggle('nexttrack'));

    this.mediaSessionAttached = true;
    this.updateMediaSessionPlaybackState();
  }

  private updateMediaSessionPlaybackState(): void {
    if (!this.mediaSessionAttached || typeof navigator === 'undefined' || !navigator.mediaSession) {
      return;
    }
    const playbackState: MediaSessionPlaybackState = this.isTtsPlaying ? 'playing' : 'paused';
    try {
      navigator.mediaSession.playbackState = playbackState;
    } catch (err) {
      console.warn('[client] MediaSession playbackState update failed', err);
    }
  }

  private async playStartChime(): Promise<number> {
    if (!this.options.supportsAudioOutput()) {
      return 0;
    }
    if (typeof window === 'undefined') {
      return 0;
    }
    const audioContextCtor =
      window.AudioContext ??
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!audioContextCtor) {
      return 0;
    }

    if (!this.chimeContext) {
      this.chimeContext = new audioContextCtor();
    }

    const ctx = this.chimeContext;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return 0;
      }
    }

    const now = ctx.currentTime;
    const delaySec = 0.25;
    const durationSec = 0.35;
    const startTime = now + delaySec;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.exponentialRampToValueAtTime(0.1, startTime + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);
    gain.connect(ctx.destination);

    const oscLow = ctx.createOscillator();
    oscLow.type = 'sine';
    oscLow.frequency.setValueAtTime(660, startTime);
    oscLow.frequency.exponentialRampToValueAtTime(880, startTime + durationSec);
    oscLow.connect(gain);

    const oscHigh = ctx.createOscillator();
    oscHigh.type = 'sine';
    oscHigh.frequency.setValueAtTime(990, startTime);
    oscHigh.frequency.exponentialRampToValueAtTime(1320, startTime + durationSec);
    oscHigh.connect(gain);

    oscLow.start(startTime);
    oscHigh.start(startTime);
    oscLow.stop(startTime + durationSec);
    oscHigh.stop(startTime + durationSec);

    oscHigh.addEventListener(
      'ended',
      () => {
        oscLow.disconnect();
        oscHigh.disconnect();
        gain.disconnect();
      },
      { once: true },
    );

    return Math.round((delaySec + durationSec) * 1000);
  }

  get hasSpeechInput(): boolean {
    return (
      this.options.speechFeaturesEnabled &&
      !!this.options.speechInputController &&
      !this.speechInputDisabledReason
    );
  }

  get isSpeechActive(): boolean {
    return this.isSpeechInputActive;
  }

  get isAudioEnabled(): boolean {
    return this.currentAudioMode !== 'off';
  }

  get isResponseMode(): boolean {
    return this.currentAudioMode === 'response';
  }

  setContinuousListeningMode(enabled: boolean): void {
    this.continuousListeningMode = enabled;
    if (!enabled) {
      this.clearAutoRearmTimer();
    }
    this.logState('continuous-listening', { enabled });
  }

  attach(): void {
    const { micButtonEl } = this.options;

    if (this.buttonMode === 'stop-only') {
      micButtonEl.addEventListener('click', (event) => {
        event.preventDefault();
        this.cancelOutputOnly();
      });
      micButtonEl.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key !== 'Enter' && event.key !== ' ') {
          return;
        }
        event.preventDefault();
        this.cancelOutputOnly();
      });
      this.applyVoiceSettings(this.currentVoiceSettings, { persist: false, notify: false });
      this.syncMicButtonState();
      return;
    }

    if (!this.hasSpeechInput && !this.isNativeRuntimeAvailable()) {
      micButtonEl.disabled = true;
      const message = this.speechInputDisabledReason
        ? 'Speech input is unavailable. Check microphone permissions.'
        : 'Speech input is not supported in this browser';
      micButtonEl.title = message;
      micButtonEl.setAttribute('aria-label', message);
      console.log('[client] disabling mic button: speech input not supported');
    }

    micButtonEl.addEventListener('pointerdown', (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.button !== 0) {
        return;
      }
      const pointerType = event.pointerType;
      this.logState('mic-pointerdown', { pointerType, button: event.button });
      this.micPressStartTime = performance.now();
      this.micPressHandled = false;
      this.clearMicPressTimer();
      this.micPressTimer = setTimeout(() => {
        this.micPressTimer = null;
        if (this.micPressHandled || this.micPressStartTime === null) {
          return;
        }
        if (this.isSpeechInputActive) {
          return;
        }

        this.logState('mic-longpress', { pointerType });
        if (this.cancelAllActiveOperations()) {
          this.logState('mic-action', { action: 'cancel-output', source: 'long-press' });
          this.micPressHandled = true;
          return;
        }

        this.logState('mic-action', { action: 'start-recording', source: 'long-press' });
        this.continuousListeningMode = true;
        this.micPressHandled = true;
        void this.startPushToTalk();
      }, this.options.continuousListeningLongPressMs);
    });

    micButtonEl.addEventListener('pointerup', (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.button !== 0) {
        return;
      }
      const startTime = this.micPressStartTime;
      const wasHandled = this.micPressHandled;
      this.micPressStartTime = null;
      this.micPressHandled = false;
      this.clearMicPressTimer();
      const now = performance.now();
      const isLongPress =
        typeof startTime === 'number' &&
        now - startTime >= this.options.continuousListeningLongPressMs;

      this.logState('mic-pointerup', {
        isLongPress,
        pointerType: event.pointerType,
        handled: wasHandled,
      });

      if (wasHandled) {
        return;
      }

      if (this.isSpeechInputActive) {
        this.logState('mic-action', { action: 'cancel-recording' });
        this.cancelSpeechInput('mic');
        this.syncMicButtonState();
        return;
      }

      if (this.cancelAllActiveOperations()) {
        this.logState('mic-action', { action: 'cancel-output' });
        return;
      }

      this.logState('mic-action', { action: 'start-recording' });
      this.continuousListeningMode = isLongPress;
      void this.startPushToTalk();
    });

    micButtonEl.addEventListener('pointercancel', () => {
      this.micPressStartTime = null;
      this.micPressHandled = false;
      this.clearMicPressTimer();
      this.logState('mic-pointercancel');
    });

    micButtonEl.addEventListener('pointerleave', () => {
      this.micPressStartTime = null;
      this.micPressHandled = false;
      this.clearMicPressTimer();
      this.logState('mic-pointerleave');
    });

    micButtonEl.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.logState('mic-keydown', { key: event.key });
        if (this.isSpeechInputActive) {
          this.logState('mic-action', { action: 'cancel-recording', source: 'keyboard' });
          this.cancelSpeechInput('keyboard');
          this.syncMicButtonState();
          return;
        }
        if (this.cancelAllActiveOperations()) {
          this.logState('mic-action', { action: 'cancel-output', source: 'keyboard' });
          return;
        }
        this.logState('mic-action', { action: 'start-recording', source: 'keyboard' });
        this.continuousListeningMode = false;
        void this.startPushToTalk();
      }
    });

    this.applyVoiceSettings(this.currentVoiceSettings, { persist: false, notify: false });

    this.syncMicButtonState();
    this.attachMediaSessionHandlers();
  }

  onConnectionLostCleanup(): void {
    const speechInputController = this.options.speechInputController;
    if (speechInputController && speechInputController.isActive) {
      speechInputController.stop();
    }
    this.isSpeechInputActive = false;
    this.continuousListeningMode = false;
    this.options.micButtonEl.classList.remove('recording', 'interrupting', 'stopping');
    if (this.ttsPlayer) {
      this.ttsPlayer.stop();
    }
    this.clearAutoRearmTimer();
    this.isTtsPlaying = false;
    this.updateMediaSessionPlaybackState();
    this.logState('connection-lost-cleanup');
    this.syncMicButtonState();
    this.options.setTtsStatus('');
  }

  handleIncomingAudioFrame(raw: ArrayBuffer): void {
    if (this.isUsingNativeVoiceRuntime()) {
      return;
    }
    if (!this.ttsPlayer || this.currentAudioMode !== 'response') {
      return;
    }

    const wasPlaying = this.isTtsPlaying;
    this.options.setTtsStatus('Playing audio…');

    console.log('[client] TTS audio frame received; starting/continuing playback');
    this.ttsPlayer.handleIncomingFrame(raw);
    if (!this.isSpeechInputActive) {
      this.options.micButtonEl.classList.add('interrupting');
    }
    this.isTtsPlaying = true;
    this.scheduleAutoRearmAfterTts();
    if (!wasPlaying) {
      this.logState('tts-start');
    }
    this.updateMediaSessionPlaybackState();
    this.syncMicButtonState();
  }

  resetForSessionSwitch(): void {
    if (this.ttsPlayer) {
      this.ttsPlayer.stop();
      if (this.currentAudioMode === 'response') {
        this.ttsPlayer.setEnabled(true);
      }
    }
    this.clearAutoRearmTimer();
    this.options.micButtonEl.classList.remove('interrupting');
    this.isTtsPlaying = false;
    this.updateMediaSessionPlaybackState();
    this.logState('session-switch-reset');
    this.syncMicButtonState();
    this.options.setTtsStatus('');
  }

  handleOutputCancelled(): void {
    if (this.ttsPlayer) {
      this.ttsPlayer.stopForBargeIn();
    }
    this.clearAutoRearmTimer();
    if (this.currentAudioMode !== 'off') {
      this.options.setTtsStatus('Cancelled');
    }
    this.options.micButtonEl.classList.remove('interrupting');
    this.isTtsPlaying = false;
    this.updateMediaSessionPlaybackState();
    this.logState('output-cancelled');
    this.syncMicButtonState();
  }

  maybeAutoStartListeningAfterTts(): void {
    if (!this.options.speechFeaturesEnabled) {
      return;
    }
    if (!this.options.speechInputController) {
      return;
    }
    if (this.isSpeechInputActive) {
      return;
    }
    if (this.currentAudioMode !== 'response') {
      return;
    }
    const socket = this.options.getSocket();
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }
    if (!this.shouldAutoListenAfterPlayback()) {
      return;
    }

    this.scheduleAutoRearmAfterTts();
  }

  setAudioMode(mode: AudioMode): void {
    this.setVoiceSettings({
      ...this.currentVoiceSettings,
      audioMode: mode,
    });
  }

  setAutoListenEnabled(enabled: boolean): void {
    this.setVoiceSettings({
      ...this.currentVoiceSettings,
      autoListenEnabled: enabled,
    });
  }

  setVoiceSettings(settings: VoiceSettings): void {
    this.applyVoiceSettings(settings, { persist: true, notify: true });
  }

  setVoiceSettingsFromExternal(settings: VoiceSettings): void {
    this.applyVoiceSettings(settings, { persist: false, notify: false });
  }

  private applyVoiceSettings(
    settings: VoiceSettings,
    options: { persist: boolean; notify: boolean },
  ): void {
    let nextSettings = normalizeVoiceSettings(settings);
    if (!this.options.supportsAudioOutput()) {
      nextSettings = {
        ...nextSettings,
        audioMode: 'off',
        autoListenEnabled: false,
      };
    }

    const nextMode: AudioMode =
      nextSettings.audioMode === 'response' && this.options.useNativeVoiceRuntime
        ? 'response'
        : nextSettings.audioMode;
    const nextAutoListenEnabled = Boolean(nextSettings.autoListenEnabled);
    const previousSettings = this.currentVoiceSettings;
    const previousMode = previousSettings.audioMode;
    const previousEnabled = previousMode !== 'off';
    const nextEnabled = nextMode !== 'off';
    const shouldStopListeningForManualMode =
      nextMode === 'manual' &&
      (previousMode === 'tool' || previousMode === 'response') &&
      (this.isSpeechInputActive || this.isNativeListening());

    if (nextMode === 'response' && !this.options.useNativeVoiceRuntime && !this.ttsPlayer) {
      this.ttsPlayer = new TtsAudioPlayer({
        jitterBufferMs: 200,
        onIdle: () => {
          this.options.micButtonEl.classList.remove('interrupting');
          this.options.setTtsStatus('');
          this.isTtsPlaying = false;
          this.logState('tts-idle');
          this.syncMicButtonState();
          this.updateMediaSessionPlaybackState();
          this.maybeAutoStartListeningAfterTts();
        },
      });
    }

    if (this.ttsPlayer) {
      this.ttsPlayer.setMuted(false);
      this.ttsPlayer.setEnabled(nextMode === 'response');
      if (nextMode !== 'response') {
        this.ttsPlayer.stop();
        this.clearAutoRearmTimer();
        this.isTtsPlaying = false;
        this.options.micButtonEl.classList.remove('interrupting');
        this.options.setTtsStatus('');
      }
    }

    if (!nextEnabled) {
      this.clearAutoRearmTimer();
      this.isTtsPlaying = false;
      this.options.setTtsStatus('');
    }
    if (!nextAutoListenEnabled || nextMode === 'manual') {
      this.clearAutoRearmTimer();
      this.continuousListeningMode = false;
    }

    if (shouldStopListeningForManualMode) {
      if (this.isNativeListening()) {
        this.options.nativeVoiceBridge?.stopCurrentInteraction();
      } else if (this.isSpeechInputActive) {
        this.cancelSpeechInput('manual_mode_enabled', { resetInput: false });
      }
    }

    nextSettings = {
      ...nextSettings,
      audioMode: nextMode,
      autoListenEnabled: nextAutoListenEnabled,
    };
    this.currentVoiceSettings = nextSettings;
    this.currentAudioMode = nextMode;
    this.currentAutoListenEnabled = nextAutoListenEnabled;
    this.syncVoiceSettingsInputs();
    this.syncVoiceSettingsControlState();
    this.updateMediaSessionPlaybackState();
    this.syncMicButtonState();

    if (options.persist) {
      try {
        localStorage.setItem(
          this.options.voiceSettingsStorageKey,
          JSON.stringify(this.currentVoiceSettings),
        );
      } catch {
        // Ignore localStorage errors
      }
    }
    this.options.sendModesUpdate();
    if (options.notify && !areVoiceSettingsEqual(previousSettings, nextSettings)) {
      this.voiceSettingsChangeHandler?.({ ...this.currentVoiceSettings });
    }
  }

  private syncVoiceSettingsInputs(): void {
    this.options.audioModeSelectEl.value = this.currentVoiceSettings.audioMode;
    this.options.autoListenCheckboxEl.checked = this.currentVoiceSettings.autoListenEnabled;
    this.options.voiceMediaButtonsCheckboxEl.checked =
      this.currentVoiceSettings.mediaButtonsEnabled;
    this.options.localResponseVoiceOnlyCheckboxEl.checked =
      this.currentVoiceSettings.localResponseVoiceOnlyEnabled;
    this.options.standaloneNotificationPlaybackCheckboxEl.checked =
      this.currentVoiceSettings.standaloneNotificationPlaybackEnabled;
    this.options.notificationTitlePlaybackCheckboxEl.checked =
      this.currentVoiceSettings.notificationTitlePlaybackEnabled;
    if (!this.options.speechServerBaseUrlInputEl.validity.customError) {
      this.options.speechServerBaseUrlInputEl.value = this.currentVoiceSettings.speechServerBaseUrl;
    }
    this.options.speechVoiceInputEl.value = this.currentVoiceSettings.speechVoice;
    this.options.speechSynthesisModelInputEl.value = this.currentVoiceSettings.speechSynthesisModel;
    this.options.speechRecognitionModelInputEl.value =
      this.currentVoiceSettings.speechRecognitionModel;
    this.syncNativeInputDeviceOptions();
    this.options.voiceRecognitionStartTimeoutInputEl.value = String(
      this.currentVoiceSettings.recognitionStartTimeoutMs,
    );
    this.options.voiceRecognitionCompletionTimeoutInputEl.value = String(
      this.currentVoiceSettings.recognitionCompletionTimeoutMs,
    );
    this.options.voiceRecognitionEndSilenceInputEl.value = String(
      this.currentVoiceSettings.recognitionEndSilenceMs,
    );
    this.options.voiceRecognizeStopCommandCheckboxEl.checked =
      this.currentVoiceSettings.recognizeStopCommandEnabled;
    this.options.voiceRecognitionCueCheckboxEl.checked =
      this.currentVoiceSettings.recognitionCueEnabled;
    this.options.voiceRecognitionCueGainSliderEl.value = String(
      recognitionCueGainToPercent(this.currentVoiceSettings.recognitionCueGain),
    );
    this.options.voiceRecognitionCueGainValueEl.textContent = formatRecognitionCueGainPercentLabel(
      this.currentVoiceSettings.recognitionCueGain,
    );
    this.options.voiceStartupPreRollSliderEl.value = String(
      normalizeStartupPreRollMs(this.currentVoiceSettings.startupPreRollMs),
    );
    this.options.voiceStartupPreRollValueEl.textContent = formatStartupPreRollMsLabel(
      this.currentVoiceSettings.startupPreRollMs,
    );
    this.options.voiceTtsGainSliderEl.value = String(
      ttsGainToPercent(this.currentVoiceSettings.ttsGain),
    );
    this.options.voiceTtsGainValueEl.textContent = formatTtsGainPercentLabel(
      this.currentVoiceSettings.ttsGain,
    );
  }

  private syncVoiceSettingsControlState(): void {
    const supportsAudioOutput = this.options.supportsAudioOutput();
    const supportsNativeVoiceSettings = Boolean(this.options.useNativeVoiceRuntime);
    this.options.audioModeSelectEl.disabled = !supportsAudioOutput;
    this.options.autoListenCheckboxEl.disabled = !supportsAudioOutput;
    this.options.voiceMediaButtonsCheckboxEl.disabled = !supportsNativeVoiceSettings;
    this.options.localResponseVoiceOnlyCheckboxEl.disabled = !supportsNativeVoiceSettings;
    this.options.standaloneNotificationPlaybackCheckboxEl.disabled = !supportsNativeVoiceSettings;
    this.options.notificationTitlePlaybackCheckboxEl.disabled = !supportsNativeVoiceSettings;
    this.options.speechServerBaseUrlInputEl.disabled = !supportsNativeVoiceSettings;
    this.options.speechVoiceInputEl.disabled = !supportsNativeVoiceSettings;
    this.options.speechSynthesisModelInputEl.disabled = !supportsNativeVoiceSettings;
    this.options.speechRecognitionModelInputEl.disabled = !supportsNativeVoiceSettings;
    this.options.voiceMicInputSelectEl.disabled = !supportsNativeVoiceSettings;
    this.options.voiceRecognitionStartTimeoutInputEl.disabled = !supportsNativeVoiceSettings;
    this.options.voiceRecognitionCompletionTimeoutInputEl.disabled = !supportsNativeVoiceSettings;
    this.options.voiceRecognitionEndSilenceInputEl.disabled = !supportsNativeVoiceSettings;
    this.options.voiceRecognizeStopCommandCheckboxEl.disabled = !supportsNativeVoiceSettings;
    this.options.voiceRecognitionCueCheckboxEl.disabled = !supportsNativeVoiceSettings;
    this.options.voiceRecognitionCueGainSliderEl.disabled =
      !supportsNativeVoiceSettings || !this.currentVoiceSettings.recognitionCueEnabled;
    this.options.voiceStartupPreRollSliderEl.disabled = !supportsNativeVoiceSettings;
    this.options.voiceTtsGainSliderEl.disabled = !supportsNativeVoiceSettings;
  }

  private syncNativeInputDeviceOptions(): void {
    syncNativeInputDeviceSelect(
      this.options.voiceMicInputSelectEl,
      this.currentVoiceSettings.selectedMicDeviceId,
      this.availableNativeInputDevices,
    );
  }

  private areNativeInputDevicesEqual(
    previous: readonly AssistantNativeVoiceInputDevice[],
    next: readonly AssistantNativeVoiceInputDevice[],
  ): boolean {
    if (previous.length !== next.length) {
      return false;
    }
    for (let index = 0; index < previous.length; index += 1) {
      const previousDevice = previous[index];
      const nextDevice = next[index];
      if (!previousDevice || !nextDevice) {
        return false;
      }
      if (previousDevice.id !== nextDevice.id || previousDevice.label !== nextDevice.label) {
        return false;
      }
    }
    return true;
  }

  async startPushToTalk(): Promise<void> {
    console.log('[client] startPushToTalk invoked', {
      socketState: this.options.getSocket()?.readyState,
    });
    this.logState('start-request');
    if (this.isUsingNativeVoiceRuntime()) {
      this.logState('start-native-listen');
      const started =
        this.options.nativeVoiceBridge?.startManualListen(this.options.getSessionId()) ?? false;
      if (!started) {
        this.logState('start-abort', { reason: 'native-start-unavailable' });
      }
      return;
    }

    const socket = this.options.getSocket();
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      console.log('[client] startPushToTalk aborted: socket not open');
      this.logState('start-abort', { reason: 'socket-not-open' });
      return;
    }

    const speechInputController = this.options.speechInputController;
    if (!speechInputController) {
      console.log('[client] startPushToTalk aborted: no speech input controller');
      this.logState('start-abort', { reason: 'no-speech-controller' });
      return;
    }
    if (!this.hasSpeechInput) {
      console.log('[client] startPushToTalk aborted: speech input disabled');
      this.logState('start-abort', { reason: 'speech-disabled' });
      return;
    }

    if (this.shouldInterruptOutput()) {
      console.log('[client] startPushToTalk aborted: output active');
      this.logState('start-abort', { reason: 'output-active' });
      return;
    }

    const startToken = (this.speechStartToken += 1);

    try {
      this.speechInputCancelled = false;
      this.speechInputBaseText = this.options.inputEl.value;
      this.isSpeechInputActive = true;
      this.options.micButtonEl.classList.add('recording');
      this.options.micButtonEl.classList.remove('interrupting');
      this.syncMicButtonState();
      this.options.setStatus('Listening…');
      const chimeDelayMs = await this.playStartChime();
      if (chimeDelayMs > 0) {
        this.logState('start-delay', { delayMs: chimeDelayMs });
        await new Promise<void>((resolve) => {
          setTimeout(resolve, chimeDelayMs);
        });
      }
      if (startToken !== this.speechStartToken) {
        this.speechInputCancelled = false;
        this.logState('start-abort', { reason: 'start-superseded' });
        return;
      }
      if (!this.isSpeechInputActive) {
        this.speechInputCancelled = false;
        this.logState('start-abort', { reason: 'start-cancelled' });
        return;
      }

      this.logState('recording-started');

      const applySpeechText = (text: string) => {
        if (this.speechInputCancelled) {
          return;
        }
        const base = this.speechInputBaseText ?? '';
        if (!text) {
          this.options.inputEl.value = base;
        } else if (base && !base.endsWith(' ')) {
          this.options.inputEl.value = `${base} ${text}`;
        } else {
          this.options.inputEl.value = base ? `${base}${text}` : text;
        }
        this.options.inputEl.setSelectionRange(
          this.options.inputEl.value.length,
          this.options.inputEl.value.length,
        );
        this.options.updateInputPresentation();
      };

      speechInputController.start({
        onPartial: (text) => {
          applySpeechText(text);
        },
        onFinal: (text) => {
          if (this.speechInputCancelled) {
            return;
          }
          if (text.trim()) {
            this.options.sendUserText(text);
            return;
          }
          applySpeechText(text);
        },
        onError: (err) => {
          console.error('[client] Speech recognition error', err);
          const errorMessage = err instanceof Error ? err.message : String(err);
          if (this.isSpeechPermissionError(errorMessage)) {
            this.disableSpeechInput(
              'permission',
              'Speech input unavailable. Check microphone permissions.',
            );
            this.logState('speech-error', { error: errorMessage, disabled: true });
            return;
          }
          this.options.setStatus('Speech recognition error – see console');
          this.logState('speech-error', { error: errorMessage });
        },
        onEnd: () => {
          const wasCancelled = this.speechInputCancelled;
          this.speechInputCancelled = false;
          this.isSpeechInputActive = false;
          this.options.micButtonEl.classList.remove('recording');
          const currentSocket = this.options.getSocket();
          if (currentSocket && currentSocket.readyState === WebSocket.OPEN) {
            this.options.setStatus('Connected');
          }
          this.speechInputBaseText = null;
          this.logState('recording-ended', { cancelled: wasCancelled });
        },
      });
    } catch (err) {
      console.error('[client] Failed to start speech input', err);
      const errorMessage = err instanceof Error ? err.message : String(err);
      if (this.isSpeechPermissionError(errorMessage)) {
        this.disableSpeechInput(
          'permission',
          'Speech input unavailable. Check microphone permissions.',
        );
        this.logState('start-failed', { error: errorMessage, disabled: true });
        return;
      }
      this.options.setStatus('Speech input error – see console');
      this.logState('start-failed', { error: errorMessage });
    }
  }

  stopPushToTalk(): void {
    const wasActive = this.isSpeechInputActive;
    this.logState('stop-request');
    if (this.isNativeInteractionActive()) {
      this.options.nativeVoiceBridge?.stopCurrentInteraction();
      this.logState('recording-stopped', { native: true });
      return;
    }
    if (!wasActive) {
      this.logState('stop-noop');
      return;
    }
    this.cancelSpeechInput('stop', { resetInput: false });
    this.logState('recording-stopped');
  }

  private cancelSpeechInput(
    reason: string,
    options: { resetInput: boolean } = { resetInput: true },
  ): void {
    const speechInputController = this.options.speechInputController;
    console.log('[client] cancelSpeechInput invoked', {
      hasSpeechInputController: !!speechInputController,
      isSpeechInputActive: this.isSpeechInputActive,
      socketState: this.options.getSocket()?.readyState,
      reason,
    });
    if (!speechInputController || !this.isSpeechInputActive) {
      this.logState('recording-cancelled-skip', { reason });
      return;
    }

    this.speechStartToken += 1;
    this.speechInputCancelled = true;
    this.isSpeechInputActive = false;
    this.continuousListeningMode = false;
    this.clearAutoRearmTimer();
    this.options.micButtonEl.classList.remove('recording');
    if (options.resetInput) {
      this.options.inputEl.value = this.speechInputBaseText ?? '';
      this.options.updateInputPresentation();
    }
    this.speechInputBaseText = null;
    this.options.setStatus('Connected');
    this.syncMicButtonState();
    this.logState('recording-cancelled', { reason, resetInput: options.resetInput });

    speechInputController.stop();
  }

  cancelAllActiveOperations(): boolean {
    let cancelled = false;
    let audioEndMs: number | undefined;
    const shouldCancelOutput = this.shouldInterruptOutput();
    this.logState('cancel-request');

    if (this.isSpeechInputActive) {
      this.logState('cancel-step', { step: 'speech-input' });
      this.cancelSpeechInput('cancel-all');
      cancelled = true;
    }

    if (this.isNativeInteractionActive()) {
      this.logState('cancel-step', { step: 'native-voice' });
      this.options.nativeVoiceBridge?.stopCurrentInteraction();
      this.options.setStatus('Connected');
      this.syncMicButtonState();
      this.logState('cancel-complete', { cancelled: true, native: true });
      return true;
    }

    if (this.isTtsPlaying && this.ttsPlayer) {
      this.logState('cancel-step', { step: 'tts' });
      audioEndMs = this.ttsPlayer.stopForBargeIn();
      this.options.micButtonEl.classList.remove('interrupting');
      this.options.setTtsStatus('');
      this.isTtsPlaying = false;
      this.clearAutoRearmTimer();
      this.updateMediaSessionPlaybackState();
      cancelled = true;
    }

    const socket = this.options.getSocket();
    if (shouldCancelOutput && socket && socket.readyState === WebSocket.OPEN) {
      this.logState('cancel-step', { step: 'output', audioEndMs });
      const sessionId = this.options.getSessionId();
      const control: ClientControlMessage = {
        type: 'control',
        action: 'cancel',
        target: 'output',
        ...(sessionId ? { sessionId } : {}),
        ...(typeof audioEndMs === 'number' && audioEndMs > 0 ? { audioEndMs } : {}),
      };
      socket.send(JSON.stringify(control));

      cancelled = true;
    }

    if (cancelled) {
      this.continuousListeningMode = false;
      this.clearAutoRearmTimer();
    }

    if (socket && socket.readyState === WebSocket.OPEN) {
      this.options.setStatus('Connected');
    }

    if (cancelled) {
      this.clearPendingAssistantBubble();
    }

    this.options.updateScrollButtonVisibility();
    this.syncMicButtonState();
    this.logState('cancel-complete', { cancelled, audioEndMs });

    return cancelled;
  }

  cancelOutputOnly(): boolean {
    const socket = this.options.getSocket();
    const sessionId = this.options.getSessionId();
    if (!this.options.isOutputActive() || !socket || socket.readyState !== WebSocket.OPEN) {
      this.syncMicButtonState();
      return false;
    }

    const control: ClientControlMessage = {
      type: 'control',
      action: 'cancel',
      target: 'output',
      ...(sessionId ? { sessionId } : {}),
    };
    socket.send(JSON.stringify(control));
    this.options.setStatus('Connected');
    this.clearPendingAssistantBubble();
    this.options.updateScrollButtonVisibility();
    this.syncMicButtonState();
    return true;
  }

  getVoiceFabState(): {
    enabled: boolean;
    mode: 'idle' | 'speaking' | 'listening' | 'realtime';
  } {
    return this.getVoiceFabStateForSession(this.options.getSessionId());
  }

  getVoiceFabStateForSession(sessionId: string | null): {
    enabled: boolean;
    mode: 'idle' | 'speaking' | 'listening' | 'realtime';
  } {
    // Active interactions stay actionable even if audioMode flipped mid-call.
    if (
      this.nativeRuntimeState === 'realtime_active' ||
      this.nativeRuntimeState === 'realtime_connecting'
    ) {
      return { enabled: true, mode: 'realtime' };
    }
    if (this.nativeRuntimeState === 'listening') {
      return { enabled: true, mode: 'listening' };
    }
    if (this.nativeRuntimeState === 'speaking') {
      return { enabled: true, mode: 'speaking' };
    }

    const bridgeAvailable = Boolean(
      this.options.useNativeVoiceRuntime && this.options.nativeVoiceBridge?.isAvailable(),
    );
    if (!bridgeAvailable) {
      return { enabled: false, mode: 'idle' };
    }
    // Native rejects starts when audioMode is off.
    if (this.currentAudioMode === 'off') {
      return { enabled: false, mode: 'idle' };
    }
    if (this.isRealtimeRuntimeMode()) {
      // Realtime does not require a Thread session selection.
      return { enabled: true, mode: 'idle' };
    }
    const hasSession =
      Boolean(sessionId && sessionId.trim().length > 0) ||
      Boolean(this.currentVoiceSettings.preferredVoiceSessionId?.trim());
    return { enabled: hasSession, mode: 'idle' };
  }

  isNativeListeningActive(): boolean {
    return this.isNativeListening();
  }

  async startVoiceFromFab(): Promise<boolean> {
    return this.startVoiceFromFabForSession(this.options.getSessionId());
  }

  async startVoiceFromFabForSession(sessionId: string | null): Promise<boolean> {
    if (!this.isUsingNativeVoiceRuntime()) {
      return false;
    }
    // Push settings first so native voiceRuntimeMode matches the UI (dropdown) before start.
    try {
      await this.options.nativeVoiceBridge?.setVoiceSettings(this.currentVoiceSettings);
    } catch (error) {
      this.logState('fab-start-settings-sync-failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (this.isRealtimeRuntimeMode()) {
      const started = this.options.nativeVoiceBridge?.startRealtime() ?? false;
      if (!started) {
        this.logState('fab-start-abort', { reason: 'native-realtime-start-unavailable' });
      }
      return started;
    }
    const normalizedSessionId = sessionId?.trim() ?? '';
    if (!normalizedSessionId) {
      return false;
    }
    this.continuousListeningMode = false;
    const started = this.options.nativeVoiceBridge?.startManualListen(normalizedSessionId) ?? false;
    if (!started) {
      this.logState('fab-start-abort', {
        reason: 'native-start-unavailable',
        sessionId: normalizedSessionId,
      });
    }
    return started;
  }

  stopVoiceFromFab(): boolean {
    if (this.isNativeRealtimeActive()) {
      this.options.nativeVoiceBridge?.stopRealtime();
      return true;
    }
    if (this.isNativeSpeaking()) {
      this.options.nativeVoiceBridge?.skipCurrentPlayback();
      return true;
    }
    if (this.isNativeInteractionActive()) {
      this.options.nativeVoiceBridge?.stopCurrentInteraction();
      return true;
    }
    if (this.isSpeechInputActive) {
      this.cancelSpeechInput('fab-stop', { resetInput: false });
      return true;
    }
    return false;
  }

  private clearPendingAssistantBubble(): void {
    const pendingBubble = this.options.getPendingAssistantBubble?.() ?? null;
    if (!pendingBubble) {
      return;
    }

    const hasContent =
      pendingBubble.querySelector('.tool-output-block') !== null ||
      Boolean(pendingBubble.querySelector('.assistant-message-main')?.textContent?.trim()) ||
      Boolean(pendingBubble.querySelector('.thinking-content')?.textContent?.trim());

    this.options.setPendingAssistantBubble?.(null);
    if (!hasContent) {
      pendingBubble.remove();
    }
  }

  private isSpeechPermissionError(message: string): boolean {
    const normalized = message.toLowerCase();
    return (
      normalized.includes('not-allowed') ||
      normalized.includes('service-not-allowed') ||
      normalized.includes('permission')
    );
  }

  private disableSpeechInput(reason: string, message: string): void {
    if (this.speechInputDisabledReason) {
      return;
    }
    this.speechInputDisabledReason = reason;
    const micButton = this.options.micButtonEl;
    micButton.disabled = true;
    micButton.classList.remove('recording', 'interrupting', 'stopping');
    micButton.setAttribute('title', message);
    micButton.setAttribute('aria-label', message);
    this.logState('speech-disabled', { reason });
  }

  syncMicButtonState(): void {
    const micButton = this.options.micButtonEl;
    if (this.buttonMode === 'stop-only') {
      const hasActiveTurn = this.options.isOutputActive();
      micButton.classList.remove(
        'recording',
        'interrupting',
        'native-speaking',
        'native-listening',
      );
      micButton.classList.toggle('stopping', hasActiveTurn);
      micButton.classList.add('stop-only');
      micButton.classList.toggle('stop-only-active', hasActiveTurn);
      micButton.classList.toggle('stop-only-hidden', !hasActiveTurn);
      this.renderMicButtonIcon('stop');
      micButton.disabled = !hasActiveTurn;
      micButton.tabIndex = hasActiveTurn ? 0 : -1;
      micButton.setAttribute('aria-hidden', hasActiveTurn ? 'false' : 'true');
      const label = hasActiveTurn ? 'Stop turn' : 'No active turn';
      micButton.setAttribute('aria-label', label);
      micButton.setAttribute('title', label);
      return;
    }

    micButton.classList.remove('stop-only', 'stop-only-active', 'stop-only-hidden');
    micButton.tabIndex = 0;
    micButton.setAttribute('aria-hidden', 'false');
    const isNativeSpeaking = this.isNativeSpeaking();
    const isNativeListening = this.isNativeListening();
    const isNativeRealtime = this.isNativeRealtimeActive();
    const shouldShowStop =
      isNativeListening ||
      isNativeRealtime ||
      (!this.isUsingNativeVoiceRuntime() &&
        !this.isSpeechInputActive &&
        !this.isTtsPlaying &&
        this.options.isOutputActive());
    micButton.classList.toggle('stopping', shouldShowStop);
    micButton.classList.toggle('native-speaking', isNativeSpeaking);
    micButton.classList.toggle('native-listening', isNativeListening || isNativeRealtime);
    this.renderMicButtonIcon(
      this.isSpeechInputActive || shouldShowStop
        ? 'stop'
        : isNativeSpeaking || this.isTtsPlaying
          ? 'speaker'
          : 'microphone',
    );

    if (
      micButton.disabled &&
      (isNativeSpeaking ||
        isNativeListening ||
        isNativeRealtime ||
        this.isSpeechInputActive ||
        this.isTtsPlaying ||
        this.options.isOutputActive() ||
        (!this.speechInputDisabledReason &&
          (this.hasSpeechInput || this.isNativeRuntimeAvailable())))
    ) {
      micButton.disabled = false;
    }
    if (micButton.disabled) {
      return;
    }

    let label = 'Voice input';
    if (isNativeSpeaking) {
      label = 'Stop playback';
    } else if (isNativeRealtime) {
      label = 'Stop realtime call';
    } else if (isNativeListening) {
      label = 'Stop listening';
    } else if (this.isSpeechInputActive) {
      label = 'Stop recording';
    } else if (this.isTtsPlaying || this.options.isOutputActive()) {
      label = 'Stop output';
    }
    micButton.setAttribute('aria-label', label);
    micButton.setAttribute('title', label);
  }

  private shouldInterruptOutput(): boolean {
    return this.isTtsPlaying || this.options.isOutputActive() || this.isNativeInteractionActive();
  }

  private clearMicPressTimer(): void {
    if (!this.micPressTimer) {
      return;
    }
    clearTimeout(this.micPressTimer);
    this.micPressTimer = null;
  }

  private scheduleAutoRearmAfterTts(): void {
    this.clearAutoRearmTimer();
    if (!this.shouldAutoListenAfterPlayback() || this.currentAudioMode !== 'response') {
      return;
    }
    const player = this.ttsPlayer;
    if (!player) {
      return;
    }

    const remainingMs = player.getRemainingPlaybackMs();
    const delayMs = Math.max(0, remainingMs + SpeechAudioController.AUTO_REARM_GRACE_MS);
    const token = (this.autoRearmToken += 1);

    this.autoRearmTimer = setTimeout(() => {
      if (token !== this.autoRearmToken) {
        return;
      }
      this.autoRearmTimer = null;

      if (!this.shouldAutoListenAfterPlayback() || this.currentAudioMode !== 'response') {
        return;
      }

      const stillRemaining = player.getRemainingPlaybackMs();
      if (this.isTtsPlaying || stillRemaining > 0 || this.options.isOutputActive()) {
        this.scheduleAutoRearmAfterTts();
        return;
      }

      void this.startPushToTalk();
    }, delayMs);
  }

  private clearAutoRearmTimer(): void {
    if (!this.autoRearmTimer) {
      return;
    }
    clearTimeout(this.autoRearmTimer);
    this.autoRearmTimer = null;
  }

  private isNativeRuntimeAvailable(): boolean {
    return Boolean(
      this.options.useNativeVoiceRuntime &&
      this.currentAudioMode !== 'off' &&
      this.options.nativeVoiceBridge?.isAvailable(),
    );
  }

  private isUsingNativeVoiceRuntime(): boolean {
    return this.isNativeRuntimeAvailable();
  }

  private shouldAutoListenAfterPlayback(): boolean {
    if (this.currentAudioMode === 'off' || this.currentAudioMode === 'manual') {
      return false;
    }
    return this.continuousListeningMode || this.currentAutoListenEnabled;
  }

  private isNativeInteractionActive(): boolean {
    return this.isNativeSpeaking() || this.isNativeListening() || this.isNativeRealtimeActive();
  }

  private isNativeSpeaking(): boolean {
    return this.isNativeRuntimeAvailable() && this.nativeRuntimeState === 'speaking';
  }

  private isNativeListening(): boolean {
    return this.isNativeRuntimeAvailable() && this.nativeRuntimeState === 'listening';
  }

  private isNativeRealtimeActive(): boolean {
    return (
      this.isNativeRuntimeAvailable() &&
      (this.nativeRuntimeState === 'realtime_active' ||
        this.nativeRuntimeState === 'realtime_connecting')
    );
  }

  private isRealtimeRuntimeMode(): boolean {
    return this.currentVoiceSettings.voiceRuntimeMode === 'realtime';
  }

  private renderMicButtonIcon(mode: 'microphone' | 'speaker' | 'stop'): void {
    const svg = this.options.micButtonEl.querySelector<SVGElement>('svg.mic-icon');
    if (!svg || svg.dataset['mode'] === mode) {
      return;
    }
    svg.dataset['mode'] = mode;
    if (mode === 'stop') {
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.innerHTML = '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"></rect>';
      return;
    }
    if (mode === 'speaker') {
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.innerHTML =
        '<path d="M11 5 6 9H3v6h3l5 4V5Z"></path><path d="M15.5 8.5a5 5 0 0 1 0 7"></path><path d="M18.5 5.5a9 9 0 0 1 0 13"></path>';
      return;
    }
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.innerHTML =
      '<rect x="9" y="3" width="6" height="12" rx="3"></rect><path d="M12 19a6 6 0 0 0 6-6v-1h-2v1a4 4 0 0 1-8 0v-1H6v1a6 6 0 0 0 6 6z"></path><rect x="11" y="19" width="2" height="3"></rect><path d="M8 22h8a1 1 0 0 1 0 2H8a1 1 0 0 1 0-2z"></path>';
  }
}
