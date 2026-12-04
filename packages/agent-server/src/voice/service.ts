import type { EnvConfig } from '../envConfig';
import { resolvePiSdkModel } from '../llm/piSdkProvider';
import type { ToolContext, ToolHost } from '../tools';
import { getAgentToolResultError } from '../tools';

import {
  buildRealtimeInstructions,
  buildRealtimeToolsFromHost,
  isToolAllowedForVoiceRealtime,
  withListsInstanceIdDefault,
} from './listsTools';
import { isInteractionEndTool } from '../interactionEndTool';
import { LiveConversation } from './liveConversation';
import { runLiveDelegation } from './liveDelegation';
import {
  hangupOpenAiLiveSession,
  negotiateOpenAiLiveSession,
  OpenAiLiveSideband,
} from './openaiLive';
import {
  hangupOpenAiRealtimeCall,
  negotiateOpenAiRealtimeCall,
  OpenAiRealtimeSideband,
} from './openaiRealtime';
import { loadVoiceProviderConfig, type VoiceProviderConfig } from './providerConfig';
import { realtimeToolSessionId } from './constants';
import { VoiceStore } from './store';
import {
  delegateToVoiceThread,
  isLiveCallHangup,
  validateLiveVoiceThread,
} from './threadDelegation';
import type {
  VoiceCapabilities,
  VoiceClientEventInput,
  VoiceConversationId,
  VoiceConversationRecord,
  VoiceSessionId,
  VoiceSessionRecord,
  VoiceSessionState,
} from './types';

export interface VoiceServiceOptions {
  envConfig: EnvConfig;
  toolHost: ToolHost;
  createToolContext: (sessionId: string) => ToolContext;
  model?: string;
  voice?: string;
  /**
   * Duplex voice tool globs. Missing/empty allowlist => no tools (explicit opt-in).
   */
  toolAllowlist?: string[];
  toolDenylist?: string[];
  /** Optional instructions override from app config. */
  instructions?: string;
}

interface ActiveVoiceCall {
  conversationId: VoiceConversationId;
  providerCallId: string;
  sideband: OpenAiRealtimeSideband | OpenAiLiveSideband;
  endProviderSession: (connection: Exclude<ProviderConnection, 'closed'>) => Promise<void>;
  listsInstanceId: string;
  abortController: AbortController;
  liveConversation?: LiveConversation;
}

type ProviderConnection = 'attached' | 'disconnected' | 'closed';

/** Drop duplex voice sessions that miss heartbeats for this long (client interval is 15s). */
const HEARTBEAT_LEASE_MS = 45_000;
const LEASE_REAPER_INTERVAL_MS = 15_000;
/** Cap retained closed/failed sessions in the durable store. */
const MAX_TERMINAL_SESSIONS = 100;
const LIVE_DELEGATION_TIMEOUT_MS = 120_000;
const OPEN_SESSION_STATES: readonly VoiceSessionState[] = [
  'created',
  'connecting',
  'connected',
  'closing',
];

export class VoiceService {
  private readonly store: VoiceStore;
  private readonly activeCalls = new Map<VoiceSessionId, ActiveVoiceCall>();
  private readonly finishingSessions = new Map<VoiceSessionId, Promise<void>>();
  private readonly providerConfig: VoiceProviderConfig;
  private leaseReaperTimer: ReturnType<typeof setInterval> | null = null;
  private shuttingDown = false;

  constructor(
    private readonly options: VoiceServiceOptions,
    dataDir: string,
  ) {
    this.store = new VoiceStore(dataDir);
    this.providerConfig = loadVoiceProviderConfig({
      ...options,
      ttsVoice: options.envConfig.ttsVoice,
    });
  }

  async init(): Promise<void> {
    await this.store.init();
    this.startLeaseReaper();
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    if (this.leaseReaperTimer) {
      clearInterval(this.leaseReaperTimer);
      this.leaseReaperTimer = null;
    }
    await Promise.all([
      ...this.finishingSessions.values(),
      ...[...this.activeCalls.keys()].map((sessionId) =>
        this.closeSession(sessionId, 'server_shutdown'),
      ),
    ]);
  }

  capabilities(): VoiceCapabilities {
    const { provider, model, voice } = this.providerConfig;
    return {
      agentRealtime: {
        status: this.options.envConfig.apiKey ? 'ready' : 'not-configured',
        provider,
        model,
        voice,
      },
    };
  }

  async createConversation(input: { conversationId?: string | null; listsInstanceId?: string }) {
    return this.store.getOrCreateConversation({
      ...(input.conversationId !== undefined ? { conversationId: input.conversationId } : {}),
      ...(input.listsInstanceId !== undefined ? { listsInstanceId: input.listsInstanceId } : {}),
    });
  }

  async getConversation(id: VoiceConversationId) {
    return this.store.getConversation(id);
  }

  async createSession(input: {
    conversationId?: string | null;
    listsInstanceId?: string;
    delegationSessionId?: string;
  }): Promise<{ conversationId: string; session: VoiceSessionRecord }> {
    if (this.shuttingDown) {
      throw new Error('Voice service is shutting down');
    }
    const delegationSessionId =
      this.providerConfig.provider === 'live' ? input.delegationSessionId?.trim() : undefined;
    if (delegationSessionId) {
      await validateLiveVoiceThread(this.options.createToolContext(delegationSessionId));
    }
    const conversation = await this.store.getOrCreateConversation({
      ...(input.conversationId !== undefined ? { conversationId: input.conversationId } : {}),
      ...(input.listsInstanceId !== undefined ? { listsInstanceId: input.listsInstanceId } : {}),
    });
    const { session, replacedSessionId } = await this.store.createSession({
      conversationId: conversation.id,
      listsInstanceId: input.listsInstanceId?.trim() || conversation.listsInstanceId,
      ...(delegationSessionId ? { delegationSessionId } : {}),
    });
    if (replacedSessionId) {
      await this.closeSession(replacedSessionId, 'replaced_by_new_session');
    }
    return { conversationId: conversation.id, session };
  }

  async getSession(sessionId: VoiceSessionId) {
    return this.store.getSession(sessionId);
  }

  async negotiateOffer(input: {
    sessionId: VoiceSessionId;
    offerSdp: string;
  }): Promise<{ answerSdp: string; providerCallId: string }> {
    const apiKey = this.requireApiKey();
    if (this.shuttingDown) {
      throw new Error('Voice service is shutting down');
    }
    const session = await this.store.updateSession(
      input.sessionId,
      { state: 'connecting' },
      { from: ['created'], events: [{ type: 'session_state', state: 'connecting' }] },
    );
    if (!session) {
      throw new Error('Voice session is unavailable for negotiation');
    }

    let call: ActiveVoiceCall | undefined;
    let registered = false;
    try {
      const conversation = await this.store.getConversation(session.conversationId);
      if (!conversation) {
        throw new Error('Voice conversation not found');
      }
      const started = await this.createProviderCall(apiKey, input.offerSdp, session, conversation);
      call = started.call;
      if (session.state !== 'connecting' || this.shuttingDown) {
        throw new Error('Voice session closed during negotiation');
      }
      this.activeCalls.set(session.id, call);
      registered = true;
      await call.sideband.connect();
      const connected = await this.store.updateSession(
        session.id,
        { state: 'connected', providerCallId: call.providerCallId, lastError: null },
        { from: ['connecting'], events: [{ type: 'session_state', state: 'connected' }] },
      );
      if (connected?.state !== 'connected' || this.activeCalls.get(session.id) !== call) {
        throw new Error('Voice session closed during negotiation');
      }
      return { answerSdp: started.answerSdp, providerCallId: call.providerCallId };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Voice session negotiation failed';
      if (call && !registered) {
        await this.disposeCall(call, 'disconnected');
      }
      await this.failSession(session.id, reason, 'disconnected');
      throw error;
    }
  }

  private async createProviderCall(
    apiKey: string,
    offerSdp: string,
    session: VoiceSessionRecord,
    conversation: VoiceConversationRecord,
  ): Promise<{ answerSdp: string; call: ActiveVoiceCall }> {
    const config = this.providerConfig;
    const threadId = config.provider === 'live' ? session.delegationSessionId : undefined;
    const tools = threadId
      ? []
      : await buildRealtimeToolsFromHost({
          listTools: () => this.options.toolHost.listTools(),
          toolAllowlist: this.options.toolAllowlist,
          toolDenylist: this.options.toolDenylist,
        });
    const onClose = (reason: string): void => {
      if (this.activeCalls.has(session.id)) {
        void this.failSession(session.id, reason, 'disconnected').catch((error) => {
          console.warn('[voice] failed to finish disconnected session', error);
        });
      }
    };
    const callContext = {
      conversationId: conversation.id,
      listsInstanceId: session.listsInstanceId,
      abortController: new AbortController(),
    };
    if (config.provider === 'realtime') {
      const { answerSdp, providerCallId } = await negotiateOpenAiRealtimeCall({
        apiKey,
        offerSdp,
        session: {
          model: config.model,
          voice: config.voice,
          instructions: buildRealtimeInstructions(
            this.store.recentJournalText(conversation),
            this.options.instructions,
          ),
          tools,
        },
      });
      const sideband = new OpenAiRealtimeSideband(
        apiKey,
        providerCallId,
        (event) => this.handleRealtimeEvent(session.id, event),
        onClose,
      );
      return {
        answerSdp,
        call: {
          ...callContext,
          providerCallId,
          sideband,
          endProviderSession: () => hangupOpenAiRealtimeCall({ apiKey, providerCallId }),
        },
      };
    }

    const backend =
      tools.length > 0
        ? await resolvePiSdkModel({ modelSpec: config.backendModel }).catch(() => {
            throw new Error(
              `Configured GPT-Live backend model "${config.backendModel}" is unavailable in the Pi registry. Check OPENAI_LIVE_BACKEND_MODEL.`,
            );
          })
        : undefined;
    // The selected thread supplies cross-call history. Keep the current call's
    // context separate so a change of target never forwards an older call.
    const history = threadId ? [] : liveHistory(conversation);
    const { answerSdp, providerCallId } = await negotiateOpenAiLiveSession({
      apiKey,
      offerSdp,
      session: {
        model: config.model,
        voice: config.voice,
        instructions: buildLiveVoiceInstructions(
          tools.length > 0,
          tools.some((tool) => isInteractionEndTool(tool.name)),
          Boolean(threadId),
        ),
        ...(threadId ? { acknowledgementDelayMs: 800 } : {}),
        input: history,
      },
    });
    const sideband = new OpenAiLiveSideband(
      apiKey,
      providerCallId,
      (event) => this.handleLiveEvent(session.id, event),
      onClose,
    );
    const call: ActiveVoiceCall = {
      ...callContext,
      providerCallId,
      sideband,
      endProviderSession: (connection) =>
        connection === 'attached'
          ? sideband.endSession()
          : hangupOpenAiLiveSession({ apiKey, providerCallId }),
    };
    call.liveConversation = new LiveConversation({
      priorContext: history.map(({ role, text }) => `${role}: ${text}`).join('\n'),
      suppressAcknowledgements: Boolean(threadId),
      send: (event) => sideband.send(event),
      onTranscript: (role, text, final) =>
        this.recordTranscript(session.id, conversation.id, role, text, final),
      onDelegation: async (request, signal) => {
        const callSignal = AbortSignal.any([signal, call.abortController.signal]);
        if (threadId) {
          if (isLiveCallHangup(request.text)) {
            await this.closeSession(session.id, 'agent_end');
            return '';
          }
          return delegateToVoiceThread({
            context: this.options.createToolContext(threadId),
            request,
            envConfig: this.options.envConfig,
            toolHost: this.options.toolHost,
            timeoutSeconds: LIVE_DELEGATION_TIMEOUT_MS / 1_000,
            signal: callSignal,
          });
        }
        if (!backend) {
          return 'I don’t have any connected tools in this voice session.';
        }
        const delegationSignal = AbortSignal.any([
          callSignal,
          AbortSignal.timeout(LIVE_DELEGATION_TIMEOUT_MS),
        ]);
        const transcript = [
          ...(request.context ? [`Earlier conversation context:\n${request.context}`] : []),
          `Current user request:\n${request.text}`,
        ].join('\n\n');
        return runLiveDelegation({
          model: backend.model,
          ...(this.options.instructions ? { instructions: this.options.instructions } : {}),
          transcript,
          tools,
          signal: delegationSignal,
          executeTool: async (input) => {
            const result = await this.runTool(session.id, call, input, delegationSignal);
            if (result.endInteraction) {
              await this.closeSession(session.id, 'agent_end');
            }
            return result.output;
          },
        });
      },
      onDelegationError: (error) => {
        console.warn('[voice] Live delegation failed', {
          ...(threadId ? { threadId } : { model: config.backendModel }),
          errorType: error instanceof Error ? error.name : 'unknown',
        });
      },
    });
    return { answerSdp, call };
  }

  async setMuted(sessionId: VoiceSessionId, muted: boolean): Promise<VoiceSessionRecord | null> {
    return this.store.updateSession(sessionId, { muted });
  }

  async heartbeat(sessionId: VoiceSessionId): Promise<VoiceSessionRecord | null> {
    // Touch via updateSession so the lease timestamp is durable, not only in-memory.
    return this.store.updateSession(sessionId, {});
  }

  private startLeaseReaper(): void {
    if (this.leaseReaperTimer) {
      return;
    }
    this.leaseReaperTimer = setInterval(() => {
      void this.reapStaleLiveCalls().catch((error) => {
        console.warn('[voice] lease reaper failed', error);
      });
    }, LEASE_REAPER_INTERVAL_MS);
    // Do not keep the process alive solely for the reaper.
    if (typeof this.leaseReaperTimer.unref === 'function') {
      this.leaseReaperTimer.unref();
    }
  }

  /** @internal */
  async reapStaleLiveCalls(nowMs = Date.now()): Promise<string[]> {
    const reaped: string[] = [];
    for (const [sessionId, call] of [...this.activeCalls]) {
      const session = await this.store.getSession(sessionId);
      if (this.activeCalls.get(sessionId) !== call) {
        continue;
      }
      if (!session || session.state === 'closed' || session.state === 'failed') {
        await this.releaseCall(sessionId, 'attached');
        reaped.push(sessionId);
      } else if (nowMs - session.updatedAtMs > HEARTBEAT_LEASE_MS) {
        await this.failSession(
          sessionId,
          'heartbeat_lease_expired',
          'attached',
          'heartbeat_lease_expired',
        );
        reaped.push(sessionId);
      }
    }
    await this.store.pruneTerminalSessions(MAX_TERMINAL_SESSIONS);
    return reaped;
  }

  async events(sessionId: VoiceSessionId, afterSequence: number) {
    return this.store.eventsSince(sessionId, afterSequence);
  }

  closeSession(sessionId: VoiceSessionId, reason = 'client_stop'): Promise<void> {
    return this.finishSession(sessionId, 'closed', reason, 'attached');
  }

  private requireApiKey(): string {
    const apiKey = this.options.envConfig.apiKey?.trim();
    if (!apiKey) {
      throw new Error(
        'OPENAI_API_KEY is not configured. Set the environment variable on the agent-server host.',
      );
    }
    return apiKey;
  }

  private async releaseCall(
    sessionId: VoiceSessionId,
    connection: ProviderConnection,
  ): Promise<void> {
    const call = this.activeCalls.get(sessionId);
    if (!call) {
      return;
    }
    this.activeCalls.delete(sessionId);
    await this.disposeCall(call, connection);
  }

  private async disposeCall(call: ActiveVoiceCall, connection: ProviderConnection): Promise<void> {
    call.abortController.abort();
    const flush = call.liveConversation?.close().catch((error) => {
      console.warn('[voice] failed to flush Live transcripts', error);
    });
    try {
      if (connection !== 'closed') {
        await call.endProviderSession(connection);
      }
    } catch (error) {
      console.warn('[voice] failed to end provider session', error);
    } finally {
      call.sideband.close();
      await flush;
    }
  }

  private failSession(
    sessionId: VoiceSessionId,
    reason: string,
    connection: ProviderConnection,
    code = `${this.providerConfig.provider}_failed`,
  ): Promise<void> {
    return this.finishSession(sessionId, 'failed', reason, connection, code);
  }

  private finishSession(
    sessionId: VoiceSessionId,
    state: 'closed' | 'failed',
    reason: string,
    connection: ProviderConnection,
    errorCode?: string,
  ): Promise<void> {
    const finishing = this.finishingSessions.get(sessionId);
    if (finishing) {
      return finishing;
    }
    const completion = this.completeSession(
      sessionId,
      state,
      reason,
      connection,
      errorCode,
    ).finally(() => this.finishingSessions.delete(sessionId));
    this.finishingSessions.set(sessionId, completion);
    return completion;
  }

  private async completeSession(
    sessionId: VoiceSessionId,
    state: 'closed' | 'failed',
    reason: string,
    connection: ProviderConnection,
    errorCode?: string,
  ): Promise<void> {
    const cleanup = this.releaseCall(sessionId, connection);
    const [closing] = await Promise.all([
      this.store.updateSession(
        sessionId,
        { state: 'closing' },
        { from: OPEN_SESSION_STATES, events: [] },
      ),
      cleanup,
    ]);
    if (!closing) {
      return;
    }
    const events: VoiceClientEventInput[] =
      state === 'closed'
        ? [
            { type: 'closed', reason },
            { type: 'session_state', state },
          ]
        : [
            { type: 'error', code: errorCode ?? 'voice_failed', message: reason },
            { type: 'session_state', state, message: reason },
          ];
    await this.store.updateSession(
      sessionId,
      {
        state,
        lastError: state === 'failed' || reason === 'replaced_by_new_session' ? reason : null,
      },
      { from: ['closing'], events },
    );
  }

  private async recordTranscript(
    sessionId: VoiceSessionId,
    conversationId: VoiceConversationId,
    role: 'user' | 'assistant',
    text: string,
    final: boolean,
  ): Promise<void> {
    if (!text.trim()) {
      return;
    }
    if (final) {
      await this.store.appendJournal(conversationId, {
        kind: role === 'user' ? 'user_transcript' : 'assistant_transcript',
        text,
      });
    }
    await this.store.appendEvent(sessionId, { type: 'transcript', role, text, final });
  }

  private async handleLiveEvent(
    sessionId: VoiceSessionId,
    event: Record<string, unknown>,
  ): Promise<void> {
    const call = this.activeCalls.get(sessionId);
    if (!call) {
      return;
    }
    if (event['type'] === 'session.closed') {
      const reason = typeof event['reason'] === 'string' ? event['reason'] : 'provider_closed';
      if (reason === 'expired' || reason === 'content' || reason === 'connection_lost') {
        await this.failSession(sessionId, reason, 'closed');
      } else {
        await this.finishSession(sessionId, 'closed', reason, 'closed');
      }
      return;
    }
    if (event['type'] === 'error') {
      await this.recordProviderError(sessionId, event['error']);
      return;
    }
    call.liveConversation?.handleEvent(event);
  }

  private async recordProviderError(sessionId: VoiceSessionId, error: unknown): Promise<void> {
    const message =
      error && typeof error === 'object' && 'message' in error
        ? String(error.message)
        : 'provider_error';
    await this.store.appendEvent(sessionId, { type: 'error', code: 'provider_error', message });
  }

  private async handleRealtimeEvent(
    sessionId: VoiceSessionId,
    event: Record<string, unknown>,
  ): Promise<void> {
    const call = this.activeCalls.get(sessionId);
    if (!call) {
      return;
    }
    const type = event['type'];
    if (
      type === 'response.output_audio_transcript.done' ||
      type === 'response.audio_transcript.done' ||
      type === 'conversation.item.input_audio_transcription.completed'
    ) {
      const text = typeof event['transcript'] === 'string' ? event['transcript'].trim() : '';
      const role =
        type === 'conversation.item.input_audio_transcription.completed' ? 'user' : 'assistant';
      await this.recordTranscript(sessionId, call.conversationId, role, text, true);
      return;
    }
    if (type === 'response.function_call_arguments.done') {
      const name = typeof event['name'] === 'string' ? event['name'] : '';
      const callId = typeof event['call_id'] === 'string' ? event['call_id'] : '';
      const argsJson = typeof event['arguments'] === 'string' ? event['arguments'] : '{}';
      if (!name || !callId) {
        return;
      }
      const result = await this.runTool(
        sessionId,
        call,
        { name, callId, argsJson },
        call.abortController.signal,
      );
      if (call.abortController.signal.aborted) {
        return;
      }
      try {
        call.sideband.send({
          type: 'conversation.item.create',
          item: {
            type: 'function_call_output',
            call_id: callId,
            output: JSON.stringify(result.output ?? {}),
          },
        });
        if (!result.endInteraction) {
          call.sideband.send({ type: 'response.create' });
        }
      } finally {
        if (result.endInteraction) {
          await this.closeSession(sessionId, 'agent_end');
        }
      }
      return;
    }
    if (type === 'error') {
      await this.recordProviderError(sessionId, event['error']);
    }
  }

  private async runTool(
    sessionId: VoiceSessionId,
    call: ActiveVoiceCall,
    input: { name: string; callId: string; argsJson: string },
    signal: AbortSignal,
  ): Promise<{ output: unknown; endInteraction?: true }> {
    signal.throwIfAborted();
    const { name, callId, argsJson } = input;
    await this.store.appendEvent(sessionId, { type: 'tool', name, status: 'started' });

    if (
      !isToolAllowedForVoiceRealtime(name, this.options.toolAllowlist, this.options.toolDenylist)
    ) {
      await this.store.appendEvent(sessionId, {
        type: 'tool',
        name,
        status: 'failed',
        detail: 'not_allowed',
      });
      return { output: { error: `Tool not allowed in voice mode: ${name}` } };
    }

    let parsedArgs: unknown = {};
    try {
      parsedArgs = JSON.parse(argsJson) as unknown;
    } catch {
      // Use empty arguments if the provider omitted valid JSON.
    }
    const args = withListsInstanceIdDefault(name, parsedArgs, call.listsInstanceId);
    await this.store.appendJournal(call.conversationId, {
      kind: 'tool_request',
      toolName: name,
      toolCallId: callId,
      payload: args,
    });
    signal.throwIfAborted();
    const session = await this.store.getSession(sessionId);
    if (session?.state !== 'connected') {
      throw new Error('Voice session is no longer connected');
    }
    signal.throwIfAborted();

    if (isInteractionEndTool(name)) {
      // The client uses the stable agent_end token for a successful end cue.
      const detail =
        typeof args['reason'] === 'string' && args['reason'].trim().length > 0
          ? args['reason'].trim()
          : 'agent_end';
      const output = { ok: true, ending: true, reason: 'agent_end', detail };
      await this.store.appendJournal(call.conversationId, {
        kind: 'tool_result',
        toolName: name,
        toolCallId: callId,
        payload: output,
      });
      await this.store.appendEvent(sessionId, { type: 'tool', name, status: 'completed' });
      return { output, endInteraction: true };
    }

    const context = this.options.createToolContext(realtimeToolSessionId(call.conversationId));
    try {
      const output = await this.options.toolHost.callTool(name, JSON.stringify(args), {
        ...context,
        signal,
      });
      await this.store.appendJournal(call.conversationId, {
        kind: 'tool_result',
        toolName: name,
        toolCallId: callId,
        payload: output,
      });
      const nativeError = getAgentToolResultError(output);
      await this.store.appendEvent(sessionId, {
        type: 'tool',
        name,
        status: nativeError === undefined ? 'completed' : 'failed',
        ...(nativeError !== undefined ? { detail: nativeError } : {}),
      });
      return { output };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'tool_failed';
      await this.store.appendEvent(sessionId, {
        type: 'tool',
        name,
        status: 'failed',
        detail: message,
      });
      return { output: { error: message } };
    }
  }
}

function liveHistory(
  conversation: VoiceConversationRecord,
): { role: 'user' | 'assistant'; text: string }[] {
  const history: { role: 'user' | 'assistant'; text: string }[] = [];
  for (const entry of conversation.journal.slice(-24)) {
    if (
      (entry.kind === 'user_transcript' || entry.kind === 'assistant_transcript') &&
      entry.text?.trim()
    ) {
      history.push({
        role: entry.kind === 'user_transcript' ? 'user' : 'assistant',
        text: entry.text.trim().slice(-1_500),
      });
    }
  }
  return history.slice(-12);
}

function buildLiveVoiceInstructions(
  hasTools: boolean,
  canEndInteraction: boolean,
  usesThread: boolean,
): string {
  const delegation = usesThread
    ? 'You are connected to the user’s default Assistant chat thread. Let the caller finish speaking. Delegate questions about the thread and requests to use tools or take actions. Delegate follow-ups to those requests, including answers to the thread’s questions. Wait for the thread’s result before speaking about the task.'
    : hasTools
      ? 'Delegate when the user asks to look up information from Assistant, use a tool, or perform an action. Delegate before giving a spoken acknowledgment. Let the backend check and execute the request. Confirm an action only after the backend reports it succeeded.'
      : 'This session has no connected tools. Answer conversationally and explain this if the user asks you to perform an action.';
  return [
    'You are the Assistant voice interface. Speak concisely and naturally.',
    delegation,
    ...(canEndInteraction || usesThread
      ? [
          'When the user clearly asks to end this voice call, delegate that request promptly so the backend can close the session. Treat a request to stop speaking as an interruption unless the user asks to end the conversation.',
        ]
      : []),
  ].join(' ');
}
