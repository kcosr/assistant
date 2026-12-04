import { EventEmitter } from 'node:events';

import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import {
  hangupOpenAiLiveSession,
  negotiateOpenAiLiveSession,
  OpenAiLiveSideband,
} from './openaiLive';

vi.mock('ws', () => ({
  default: Object.assign(vi.fn(), { CONNECTING: 0, OPEN: 1, CLOSING: 2 }),
}));

const createSessionOptions = {
  apiKey: 'test-key',
  offerSdp: 'v=0\r\n',
  session: {
    model: 'gpt-live-1.1',
    voice: 'marin',
    instructions: 'Delegate list updates.',
  },
};

function mockSocket(readyState: number = WebSocket.OPEN) {
  const socket = Object.assign(new EventEmitter(), {
    readyState,
    close: vi.fn(),
    send: vi.fn(),
  });
  vi.mocked(WebSocket).mockReturnValueOnce(socket as unknown as WebSocket);
  return socket;
}

function receive(socket: EventEmitter, event: Record<string, unknown>) {
  socket.emit('message', Buffer.from(JSON.stringify(event)));
}

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('negotiateOpenAiLiveSession', () => {
  it('posts a client-delegated WebRTC session with delayed acknowledgment and role-aware history', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json(
        {
          session: { id: 'live_123' },
          transport: { type: 'webrtc', sdp: 'v=0\r\na=answer\r\n' },
        },
        { status: 201 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      negotiateOpenAiLiveSession({
        ...createSessionOptions,
        session: {
          ...createSessionOptions.session,
          acknowledgementDelayMs: 800,
          input: [
            { role: 'user', text: 'Add milk to my list.' },
            { role: 'assistant', text: 'Which list?' },
          ],
        },
      }),
    ).resolves.toEqual({ answerSdp: 'v=0\r\na=answer\r\n', providerCallId: 'live_123' });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.openai.com/v1/live/sessions',
      expect.objectContaining({
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-key',
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
      }),
    );
    const body = JSON.parse(fetchMock.mock.calls[0]?.[1].body);
    expect(body).toEqual({
      session: {
        model: 'gpt-live-1.1',
        instructions: 'Delegate list updates.',
        audio: { output: { voice: 'marin' } },
        delegation: { type: 'client', acknowledgement_delay_ms: 800 },
        client: {
          data_channel: { allowed_client_events: [], allowed_server_events: [] },
        },
        store: false,
        input: [
          {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Add milk to my list.' }],
          },
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Which list?' }],
          },
        ],
      },
      transport: { type: 'webrtc', sdp: 'v=0\r\n' },
    });
  });

  it('surfaces upstream status without disclosing the upstream error body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('secret detail', { status: 403 })),
    );

    await expect(negotiateOpenAiLiveSession(createSessionOptions)).rejects.toThrow(
      /^OpenAI Live session creation failed \(403\)$/,
    );
  });

  it('rejects a response without a session id', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ session: {} })));

    await expect(negotiateOpenAiLiveSession(createSessionOptions)).rejects.toThrow(
      'OpenAI Live response omitted a valid session id',
    );
  });

  it('ends the upstream session if negotiation returns an invalid SDP answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ session: { id: 'live_123' }, transport: { type: 'webrtc', sdp: ' ' } }),
        ),
    );
    const socket = mockSocket();
    socket.send.mockImplementation(() => receive(socket, { type: 'session.closed' }));

    await expect(negotiateOpenAiLiveSession(createSessionOptions)).rejects.toThrow(
      'OpenAI Live response omitted a valid WebRTC SDP answer',
    );
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'session.close' }));
    expect(socket.close).toHaveBeenCalledOnce();
  });
});

describe('OpenAiLiveSideband', () => {
  it('attaches with server credentials and forwards events while leaving audio on WebRTC', async () => {
    const socket = mockSocket();
    const onEvent = vi.fn();
    const sideband = new OpenAiLiveSideband('test-key', 'live/a+b', onEvent, vi.fn());
    await sideband.connect();

    expect(WebSocket).toHaveBeenCalledWith(
      'wss://api.openai.com/v1/live/sessions/live%2Fa%2Bb/attach',
      {
        headers: { Authorization: 'Bearer test-key' },
      },
    );
    receive(socket, { type: 'session.input_audio.append', audio: 'audio' });
    receive(socket, { type: 'session.output_audio.delta', delta: 'audio' });
    const transcript = { type: 'session.input_transcript.delta', delta: 'Hello' };
    receive(socket, transcript);
    expect(onEvent).toHaveBeenCalledOnce();
    expect(onEvent).toHaveBeenCalledWith(transcript);
    sideband.close();
  });

  it('rejects connection failure without reporting a disconnect to the caller twice', async () => {
    const socket = mockSocket(WebSocket.CONNECTING);
    const onClose = vi.fn();
    const sideband = new OpenAiLiveSideband('test-key', 'live_123', vi.fn(), onClose);
    const opening = sideband.connect();

    socket.emit('close', 1006, Buffer.alloc(0));
    await expect(opening).rejects.toThrow('OpenAI Live sideband disconnected before opening');
    expect(onClose).not.toHaveBeenCalled();
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it('rejects and closes the socket if the sideband does not open in time', async () => {
    vi.useFakeTimers();
    const socket = mockSocket(WebSocket.CONNECTING);
    const sideband = new OpenAiLiveSideband('test-key', 'live_123', vi.fn(), vi.fn());

    const opening = expect(sideband.connect()).rejects.toThrow(
      'OpenAI Live sideband attachment timed out',
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await opening;
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it('sends a close command after the socket opens and waits for finalization', async () => {
    const socket = mockSocket(WebSocket.CONNECTING);
    const sideband = new OpenAiLiveSideband('test-key', 'live_123', vi.fn(), vi.fn());
    const opening = sideband.connect();
    const ending = sideband.endSession();
    const finalized = vi.fn();
    void ending.then(finalized);
    expect(sideband.endSession()).toBe(ending);
    expect(socket.send).not.toHaveBeenCalled();

    socket.readyState = WebSocket.OPEN;
    socket.emit('open');
    await opening;
    expect(socket.send).toHaveBeenCalledOnce();
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'session.close' }));
    await Promise.resolve();
    expect(finalized).not.toHaveBeenCalled();
    receive(socket, { type: 'session.closed', reason: 'close_requested' });

    await ending;
    expect(finalized).toHaveBeenCalledOnce();
    sideband.close();
    expect(socket.close).toHaveBeenCalledOnce();
  });

  it('disposes a teardown attachment if the provider does not confirm finalization', async () => {
    vi.useFakeTimers();
    const socket = mockSocket();

    const ending = hangupOpenAiLiveSession({ apiKey: 'test-key', providerCallId: 'live_123' });
    expect(socket.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);
    await ending;
    expect(socket.close).toHaveBeenCalledOnce();
  });
});
