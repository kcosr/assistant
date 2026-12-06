// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';

import { getWebClientElements } from './webClientElements';

describe('getWebClientElements', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('includes the reminder Focus checkbox in the main Settings dropdown', () => {
    const html = fs.readFileSync(
      path.resolve(process.cwd(), 'packages/web-client/public/index.html'),
      'utf8',
    );
    const dom = new JSDOM(html);
    document.body.innerHTML = dom.window.document.body.innerHTML;

    const elements = getWebClientElements();

    expect(elements?.listReminderFocusCheckbox?.type).toBe('checkbox');
    expect(elements?.listReminderFocusCheckbox?.closest('#settings-dropdown')).toBe(
      elements?.settingsDropdown,
    );
  });

  it('returns the voice settings controls when present', () => {
    const html = fs.readFileSync(
      path.resolve(process.cwd(), 'packages/web-client/public/index.html'),
      'utf8',
    );
    const dom = new JSDOM(html);
    document.body.innerHTML = dom.window.document.body.innerHTML;

    const elements = getWebClientElements();

    expect(elements).not.toBeNull();
    expect(elements?.voiceSettingsButton.id).toBe('voice-settings-button');
    expect(elements?.voiceSettingsModal.id).toBe('voice-settings-modal');
    expect(elements?.voiceSettingsCloseButton.id).toBe('voice-settings-close-button');
    expect(elements?.voiceRuntimeModeSelect?.id).toBe('voice-runtime-mode-select');
    expect(elements?.audioModeSelect?.id).toBe('audio-mode-select');
    expect(elements?.autoListenCheckbox?.id).toBe('auto-listen-checkbox');
    expect(elements?.voiceMediaButtonsControl.id).toBe('voice-media-buttons-control');
    expect(elements?.voiceMediaButtonsCheckbox.id).toBe('voice-media-buttons-checkbox');
    expect(elements?.voiceMediaButtonsCheckbox.type).toBe('checkbox');
    expect(elements?.localResponseVoiceOnlyCheckbox?.id).toBe('local-response-voice-only-checkbox');
    expect(elements?.standaloneNotificationPlaybackCheckbox?.id).toBe(
      'standalone-notification-playback-checkbox',
    );
    expect(elements?.notificationTitlePlaybackCheckbox?.id).toBe(
      'notification-title-playback-checkbox',
    );
    expect(elements?.speechServerBaseUrlInput.id).toBe('speech-server-base-url-input');
    expect(elements?.voicePreferredSessionButton.id).toBe('voice-preferred-session-button');
    expect(elements?.voicePreferredSessionLabel.id).toBe('voice-preferred-session-label');
    expect(document.getElementById('voice-preferred-session-select')).toBeNull();
    expect(elements?.voiceTtsPreferredSessionOnlyCheckbox.id).toBe(
      'voice-tts-preferred-session-only-checkbox',
    );
    expect(elements?.voiceMicInputSelect.id).toBe('voice-mic-input-select');
    expect(elements?.voiceRecognitionStartTimeoutInput.id).toBe(
      'voice-recognition-start-timeout-input',
    );
    expect(elements?.voiceRecognitionCompletionTimeoutInput.id).toBe(
      'voice-recognition-completion-timeout-input',
    );
    expect(elements?.voiceRecognitionEndSilenceInput.id).toBe(
      'voice-recognition-end-silence-input',
    );
    expect(elements?.voiceRecognizeStopCommandControl.id).toBe(
      'voice-recognize-stop-command-control',
    );
    expect(elements?.voiceRecognizeStopCommandCheckbox.id).toBe(
      'voice-recognize-stop-command-checkbox',
    );
    expect(elements?.voiceRecognitionCueControl.id).toBe('voice-recognition-cue-control');
    expect(elements?.voiceRecognitionCueCheckbox.id).toBe('voice-recognition-cue-checkbox');
    expect(elements?.voiceRecognitionCueGainControl.id).toBe('voice-recognition-cue-gain-control');
    expect(elements?.voiceRecognitionCueGainSlider.id).toBe('voice-recognition-cue-gain-slider');
    expect(elements?.voiceRecognitionCueGainValue.id).toBe('voice-recognition-cue-gain-value');
    expect(elements?.voiceStartupPreRollControl.id).toBe('voice-startup-pre-roll-control');
    expect(elements?.voiceStartupPreRollSlider.id).toBe('voice-startup-pre-roll-slider');
    expect(elements?.voiceStartupPreRollValue.id).toBe('voice-startup-pre-roll-value');
    expect(elements?.voiceTtsGainControl.id).toBe('voice-tts-gain-control');
    expect(elements?.voiceTtsGainSlider.id).toBe('voice-tts-gain-slider');
    expect(elements?.voiceTtsGainValue.id).toBe('voice-tts-gain-value');
    expect(elements?.selectedPanelOutlinesCheckbox.id).toBe('selected-panel-outlines-checkbox');
    expect(elements?.rightOptionFocusChatCheckbox.id).toBe('right-option-focus-chat-checkbox');
  });

  it('keeps the voice settings modal hidden in the static document', () => {
    const html = fs.readFileSync(
      path.resolve(process.cwd(), 'packages/web-client/public/index.html'),
      'utf8',
    );
    const dom = new JSDOM(html);
    const modal = dom.window.document.getElementById('voice-settings-modal');

    expect(modal).not.toBeNull();
    expect(modal?.hidden).toBe(true);
    expect((modal as HTMLElement | null)?.style.display).toBe('none');
    expect(modal?.parentElement?.tagName).toBe('BODY');

    const mediaButtonsControl = dom.window.document.getElementById('voice-media-buttons-control');
    expect(mediaButtonsControl?.hasAttribute('hidden')).toBe(true);

    const recognitionCueControl = dom.window.document.getElementById(
      'voice-recognition-cue-control',
    );
    expect(recognitionCueControl?.hasAttribute('hidden')).toBe(true);

    const recognizeStopCommandControl = dom.window.document.getElementById(
      'voice-recognize-stop-command-control',
    );
    expect(recognizeStopCommandControl?.hasAttribute('hidden')).toBe(true);

    const startupPreRollControl = dom.window.document.getElementById(
      'voice-startup-pre-roll-control',
    );
    expect(startupPreRollControl?.hasAttribute('hidden')).toBe(true);

    const ttsGainControl = dom.window.document.getElementById('voice-tts-gain-control');
    expect(ttsGainControl?.hasAttribute('hidden')).toBe(true);
  });
});
