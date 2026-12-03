export type VoiceProviderConfig =
  | { provider: 'realtime'; model: string; voice: string }
  | { provider: 'live'; model: string; voice: string; backendModel: string };

export function loadVoiceProviderConfig(options: {
  model?: string;
  voice?: string;
  ttsVoice: string | undefined;
}): VoiceProviderConfig {
  const provider = process.env['OPENAI_VOICE_PROVIDER']?.trim().toLowerCase() || 'realtime';
  if (provider === 'live') {
    return {
      provider,
      model: options.model?.trim() || process.env['OPENAI_LIVE_MODEL']?.trim() || 'gpt-live-1.1',
      voice: options.voice?.trim() || process.env['OPENAI_LIVE_VOICE']?.trim() || 'marin',
      backendModel: process.env['OPENAI_LIVE_BACKEND_MODEL']?.trim() || 'openai/gpt-5.6-luna',
    };
  }
  if (provider === 'realtime') {
    return {
      provider,
      model:
        options.model?.trim() || process.env['OPENAI_REALTIME_MODEL']?.trim() || 'gpt-realtime-2.1',
      voice:
        options.voice?.trim() ||
        process.env['OPENAI_REALTIME_VOICE']?.trim() ||
        options.ttsVoice ||
        'marin',
    };
  }
  throw new Error('OPENAI_VOICE_PROVIDER must be either realtime or live');
}
