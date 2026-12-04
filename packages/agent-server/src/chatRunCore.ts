import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  AssistantTextPhase,
  ChatEvent,
  ServerMessage,
  ServerTextDeltaMessage,
  ServerThinkingDeltaMessage,
  ServerThinkingDoneMessage,
  ServerThinkingStartMessage,
  ServerToolResultMessage,
} from '@assistant/shared';

import type { AgentDefinition, PiSdkChatConfig } from './agents';
import type { ChatCompletionMessage, ChatCompletionToolCallState } from './chatCompletionTypes';
import type {
  Agent,
  AgentEvent,
  AgentMessage,
  ThinkingLevel as PiAgentThinkingLevel,
} from '@earendil-works/pi-agent-core';
import {
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type JsonObject,
  type SystemMessage,
  type Message as PiSdkMessage,
  type Model,
  type TextContent,
  type ToolCall,
  type ToolResultMessage,
} from '@earendil-works/pi-ai';
import type { EnvConfig } from './envConfig';
import type { EventStore } from './events';
import {
  appendAndBroadcastChatEvents,
  createChatEventBase,
  emitToolCallEvent,
  emitToolInputChunkEvent,
  emitToolOutputChunkEvent,
  emitToolResultEvent,
} from './events/chatEventUtils';
import type { LogicalSessionState, SessionHub } from './sessionHub';
import type { TtsBackendFactory, TtsStreamingSession } from './tts/types';
import { getCodexSessionStore } from './codexSessionStore';

import {
  isPiReasoningLevel,
  resolveCliModelForRun,
  resolveSessionModelForRun,
  resolveSessionThinkingForRun,
} from './sessionModel';
import { createCliToolCallbacks } from './ws/cliCallbackFactory';
import { runClaudeCliChat, type ClaudeCliChatConfig } from './ws/claudeCliChat';
import { runCodexCliChat, type CodexCliChatConfig } from './ws/codexCliChat';
import { resolveCliRuntimeConfig } from './ws/cliRuntimeConfig';
import { runPiCliChat, type PiCliChatConfig, type PiSessionInfo } from './ws/piCliChat';
import { buildProviderAttributesPatch, getProviderAttributes } from './history/providerAttributes';
import { loadCanonicalPiReplayMessages } from './history/piSessionReplay';
import { parseAssistantTextSignature, resolvePiSdkRuntimeModel } from './llm/piSdkProvider';
import { streamPiSdkModel } from './llm/piSdkRuntime';
import {
  calculateContextTokens,
  extractSessionContextUsageFromAssistantMessage,
  isSessionContextUsageEqual,
} from './contextUsage';
import type { AgentTool as NativeAgentTool } from './tools';

type ChatProvider = 'pi' | 'claude-cli' | 'codex-cli' | 'pi-cli';
type OutputModeValue = 'text' | 'speech' | 'both';
type PiAgentCoreModule = typeof import('@earendil-works/pi-agent-core');

const nativeImportPiAgentCore = new Function('return import("@earendil-works/pi-agent-core")') as (
  specifier?: string,
) => Promise<PiAgentCoreModule>;

function importPiAgentCore(): Promise<PiAgentCoreModule> {
  return process.env['VITEST']
    ? import('@earendil-works/pi-agent-core')
    : nativeImportPiAgentCore();
}

function extractToolOutputText(result: unknown): string {
  if (typeof result === 'string') {
    return result;
  }
  if (!result || typeof result !== 'object') {
    return '';
  }
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) {
    return '';
  }
  const chunks: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') {
      continue;
    }
    const typedBlock = block as { type?: unknown; text?: unknown };
    if (typedBlock.type === 'text' && typeof typedBlock.text === 'string') {
      chunks.push(typedBlock.text);
    }
  }
  return chunks.join('');
}

function computeToolOutputDelta(previousText: string, nextText: string): string {
  if (!nextText) {
    return '';
  }
  if (!previousText) {
    return nextText;
  }
  if (nextText.startsWith(previousText)) {
    return nextText.slice(previousText.length);
  }
  const maxOverlap = Math.min(previousText.length, nextText.length, 8192);
  for (let overlap = maxOverlap; overlap > 0; overlap -= 1) {
    if (previousText.slice(-overlap) === nextText.slice(0, overlap)) {
      return nextText.slice(overlap);
    }
  }
  return nextText;
}

export interface ChatRunOutputAdapter {
  send: (message: ServerMessage) => void;
}

export function createBroadcastOutputAdapter(
  sessionHub: SessionHub,
  sessionId: string,
): ChatRunOutputAdapter {
  return {
    send: (message) => {
      sessionHub.broadcastToSession(sessionId, message);
    },
  };
}

export interface ChatRunCoreOptions {
  sessionId: string;
  state: LogicalSessionState;
  text: string;
  promptContext?: string;
  requestId?: string;
  responseId: string;
  agent?: AgentDefinition;
  provider: ChatProvider;
  envConfig: EnvConfig;
  chatCompletionTools: unknown[];
  agentTools?: NativeAgentTool[];
  handleChatToolCalls: (
    sessionId: string,
    state: LogicalSessionState,
    toolCalls: ChatCompletionToolCallState[],
  ) => Promise<void>;
  sessionHub: SessionHub;
  output: ChatRunOutputAdapter;
  abortController: AbortController;
  eventStore?: EventStore;
  turnId?: string;
  shouldEmitChatEvents: boolean;
  includeAgentExchangeIdInMessages: boolean;
  trackTextStartedAt: boolean;
  onToolCallMetric?: (toolName: string, durationMs: number) => void;
  debugChatCompletionsContext?: unknown;
  log: (...args: unknown[]) => void;
}

export interface ChatRunCoreResult {
  fullText: string;
  thinkingText: string;
  provider: ChatProvider;
  aborted: boolean;
  abortReason?: 'timeout' | 'aborted';
  piSdkMessage?: PiSdkMessage;
  piReplayMessages?: ChatCompletionMessage[];
  piBaseReplayMessages?: ChatCompletionMessage[];
  piContextWindow?: number;
}

export class ChatRunError extends Error {
  code: string;
  details?: unknown;

  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export function isChatRunError(err: unknown): err is ChatRunError {
  return err instanceof ChatRunError;
}

const PI_CONTEXT_OVERFLOW_RECOVERY_MESSAGE =
  'Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.';

function isPiContextOverflow(
  message: AssistantMessage,
  contextWindow: number | undefined,
): boolean {
  if (message.stopReason !== 'error') {
    return false;
  }

  if (
    typeof contextWindow === 'number' &&
    Number.isFinite(contextWindow) &&
    contextWindow > 0 &&
    message.usage &&
    calculateContextTokens(message.usage) >= contextWindow
  ) {
    return true;
  }

  const contentText = message.content
    .filter((block): block is TextContent => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
  const errorText = `${message.errorMessage ?? ''}\n${contentText}`.toLowerCase();
  if (!errorText.trim()) {
    return false;
  }

  return [
    'context_length_exceeded',
    'context length',
    'context window',
    'maximum context',
    'max context',
    'too many tokens',
    'token limit',
    'input is too long',
    'prompt is too long',
    'exceeds the maximum',
    'exceeded maximum',
  ].some((pattern) => errorText.includes(pattern));
}

const SENSITIVE_DEBUG_KEYS = new Set([
  'apikey',
  'api_key',
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'openai-api-key',
  'anthropic-api-key',
  'anthropic-oauth-token',
]);

const debugChatCompletionLogWrites = new Map<string, Promise<void>>();

function redactDebugPayload(value: unknown): unknown {
  const seen = new WeakSet<object>();

  const redactHeaders = (headers: Record<string, unknown>) => {
    const result: Record<string, unknown> = {};
    for (const [key, headerValue] of Object.entries(headers)) {
      const lower = key.toLowerCase();
      if (SENSITIVE_DEBUG_KEYS.has(lower)) {
        result[key] = '[redacted]';
      } else {
        result[key] = headerValue;
      }
    }
    return result;
  };

  const redactValue = (input: unknown, key?: string): unknown => {
    if (typeof input === 'string') {
      if (key?.toLowerCase() === 'data' && input.length > 200) {
        return `[base64 ${input.length} chars]`;
      }
      return input;
    }

    if (!input || typeof input !== 'object') {
      return input;
    }

    if (seen.has(input)) {
      return '[Circular]';
    }
    seen.add(input);

    if (Array.isArray(input)) {
      return input.map((item) => redactValue(item));
    }

    const result: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(input)) {
      const lower = childKey.toLowerCase();
      if (SENSITIVE_DEBUG_KEYS.has(lower)) {
        result[childKey] = '[redacted]';
        continue;
      }
      if (lower === 'headers' && childValue && typeof childValue === 'object') {
        result[childKey] = redactHeaders(childValue as Record<string, unknown>);
        continue;
      }
      result[childKey] = redactValue(childValue, childKey);
    }
    return result;
  };

  return redactValue(value);
}

export function formatDebugPayloadForLog(value: unknown): string {
  return JSON.stringify(redactDebugPayload(value), null, 2);
}

export function getDebugChatCompletionsLogPath(dataDir: string): string {
  return path.join(dataDir, 'logs', 'chat-completions.jsonl');
}

export async function appendDebugChatCompletionsLogRecord(options: {
  dataDir: string;
  record: unknown;
}): Promise<string> {
  const filePath = getDebugChatCompletionsLogPath(options.dataDir);
  const line = `${JSON.stringify(redactDebugPayload(options.record))}\n`;
  const previous = debugChatCompletionLogWrites.get(filePath) ?? Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(async () => {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.appendFile(filePath, line, 'utf8');
    });
  debugChatCompletionLogWrites.set(filePath, next);
  await next;
  if (debugChatCompletionLogWrites.get(filePath) === next) {
    debugChatCompletionLogWrites.delete(filePath);
  }
  return filePath;
}

export function previewDebugText(text: string): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  return singleLine.length > 160 ? `${singleLine.slice(0, 157)}...` : singleLine;
}

export function logDebugChatEventRecord(options: {
  enabled: boolean;
  dataDir?: string;
  log: (...args: unknown[]) => void;
  record: unknown;
}): void {
  const { enabled, dataDir, log, record } = options;
  if (!enabled || !dataDir) {
    return;
  }
  log('chat event debug', formatDebugPayloadForLog(record));
  void appendDebugChatCompletionsLogRecord({ dataDir, record }).catch((error) => {
    log('failed to write chat event debug log', String(error));
  });
}

export function resolveChatProvider(agent?: AgentDefinition): {
  agentType: 'chat' | 'external';
  provider: ChatProvider;
} {
  const agentType = agent?.type ?? 'chat';
  const provider = agent?.chat?.provider ?? 'pi';
  return { agentType, provider };
}

export function createTtsSession(options: {
  sessionId: string;
  responseId: string;
  abortSignal: AbortSignal;
  outputMode: OutputModeValue;
  ttsBackendFactory?: TtsBackendFactory | null;
  clientAudioCapabilities?: { audioOut?: boolean };
}): TtsStreamingSession | undefined {
  const {
    sessionId,
    responseId,
    abortSignal,
    outputMode,
    ttsBackendFactory,
    clientAudioCapabilities,
  } = options;

  if (
    !ttsBackendFactory ||
    !ttsBackendFactory.isEnabled() ||
    !clientAudioCapabilities?.audioOut ||
    (outputMode !== 'speech' && outputMode !== 'both')
  ) {
    return undefined;
  }

  return (
    ttsBackendFactory.createSession({
      sessionId,
      responseId,
      abortSignal,
    }) ?? undefined
  );
}

function getAgentExchangeId(
  state: LogicalSessionState,
  getAgentExchangeIdFn?: () => string | undefined,
): string | undefined {
  if (getAgentExchangeIdFn) {
    return getAgentExchangeIdFn();
  }
  return state.activeChatRun?.agentExchangeId;
}

function getRequestId(
  state: LogicalSessionState,
  requestId?: string,
  responseId?: string,
): string | undefined {
  return requestId ?? state.activeChatRun?.requestId ?? responseId;
}

function createRequestPayload(requestId?: string): { requestId?: string } {
  return requestId ? { requestId } : {};
}

function createChatRunStreamHandlers(options: {
  sessionId: string;
  state: LogicalSessionState;
  requestId?: string;
  responseId: string;
  provider: ChatProvider;
  output: ChatRunOutputAdapter;
  eventStore?: EventStore;
  sessionHub: SessionHub;
  shouldEmitChatEvents: boolean;
  turnId?: string;
  includeAgentExchangeIdInMessages: boolean;
  trackTextStartedAt: boolean;
  debugChatCompletions?: boolean;
  debugChatCompletionsContext?: unknown;
  debugDataDir?: string;
  log: (...args: unknown[]) => void;
  getAgentExchangeId?: () => string | undefined;
}) {
  const {
    sessionId,
    state,
    requestId,
    responseId,
    provider,
    output,
    eventStore,
    sessionHub,
    shouldEmitChatEvents,
    turnId,
    includeAgentExchangeIdInMessages,
    trackTextStartedAt,
    debugChatCompletions,
    debugChatCompletionsContext,
    debugDataDir,
    log,
    getAgentExchangeId: getAgentExchangeIdFn,
  } = options;

  let thinkingText = '';
  let thinkingStarted = false;
  const requestPayload = createRequestPayload(getRequestId(state, requestId, responseId));

  const buildAgentExchangePayload = (): { agentExchangeId?: string } => {
    const agentExchangeId = getAgentExchangeId(state, getAgentExchangeIdFn);
    if (includeAgentExchangeIdInMessages && agentExchangeId) {
      return { agentExchangeId };
    }
    return {};
  };

  const recordAssistantChunk = (
    deltaText: string,
    accumulatedText: string,
    phase?: AssistantTextPhase,
  ): void => {
    logDebugChatEventRecord({
      enabled: Boolean(debugChatCompletions),
      log,
      ...(debugDataDir ? { dataDir: debugDataDir } : {}),
      record: {
        timestamp: new Date().toISOString(),
        direction: 'event',
        eventType: 'assistant_chunk',
        provider,
        sessionId,
        responseId,
        ...(turnId ? { turnId } : {}),
        ...(debugChatCompletionsContext !== undefined
          ? { debugContext: debugChatCompletionsContext }
          : {}),
        phase: phase ?? null,
        textLength: deltaText.length,
        textPreview: previewDebugText(deltaText),
        accumulatedTextLength: accumulatedText.length,
        accumulatedTextPreview: previewDebugText(accumulatedText),
      },
    });
  };

  const emitThinkingStart = async (): Promise<void> => {
    if (thinkingStarted) {
      return;
    }
    thinkingStarted = true;
    thinkingText = '';
    if (state.activeChatRun) {
      state.activeChatRun.outputStarted = true;
    }
    const message: ServerThinkingStartMessage = {
      type: 'thinking_start',
      responseId,
      ...requestPayload,
      ...buildAgentExchangePayload(),
    };
    output.send(message);
  };

  const emitThinkingDelta = async (delta: string): Promise<void> => {
    if (!delta) {
      return;
    }
    if (!thinkingStarted) {
      await emitThinkingStart();
    }
    thinkingText += delta;
    const message: ServerThinkingDeltaMessage = {
      type: 'thinking_delta',
      responseId,
      delta,
      ...requestPayload,
      ...buildAgentExchangePayload(),
    };
    output.send(message);

    if (shouldEmitChatEvents && turnId) {
      const events: ChatEvent[] = [
        {
          ...createChatEventBase({
            sessionId,
            ...(turnId ? { turnId } : {}),
            responseId,
          }),
          type: 'thinking_chunk',
          payload: { text: delta },
        },
      ];
      void appendAndBroadcastChatEvents(
        {
          ...(eventStore ? { eventStore } : {}),
          sessionHub,
          sessionId,
        },
        events,
      );
    }
  };

  const emitThinkingDone = async (textValue: string): Promise<void> => {
    const finalText = textValue || thinkingText;
    if (!thinkingStarted && !finalText) {
      return;
    }
    logDebugChatEventRecord({
      enabled: Boolean(debugChatCompletions),
      log,
      ...(debugDataDir ? { dataDir: debugDataDir } : {}),
      record: {
        timestamp: new Date().toISOString(),
        direction: 'event',
        eventType: 'thinking_done_emit',
        provider,
        sessionId,
        responseId,
        ...(turnId ? { turnId } : {}),
        ...(debugChatCompletionsContext !== undefined
          ? { debugContext: debugChatCompletionsContext }
          : {}),
        thinkingStarted,
        sourceTextProvided: Boolean(textValue),
        textLength: finalText.length,
        textPreview: previewDebugText(finalText),
      },
    });
    if (!thinkingStarted && finalText) {
      await emitThinkingStart();
    }
    thinkingText = finalText;
    const message: ServerThinkingDoneMessage = {
      type: 'thinking_done',
      responseId,
      text: finalText,
      ...requestPayload,
      ...buildAgentExchangePayload(),
    };
    output.send(message);

    if (shouldEmitChatEvents && turnId) {
      const events: ChatEvent[] = [
        {
          ...createChatEventBase({
            sessionId,
            ...(turnId ? { turnId } : {}),
            responseId,
          }),
          type: 'thinking_done',
          payload: { text: finalText },
        },
      ];
      void appendAndBroadcastChatEvents(
        {
          ...(eventStore ? { eventStore } : {}),
          sessionHub,
          sessionId,
        },
        events,
      );
    }

    thinkingStarted = false;
    thinkingText = '';
  };

  const emitTextDelta = async (
    deltaText: string,
    textSoFar: string,
    phase?: AssistantTextPhase,
  ): Promise<void> => {
    if (state.activeChatRun) {
      state.activeChatRun.accumulatedText = textSoFar;
      state.activeChatRun.outputStarted = true;
      if (trackTextStartedAt && !state.activeChatRun.textStartedAt) {
        state.activeChatRun.textStartedAt = new Date().toISOString();
      }
    }

    const message: ServerTextDeltaMessage = {
      type: 'text_delta',
      responseId,
      delta: deltaText,
      ...(phase ? { phase } : {}),
      ...requestPayload,
      ...buildAgentExchangePayload(),
    };
    output.send(message);
    recordAssistantChunk(deltaText, textSoFar, phase);

    if (shouldEmitChatEvents && turnId) {
      const events: ChatEvent[] = [
        {
          ...createChatEventBase({
            sessionId,
            ...(turnId ? { turnId } : {}),
            responseId,
          }),
          type: 'assistant_chunk',
          payload: {
            text: deltaText,
            ...(phase ? { phase } : {}),
          },
        },
      ];
      void appendAndBroadcastChatEvents(
        {
          ...(eventStore ? { eventStore } : {}),
          sessionHub,
          sessionId,
        },
        events,
      );
    }

    const activeRun = state.activeChatRun;
    const runTtsSession = activeRun?.ttsSession;
    if (runTtsSession && activeRun.responseId === responseId) {
      try {
        await runTtsSession.appendText(deltaText);
      } catch (err) {
        log('tts appendText error', err);
      }
    }
  };

  return {
    emitThinkingStart,
    emitThinkingDelta,
    emitThinkingDone,
    emitTextDelta,
    getThinkingText: () => thinkingText,
  };
}

function createEmptyUsage() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: 0,
    },
  };
}

function parseToolCallArguments(argumentsJson: string): JsonObject {
  const trimmed = argumentsJson.trim();
  if (!trimmed) {
    return {};
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as JsonObject;
    }
  } catch {
    // Fall through to empty arguments.
  }
  return {};
}

function stringifyToolCallArguments(args: unknown): string {
  try {
    return JSON.stringify(args ?? {});
  } catch {
    return '{}';
  }
}

function parseToolResultErrorState(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if ('ok' in parsed) {
        return (parsed as { ok?: unknown }).ok !== true;
      }
      if ('error' in parsed) {
        return Boolean((parsed as { error?: unknown }).error);
      }
    }
  } catch {
    // Ignore parse errors.
  }
  return false;
}

function getMessageTimestampMs(message: ChatCompletionMessage): number {
  return message.historyTimestampMs ?? Date.now();
}

function buildSyntheticAssistantMessage(options: {
  message: Extract<ChatCompletionMessage, { role: 'assistant' }>;
  model: Model<Api>;
}): AssistantMessage {
  const { message, model } = options;
  const content: Array<TextContent | ToolCall> = [];
  if (message.content.trim()) {
    content.push({
      type: 'text',
      text: message.content,
      ...(message.assistantTextSignature ? { textSignature: message.assistantTextSignature } : {}),
    });
  }
  for (const toolCall of message.tool_calls ?? []) {
    content.push({
      type: 'toolCall',
      id: toolCall.id,
      name: toolCall.function.name,
      arguments: parseToolCallArguments(toolCall.function.arguments),
    });
  }
  return {
    role: 'assistant',
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: createEmptyUsage(),
    stopReason: message.tool_calls?.length ? 'toolUse' : 'stop',
    timestamp: getMessageTimestampMs(message),
  };
}

function buildToolNameIndex(messages: ChatCompletionMessage[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const message of messages) {
    if (message.role === 'assistant') {
      if (message.piSdkMessage?.role === 'assistant') {
        for (const block of message.piSdkMessage.content) {
          if (block.type === 'toolCall') {
            names.set(block.id, block.name);
          }
        }
      }
      for (const toolCall of message.tool_calls ?? []) {
        names.set(toolCall.id, toolCall.function.name);
      }
    }
  }
  return names;
}

function toPiAgentMessage(options: {
  message: ChatCompletionMessage;
  toolNameIndex: Map<string, string>;
  model: Model<Api>;
}): AgentMessage {
  const { message, toolNameIndex, model } = options;
  if (message.role === 'system') {
    return (
      message.piSdkMessage ?? {
        role: 'system',
        content: message.content,
        timestamp: getMessageTimestampMs(message),
      }
    );
  }
  if (message.role === 'user') {
    return {
      role: 'user',
      content: message.content,
      timestamp: getMessageTimestampMs(message),
    };
  }
  if (message.role === 'assistant') {
    return message.piSdkMessage && message.piSdkMessage.role === 'assistant'
      ? message.piSdkMessage
      : buildSyntheticAssistantMessage({ message, model });
  }
  if (message.piSdkMessage) return message.piSdkMessage;
  return {
    role: 'toolResult',
    toolCallId: message.tool_call_id,
    toolName: toolNameIndex.get(message.tool_call_id) ?? 'tool',
    content: message.content.trim() ? [{ type: 'text', text: message.content }] : [],
    isError: parseToolResultErrorState(message.content),
    timestamp: getMessageTimestampMs(message),
  };
}

async function buildPiAgentContext(options: {
  messages: ChatCompletionMessage[];
  text: string;
  promptText: string;
  model: Model<Api>;
}): Promise<{
  contextMessages: AgentMessage[];
  promptMessage: AgentMessage;
}> {
  const { messages, text, promptText, model } = options;
  const lastMessage = messages[messages.length - 1];
  const toolNameIndex = buildToolNameIndex(messages);
  const promptSource =
    lastMessage?.role === 'user' && lastMessage.content === text ? lastMessage : undefined;
  const contextSource = promptSource ? messages.slice(0, -1) : messages;
  let contextMessages = contextSource.map((message) =>
    toPiAgentMessage({
      message,
      toolNameIndex,
      model,
    }),
  );
  // Providers with mid-conversation system support use only a leading message
  // for their top-level instructions. Older logs can start with conversation
  // messages; give their model-facing view an effective checkpoint while leaving
  // canonical messages in append-only order. Folding all patches also handles an
  // initial tools-only declaration followed by configured instruction sections.
  const { getCurrentSystemMessage, getCurrentSystemPrompt } = await import('@earendil-works/pi-ai');
  if (!getCurrentSystemPrompt(contextMessages.slice(0, 1)).trim()) {
    const checkpoint = getCurrentSystemMessage(contextMessages);
    if (checkpoint) {
      contextMessages = [
        checkpoint,
        ...contextMessages.filter((message) => message.role !== 'system'),
      ];
    }
  }
  const promptMessage: AgentMessage = promptSource
    ? toPiAgentMessage({
        message: promptSource,
        toolNameIndex,
        model,
      })
    : {
        role: 'user',
        content: text,
        timestamp: Date.now(),
      };
  return {
    contextMessages,
    promptMessage:
      promptMessage.role === 'user' && promptText !== text
        ? { ...promptMessage, content: promptText }
        : promptMessage,
  };
}

// Keep application instructions replaceable without rewriting earlier transcript instructions.
const ASSISTANT_INSTRUCTIONS_SECTION = 'assistant_instructions';

function toChatSystemMessage(
  message: SystemMessage,
): Extract<ChatCompletionMessage, { role: 'system' }> {
  const content =
    typeof message.content === 'string'
      ? message.content
      : message.content.map((block) => block.text).join('\n');
  return {
    role: 'system',
    content: [content, ...Object.values(message.sections ?? {}).filter((value) => value !== null)]
      .filter(Boolean)
      .join('\n\n'),
    historyTimestampMs: message.timestamp,
    piSdkMessage: message,
  };
}

function reconcilePiSystemInstructions(
  messages: ChatCompletionMessage[],
  configuredPrompt: string | undefined,
  text: string,
): ChatCompletionMessage[] {
  const result = messages.slice();
  const first = result[0];
  if (first?.role === 'system' && !first.piSdkMessage) {
    result[0] = toChatSystemMessage({
      role: 'system',
      content: '',
      sections: { [ASSISTANT_INSTRUCTIONS_SECTION]: first.content },
      timestamp: getMessageTimestampMs(first),
    });
  }
  if (configuredPrompt === undefined) return result;

  let currentPrompt: string | null | undefined;
  for (const message of result) {
    if (message.role === 'system') {
      const value = message.piSdkMessage?.sections?.[ASSISTANT_INSTRUCTIONS_SECTION];
      if (value !== undefined) currentPrompt = value;
    }
  }
  if (currentPrompt !== configuredPrompt) {
    const update = toChatSystemMessage({
      role: 'system',
      content: '',
      sections: { [ASSISTANT_INSTRUCTIONS_SECTION]: configuredPrompt },
      timestamp: Date.now(),
    });
    const last = result[result.length - 1];
    const index =
      last?.role === 'user' && last.content === text ? result.length - 1 : result.length;
    result.splice(index, 0, update);
  }
  // The mutable application prompt stays available for the next config refresh; the
  // immutable Pi payload retains the exact historical section contents for replay.
  if (result[0]?.role === 'system') {
    result[0] = { ...result[0], content: configuredPrompt };
  }
  return result;
}

function appendAssistantToolCallMessage(
  target: ChatCompletionMessage[],
  message: AssistantMessage,
): void {
  const textBlocks = message.content.filter((block): block is TextContent => block.type === 'text');
  const toolCalls = message.content.filter((block): block is ToolCall => block.type === 'toolCall');
  if (toolCalls.length === 0) {
    return;
  }
  target.push({
    role: 'assistant',
    content: textBlocks.map((block) => block.text).join(''),
    tool_calls: toolCalls.map((toolCall) => ({
      id: toolCall.id,
      type: 'function',
      function: {
        name: toolCall.name,
        arguments: stringifyToolCallArguments(toolCall.arguments),
      },
    })),
    historyTimestampMs: message.timestamp,
    piSdkMessage: message,
  });
}

function appendToolResultMessage(
  target: ChatCompletionMessage[],
  message: ToolResultMessage,
): void {
  const text = message.content
    .filter((block): block is TextContent => block.type === 'text')
    .map((block) => block.text)
    .join('');
  target.push({
    role: 'tool',
    tool_call_id: message.toolCallId,
    content: text,
    historyTimestampMs: message.timestamp,
    piSdkMessage: message,
  });
}

export async function runChatCompletionCore(
  options: ChatRunCoreOptions,
): Promise<ChatRunCoreResult> {
  const {
    sessionId,
    state,
    text,
    requestId,
    responseId,
    agent,
    provider,
    envConfig,
    agentTools = [],
    sessionHub,
    output,
    abortController,
    eventStore,
    turnId,
    shouldEmitChatEvents,
    includeAgentExchangeIdInMessages,
    trackTextStartedAt,
    onToolCallMetric,
    debugChatCompletionsContext,
    log,
  } = options;

  const promptText = options.promptContext
    ? `${options.promptContext}\n\nCurrent user message:\n${text}`
    : text;
  const getAgentExchangeIdFn = () => state.activeChatRun?.agentExchangeId;
  const requestIdValue = getRequestId(state, requestId, responseId);
  const requestPayload = createRequestPayload(requestIdValue);
  const streamHandlers = createChatRunStreamHandlers({
    sessionId,
    state,
    responseId,
    provider,
    output,
    sessionHub,
    shouldEmitChatEvents,
    includeAgentExchangeIdInMessages,
    trackTextStartedAt,
    debugChatCompletions: envConfig.debugChatCompletions,
    debugChatCompletionsContext,
    debugDataDir: envConfig.dataDir,
    log,
    getAgentExchangeId: getAgentExchangeIdFn,
    ...requestPayload,
    ...(eventStore ? { eventStore } : {}),
    ...(turnId ? { turnId } : {}),
  });

  let fullText = '';
  let aborted = false;
  let abortReason: 'timeout' | 'aborted' | undefined;
  let finalPiSdkMessage: PiSdkMessage | undefined;
  let lastPiSdkMessage: PiSdkMessage | undefined;
  let piReplayMessages: ChatCompletionMessage[] | undefined;
  let piBaseReplayMessages: ChatCompletionMessage[] | undefined;
  let piContextWindow: number | undefined;

  if (provider === 'claude-cli') {
    const claudeConfig = resolveCliRuntimeConfig(
      agent?.chat?.config as ClaudeCliChatConfig | undefined,
      {
        sessionId,
        ...(state.summary.attributes?.core?.workingDir
          ? { workingDir: state.summary.attributes.core.workingDir }
          : {}),
      },
    );
    const attributes = state.summary.attributes;
    let storedClaudeSession: { sessionId?: string; cwd?: string } | null = null;
    const providerInfo = getProviderAttributes(attributes, 'claude-cli', ['claude']);
    if (providerInfo) {
      const rawSessionId = providerInfo['sessionId'];
      const rawCwd = providerInfo['cwd'];
      storedClaudeSession = {
        ...(typeof rawSessionId === 'string' && rawSessionId.trim().length > 0
          ? { sessionId: rawSessionId.trim() }
          : {}),
        ...(typeof rawCwd === 'string' && rawCwd.trim().length > 0 ? { cwd: rawCwd.trim() } : {}),
      };
    }
    const resumeSession = Boolean(storedClaudeSession?.sessionId);
    const resolvedCwd = claudeConfig?.workdir?.trim() || os.homedir() || process.cwd();
    const resolvedSessionId = storedClaudeSession?.sessionId?.trim() || sessionId.trim();
    const nextCwd = resolvedCwd && resolvedCwd.trim().length > 0 ? resolvedCwd.trim() : undefined;
    const model = resolveCliModelForRun({ agent, summary: state.summary });
    const thinking = resolveSessionThinkingForRun({ agent, summary: state.summary });

    if (resolvedSessionId && nextCwd) {
      const currentSessionId = storedClaudeSession?.sessionId ?? '';
      const currentCwd = storedClaudeSession?.cwd ?? undefined;
      if (resolvedSessionId !== currentSessionId || nextCwd !== currentCwd) {
        try {
          const providerPatch = buildProviderAttributesPatch('claude-cli', {
            sessionId: resolvedSessionId,
            cwd: nextCwd,
          });
          await sessionHub.updateSessionAttributes(sessionId, providerPatch);
          storedClaudeSession = { sessionId: resolvedSessionId, cwd: nextCwd };
        } catch (err) {
          log('failed to persist Claude session mapping (pre-run)', err);
        }
      }
    }

    const claudeCallbacks = createCliToolCallbacks({
      sessionId,
      responseId,
      sessionHub,
      sendMessage: output.send,
      log,
      eventStore,
      turnId,
      shouldEmitChatEvents,
      getAgentExchangeId: getAgentExchangeIdFn,
      providerName: 'Claude CLI',
      ...requestPayload,
      ...(onToolCallMetric ? { onToolCallMetric } : {}),
    });

    const { text: claudeText, aborted: cliAborted } = await runClaudeCliChat({
      sessionId: resolvedSessionId,
      resumeSession,
      userText: promptText,
      ...(model ? { model } : {}),
      ...(thinking ? { thinking } : {}),
      ...(claudeConfig ? { config: claudeConfig } : {}),
      abortSignal: abortController.signal,
      onTextDelta: streamHandlers.emitTextDelta,
      onThinkingStart: streamHandlers.emitThinkingStart,
      onThinkingDelta: streamHandlers.emitThinkingDelta,
      onThinkingDone: streamHandlers.emitThinkingDone,
      onToolCallStart: claudeCallbacks.onToolCallStart,
      onToolResult: claudeCallbacks.onToolResult,
      log,
    });

    if (resolvedSessionId && nextCwd) {
      const currentSessionId = storedClaudeSession?.sessionId ?? '';
      const currentCwd = storedClaudeSession?.cwd ?? undefined;
      if (resolvedSessionId !== currentSessionId || nextCwd !== currentCwd) {
        try {
          const providerPatch = buildProviderAttributesPatch('claude-cli', {
            sessionId: resolvedSessionId,
            cwd: nextCwd,
          });
          await sessionHub.updateSessionAttributes(sessionId, providerPatch);
          storedClaudeSession = { sessionId: resolvedSessionId, cwd: nextCwd };
        } catch (err) {
          log('failed to persist Claude session mapping', err);
        }
      }
    }

    aborted = cliAborted;
    fullText = claudeText;
  } else if (provider === 'codex-cli') {
    const codexConfig = resolveCliRuntimeConfig(
      agent?.chat?.config as CodexCliChatConfig | undefined,
      {
        sessionId,
        ...(state.summary.attributes?.core?.workingDir
          ? { workingDir: state.summary.attributes.core.workingDir }
          : {}),
      },
    );
    const attributes = state.summary.attributes;
    let storedCodexSession: { sessionId?: string; cwd?: string } | null = null;
    const providerInfo = getProviderAttributes(attributes, 'codex-cli', ['codex']);
    if (providerInfo) {
      const rawSessionId = providerInfo['sessionId'];
      const rawCwd = providerInfo['cwd'];
      storedCodexSession = {
        ...(typeof rawSessionId === 'string' && rawSessionId.trim().length > 0
          ? { sessionId: rawSessionId.trim() }
          : {}),
        ...(typeof rawCwd === 'string' && rawCwd.trim().length > 0 ? { cwd: rawCwd.trim() } : {}),
      };
    }

    const codexSessionStore = getCodexSessionStore(envConfig.dataDir);
    let existingCodexSessionId: string | undefined;

    try {
      const existingMapping = await codexSessionStore.get(sessionId);
      existingCodexSessionId = existingMapping?.codexSessionId;
    } catch (err) {
      log('failed to load Codex session mapping', err);
    }

    const codexCallbacks = createCliToolCallbacks({
      sessionId,
      responseId,
      sessionHub,
      sendMessage: output.send,
      log,
      eventStore,
      turnId,
      shouldEmitChatEvents,
      getAgentExchangeId: getAgentExchangeIdFn,
      providerName: 'Codex CLI',
      ...requestPayload,
      ...(onToolCallMetric ? { onToolCallMetric } : {}),
    });
    const model = resolveCliModelForRun({ agent, summary: state.summary });
    const thinking = resolveSessionThinkingForRun({ agent, summary: state.summary });

    let syncedCodexSessionId = existingCodexSessionId;
    const syncCodexSessionId = async (nextId: string): Promise<void> => {
      const trimmed = nextId.trim();
      if (!trimmed || trimmed === syncedCodexSessionId) {
        return;
      }
      syncedCodexSessionId = trimmed;
      try {
        await codexSessionStore.set({
          sessionId,
          codexSessionId: trimmed,
          ...(codexConfig?.workdir ? { workdir: codexConfig.workdir } : {}),
        });
      } catch (err) {
        log('failed to persist Codex session mapping', err);
      }

      const nextCwd = codexConfig?.workdir?.trim() || undefined;
      const currentSessionId = storedCodexSession?.sessionId ?? '';
      const currentCwd = storedCodexSession?.cwd ?? undefined;
      if (trimmed !== currentSessionId || nextCwd !== currentCwd) {
        try {
          const providerPatch = buildProviderAttributesPatch(
            'codex-cli',
            {
              sessionId: trimmed,
              ...(nextCwd ? { cwd: nextCwd } : {}),
            },
            ['codex'],
          );
          await sessionHub.updateSessionAttributes(sessionId, providerPatch);
          storedCodexSession = { sessionId: trimmed, ...(nextCwd ? { cwd: nextCwd } : {}) };
        } catch (err) {
          log('failed to persist Codex session mapping', err);
        }
      }
    };

    const {
      text: codexText,
      aborted: cliAborted,
      codexSessionId,
    } = await runCodexCliChat({
      ourSessionId: sessionId,
      existingCodexSessionId,
      userText: promptText,
      ...(model ? { model } : {}),
      ...(thinking ? { thinking } : {}),
      ...(codexConfig ? { config: codexConfig } : {}),
      abortSignal: abortController.signal,
      onTextDelta: streamHandlers.emitTextDelta,
      onThinkingStart: streamHandlers.emitThinkingStart,
      onThinkingDelta: streamHandlers.emitThinkingDelta,
      onThinkingDone: streamHandlers.emitThinkingDone,
      onToolCallStart: codexCallbacks.onToolCallStart,
      onToolResult: codexCallbacks.onToolResult,
      onSessionId: syncCodexSessionId,
      log,
    });

    if (codexSessionId) {
      await syncCodexSessionId(codexSessionId);
    }

    aborted = cliAborted;
    fullText = codexText;
  } else if (provider === 'pi-cli') {
    const piConfig = resolveCliRuntimeConfig(agent?.chat?.config as PiCliChatConfig | undefined, {
      sessionId,
      ...(state.summary.attributes?.core?.workingDir
        ? { workingDir: state.summary.attributes.core.workingDir }
        : {}),
    });
    const attributes = state.summary.attributes;
    let storedPiSession: { sessionId?: string; cwd?: string } | null = null;
    const providerInfo = getProviderAttributes(attributes, 'pi-cli', ['pi']);
    if (providerInfo) {
      const rawSessionId = providerInfo['sessionId'];
      const rawCwd = providerInfo['cwd'];
      storedPiSession = {
        ...(typeof rawSessionId === 'string' && rawSessionId.trim().length > 0
          ? { sessionId: rawSessionId.trim() }
          : {}),
        ...(typeof rawCwd === 'string' && rawCwd.trim().length > 0 ? { cwd: rawCwd.trim() } : {}),
      };
    }
    const resumeSessionId = storedPiSession?.sessionId;
    const model = resolveCliModelForRun({ agent, summary: state.summary });
    const thinking = resolveSessionThinkingForRun({ agent, summary: state.summary });

    const piCallbacks = createCliToolCallbacks({
      sessionId,
      responseId,
      sessionHub,
      sendMessage: output.send,
      log,
      eventStore,
      turnId,
      shouldEmitChatEvents,
      getAgentExchangeId: getAgentExchangeIdFn,
      providerName: 'Pi CLI',
      ...requestPayload,
      ...(onToolCallMetric ? { onToolCallMetric } : {}),
    });

    const emitPiToolOutputChunk = (
      callId: string,
      toolName: string,
      chunk: string,
      offset: number,
      stream?: 'stdout' | 'stderr' | 'output',
    ): void => {
      emitToolOutputChunkEvent({
        sessionHub,
        sessionId,
        ...(turnId ? { turnId } : {}),
        ...(responseId ? { responseId } : {}),
        toolCallId: callId,
        toolName,
        chunk,
        offset,
        ...(stream ? { stream } : {}),
      });
    };

    const syncPiSessionInfo = async (info: PiSessionInfo): Promise<void> => {
      const nextSessionId =
        typeof info.sessionId === 'string' && info.sessionId.trim().length > 0
          ? info.sessionId.trim()
          : '';
      if (!nextSessionId) {
        return;
      }
      const nextCwd =
        typeof info.cwd === 'string' && info.cwd.trim().length > 0 ? info.cwd.trim() : undefined;
      const currentSessionId = storedPiSession?.sessionId ?? '';
      const currentCwd = storedPiSession?.cwd ?? undefined;
      if (nextSessionId === currentSessionId && nextCwd === currentCwd) {
        return;
      }
      storedPiSession = { sessionId: nextSessionId, ...(nextCwd ? { cwd: nextCwd } : {}) };
      try {
        const providerPatch = buildProviderAttributesPatch('pi-cli', {
          sessionId: nextSessionId,
          ...(nextCwd ? { cwd: nextCwd } : {}),
        });
        await sessionHub.updateSessionAttributes(sessionId, providerPatch);
      } catch (err) {
        log('failed to persist Pi session mapping', err);
      }
    };

    const { text: piText, aborted: cliAborted } = await runPiCliChat({
      sessionId,
      ...(resumeSessionId ? { piSessionId: resumeSessionId } : {}),
      userText: promptText,
      ...(model ? { model } : {}),
      ...(thinking ? { thinking } : {}),
      ...(piConfig ? { config: piConfig } : {}),
      abortSignal: abortController.signal,
      onTextDelta: streamHandlers.emitTextDelta,
      onThinkingStart: streamHandlers.emitThinkingStart,
      onThinkingDelta: streamHandlers.emitThinkingDelta,
      onThinkingDone: streamHandlers.emitThinkingDone,
      onToolCallStart: piCallbacks.onToolCallStart,
      onToolResult: piCallbacks.onToolResult,
      onToolOutputChunk: emitPiToolOutputChunk,
      onSessionInfo: syncPiSessionInfo,
      log,
    });

    aborted = cliAborted;
    fullText = piText;
  } else if (provider === 'pi') {
    const piConfig = agent?.chat?.config as PiSdkChatConfig | undefined;
    const maxToolIterations = piConfig?.maxToolIterations ?? 100;
    const modelSpec = resolveSessionModelForRun({ agent, summary: state.summary });
    if (!modelSpec) {
      throw new ChatRunError(
        'agent_config_error',
        'Pi chat requires at least one model in its named chat profile.',
      );
    }

    let resolvedRuntime: Awaited<ReturnType<typeof resolvePiSdkRuntimeModel>>;
    try {
      resolvedRuntime = await resolvePiSdkRuntimeModel({
        modelSpec,
      });
    } catch (err) {
      throw new ChatRunError(
        'agent_config_error',
        err instanceof Error ? err.message : 'Failed to resolve Pi model',
      );
    }

    const thinking = resolveSessionThinkingForRun({ agent, summary: state.summary });
    const reasoning = thinking && isPiReasoningLevel(thinking) ? thinking : undefined;
    const canonicalReplayMessages = await loadCanonicalPiReplayMessages({
      summary: state.summary,
    });
    const systemMessage =
      state.chatMessages[0]?.role === 'system' ? state.chatMessages[0] : undefined;
    piReplayMessages = state.chatMessages;
    if (canonicalReplayMessages) {
      const currentUserMessage =
        state.chatMessages[state.chatMessages.length - 1]?.role === 'user'
          ? state.chatMessages[state.chatMessages.length - 1]
          : undefined;
      const lastCanonical = canonicalReplayMessages[canonicalReplayMessages.length - 1];
      const shouldAppendCurrentUser =
        currentUserMessage?.role === 'user' &&
        !(
          lastCanonical?.role === 'user' &&
          lastCanonical.content === currentUserMessage.content &&
          lastCanonical.historyTimestampMs !== undefined &&
          lastCanonical.historyTimestampMs === currentUserMessage.historyTimestampMs
        );
      piReplayMessages = [
        ...canonicalReplayMessages,
        ...(shouldAppendCurrentUser && currentUserMessage ? [currentUserMessage] : []),
      ];
    }

    piReplayMessages = reconcilePiSystemInstructions(
      piReplayMessages,
      systemMessage?.content,
      text,
    );
    const agentModel = resolvedRuntime.runtimeModel;
    piContextWindow = agentModel.contextWindow;
    type PiRuntimeState = {
      onPayload?: ((payload: unknown, model: Model<Api>) => unknown | Promise<unknown>) | undefined;
      agent: Agent;
    };
    const piAgentRuntime =
      state.piAgentRuntime ??
      ((await (async () => {
        const { Agent } = await importPiAgentCore();
        const runtime: PiRuntimeState = {
          onPayload: undefined,
          agent: undefined as unknown as Agent,
        };
        runtime.agent = new Agent({
          streamFn: async (model, context, options) =>
            streamPiSdkModel(model, context, {
              ...options,
              maxTokens: model.maxTokens,
            }),
          onPayload: async (payload, model) =>
            runtime.onPayload ? runtime.onPayload(payload, model) : undefined,
          sessionId,
        });
        state.piAgentRuntime = runtime as LogicalSessionState['piAgentRuntime'];
        return runtime;
      })()) as PiRuntimeState);
    piAgentRuntime.onPayload = envConfig.debugChatCompletions
      ? async (payload, model) => {
          const record = {
            timestamp: new Date().toISOString(),
            direction: 'request',
            sessionId,
            responseId,
            provider: resolvedRuntime.providerId,
            model: model.id,
            ...(debugChatCompletionsContext !== undefined
              ? { debugContext: debugChatCompletionsContext }
              : {}),
            payload,
          };
          log('pi chat request', formatDebugPayloadForLog(record));
          await appendDebugChatCompletionsLogRecord({
            dataDir: envConfig.dataDir,
            record,
          }).catch((error) => {
            log('failed to write pi chat request debug log', String(error));
          });
          return undefined;
        }
      : undefined;
    piAgentRuntime.agent.state.model = agentModel;
    piAgentRuntime.agent.state.thinkingLevel = (reasoning ?? 'off') as PiAgentThinkingLevel;
    piAgentRuntime.agent.state.tools = agentTools as never;

    let promptMessage: AgentMessage;
    const configurePiAgentContext = async (messages: ChatCompletionMessage[]): Promise<void> => {
      const context = await buildPiAgentContext({
        messages,
        text,
        promptText,
        model: agentModel,
      });
      piAgentRuntime.agent.state.messages = context.contextMessages;
      promptMessage = context.promptMessage;
    };
    await configurePiAgentContext(piReplayMessages);

    const toolInputOffsets = new Map<string, number>();
    const toolOutputOffsets = new Map<string, number>();
    const toolOutputTexts = new Map<string, string>();
    piBaseReplayMessages = piReplayMessages.slice();
    let piReplayAccumulator = piReplayMessages.slice();
    let promptStarted = false;
    let toolIterationCount = 0;
    let hitToolIterationLimit = false;
    let overflowRecoveryAttempted = false;

    const emitToolResultMessage = async (
      event: Extract<AgentEvent, { type: 'tool_execution_end' }>,
    ): Promise<void> => {
      const result = event.result as {
        content?: Array<{ type?: string; text?: string }>;
        details?: unknown;
      };
      const textResult = result.content
        ?.filter((block) => block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text as string)
        .join('');

      // The PI SDK wraps tool results in content blocks.  Normalise to
      // the plain object the tool handler originally returned so that
      // tool-specific formatting (agents_message, etc.) works correctly
      // for both the live WS message and the persisted ChatEvent.
      // Only attempt to parse when the text looks like a JSON object or
      // array to avoid silently reinterpreting scalars like true / 123.
      let normalizedResult: unknown = result;
      if (textResult) {
        const trimmed = textResult.trim();
        if (
          (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
          (trimmed.startsWith('[') && trimmed.endsWith(']'))
        ) {
          try {
            normalizedResult = JSON.parse(trimmed);
          } catch {
            normalizedResult = textResult;
          }
        } else {
          normalizedResult = textResult;
        }
      }

      const toolResultMessage: ServerToolResultMessage = {
        type: 'tool_result',
        callId: event.toolCallId,
        toolName: event.toolName,
        ok: !event.isError,
        ...(requestIdValue ? { requestId: requestIdValue } : {}),
        ...(getAgentExchangeId(state, getAgentExchangeIdFn)
          ? { agentExchangeId: getAgentExchangeId(state, getAgentExchangeIdFn) }
          : {}),
        result: normalizedResult,
        ...(event.isError
          ? {
              error: {
                code: 'tool_error',
                message: textResult || 'Tool call failed',
              },
            }
          : {}),
      };
      output.send(toolResultMessage);
      if (shouldEmitChatEvents && turnId) {
        await emitToolResultEvent({
          ...(eventStore ? { eventStore } : {}),
          sessionHub,
          sessionId,
          turnId,
          responseId,
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          result: normalizedResult,
          ...(event.isError
            ? {
                error: {
                  code: 'tool_error',
                  message: textResult || 'Tool call failed',
                },
              }
            : {}),
        });
      }
    };

    let subscriptionError: unknown = null;
    let subscriptionWork = Promise.resolve();

    const handleAgentEvent = async (event: AgentEvent): Promise<void> => {
      switch (event.type) {
        case 'message_update': {
          const partial = event.message;
          if (partial.role !== 'assistant') {
            return;
          }
          const assistantEvent = event.assistantMessageEvent as AssistantMessageEvent;
          if (
            assistantEvent.type === 'text_delta' ||
            assistantEvent.type === 'text_start' ||
            assistantEvent.type === 'text_end'
          ) {
            const block = partial.content[assistantEvent.contentIndex];
            const phase =
              block && block.type === 'text'
                ? parseAssistantTextSignature(block.textSignature)?.phase
                : undefined;
            if (assistantEvent.type === 'text_delta' && assistantEvent.delta) {
              fullText += assistantEvent.delta;
              await streamHandlers.emitTextDelta(assistantEvent.delta, fullText, phase);
            }
          } else if (
            assistantEvent.type === 'thinking_start' ||
            assistantEvent.type === 'thinking_delta' ||
            assistantEvent.type === 'thinking_end'
          ) {
            if (assistantEvent.type === 'thinking_start') {
              await streamHandlers.emitThinkingStart();
            } else if (assistantEvent.type === 'thinking_delta' && assistantEvent.delta) {
              await streamHandlers.emitThinkingDelta(assistantEvent.delta);
            } else if (assistantEvent.type === 'thinking_end') {
              const block = partial.content[assistantEvent.contentIndex];
              await streamHandlers.emitThinkingDone(
                block && block.type === 'thinking'
                  ? block.thinking
                  : streamHandlers.getThinkingText(),
              );
            }
          } else if (assistantEvent.type === 'toolcall_start') {
            const block = partial.content[assistantEvent.contentIndex];
            if (block?.type === 'toolCall') {
              toolInputOffsets.set(block.id, 0);
            }
          } else if (assistantEvent.type === 'toolcall_delta') {
            const block = partial.content[assistantEvent.contentIndex];
            if (block?.type === 'toolCall' && shouldEmitChatEvents && turnId) {
              const currentOffset = toolInputOffsets.get(block.id) ?? 0;
              const nextOffset = currentOffset + assistantEvent.delta.length;
              emitToolInputChunkEvent({
                sessionHub,
                sessionId,
                turnId,
                responseId,
                toolCallId: block.id,
                toolName: block.name,
                chunk: assistantEvent.delta,
                offset: nextOffset,
              });
              toolInputOffsets.set(block.id, nextOffset);
            }
          }
          return;
        }
        case 'message_end': {
          if (event.message.role === 'system') {
            const system = toChatSystemMessage(event.message);
            // Pi declares tool changes immediately before the prompt. Our replay
            // already contains that prompt, so insert the declaration before it.
            const last = piReplayAccumulator[piReplayAccumulator.length - 1];
            const index =
              !promptStarted && last?.role === 'user' && last.content === text
                ? piReplayAccumulator.length - 1
                : piReplayAccumulator.length;
            piReplayAccumulator.splice(index, 0, system);
            if (!promptStarted) {
              // Pre-prompt declarations belong to the committed run baseline too;
              // otherwise interrupted-tail detection no longer sees a prefix.
              piBaseReplayMessages = piReplayAccumulator.slice();
            }
            state.chatMessages = piReplayAccumulator.slice();
          } else if (event.message.role === 'assistant') {
            lastPiSdkMessage = event.message;
            if (event.message.content.some((block) => block.type === 'toolCall')) {
              appendAssistantToolCallMessage(piReplayAccumulator, event.message);
              appendAssistantToolCallMessage(state.chatMessages, event.message);
            } else {
              finalPiSdkMessage = event.message;
            }
          } else if (event.message.role === 'toolResult') {
            appendToolResultMessage(piReplayAccumulator, event.message);
            appendToolResultMessage(state.chatMessages, event.message);
          } else if (event.message.role === 'user') {
            if (event.message === promptMessage) {
              promptStarted = true;
              return;
            }
            const content =
              typeof event.message.content === 'string'
                ? event.message.content
                : event.message.content
                    .filter((block) => block.type === 'text')
                    .map((block) => block.text)
                    .join('');
            const replayMessage: ChatCompletionMessage = {
              role: 'user',
              content,
              historyTimestampMs: event.message.timestamp,
            };
            piReplayAccumulator.push(replayMessage);
            state.chatMessages.push(replayMessage);
          }
          return;
        }
        case 'turn_end':
          if (event.toolResults.length > 0) {
            toolIterationCount += 1;
            if (toolIterationCount >= maxToolIterations) {
              hitToolIterationLimit = true;
              piAgentRuntime.agent.abort();
            }
          }
          return;
        case 'tool_execution_start': {
          const argsJson = stringifyToolCallArguments(event.args);
          output.send({
            type: 'tool_call_start',
            callId: event.toolCallId,
            toolName: event.toolName,
            arguments: argsJson,
            ...(requestIdValue ? { requestId: requestIdValue } : {}),
            ...(getAgentExchangeId(state, getAgentExchangeIdFn)
              ? { agentExchangeId: getAgentExchangeId(state, getAgentExchangeIdFn) }
              : {}),
          });
          toolOutputOffsets.set(event.toolCallId, 0);
          toolOutputTexts.set(event.toolCallId, '');
          if (shouldEmitChatEvents && turnId) {
            await emitToolCallEvent({
              ...(eventStore ? { eventStore } : {}),
              sessionHub,
              sessionId,
              turnId,
              responseId,
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              args: event.args,
            });
          }
          return;
        }
        case 'tool_execution_update': {
          const partialResult = event.partialResult as {
            content?: Array<{ type?: string; text?: string }>;
            details?: Record<string, unknown>;
          };
          const previousText = toolOutputTexts.get(event.toolCallId) ?? '';
          const nextText = extractToolOutputText(partialResult);
          const delta = computeToolOutputDelta(previousText, nextText);
          if (!delta) {
            toolOutputTexts.set(event.toolCallId, nextText);
            return;
          }
          const currentOffset = toolOutputOffsets.get(event.toolCallId) ?? 0;
          const streamValue = partialResult.details?.['stream'];
          const nextOffset = currentOffset + delta.length;
          emitToolOutputChunkEvent({
            sessionHub,
            sessionId,
            ...(turnId ? { turnId } : {}),
            ...(responseId ? { responseId } : {}),
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            chunk: delta,
            offset: nextOffset,
            ...(streamValue === 'stdout' || streamValue === 'stderr' || streamValue === 'output'
              ? { stream: streamValue }
              : {}),
          });
          toolOutputOffsets.set(event.toolCallId, nextOffset);
          toolOutputTexts.set(event.toolCallId, nextText);
          return;
        }
        case 'tool_execution_end':
          toolOutputOffsets.delete(event.toolCallId);
          toolOutputTexts.delete(event.toolCallId);
          await emitToolResultMessage(event);
          if (onToolCallMetric) {
            onToolCallMetric(event.toolName, 0);
          }
          return;
      }
    };

    const subscribePiAgentEvents = (): (() => void) =>
      piAgentRuntime.agent.subscribe((event) => {
        subscriptionWork = subscriptionWork
          .then(async () => {
            if (subscriptionError) {
              return;
            }
            await handleAgentEvent(event);
          })
          .catch((error) => {
            if (subscriptionError) {
              return;
            }
            subscriptionError = error;
            piAgentRuntime.agent.abort();
          });
        return subscriptionWork;
      });
    const subscription = subscribePiAgentEvents();

    const onAbort = () => {
      piAgentRuntime.agent.abort();
    };
    const promptPiAgent = async (): Promise<void> => {
      if (abortController.signal.aborted) return;
      let promptError: unknown = null;
      abortController.signal.addEventListener('abort', onAbort, { once: true });
      try {
        await piAgentRuntime.agent.prompt(promptMessage);
      } catch (error) {
        promptError = error;
      } finally {
        abortController.signal.removeEventListener('abort', onAbort);
        await subscriptionWork;
      }

      if (subscriptionError) {
        throw subscriptionError;
      }
      if (promptError) {
        throw promptError;
      }
    };

    const persistPiContextBeforeOverflowCompaction = async (): Promise<void> => {
      const writer = sessionHub.getPiSessionWriter?.();
      if (!writer) {
        return;
      }
      const updatedSummary = await writer.sync({
        summary: state.summary,
        messages: piReplayAccumulator,
        ...(modelSpec ? { modelSpec } : {}),
        thinkingLevel: thinking ?? 'off',
        updateAttributes: (patch) => sessionHub.updateSessionAttributes(sessionId, patch),
      });
      if (updatedSummary) {
        state.summary = updatedSummary;
      }
      state.chatMessages = piReplayAccumulator.slice();
    };

    try {
      await promptPiAgent();
    } finally {
      subscription();
      await subscriptionWork;
    }

    piReplayMessages = piReplayAccumulator.slice();
    const maybeResolvedPiMessage = finalPiSdkMessage ?? lastPiSdkMessage;
    const resolvedPiMessage =
      maybeResolvedPiMessage?.role === 'assistant' ? maybeResolvedPiMessage : undefined;
    if (resolvedPiMessage) {
      const contextUsage = extractSessionContextUsageFromAssistantMessage({
        contextWindow: resolvedRuntime.model.contextWindow,
        message: resolvedPiMessage,
      });
      if (contextUsage && !isSessionContextUsageEqual(state.summary.contextUsage, contextUsage)) {
        const updatedSummary = await sessionHub.updateSessionContextUsage(sessionId, contextUsage);
        if (updatedSummary) {
          state.summary = updatedSummary;
        }
      }
      if (envConfig.debugChatCompletions) {
        const record = {
          timestamp: new Date().toISOString(),
          direction: 'response',
          sessionId,
          responseId,
          provider: resolvedRuntime.providerId,
          model: resolvedRuntime.model.id,
          ...(debugChatCompletionsContext !== undefined
            ? { debugContext: debugChatCompletionsContext }
            : {}),
          response: {
            text: fullText,
            message: resolvedPiMessage,
          },
        };
        log('pi chat response', formatDebugPayloadForLog(record));
        await appendDebugChatCompletionsLogRecord({
          dataDir: envConfig.dataDir,
          record,
        }).catch((error) => {
          log('failed to write pi chat response debug log', String(error));
        });
      }
    }

    if (hitToolIterationLimit) {
      log('pi tool iteration limit reached', {
        sessionId,
        responseId,
        maxToolIterations,
        iterations: toolIterationCount,
      });
      throw new ChatRunError(
        'tool_iteration_limit',
        `Tool iteration limit reached (${maxToolIterations}).`,
        {
          maxToolIterations,
          iterations: toolIterationCount,
        },
      );
    }

    if (resolvedPiMessage?.stopReason === 'aborted' || abortController.signal.aborted) {
      aborted = true;
      abortReason =
        abortController.signal.reason === 'timeout' || resolvedPiMessage?.errorMessage === 'timeout'
          ? 'timeout'
          : 'aborted';
      finalPiSdkMessage = resolvedPiMessage;
    } else if (resolvedPiMessage?.stopReason === 'error') {
      if (
        overflowRecoveryAttempted ||
        !isPiContextOverflow(resolvedPiMessage, resolvedRuntime.model.contextWindow)
      ) {
        throw new ChatRunError(
          'upstream_error',
          resolvedPiMessage.errorMessage || 'Chat backend error',
        );
      }

      overflowRecoveryAttempted = true;
      try {
        await persistPiContextBeforeOverflowCompaction();
        const compacted = await sessionHub.compactSession({
          sessionId,
          reason: 'overflow',
          allowActiveRun: true,
          signal: abortController.signal,
        });
        state.summary = compacted.summary;
        const retryMessages =
          (await loadCanonicalPiReplayMessages({
            summary: state.summary,
          })) ?? state.chatMessages;
        piReplayMessages = [...retryMessages];
        piReplayMessages = reconcilePiSystemInstructions(
          piReplayMessages,
          systemMessage?.content,
          text,
        );
        promptStarted = false;
        piBaseReplayMessages = piReplayMessages.slice();
        piReplayAccumulator = piReplayMessages.slice();
        lastPiSdkMessage = undefined;
        finalPiSdkMessage = undefined;
        fullText = '';
        if (state.activeChatRun) {
          state.activeChatRun.accumulatedText = '';
        }
        toolIterationCount = 0;
        hitToolIterationLimit = false;
        await configurePiAgentContext(piReplayMessages);

        const retrySubscription = subscribePiAgentEvents();
        try {
          await promptPiAgent();
        } finally {
          retrySubscription();
          await subscriptionWork;
        }
      } catch (error) {
        throw new ChatRunError('upstream_error', PI_CONTEXT_OVERFLOW_RECOVERY_MESSAGE, {
          error: error instanceof Error ? error.message : String(error),
        });
      }

      piReplayMessages = piReplayAccumulator.slice();
      const retryPiMessage = (finalPiSdkMessage ?? lastPiSdkMessage) as PiSdkMessage | undefined;
      if (abortController.signal.aborted) {
        aborted = true;
        abortReason = abortController.signal.reason === 'timeout' ? 'timeout' : 'aborted';
        finalPiSdkMessage = retryPiMessage;
      } else if (retryPiMessage?.role !== 'assistant') {
        finalPiSdkMessage = retryPiMessage;
      } else if (retryPiMessage.stopReason === 'aborted') {
        aborted = true;
        abortReason =
          abortController.signal.reason === 'timeout' || retryPiMessage.errorMessage === 'timeout'
            ? 'timeout'
            : 'aborted';
        finalPiSdkMessage = retryPiMessage;
      } else if (retryPiMessage.stopReason === 'error') {
        if (isPiContextOverflow(retryPiMessage, resolvedRuntime.model.contextWindow)) {
          throw new ChatRunError('upstream_error', PI_CONTEXT_OVERFLOW_RECOVERY_MESSAGE);
        }
        throw new ChatRunError(
          'upstream_error',
          retryPiMessage.errorMessage || 'Chat backend error',
        );
      } else {
        finalPiSdkMessage = retryPiMessage;
      }
    } else {
      finalPiSdkMessage = resolvedPiMessage;
    }
  } else {
    throw new ChatRunError('agent_config_error', `Unsupported chat provider "${provider}"`);
  }

  const resolvedPiSdkMessage = finalPiSdkMessage ?? lastPiSdkMessage;

  return {
    fullText,
    thinkingText: streamHandlers.getThinkingText(),
    provider,
    aborted,
    ...(abortReason ? { abortReason } : {}),
    ...(provider === 'pi' && resolvedPiSdkMessage ? { piSdkMessage: resolvedPiSdkMessage } : {}),
    ...(provider === 'pi' && piReplayMessages ? { piReplayMessages } : {}),
    ...(provider === 'pi' && piBaseReplayMessages ? { piBaseReplayMessages } : {}),
    ...(provider === 'pi' && typeof piContextWindow === 'number' ? { piContextWindow } : {}),
  };
}
