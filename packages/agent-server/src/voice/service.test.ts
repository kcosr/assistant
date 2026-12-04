import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EnvConfig } from '../envConfig';
import { resolvePiSdkModel } from '../llm/piSdkProvider';
import { startSessionMessage } from '../sessionMessages';
import { CodingToolHost, type ToolContext, type ToolHost } from '../tools';
import { runLiveDelegation } from './liveDelegation';
import {
  hangupOpenAiLiveSession,
  negotiateOpenAiLiveSession,
  OpenAiLiveSideband,
} from './openaiLive';
import { negotiateOpenAiRealtimeCall, OpenAiRealtimeSideband } from './openaiRealtime';
import { VoiceService } from './service';

vi.mock('./openaiRealtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./openaiRealtime')>();
  return {
    ...actual,
    hangupOpenAiRealtimeCall: vi.fn(async () => {}),
    negotiateOpenAiRealtimeCall: vi.fn(),
    OpenAiRealtimeSideband: vi.fn(),
  };
});

vi.mock('./openaiLive', () => ({
  hangupOpenAiLiveSession: vi.fn(async () => {}),
  negotiateOpenAiLiveSession: vi.fn(),
  OpenAiLiveSideband: vi.fn(),
}));

vi.mock('./liveDelegation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./liveDelegation')>()),
  runLiveDelegation: vi.fn(),
}));

vi.mock('../sessionMessages', () => ({ startSessionMessage: vi.fn() }));

vi.mock('../llm/piSdkProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../llm/piSdkProvider')>()),
  resolvePiSdkModel: vi.fn(),
}));

const tempDirs: string[] = [];

function makeEnv(partial: Partial<EnvConfig> = {}): EnvConfig {
  return {
    port: 3000,
    toolsEnabled: true,
    dataDir: partial.dataDir ?? path.join(os.tmpdir(), 'voice-test'),
    audioInputMode: 'manual',
    audioSampleRate: 24000,
    audioTranscriptionEnabled: false,
    audioOutputVoice: undefined,
    audioOutputSpeed: undefined,
    ttsModel: 'gpt-4o-mini-tts',
    ttsVoice: 'alloy',
    ttsFrameDurationMs: 250,
    ttsBackend: 'openai',
    elevenLabsApiKey: undefined,
    elevenLabsVoiceId: undefined,
    elevenLabsModelId: undefined,
    elevenLabsBaseUrl: undefined,
    maxMessagesPerMinute: 0,
    maxAudioBytesPerMinute: 0,
    maxToolCallsPerMinute: 0,
    debugChatCompletions: false,
    debugHttpRequests: false,
    ...partial,
  };
}

function makeToolHost(callTool = vi.fn(async () => ({ ok: true }))): ToolHost {
  return {
    listTools: async () => [],
    callTool,
  };
}

function makeToolContext(sessionId: string): ToolContext {
  return {
    sessionId,
    signal: new AbortController().signal,
    eventStore: {} as NonNullable<ToolContext['eventStore']>,
    sessionHub: {} as NonNullable<ToolContext['sessionHub']>,
    sessionIndex: {} as NonNullable<ToolContext['sessionIndex']>,
    agentRegistry: {} as NonNullable<ToolContext['agentRegistry']>,
    envConfig: makeEnv(),
    baseToolHost: makeToolHost(),
  };
}

describe('VoiceService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.stubEnv('OPENAI_VOICE_PROVIDER', undefined);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(
      tempDirs.splice(0).map(async (dir) => {
        await fs.rm(dir, { recursive: true, force: true });
      }),
    );
  });

  it.each([0, 7])(
    'records native Bash exit %i with its status and structured result',
    async (exitCode) => {
      const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'voice-bash-result-'));
      tempDirs.push(dataDir);
      const send = vi.fn<(message: { type: string; item?: { output: string } }) => void>();
      let onProviderEvent: ((event: Record<string, unknown>) => void | Promise<void>) | undefined;
      vi.mocked(negotiateOpenAiRealtimeCall).mockResolvedValue({
        answerSdp: 'answer',
        providerCallId: 'provider-call',
      });
      vi.mocked(OpenAiRealtimeSideband).mockImplementation((_apiKey, _callId, onEvent) => {
        onProviderEvent = onEvent;
        return { connect: vi.fn(), close: vi.fn(), send } as unknown as OpenAiRealtimeSideband;
      });
      const service = new VoiceService(
        {
          envConfig: makeEnv({ dataDir, apiKey: 'test-key' }),
          toolHost: new CodingToolHost({ dataDir }),
          createToolContext: makeToolContext,
          toolAllowlist: ['bash'],
        },
        dataDir,
      );
      try {
        await service.init();
        const created = await service.createSession({});
        await service.negotiateOffer({ sessionId: created.session.id, offerSdp: 'offer' });
        expect(onProviderEvent).toBeDefined();
        await onProviderEvent!({
          type: 'response.function_call_arguments.done',
          name: 'bash',
          call_id: 'bash-result',
          arguments: JSON.stringify({ command: `printf "command output"; exit ${exitCode}` }),
        });

        const events = await service.events(created.session.id, 0);
        expect(events).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: 'tool',
              name: 'bash',
              status: exitCode === 0 ? 'completed' : 'failed',
              ...(exitCode === 0
                ? {}
                : { detail: expect.stringContaining('Command exited with code 7') }),
            }),
          ]),
        );
        const output = send.mock.calls.find(([message]) => message.item)?.[0].item?.output;
        expect(output).toBeDefined();
        const result = JSON.parse(output!);
        expect(result).toMatchObject({
          content: [{ type: 'text', text: expect.stringContaining('command output') }],
          structuredContent: { exit_code: exitCode, output: 'command output' },
          ...(exitCode === 0 ? {} : { isError: true }),
        });
        const conversation = await service.getConversation(created.conversationId);
        expect(
          conversation?.journal.find((entry) => entry.kind === 'tool_result')?.payload,
        ).toEqual(result);
      } finally {
        await service.shutdown();
      }
    },
    15_000,
  );

  it('reports not-configured without OPENAI_API_KEY', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'voice-svc-'));
    tempDirs.push(dataDir);
    const service = new VoiceService(
      {
        envConfig: makeEnv({ dataDir }),
        toolHost: makeToolHost(),
        createToolContext: makeToolContext,
      },
      dataDir,
    );
    await service.init();
    expect(service.capabilities().agentRealtime.status).toBe('not-configured');
    await service.shutdown();
  });

  it('creates a conversation and session', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'voice-svc-'));
    tempDirs.push(dataDir);
    const service = new VoiceService(
      {
        envConfig: makeEnv({ dataDir, apiKey: 'test-key' }),
        toolHost: makeToolHost(),
        createToolContext: makeToolContext,
      },
      dataDir,
    );
    await service.init();
    expect(service.capabilities().agentRealtime.status).toBe('ready');

    const created = await service.createSession({ listsInstanceId: 'default' });
    expect(created.conversationId).toBeTruthy();
    expect(created.session.state).toBe('created');

    const loaded = await service.getSession(created.session.id);
    expect(loaded?.conversationId).toBe(created.conversationId);
    await service.shutdown();
  });

  it('persists heartbeat lease timestamps', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'voice-svc-'));
    tempDirs.push(dataDir);
    const service = new VoiceService(
      {
        envConfig: makeEnv({ dataDir, apiKey: 'test-key' }),
        toolHost: makeToolHost(),
        createToolContext: makeToolContext,
      },
      dataDir,
    );
    await service.init();
    const created = await service.createSession({ listsInstanceId: 'default' });
    const before = created.session.updatedAtMs;
    await new Promise((resolve) => setTimeout(resolve, 5));
    const heartbeated = await service.heartbeat(created.session.id);
    expect(heartbeated?.updatedAtMs).toBeGreaterThanOrEqual(before);
    await service.shutdown();
  });
});

describe('VoiceService with GPT-Live', () => {
  let service: VoiceService;
  let dataDir: string;
  let providerEvent: (event: Record<string, unknown>) => void | Promise<void>;
  const connect = vi.fn(async () => {});
  const send = vi.fn();
  const endSession = vi.fn(async () => {});
  const close = vi.fn();
  const callTool = vi.fn(async () => ({ ok: true, title: 'Groceries' }));
  const getSession = vi.fn(async (sessionId: string) =>
    sessionId === 'thread-1' ? { sessionId, agentId: 'assistant' } : null,
  );
  const getAgent = vi.fn(() => ({ agentId: 'assistant', type: 'chat' }));

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv('OPENAI_VOICE_PROVIDER', 'live');
    vi.stubEnv('OPENAI_LIVE_MODEL', 'gpt-live-1.1');
    vi.stubEnv('OPENAI_LIVE_VOICE', 'marin');
    vi.stubEnv('OPENAI_LIVE_BACKEND_MODEL', 'fixture/text-model');
    vi.mocked(resolvePiSdkModel).mockResolvedValue({
      providerId: 'fixture',
      modelId: 'text-model',
      model: { id: 'text-model' } as Awaited<ReturnType<typeof resolvePiSdkModel>>['model'],
    });
    vi.mocked(negotiateOpenAiLiveSession).mockResolvedValue({
      answerSdp: 'live-answer',
      providerCallId: 'live_test',
    });
    vi.mocked(OpenAiLiveSideband).mockImplementation((_apiKey, _providerId, onEvent) => {
      providerEvent = onEvent;
      return { connect, send, endSession, close } as unknown as OpenAiLiveSideband;
    });
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'voice-live-'));
    service = new VoiceService(
      {
        envConfig: makeEnv({ dataDir, apiKey: 'test-key' }),
        toolHost: {
          async listTools() {
            return [
              { name: 'lists_get', description: 'Look up a list', parameters: { type: 'object' } },
              {
                name: 'lists_delete',
                description: 'Delete a list',
                parameters: { type: 'object' },
              },
              {
                name: 'interaction_end',
                description: 'End the conversation',
                parameters: { type: 'object' },
              },
              {
                name: 'unlisted',
                description: 'Outside the voice allowlist',
                parameters: { type: 'object' },
              },
            ];
          },
          callTool,
        },
        createToolContext: (sessionId) => ({
          ...makeToolContext(sessionId),
          sessionIndex: { getSession } as unknown as NonNullable<ToolContext['sessionIndex']>,
          agentRegistry: { getAgent } as unknown as NonNullable<ToolContext['agentRegistry']>,
        }),
        toolAllowlist: ['lists_*', 'interaction_end'],
        toolDenylist: ['lists_delete'],
      },
      dataDir,
    );
    await service.init();
  });

  afterEach(async () => {
    await service.shutdown();
    vi.unstubAllEnvs();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  async function speakAndDelegate(text: string): Promise<void> {
    await providerEvent({
      type: 'session.input_transcript.delta',
      event_id: 'utterance',
      delta: text,
      start_ms: 500,
      end_ms: 1000,
    });
    await providerEvent({
      type: 'session.delegation.created',
      offset_ms: 1100,
      delegation: { id: 'delegation_1', target: 'client' },
    });
  }

  it('uses the local tool host and returns the delegation result through the Live sideband', async () => {
    expect(service.capabilities().agentRealtime).toEqual({
      status: 'ready',
      provider: 'live',
      model: 'gpt-live-1.1',
      voice: 'marin',
    });
    vi.mocked(runLiveDelegation).mockImplementationOnce(async (options) => {
      expect(options.model.id).toBe('text-model');
      expect(options.transcript).toContain('Find my groceries list');
      expect(options.tools.map((tool) => tool.name)).toEqual(['lists_get', 'interaction_end']);
      const result = await options.executeTool({
        name: 'lists_get',
        callId: 'list_1',
        argsJson: '{}',
      });
      expect(result).toEqual({ ok: true, title: 'Groceries' });
      return 'Your list is Groceries.';
    });
    const { session, conversationId } = await service.createSession({
      listsInstanceId: 'personal',
    });
    await expect(
      service.negotiateOffer({ sessionId: session.id, offerSdp: 'offer' }),
    ).resolves.toEqual({
      answerSdp: 'live-answer',
      providerCallId: 'live_test',
    });
    expect(negotiateOpenAiRealtimeCall).not.toHaveBeenCalled();
    expect(resolvePiSdkModel).toHaveBeenCalledWith({ modelSpec: 'fixture/text-model' });
    await speakAndDelegate('Find my groceries list.');
    await vi.waitFor(
      () =>
        expect(send).toHaveBeenCalledWith({
          type: 'session.commentary.append',
          delegation_id: 'delegation_1',
          content: 'Your list is Groceries.',
          event_id: expect.any(String),
        }),
      { timeout: 3_000 },
    );
    expect(callTool).toHaveBeenCalledWith(
      'lists_get',
      '{"instance_id":"personal"}',
      expect.objectContaining({
        sessionId: `voice:${conversationId}`,
        signal: expect.any(AbortSignal),
      }),
    );
    await service.closeSession(session.id);
    expect(endSession).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect((await service.getConversation(conversationId))?.journal).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'user_transcript', text: 'Find my groceries list.' }),
        expect.objectContaining({ kind: 'tool_result', toolName: 'lists_get' }),
      ]),
    );
    expect(await service.getSession(session.id)).toMatchObject({
      state: 'closed',
      lastError: null,
    });
  });

  it('sends the spoken request to the selected thread and speaks its final reply', async () => {
    vi.mocked(startSessionMessage).mockResolvedValueOnce({
      response: {
        status: 'complete',
        sessionId: 'thread-1',
        sessionName: 'Voice thread',
        agentId: 'assistant',
        created: false,
        responseId: 'reply-1',
        response: '**Your tests passed.**',
        truncated: false,
        durationMs: 10,
        toolCallCount: 0,
        toolCalls: [],
      },
    });
    const { session } = await service.createSession({ delegationSessionId: 'thread-1' });
    expect(session.delegationSessionId).toBe('thread-1');
    await service.negotiateOffer({ sessionId: session.id, offerSdp: 'offer' });
    expect(negotiateOpenAiLiveSession).toHaveBeenCalledWith(
      expect.objectContaining({
        session: expect.objectContaining({
          instructions: expect.stringContaining('default Assistant chat thread'),
          acknowledgementDelayMs: 800,
          input: [],
        }),
      }),
    );
    await providerEvent({
      type: 'session.output_transcript.delta',
      event_id: 'earlier-question',
      delta: 'Did you mean the unit tests?',
      start_ms: 0,
      end_ms: 400,
    });
    await speakAndDelegate('Yes, did they pass?');

    expect(send).toHaveBeenNthCalledWith(1, {
      type: 'session.thinking.append',
      delegation_id: 'delegation_1',
      content: '',
      event_id: expect.any(String),
    });
    await vi.waitFor(
      () =>
        expect(send).toHaveBeenCalledWith({
          type: 'session.commentary.append',
          delegation_id: 'delegation_1',
          content: 'Your tests passed.',
          event_id: expect.any(String),
        }),
      { timeout: 3_000 },
    );
    expect(startSessionMessage).toHaveBeenCalledTimes(1);
    expect(startSessionMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          sessionId: 'thread-1',
          content: 'Yes, did they pass?',
          mode: 'sync',
          inputType: 'audio',
          durationMs: 500,
        }),
        liveVoice: {
          signal: expect.any(AbortSignal),
          promptContext: expect.stringContaining('Assistant: Did you mean the unit tests?'),
        },
      }),
    );
    expect(resolvePiSdkModel).not.toHaveBeenCalled();
    expect(runLiveDelegation).not.toHaveBeenCalled();
    expect(callTool).not.toHaveBeenCalled();
  });

  it('rejects an unavailable or external thread before creating a call', async () => {
    await expect(
      service.createSession({ conversationId: 'invalid-call', delegationSessionId: 'missing' }),
    ).rejects.toThrow('default voice thread was not found');
    getAgent.mockReturnValueOnce({ agentId: 'assistant', type: 'external' });
    await expect(
      service.createSession({ conversationId: 'invalid-call', delegationSessionId: 'thread-1' }),
    ).rejects.toThrow('Choose a voice thread with an Assistant chat agent');
    expect(await service.getConversation('invalid-call')).toBeNull();
  });

  it('cancels a delegated thread turn when the call closes', async () => {
    const { session } = await service.createSession({ delegationSessionId: 'thread-1' });
    await service.negotiateOffer({ sessionId: session.id, offerSdp: 'offer' });
    let threadSignal: AbortSignal | undefined;
    vi.mocked(startSessionMessage).mockImplementationOnce(async ({ liveVoice }) => {
      threadSignal = liveVoice?.signal;
      return new Promise((_resolve, reject) => {
        threadSignal?.addEventListener('abort', () => reject(threadSignal?.reason), { once: true });
      });
    });
    await speakAndDelegate('Run the tests.');
    await vi.waitFor(() => expect(threadSignal).toBeDefined(), { timeout: 3_000 });
    await service.closeSession(session.id);
    expect(threadSignal?.aborted).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'session.thinking.append' }));
  });

  it('ends a Live call when the backend uses interaction_end', async () => {
    const { session } = await service.createSession({});
    let delegationSignal: AbortSignal | undefined;
    vi.mocked(runLiveDelegation).mockImplementationOnce(async (options) => {
      delegationSignal = options.signal;
      await options.executeTool({ name: 'interaction_end', callId: 'end_1', argsJson: '{}' });
      return 'Goodbye';
    });
    await service.negotiateOffer({ sessionId: session.id, offerSdp: 'offer' });
    await speakAndDelegate('Please end this call.');
    await vi.waitFor(
      async () =>
        expect(await service.events(session.id, 0)).toContainEqual(
          expect.objectContaining({ type: 'closed', reason: 'agent_end' }),
        ),
      { timeout: 3_000 },
    );
    expect(delegationSignal?.aborted).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(callTool).not.toHaveBeenCalled();
  });

  it('waits for a Live call whose provider teardown was already started', async () => {
    const { session } = await service.createSession({});
    await service.negotiateOffer({ sessionId: session.id, offerSdp: 'offer' });
    let finishProviderClose!: () => void;
    endSession.mockReturnValueOnce(
      new Promise((resolve) => {
        finishProviderClose = resolve;
      }),
    );

    const closing = service.closeSession(session.id);
    const stopped = vi.fn();
    const shutdown = service.shutdown().then(stopped);
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(stopped).not.toHaveBeenCalled();
    } finally {
      finishProviderClose();
      await Promise.all([closing, shutdown]);
    }
    expect((await service.getSession(session.id))?.state).toBe('closed');
  });

  it('cleans up a negotiated provider session if the client closes before the answer arrives', async () => {
    const { session } = await service.createSession({});
    let finishOffer: ((answer: { answerSdp: string; providerCallId: string }) => void) | undefined;
    vi.mocked(negotiateOpenAiLiveSession).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOffer = resolve;
        }),
    );
    const offer = service.negotiateOffer({ sessionId: session.id, offerSdp: 'offer' });
    const rejection = expect(offer).rejects.toThrow('Voice session closed during negotiation');
    await vi.waitFor(() => expect(finishOffer).toBeDefined());
    await expect(
      service.negotiateOffer({ sessionId: session.id, offerSdp: 'duplicate' }),
    ).rejects.toThrow('Voice session is unavailable for negotiation');
    await service.closeSession(session.id);
    finishOffer!({ answerSdp: 'live-answer', providerCallId: 'live_cancelled' });
    await rejection;
    expect(hangupOpenAiLiveSession).toHaveBeenCalledWith({
      apiKey: 'test-key',
      providerCallId: 'live_cancelled',
    });
    expect(connect).not.toHaveBeenCalled();
    expect((await service.getSession(session.id))?.state).toBe('closed');
  });

  it('ends the previous Live provider session before reusing its voice conversation', async () => {
    const prior = await service.createSession({});
    await service.negotiateOffer({ sessionId: prior.session.id, offerSdp: 'offer' });
    await providerEvent({
      type: 'session.output_transcript.delta',
      event_id: 'reply_1',
      delta: 'Remember this reply.',
      start_ms: 0,
      end_ms: 1000,
    });

    const next = await service.createSession({ conversationId: prior.conversationId });
    expect(endSession).toHaveBeenCalledTimes(1);
    expect((await service.getSession(prior.session.id))?.state).toBe('closed');
    const events = await service.events(prior.session.id, 0);
    const lastTranscript = events.findIndex((event) => event.type === 'transcript');
    const closed = events.findIndex((event) => event.type === 'closed');
    expect(lastTranscript).toBeGreaterThanOrEqual(0);
    expect(closed).toBeGreaterThan(lastTranscript);

    await service.negotiateOffer({ sessionId: next.session.id, offerSdp: 'next-offer' });
    expect(negotiateOpenAiLiveSession).toHaveBeenLastCalledWith(
      expect.objectContaining({
        session: expect.objectContaining({
          input: [{ role: 'assistant', text: 'Remember this reply.' }],
        }),
      }),
    );
  });

  it('rejects an unknown delegation model before opening an OpenAI Live session', async () => {
    vi.mocked(resolvePiSdkModel).mockRejectedValueOnce(new Error('Pi registry error'));
    const { session } = await service.createSession({});

    await expect(
      service.negotiateOffer({ sessionId: session.id, offerSdp: 'offer' }),
    ).rejects.toThrow(
      'Configured GPT-Live backend model "fixture/text-model" is unavailable in the Pi registry',
    );
    expect(negotiateOpenAiLiveSession).not.toHaveBeenCalled();
    expect(await service.getSession(session.id)).toMatchObject({
      state: 'failed',
      lastError: expect.stringContaining('OPENAI_LIVE_BACKEND_MODEL'),
    });
  });
});
