import type { EnvConfig } from '../envConfig';
import { startSessionMessage } from '../sessionMessages';
import type { ToolContext, ToolHost } from '../tools';
import { sanitizeTtsText } from '../tts/sanitizeTtsText';
import type { LiveDelegationRequest } from './liveConversation';
import { fitLiveCommentary } from './liveDelegation';

function getThreadServices(context: ToolContext) {
  const {
    sessionId,
    sessionIndex,
    sessionHub,
    eventStore,
    scheduledSessionService,
    searchService,
  } = context;
  if (!sessionIndex || !sessionHub) {
    throw new Error('Live voice cannot access Assistant threads on this server');
  }
  return {
    sessionId,
    sessionIndex,
    sessionHub,
    agentRegistry: context.agentRegistry ?? sessionHub.getAgentRegistry(),
    ...(eventStore ? { eventStore } : {}),
    ...(scheduledSessionService ? { scheduledSessionService } : {}),
    ...(searchService ? { searchService } : {}),
  };
}

export async function validateLiveVoiceThread(context: ToolContext): Promise<void> {
  const { sessionId, sessionIndex, agentRegistry } = getThreadServices(context);
  const summary = await sessionIndex.getSession(sessionId);
  if (!summary) {
    throw new Error('The default voice thread was not found. Choose a voice session in Android.');
  }
  const agent = summary.agentId ? agentRegistry.getAgent(summary.agentId) : undefined;
  if (!agent || agent.type === 'external') {
    throw new Error('Choose a voice thread with an Assistant chat agent for Live voice');
  }
}

export function isLiveCallHangup(text: string): boolean {
  return /^(?:please\s+)?(?:hang up|(?:end|stop) (?:this|the) (?:voice )?call)(?:\s+please)?[.!?]*$/i.test(
    text.trim(),
  );
}

export async function delegateToVoiceThread(options: {
  context: ToolContext;
  request: LiveDelegationRequest;
  envConfig: EnvConfig;
  toolHost: ToolHost;
  timeoutSeconds: number;
  signal: AbortSignal;
}): Promise<string> {
  const { sessionId, ...services } = getThreadServices(options.context);
  const { text, context, durationMs } = options.request;
  const promptContext = [
    'This message was spoken during a GPT-Live call. Reply in concise plain text suitable for speech.',
    'Ask any clarification in your reply so the caller can answer over the same call.',
    ...(context
      ? [
          `Earlier voice transcript for context only. Act only on the current user message:\n${context}`,
        ]
      : []),
  ].join('\n');

  const { response } = await startSessionMessage({
    ...services,
    envConfig: options.envConfig,
    toolHost: options.toolHost,
    input: {
      sessionId,
      content: text,
      mode: 'sync',
      timeoutSeconds: options.timeoutSeconds,
      inputType: 'audio',
      durationMs,
    },
    liveVoice: { promptContext, signal: options.signal },
  });
  options.signal.throwIfAborted();
  switch (response.status) {
    case 'complete':
      return (
        fitLiveCommentary(sanitizeTtsText(response.response).trim()) ||
        'Your voice thread finished without a spoken reply.'
      );
    case 'busy':
      return 'Your voice thread is busy with another request. Please try again in a moment.';
    case 'timeout':
      return 'Your voice thread took too long to reply. Please try again.';
    default:
      throw new Error('Live voice thread turn failed');
  }
}
