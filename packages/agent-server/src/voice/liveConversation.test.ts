import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LiveConversation, type LiveDelegationRequest } from './liveConversation';

function transcript(
  role: 'user' | 'assistant',
  delta: string,
  start_ms: number,
  end_ms: number,
  event_id = `${role}_${start_ms}`,
) {
  const speaker = role === 'user' ? 'input' : 'output';
  return { type: `session.${speaker}_transcript.delta`, delta, start_ms, end_ms, event_id };
}

function delegation(id: string, offset_ms: number) {
  return { type: 'session.delegation.created', offset_ms, delegation: { id, target: 'client' } };
}

function createCall(priorContext?: string) {
  const send = vi.fn();
  const onTranscript = vi.fn<
    (role: 'user' | 'assistant', text: string, final: boolean) => Promise<void>
  >(async () => {});
  const onDelegation = vi.fn(
    async (_request: LiveDelegationRequest, _signal: AbortSignal) => 'The result.',
  );
  const onDelegationError = vi.fn();
  const call = new LiveConversation({
    ...(priorContext ? { priorContext } : {}),
    send,
    onTranscript,
    onDelegation,
    onDelegationError,
  });
  return { call, send, onTranscript, onDelegation, onDelegationError };
}

describe('LiveConversation', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('groups each speaker’s transcript across overlapping speech and preserves fragment text', async () => {
    const { call, onTranscript } = createCall();
    const first = transcript('user', ' Tell', 50, 100);
    call.handleEvent(first);
    call.handleEvent(first);
    call.handleEvent(transcript('assistant', 'Yes?', 60, 230));
    call.handleEvent(transcript('user', ' me, me ', 200, 330));
    call.handleEvent(transcript('user', 'please.', 335, 550));
    call.handleEvent(transcript('user', 'New turn.', 1_800, 2_200));

    await vi.advanceTimersByTimeAsync(1_500);
    await call.close();

    expect(onTranscript.mock.calls).toEqual([
      ['user', ' Tell me, me please.', true],
      ['assistant', 'Yes?', true],
      ['user', 'New turn.', true],
    ]);
  });

  it('waits for the matching transcript and sends the backend result once', async () => {
    const { call, send, onDelegation } = createCall('Assistant: We were discussing your list.');
    call.handleEvent(transcript('user', 'Earlier speech.', 100, 400));
    call.handleEvent(transcript('assistant', 'What did you want to check?', 850, 1_100));
    call.handleEvent(delegation('lookup', 4_300));
    await vi.advanceTimersByTimeAsync(700);
    expect(onDelegation).not.toHaveBeenCalled();

    call.handleEvent(transcript('user', 'How many', 3_500, 3_800));
    await vi.advanceTimersByTimeAsync(300);
    call.handleEvent(transcript('user', ' items are left?', 4_380, 4_750));
    call.handleEvent(delegation('lookup', 4_300));
    await vi.advanceTimersByTimeAsync(600);

    expect(onDelegation).toHaveBeenCalledTimes(1);
    expect(onDelegation).toHaveBeenCalledWith(
      {
        text: 'How many items are left?',
        context: [
          'Assistant: We were discussing your list.',
          'User: Earlier speech.',
          'Assistant: What did you want to check?',
        ].join('\n'),
        durationMs: 1250,
      },
      expect.any(AbortSignal),
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      type: 'session.commentary.append',
      event_id: expect.any(String),
      delegation_id: 'lookup',
      content: 'The result.',
    });
    await call.close();
  });

  it('does not delegate stale, consumed, appended, or future speech', async () => {
    const { call, send, onDelegation } = createCall('User: Earlier request from another call.');
    call.handleEvent(transcript('user', 'First request.', 100, 500));
    call.handleEvent(delegation('first', 800));
    await vi.advanceTimersByTimeAsync(600);
    call.handleEvent(delegation('duplicate-work', 850));
    await vi.advanceTimersByTimeAsync(2_000);

    call.handleEvent(transcript('user', 'An older unhandled request.', 2_000, 2_550));
    call.handleEvent(transcript('user', 'Appended history.', 4_950, 4_950));
    call.handleEvent(transcript('user', 'Future speech.', 5_200, 5_600));
    call.handleEvent(delegation('unmatched', 5_000));
    await vi.advanceTimersByTimeAsync(2_000);

    expect(onDelegation).toHaveBeenCalledTimes(1);
    expect(send.mock.calls.slice(1).map(([event]) => event)).toMatchObject([
      {
        delegation_id: 'duplicate-work',
        content: 'I did not catch the request. Could you repeat it?',
      },
      { delegation_id: 'unmatched', content: 'I did not catch the request. Could you repeat it?' },
    ]);
    await call.close();
  });

  it('does not use an earlier answered turn while waiting for the caller’s transcript', async () => {
    const { call, onDelegation } = createCall();
    call.handleEvent(transcript('user', 'Earlier request.', 100, 500));
    call.handleEvent(transcript('assistant', 'What should I do?', 700, 1_100));
    call.handleEvent(delegation('lookup', 1_950));
    await vi.advanceTimersByTimeAsync(900);
    expect(onDelegation).not.toHaveBeenCalled();

    call.handleEvent(transcript('user', 'Check the list.', 1_600, 1_900));
    await vi.advanceTimersByTimeAsync(500);
    expect(onDelegation).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Check the list.' }),
      expect.any(AbortSignal),
    );
    await call.close();
  });

  it('accepts a fresh request when Live acknowledges it after delegating', async () => {
    const { call, onDelegation } = createCall();
    call.handleEvent(transcript('user', 'Check the list.', 100, 800));
    call.handleEvent(delegation('lookup', 900));
    call.handleEvent(transcript('assistant', 'I’ll check.', 1_000, 1_500));
    await vi.advanceTimersByTimeAsync(600);

    expect(onDelegation).toHaveBeenCalledWith(
      { text: 'Check the list.', context: '', durationMs: 700 },
      expect.any(AbortSignal),
    );
    await call.close();
  });

  it('waits for the late reply to a clarifying question immediately before delegation', async () => {
    const { call, onDelegation } = createCall();
    call.handleEvent(transcript('user', 'Delete my groceries list.', 0, 1_000));
    call.handleEvent(transcript('assistant', 'Weekly or monthly?', 1_100, 1_600));
    call.handleEvent(delegation('clarified', 2_000));
    await vi.advanceTimersByTimeAsync(700);
    expect(onDelegation).not.toHaveBeenCalled();

    call.handleEvent(transcript('user', 'Monthly.', 1_650, 1_950));
    await vi.advanceTimersByTimeAsync(500);

    expect(onDelegation).toHaveBeenCalledTimes(1);
    expect(onDelegation).toHaveBeenCalledWith(
      {
        text: 'Monthly.',
        context: 'User: Delete my groceries list.\nAssistant: Weekly or monthly?',
        durationMs: 300,
      },
      expect.any(AbortSignal),
    );
    await call.close();
  });

  it('asks the caller to repeat when a clarification never arrives', async () => {
    const { call, send, onDelegation } = createCall();
    call.handleEvent(transcript('user', 'Check my groceries list.', 0, 1_000));
    call.handleEvent(transcript('assistant', 'Weekly or monthly?', 1_100, 1_600));
    call.handleEvent(delegation('unclarified', 2_000));
    await vi.advanceTimersByTimeAsync(2_000);

    expect(onDelegation).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        delegation_id: 'unclarified',
        content: 'I did not catch the request. Could you repeat it?',
      }),
    );
    await call.close();
  });

  it('keeps a clarifying question distinct from assistant speech the caller interrupted', async () => {
    const { call, onDelegation } = createCall();
    call.handleEvent(transcript('assistant', 'Your lists', 0, 1_000));
    call.handleEvent(transcript('assistant', ' are weekly', 1_000, 2_000));
    call.handleEvent(transcript('user', 'Delete my groceries list.', 1_800, 2_600));
    call.handleEvent(transcript('assistant', 'Weekly or monthly?', 2_800, 3_200));
    call.handleEvent(delegation('after-interruption', 3_700));
    await vi.advanceTimersByTimeAsync(700);
    expect(onDelegation).not.toHaveBeenCalled();

    call.handleEvent(transcript('user', 'Monthly.', 3_300, 3_600));
    await vi.advanceTimersByTimeAsync(500);

    expect(onDelegation).toHaveBeenCalledTimes(1);
    expect(onDelegation).toHaveBeenCalledWith(
      {
        text: 'Monthly.',
        context: [
          'Assistant: Your lists are weekly',
          'User: Delete my groceries list.',
          'Assistant: Weekly or monthly?',
        ].join('\n'),
        durationMs: 300,
      },
      expect.any(AbortSignal),
    );
    await call.close();
  });

  it('keeps the full caller request when interrupted assistant speech ends midsentence', async () => {
    const { call, onDelegation, onTranscript } = createCall();
    call.handleEvent(transcript('assistant', 'Your list has', 0, 1_000));
    call.handleEvent(transcript('user', 'Do not', 1_800, 2_000));
    call.handleEvent(transcript('assistant', ' three items', 1_000, 2_100));
    call.handleEvent(transcript('user', ' delete my list.', 2_200, 2_700));
    call.handleEvent(delegation('barge-in', 2_800));
    await vi.advanceTimersByTimeAsync(500);

    expect(onDelegation).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Do not delete my list.' }),
      expect.any(AbortSignal),
    );
    await call.close();
    expect(onTranscript.mock.calls.filter(([role]) => role === 'user')).toEqual([
      ['user', 'Do not delete my list.', true],
    ]);
  });

  it('keeps a single caller request across an unfinished Live interjection', async () => {
    const { call, onDelegation, onTranscript } = createCall();
    call.handleEvent(transcript('user', 'What color is the Cedar Warehouse', 100, 1_200));
    call.handleEvent(transcript('assistant', ' I’m', 1_250, 1_450));
    call.handleEvent(transcript('user', ' label?', 1_500, 1_700));
    call.handleEvent(transcript('user', ' Please look it up.', 2_300, 3_000));
    call.handleEvent(delegation('lookup', 3_100));
    await vi.advanceTimersByTimeAsync(600);

    const text = 'What color is the Cedar Warehouse label? Please look it up.';
    expect(onDelegation).toHaveBeenCalledWith(
      expect.objectContaining({ text, durationMs: 2900 }),
      expect.any(AbortSignal),
    );
    await call.close();
    expect(onTranscript.mock.calls.filter(([role]) => role === 'user')).toEqual([
      ['user', text, true],
    ]);
  });

  it('asks for a shorter request before running an incomplete transcript', async () => {
    const { call, send, onDelegation } = createCall();
    call.handleEvent(transcript('user', 'Please do not '.repeat(400), 100, 700));
    call.handleEvent(delegation('long-request', 900));
    await vi.advanceTimersByTimeAsync(500);
    expect(onDelegation).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        delegation_id: 'long-request',
        content: 'Could you repeat the request more briefly?',
      }),
    );
    await call.close();
  });

  it('does not delegate the tail of an utterance whose prefix left the fragment window', async () => {
    const { call, send, onDelegation } = createCall();
    call.handleEvent(transcript('user', 'Do not', 50, 100));
    for (let index = 0; index < 210; index += 1) {
      const start = 100 + index * 10;
      call.handleEvent(transcript('user', ' wait', start, start + 10));
    }
    call.handleEvent(transcript('user', ' open my list.', 2_200, 2_300));
    call.handleEvent(delegation('long-request', 2_350));
    await vi.advanceTimersByTimeAsync(600);

    expect(onDelegation).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        delegation_id: 'long-request',
        content: 'Could you repeat the request more briefly?',
      }),
    );
    await call.close();
  });

  it('keeps earlier conversation context after its original fragments leave the window', async () => {
    const { call, onDelegation } = createCall();
    call.handleEvent(transcript('user', 'My list is called Groceries.', 100, 500));
    for (let index = 0; index < 450; index += 1) {
      const start = 1_000 + index * 10;
      call.handleEvent(transcript('assistant', ' Ready.', start, start + 10));
    }
    call.handleEvent(transcript('user', 'How many items are in it?', 6_700, 7_150));
    call.handleEvent(delegation('lookup', 7_250));
    await vi.advanceTimersByTimeAsync(600);

    expect(onDelegation).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'How many items are in it?',
        context: expect.stringContaining('User: My list is called Groceries.'),
      }),
      expect.any(AbortSignal),
    );
    await call.close();
  });

  it('runs one delegation at a time and aborts active work on closure', async () => {
    const { call, send, onTranscript, onDelegation } = createCall();
    let resolveFirst!: (text: string) => void;
    let resolveSecond!: (text: string) => void;
    onDelegation
      .mockImplementationOnce(
        async () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        async () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );

    call.handleEvent(transcript('user', 'First request.', 50, 300));
    call.handleEvent(delegation('first', 500));
    await vi.advanceTimersByTimeAsync(600);
    call.handleEvent(transcript('user', 'Next request.', 1_550, 1_950));
    call.handleEvent(delegation('second', 2_000));
    await vi.advanceTimersByTimeAsync(800);
    expect(onDelegation).toHaveBeenCalledTimes(1);

    resolveFirst('First result.');
    await vi.advanceTimersByTimeAsync(0);
    expect(onDelegation).toHaveBeenCalledTimes(2);
    const signal = onDelegation.mock.calls[1]![1];
    expect(signal.aborted).toBe(false);

    call.handleEvent(transcript('assistant', 'Let me check.', 2_050, 2_300));
    call.handleEvent(delegation('queued', 2_400));
    await call.close();
    expect(signal.aborted).toBe(true);
    expect(onTranscript).toHaveBeenCalledWith('assistant', 'Let me check.', true);

    resolveSecond('Late result.');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(onDelegation).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('reports delegation failures locally and returns a generic spoken error', async () => {
    const { call, send, onDelegation, onDelegationError } = createCall();
    const error = new Error('Provider internal error');
    onDelegation.mockRejectedValue(error);
    call.handleEvent(transcript('user', 'Please check.', 100, 300));
    call.handleEvent(delegation('lookup', 400));
    await vi.advanceTimersByTimeAsync(600);

    expect(onDelegationError).toHaveBeenCalledTimes(1);
    expect(onDelegationError).toHaveBeenCalledWith(error);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        delegation_id: 'lookup',
        content: 'I could not complete the request. Please try again.',
      }),
    );
    await call.close();
  });
});
