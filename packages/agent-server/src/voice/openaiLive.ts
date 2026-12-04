import WebSocket from 'ws';

import { OpenAiSideband, type SidebandEventHandler } from './openaiSideband';

const LIVE_SESSIONS_URL = 'https://api.openai.com/v1/live/sessions';
const LIVE_SIDEBAND_URL = 'wss://api.openai.com/v1/live/sessions';
const LIVE_CREATE_TIMEOUT_MS = 20_000;
const LIVE_ATTACH_TIMEOUT_MS = 5_000;
const LIVE_CLOSE_TIMEOUT_MS = 5_000;

interface OpenAiLiveSessionConfig {
  model: string;
  voice: string;
  instructions: string;
  acknowledgementDelayMs?: number;
  input?: readonly { role: 'user' | 'assistant'; text: string }[];
}

export async function negotiateOpenAiLiveSession(options: {
  apiKey: string;
  offerSdp: string;
  session: OpenAiLiveSessionConfig;
}): Promise<{ answerSdp: string; providerCallId: string }> {
  const { model, voice, instructions, acknowledgementDelayMs, input } = options.session;
  const history = input?.map(({ role, text }) => ({
    type: 'message',
    role,
    content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
  }));
  const response = await fetch(LIVE_SESSIONS_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${options.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      session: {
        model,
        instructions,
        audio: { output: { voice } },
        delegation: {
          type: 'client',
          ...(acknowledgementDelayMs !== undefined
            ? { acknowledgement_delay_ms: acknowledgementDelayMs }
            : {}),
        },
        client: {
          data_channel: { allowed_client_events: [], allowed_server_events: [] },
        },
        store: false,
        ...(history?.length ? { input: history } : {}),
      },
      transport: { type: 'webrtc', sdp: options.offerSdp },
    }),
    signal: AbortSignal.timeout(LIVE_CREATE_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`OpenAI Live session creation failed (${response.status})`);
  }

  const result = (await response.json().catch(() => null)) as {
    session?: { id?: unknown };
    transport?: { type?: unknown; sdp?: unknown };
  } | null;
  const providerCallId = result?.session?.id;
  if (typeof providerCallId !== 'string' || !providerCallId.trim()) {
    throw new Error('OpenAI Live response omitted a valid session id');
  }

  const answerSdp = result?.transport?.sdp;
  if (result?.transport?.type !== 'webrtc' || typeof answerSdp !== 'string' || !answerSdp.trim()) {
    await hangupOpenAiLiveSession({ apiKey: options.apiKey, providerCallId });
    throw new Error('OpenAI Live response omitted a valid WebRTC SDP answer');
  }

  return { answerSdp, providerCallId };
}

export class OpenAiLiveSideband extends OpenAiSideband {
  private opened = false;
  private sessionEnded = false;
  private endingSession: Promise<void> | undefined;
  private confirmSessionClose: (() => void) | undefined;

  constructor(
    apiKey: string,
    providerCallId: string,
    onEvent: SidebandEventHandler,
    onClose: (reason: string) => void,
  ) {
    super(
      apiKey,
      providerCallId,
      `${LIVE_SIDEBAND_URL}/${encodeURIComponent(providerCallId)}/attach`,
      onEvent,
      onClose,
    );
  }

  override async connect(): Promise<void> {
    super.connect();
    const socket = this.socket;
    if (!socket) {
      throw new Error('Could not attach OpenAI Live sideband');
    }
    if (socket.readyState === WebSocket.OPEN) {
      this.opened = true;
      return;
    }

    try {
      await new Promise<void>((resolve, reject) => {
        const onOpen = () => {
          this.opened = true;
          finish();
        };
        const onDisconnect = () =>
          finish(new Error('OpenAI Live sideband disconnected before opening'));
        const finish = (error?: Error) => {
          clearTimeout(timeout);
          socket.off('open', onOpen);
          socket.off('close', onDisconnect);
          socket.off('error', onDisconnect);
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        };
        const timeout = setTimeout(
          () => finish(new Error('OpenAI Live sideband attachment timed out')),
          LIVE_ATTACH_TIMEOUT_MS,
        );
        socket.once('open', onOpen);
        socket.once('close', onDisconnect);
        socket.once('error', onDisconnect);
      });
    } catch (error) {
      this.close();
      throw error;
    }
  }

  /** Ask Live to close the WebRTC session before disconnecting the sideband. */
  endSession(): Promise<void> {
    if (this.endingSession) {
      return this.endingSession;
    }
    const socket = this.socket;
    if (this.sessionEnded || !socket || socket.readyState >= WebSocket.CLOSING) {
      return Promise.resolve();
    }

    this.endingSession = new Promise<void>((resolve) => {
      const requestClose = () => {
        try {
          this.send({ type: 'session.close' });
        } catch {
          finish();
        }
      };
      const finish = () => {
        clearTimeout(timeout);
        socket.off('open', requestClose);
        socket.off('close', finish);
        socket.off('error', finish);
        this.confirmSessionClose = undefined;
        resolve();
      };
      const timeout = setTimeout(() => {
        console.warn(
          `[voice:sideband] OpenAI Live session close timed out sessionId=${this.providerCallId}`,
        );
        finish();
      }, LIVE_CLOSE_TIMEOUT_MS);
      this.confirmSessionClose = finish;
      socket.once('close', finish);
      socket.once('error', finish);
      if (socket.readyState === WebSocket.CONNECTING) {
        socket.once('open', requestClose);
      } else {
        requestClose();
      }
    });
    return this.endingSession;
  }

  protected override handleEvent(event: Record<string, unknown>): void | Promise<void> {
    const type = event['type'];
    if (type === 'session.closed') {
      this.sessionEnded = true;
      this.confirmSessionClose?.();
    }
    // The peer connection carries media. Reflected audio is redundant for Assistant.
    if (type === 'session.input_audio.append' || type === 'session.output_audio.delta') {
      return;
    }
    return super.handleEvent(event);
  }

  protected override handleDisconnect(reason: string): void {
    // The connect promise reports startup failure to the caller.
    if (this.opened) {
      super.handleDisconnect(reason);
    }
  }
}

/** Best-effort teardown when a Live WebRTC session has no usable sideband attachment. */
export async function hangupOpenAiLiveSession(options: {
  apiKey: string;
  providerCallId: string;
}): Promise<void> {
  const sideband = new OpenAiLiveSideband(
    options.apiKey,
    options.providerCallId,
    () => undefined,
    () => undefined,
  );
  try {
    await Promise.all([sideband.connect(), sideband.endSession()]);
  } catch {
    // The media connection may already be gone.
  } finally {
    sideband.close();
  }
}
