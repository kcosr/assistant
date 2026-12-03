import type { RealtimeSessionConfig } from './types';
import { OpenAiSideband, type SidebandEventHandler, type SidebandOptions } from './openaiSideband';

export {
  formatSidebandCloseDetail,
  SIDEBAND_TCP_KEEPALIVE_INITIAL_DELAY_MS,
  SIDEBAND_WS_PING_INTERVAL_MS,
} from './openaiSideband';
export type { SidebandEventHandler } from './openaiSideband';

const OPENAI_API_ORIGIN = 'https://api.openai.com';

export interface NegotiateRealtimeResult {
  answerSdp: string;
  providerCallId: string;
}

export async function negotiateOpenAiRealtimeCall(options: {
  apiKey: string;
  offerSdp: string;
  session: RealtimeSessionConfig;
}): Promise<NegotiateRealtimeResult> {
  const form = new FormData();
  form.set('sdp', options.offerSdp);
  form.set(
    'session',
    JSON.stringify({
      type: 'realtime',
      model: options.session.model,
      instructions: options.session.instructions,
      audio: {
        output: {
          voice: options.session.voice,
        },
      },
      tools: options.session.tools,
      tool_choice: 'auto',
    }),
  );

  const response = await fetch(`${OPENAI_API_ORIGIN}/v1/realtime/calls`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${options.apiKey}`,
      Accept: 'application/sdp',
    },
    body: form,
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(
      `OpenAI realtime negotiate failed (${response.status}): ${detail.slice(0, 500)}`,
    );
  }

  const location = response.headers.get('location') ?? '';
  const providerCallId = location.split('/').filter(Boolean).at(-1) ?? '';
  if (!providerCallId.startsWith('rtc_')) {
    throw new Error('OpenAI realtime response omitted a valid call id');
  }

  const answerSdp = await response.text();
  if (!answerSdp.trim()) {
    throw new Error('OpenAI realtime returned an empty SDP answer');
  }

  return { answerSdp, providerCallId };
}

export class OpenAiRealtimeSideband extends OpenAiSideband {
  constructor(
    apiKey: string,
    providerCallId: string,
    onEvent: SidebandEventHandler,
    onClose: (reason: string) => void,
    options?: SidebandOptions,
  ) {
    super(
      apiKey,
      providerCallId,
      `wss://api.openai.com/v1/realtime?call_id=${encodeURIComponent(providerCallId)}`,
      onEvent,
      onClose,
      options,
    );
  }
}

export async function hangupOpenAiRealtimeCall(options: {
  apiKey: string;
  providerCallId: string;
}): Promise<void> {
  try {
    await fetch(
      `${OPENAI_API_ORIGIN}/v1/realtime/calls/${encodeURIComponent(options.providerCallId)}/hangup`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
        },
        signal: AbortSignal.timeout(5_000),
      },
    );
  } catch {
    // best-effort
  }
}
