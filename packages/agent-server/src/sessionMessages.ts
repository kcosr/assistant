import { randomUUID } from 'node:crypto';
import type { AgentDefinition, AgentRegistry } from './agents';
import { detectBangCommand, handleBangCommand } from './bangCommand';
import { processUserMessage, isSessionBusy } from './chatProcessor';
import type { ChatCompletionToolCallState } from './chatCompletionTypes';
import type { EnvConfig } from './envConfig';
import type { EventStore } from './events';
import type { SessionHub } from './sessionHub';
import type { SessionIndex, SessionSummary } from './sessionIndex';
import type { SearchService } from './search/searchService';
import { ToolError, createScopedToolHost } from './tools';
import type { AgentTool, ToolContext, ToolHost } from './tools';
import { resolveAgentToolExposureForHost } from './toolExposure';
import { handleChatToolCalls as handleChatToolCallsInternal } from './ws/toolCallHandling';
import { deliverWebhook } from './webhookDelivery';
import type { ScheduledSessionService } from './scheduledSessions/scheduledSessionService';
import { filterSessionSkills, getSelectedSessionSkillIds } from './sessionConfig';

export type SessionMessageWebhook = {
  url: string;
  headers?: Record<string, string>;
};

export type SessionMessageInputType = 'text' | 'audio';

export type SessionMessageInput = {
  sessionId: string;
  content: string;
  mode: 'sync' | 'async';
  timeoutSeconds: number;
  inputType?: SessionMessageInputType;
  durationMs?: number;
  turnOriginId?: string;
  turnSource?: 'scheduled_wakeup';
  webhook?: SessionMessageWebhook;
};

type SessionMessageBase = {
  sessionId: string;
  sessionName: string;
  agentId: string | null;
  created: false;
};

export type SessionMessageResponse =
  | (SessionMessageBase & {
      status: 'started';
      responseId: string;
    })
  | (SessionMessageBase & {
      status: 'complete';
      responseId: string;
      response: string;
      truncated: boolean;
      durationMs: number;
      toolCallCount: number;
      toolCalls: unknown[];
    })
  | (SessionMessageBase & {
      status: 'timeout';
      timeoutSeconds: number;
      message: string;
    })
  | (SessionMessageBase & {
      status: 'error';
      responseId: string;
      error: string;
      durationMs: number;
    })
  | (SessionMessageBase & {
      status: 'busy';
      code: 'session_busy';
      message: string;
    });

export type SessionMessageStartResult = {
  response: SessionMessageResponse;
  asyncTask?: Promise<void>;
};

type SessionToolContext = {
  summary: SessionSummary;
  agent: AgentDefinition | undefined;
  state: Awaited<ReturnType<SessionHub['ensureSessionState']>>;
  scopedToolHost: ToolHost;
  chatTools: unknown[];
  agentTools: AgentTool[];
  availableTools: Awaited<ReturnType<ToolHost['listTools']>> | undefined;
  availableSkills:
    | Awaited<ReturnType<typeof resolveAgentToolExposureForHost>>['availableSkills']
    | undefined;
};

function requireSessionSummary(
  sessionIndex: SessionIndex,
  sessionId: string,
): Promise<SessionSummary> {
  return sessionIndex.getSession(sessionId).then((summary) => {
    if (!summary) {
      throw new ToolError('session_not_found', `Session not found: ${sessionId}`);
    }
    return summary;
  });
}

async function buildSessionToolContext(options: {
  sessionId: string;
  sessionIndex: SessionIndex;
  sessionHub: SessionHub;
  agentRegistry: AgentRegistry;
  toolHost: ToolHost;
  envConfig: EnvConfig;
  eventStore?: EventStore;
  scheduledSessionService?: ScheduledSessionService;
  searchService?: SearchService;
}): Promise<SessionToolContext> {
  const {
    sessionId,
    sessionIndex,
    sessionHub,
    agentRegistry,
    toolHost,
    envConfig,
    eventStore,
    scheduledSessionService,
    searchService,
  } = options;
  const summary = await requireSessionSummary(sessionIndex, sessionId);
  const state = await sessionHub.ensureSessionState(sessionId, summary);
  const agentId = state.summary.agentId;
  const agent = agentId ? agentRegistry.getAgent(agentId) : undefined;
  const scopedToolHost = agent
    ? createScopedToolHost(
        toolHost,
        agent.toolAllowlist,
        agent.toolDenylist,
        agent.capabilityAllowlist,
        agent.capabilityDenylist,
      )
    : toolHost;

  let chatTools: unknown[] = [];
  let agentTools: AgentTool[] = [];
  let availableTools: Awaited<ReturnType<ToolHost['listTools']>> | undefined;
  let availableSkills:
    | Awaited<ReturnType<typeof resolveAgentToolExposureForHost>>['availableSkills']
    | undefined;
  try {
    const toolContext: ToolContext = {
      signal: new AbortController().signal,
      sessionId,
      agentRegistry,
      sessionIndex,
      sessionHub,
      envConfig,
      baseToolHost: toolHost,
      ...(eventStore ? { eventStore } : {}),
      ...(scheduledSessionService ? { scheduledSessionService } : {}),
      ...(searchService ? { searchService } : {}),
    };
    const exposure = await resolveAgentToolExposureForHost({
      scopedToolHost,
      agent,
      sessionHub,
      toolContext,
    });
    availableTools = exposure.availableTools;
    availableSkills = filterSessionSkills({
      availableSkills: exposure.availableSkills,
      selectedSkillIds: getSelectedSessionSkillIds(summary.attributes),
    });
    chatTools = exposure.chatTools;
    agentTools = exposure.agentTools;
  } catch {
    availableTools = undefined;
    availableSkills = undefined;
    chatTools = [];
    agentTools = [];
  }

  return {
    summary,
    agent,
    state,
    scopedToolHost,
    chatTools,
    agentTools,
    availableTools,
    availableSkills,
  };
}

export async function startSessionMessage(options: {
  input: SessionMessageInput;
  sessionIndex: SessionIndex;
  sessionHub: SessionHub;
  agentRegistry?: AgentRegistry;
  toolHost: ToolHost;
  envConfig: EnvConfig;
  eventStore?: EventStore;
  scheduledSessionService?: ScheduledSessionService;
  searchService?: SearchService;
  liveVoice?: { signal: AbortSignal; promptContext: string };
}): Promise<SessionMessageStartResult> {
  const { input, sessionIndex, sessionHub, toolHost, envConfig, eventStore, liveVoice } = options;
  liveVoice?.signal.throwIfAborted();
  if (liveVoice && input.mode !== 'sync') {
    throw new Error('Live voice requires a synchronous thread turn');
  }

  let content = input.content;
  if (!content.trim()) {
    throw new ToolError('invalid_arguments', 'content must be a non-empty string');
  }

  // ── Bang command interception ──────────────────────────────────────────
  const bangAgentRegistry = options.agentRegistry ?? sessionHub.getAgentRegistry();
  const bangSummary = await requireSessionSummary(sessionIndex, input.sessionId);
  const bangAgentId = bangSummary.agentId;
  const bangAgent = bangAgentId ? bangAgentRegistry.getAgent(bangAgentId) : undefined;
  if (liveVoice && (!bangAgent || bangAgent.type === 'external')) {
    throw new ToolError('invalid_arguments', 'Choose a chat thread for Live voice delegation');
  }
  const bangEnabled = !liveVoice && bangAgent?.bangCommandEnabled === true;

  const bangResult = detectBangCommand(content.trim());
  if (bangEnabled && bangResult.isBang) {
    if (!bangResult.command) {
      throw new ToolError(
        'invalid_arguments',
        'Shell command must not be empty (usage: !<command>)',
      );
    }
    const state = await sessionHub.ensureSessionState(input.sessionId, bangSummary);
    const workingDir = state.summary.attributes?.core?.workingDir as string | undefined;
    await handleBangCommand({
      command: bangResult.command,
      sessionId: input.sessionId,
      sessionHub,
      summary: state.summary,
      ...(eventStore ? { eventStore } : {}),
      ...(workingDir ? { workingDir } : {}),
    });
    return {
      response: {
        sessionId: input.sessionId,
        sessionName: bangSummary.name ?? input.sessionId,
        agentId: bangSummary.agentId ?? null,
        created: false,
        status: 'complete',
        responseId: randomUUID(),
        response: '',
        truncated: false,
        durationMs: 0,
        toolCallCount: 0,
        toolCalls: [],
      },
    };
  }
  if (bangEnabled && !bangResult.isBang && bangResult.isEscape) {
    content = bangResult.text;
  }
  // ── End bang command interception ───────────────────────────────────────

  const inputType = input.inputType ?? 'text';
  if (inputType !== 'text' && inputType !== 'audio') {
    throw new ToolError('invalid_arguments', 'inputType must be "text" or "audio"');
  }

  if (inputType === 'audio') {
    if (
      typeof input.durationMs !== 'number' ||
      !Number.isInteger(input.durationMs) ||
      input.durationMs < 0
    ) {
      throw new ToolError(
        'invalid_arguments',
        'durationMs is required and must be a non-negative integer when inputType is "audio"',
      );
    }
  } else if (input.durationMs !== undefined) {
    throw new ToolError(
      'invalid_arguments',
      'durationMs is only allowed when inputType is "audio"',
    );
  }
  const spokenUserInput =
    inputType === 'audio'
      ? { type: 'audio' as const, durationMs: input.durationMs as number }
      : undefined;

  const agentRegistry = options.agentRegistry ?? sessionHub.getAgentRegistry();

  const { summary, state, scopedToolHost, chatTools, agentTools, availableTools, availableSkills } =
    await buildSessionToolContext({
      sessionId: input.sessionId,
      sessionIndex,
      sessionHub,
      agentRegistry,
      toolHost,
      envConfig,
      ...(eventStore ? { eventStore } : {}),
      ...(options.scheduledSessionService
        ? { scheduledSessionService: options.scheduledSessionService }
        : {}),
      ...(options.searchService ? { searchService: options.searchService } : {}),
    });

  const basePayload: SessionMessageBase = {
    sessionId: input.sessionId,
    sessionName: summary.name ?? input.sessionId,
    agentId: summary.agentId ?? null,
    created: false,
  };

  liveVoice?.signal.throwIfAborted();
  if (isSessionBusy(state)) {
    return {
      response: {
        ...basePayload,
        status: 'busy',
        code: 'session_busy',
        message:
          'Agent is currently processing another message. Please wait or try a different session.',
      },
    };
  }

  const handleChatToolCalls = async (
    runSessionId: string,
    runState: typeof state,
    toolCalls: ChatCompletionToolCallState[],
  ) => {
    return handleChatToolCallsInternal({
      sessionId: runSessionId,
      state: runState,
      toolCalls,
      baseToolHost: toolHost,
      sessionToolHost: scopedToolHost,
      agentTools,
      sessionHub,
      envConfig,
      ...(eventStore ? { eventStore } : {}),
      ...(options.searchService ? { searchService: options.searchService } : {}),
      ...(options.scheduledSessionService
        ? { scheduledSessionService: options.scheduledSessionService }
        : {}),
      maxToolCallsPerMinute: envConfig.maxToolCallsPerMinute,
      rateLimitWindowMs: 60_000,
      sendError: (code, message, details, toolOptions) => {
        console.error('[sessions_message tools error]', { code, message, details, toolOptions });
      },
      log: (...args) => {
        console.log('[sessions_message tools]', ...args);
      },
    });
  };

  if (input.mode === 'sync') {
    const timeoutMs = input.timeoutSeconds * 1000;
    const timeoutController = new AbortController();
    const signal = liveVoice
      ? AbortSignal.any([timeoutController.signal, liveVoice.signal])
      : timeoutController.signal;
    const timeoutId = setTimeout(() => timeoutController.abort('timeout'), timeoutMs);
    const timeoutPromise = new Promise<{ kind: 'timeout' }>((resolve) => {
      if (timeoutController.signal.aborted) {
        resolve({ kind: 'timeout' });
        return;
      }
      timeoutController.signal.addEventListener('abort', () => resolve({ kind: 'timeout' }), {
        once: true,
      });
    });

    try {
      const processPromise = processUserMessage({
        sessionId: input.sessionId,
        state,
        text: content,
        ...(input.turnOriginId ? { turnOriginId: input.turnOriginId } : {}),
        ...(liveVoice
          ? { turnSource: 'live_voice' as const, promptContext: liveVoice.promptContext }
          : input.turnSource
            ? { turnSource: input.turnSource }
            : {}),
        sessionHub,
        envConfig,
        chatCompletionTools: chatTools,
        agentTools,
        ...(availableTools !== undefined ? { availableTools } : {}),
        ...(availableSkills ? { availableSkills } : {}),
        handleChatToolCalls,
        outputMode: 'text',
        ttsBackendFactory: null,
        ...(spokenUserInput ? { userInput: spokenUserInput } : {}),
        ...(eventStore ? { eventStore } : {}),
        externalAbortSignal: signal,
      });
      const winner = await Promise.race([
        processPromise.then(
          (result) => ({ kind: 'result' as const, result }),
          (err) => ({ kind: 'error' as const, err }),
        ),
        timeoutPromise,
      ]);

      if (winner.kind === 'timeout') {
        void processPromise.catch(() => undefined);
        return {
          response: {
            ...basePayload,
            status: 'timeout',
            timeoutSeconds: input.timeoutSeconds,
            message: `Request timed out after ${input.timeoutSeconds} seconds`,
          },
        };
      }

      if (winner.kind === 'error') {
        throw winner.err;
      }

      const result = winner.result;

      return {
        response: {
          ...basePayload,
          status: 'complete',
          responseId: result.responseId,
          response: result.response,
          truncated: result.truncated,
          durationMs: result.durationMs,
          toolCallCount: result.toolCallCount,
          toolCalls: result.toolCalls,
        },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        response: {
          ...basePayload,
          status: 'error',
          responseId: randomUUID(),
          error: message,
          durationMs: 0,
        },
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  const responseId = randomUUID();
  const response: SessionMessageResponse = {
    ...basePayload,
    status: 'started',
    responseId,
  };

  const asyncTask = (async () => {
    try {
      const result = await processUserMessage({
        sessionId: input.sessionId,
        state,
        text: content,
        responseId,
        ...(input.turnOriginId ? { turnOriginId: input.turnOriginId } : {}),
        ...(input.turnSource ? { turnSource: input.turnSource } : {}),
        sessionHub,
        envConfig,
        chatCompletionTools: chatTools,
        agentTools,
        ...(availableTools !== undefined ? { availableTools } : {}),
        ...(availableSkills ? { availableSkills } : {}),
        handleChatToolCalls,
        outputMode: 'text',
        ttsBackendFactory: null,
        ...(spokenUserInput ? { userInput: spokenUserInput } : {}),
        ...(eventStore ? { eventStore } : {}),
      });

      if (input.webhook) {
        await deliverWebhook(input.webhook, {
          sessionId: input.sessionId,
          sessionName: summary.name ?? input.sessionId,
          agentId: summary.agentId ?? null,
          responseId: result.responseId,
          status: 'complete',
          toolCallCount: result.toolCallCount,
          toolCalls: result.toolCalls,
          response: result.response,
          truncated: result.truncated,
          error: null,
          durationMs: result.durationMs,
        });
      }
    } catch (err) {
      const errorWithCode = err as {
        name?: unknown;
        message?: unknown;
        stack?: unknown;
        code?: unknown;
      };
      console.error('[sessions_message] async processUserMessage failure', {
        sessionId: input.sessionId,
        responseId,
        inputType: input.inputType ?? 'text',
        errorName: typeof errorWithCode?.name === 'string' ? errorWithCode.name : typeof err,
        errorMessage:
          typeof errorWithCode?.message === 'string' ? errorWithCode.message : String(err),
        errorStack: typeof errorWithCode?.stack === 'string' ? errorWithCode.stack : null,
        errorCode: typeof errorWithCode?.code === 'string' ? errorWithCode.code : null,
      });
      if (input.webhook) {
        const message = err instanceof Error ? err.message : String(err);
        await deliverWebhook(input.webhook, {
          sessionId: input.sessionId,
          sessionName: summary.name ?? input.sessionId,
          agentId: summary.agentId ?? null,
          responseId,
          status: 'error',
          toolCallCount: 0,
          toolCalls: [],
          response: '',
          truncated: false,
          error: message,
          durationMs: 0,
        });
      }
    }
  })();

  return { response, asyncTask };
}
