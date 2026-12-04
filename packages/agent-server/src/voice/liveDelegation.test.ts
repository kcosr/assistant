import type { AssistantMessage, Model, ToolCall } from '@earendil-works/pi-ai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { completePiSdkModel } from '../llm/piSdkRuntime';
import { runLiveDelegation } from './liveDelegation';

vi.mock('../llm/piSdkRuntime', () => ({
  completePiSdkModel: vi.fn(),
}));

const model: Model<'openai-responses'> = {
  id: 'backend-model',
  name: 'Test delegation backend',
  api: 'openai-responses',
  provider: 'openai',
  baseUrl: 'https://example.invalid/v1',
  reasoning: false,
  input: ['text'],
  contextWindow: 8192,
  maxTokens: 1024,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

const lookup = {
  type: 'function' as const,
  name: 'lists_get',
  description: 'Get a list by ID',
  parameters: { type: 'object', properties: { id: { type: 'string' } } },
};

function toolCall(id: string, name = lookup.name): ToolCall {
  return { type: 'toolCall', id, name, arguments: { id: 'shopping' } };
}

function reply(
  content: AssistantMessage['content'],
  stopReason: AssistantMessage['stopReason'] = 'stop',
): AssistantMessage {
  return {
    role: 'assistant',
    content,
    model: model.id,
    api: model.api,
    provider: model.provider,
    stopReason,
    timestamp: Date.now(),
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { ...model.cost, total: 0 },
    },
  };
}

function makeOptions() {
  return {
    model,
    transcript: 'Current user request: Check my shopping list.',
    instructions: 'Refer to the user by their first name.',
    tools: [lookup],
    signal: new AbortController().signal,
    executeTool: vi.fn(async () => ({ items: ['tea'] })),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('runLiveDelegation', () => {
  it('runs scoped tools and replays the native tool call and result for a spoken reply', async () => {
    const options = makeOptions();
    const toolReply = reply([toolCall('call_1|fc_1')], 'toolUse');
    vi.mocked(completePiSdkModel)
      .mockResolvedValueOnce(toolReply)
      .mockResolvedValueOnce(reply([{ type: 'text', text: 'Your shopping list has tea.' }]));

    await expect(runLiveDelegation(options)).resolves.toBe('Your shopping list has tea.');
    expect(options.executeTool).toHaveBeenCalledTimes(1);
    expect(options.executeTool).toHaveBeenCalledWith({
      name: 'lists_get',
      callId: 'call_1|fc_1',
      argsJson: '{"id":"shopping"}',
    });
    expect(completePiSdkModel).toHaveBeenNthCalledWith(
      2,
      model,
      {
        systemPrompt: expect.stringContaining(options.instructions),
        messages: [
          expect.objectContaining({ role: 'user', content: options.transcript }),
          toolReply,
          expect.objectContaining({
            role: 'toolResult',
            toolCallId: 'call_1|fc_1',
            content: [{ type: 'text', text: '{"items":["tea"]}' }],
            isError: false,
          }),
        ],
        tools: [
          { name: lookup.name, description: lookup.description, parameters: lookup.parameters },
        ],
      },
      { signal: options.signal, maxTokens: 400 },
    );
  });

  it('rejects undescribed tools before reaching the local tool host', async () => {
    const options = makeOptions();
    vi.mocked(completePiSdkModel)
      .mockResolvedValueOnce(reply([toolCall('blocked', 'lists_delete')], 'toolUse'))
      .mockResolvedValueOnce(reply([{ type: 'text', text: 'That action is unavailable.' }]));

    await expect(runLiveDelegation(options)).resolves.toBe('That action is unavailable.');
    expect(options.executeTool).not.toHaveBeenCalled();
    expect(vi.mocked(completePiSdkModel).mock.calls[1]?.[1].messages.at(-1)).toMatchObject({
      role: 'toolResult',
      toolName: 'lists_delete',
      isError: true,
    });
  });

  it('stops the tool batch and follow-up inference when the first tool ends the delegation', async () => {
    const controller = new AbortController();
    const options = { ...makeOptions(), signal: controller.signal };
    options.executeTool.mockImplementation(async () => {
      controller.abort();
      return { items: [] };
    });
    vi.mocked(completePiSdkModel).mockResolvedValueOnce(
      reply([toolCall('first'), toolCall('second')], 'toolUse'),
    );

    await expect(runLiveDelegation(options)).rejects.toMatchObject({ name: 'AbortError' });
    expect(options.executeTool).toHaveBeenCalledTimes(1);
    expect(completePiSdkModel).toHaveBeenCalledTimes(1);
  });

  it('does not run tool calls from a failed inference', async () => {
    const options = makeOptions();
    vi.mocked(completePiSdkModel).mockResolvedValueOnce(reply([toolCall('partial')], 'length'));

    await expect(runLiveDelegation(options)).rejects.toThrow('Live delegation stopped: length');
    expect(options.executeTool).not.toHaveBeenCalled();
  });

  it('does not execute a repeated tool call ID twice', async () => {
    const options = makeOptions();
    vi.mocked(completePiSdkModel).mockResolvedValue(reply([toolCall('repeated')], 'toolUse'));

    await expect(runLiveDelegation(options)).rejects.toThrow('invalid tool call ID');
    expect(options.executeTool).toHaveBeenCalledTimes(1);
  });

  it('keeps the complete result when it fits the commentary budget', async () => {
    const text = '茶'.repeat(166) + 'OK';
    vi.mocked(completePiSdkModel).mockResolvedValueOnce(reply([{ type: 'text', text }]));

    expect(Buffer.byteLength(text)).toBe(500);
    await expect(runLiveDelegation(makeOptions())).resolves.toBe(text);
  });

  it('shortens oversized commentary at a word boundary and marks the truncation', async () => {
    const prefix = 'Tea is available. '.repeat(26);
    vi.mocked(completePiSdkModel).mockResolvedValueOnce(
      reply([{ type: 'text', text: `${prefix}${'spearmint'.repeat(8)}` }]),
    );

    const spoken = await runLiveDelegation(makeOptions());
    expect(spoken).toBe(`${prefix.trimEnd()} [Answer shortened.]`);
    expect(Buffer.byteLength(spoken)).toBeLessThanOrEqual(500);
  });

  it('preserves valid UTF-8 when a single word exceeds the commentary budget', async () => {
    const text = 'a' + 'é'.repeat(300);
    vi.mocked(completePiSdkModel).mockResolvedValueOnce(reply([{ type: 'text', text }]));

    const spoken = await runLiveDelegation(makeOptions());
    expect(spoken).toBe(`a${'é'.repeat(239)} [Answer shortened.]`);
    expect(Buffer.byteLength(spoken)).toBeLessThanOrEqual(500);
  });
});
