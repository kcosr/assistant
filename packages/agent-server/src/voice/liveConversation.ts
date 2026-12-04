import { randomUUID } from 'node:crypto';

const TRANSCRIPT_PAUSE_MS = 1_000;
const SHORT_INTERJECTION_MS = 400;
const DELEGATION_SETTLE_MS = 500;
const TRANSCRIPT_WAIT_MS = 2_000;
const MAX_DELEGATION_SPEECH_LAG_MS = 1_500;
const MAX_RECENT_FRAGMENTS = 200;
const MAX_HISTORY_TURNS = 48;
const MAX_TRACKED_IDS = 1_024;
const MAX_PENDING_DELEGATIONS = 4;
const MAX_SEGMENT_CHARS = 4_000;
const MAX_CONTEXT_CHARS = 12_000;

type TranscriptRole = 'user' | 'assistant';

interface TranscriptFragment {
  role: TranscriptRole;
  text: string;
  truncated: boolean;
  startMs: number;
  endMs: number;
  receivedAtMs: number;
}

interface BufferedTranscript extends TranscriptFragment {
  timer?: NodeJS.Timeout;
}

interface Delegation {
  id: string;
  offsetMs: number;
  receivedAtMs: number;
}

export interface LiveDelegationRequest {
  text: string;
  context: string;
  durationMs: number;
}

interface LiveConversationOptions {
  priorContext?: string;
  suppressAcknowledgements?: boolean;
  send: (event: Record<string, unknown>) => void;
  onTranscript: (role: TranscriptRole, text: string, final: boolean) => Promise<void>;
  onDelegation: (request: LiveDelegationRequest, signal: AbortSignal) => Promise<string>;
  onDelegationError: (error: unknown) => void;
}

function isOffset(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function rememberId(ids: Set<string>, id: string): boolean {
  if (ids.has(id)) return false;
  ids.add(id);
  if (ids.size > MAX_TRACKED_IDS) {
    const oldest = ids.values().next().value;
    if (oldest !== undefined) ids.delete(oldest);
  }
  return true;
}

function joinsTranscript(
  previous: TranscriptFragment,
  next: TranscriptFragment,
  other: TranscriptFragment | undefined,
): boolean {
  const unfinishedInterjection =
    other?.role === 'assistant' &&
    other.endMs - other.startMs <= SHORT_INTERJECTION_MS &&
    !/[.!?]\s*$/.test(other.text);
  // Treat a completed interruption as a turn boundary even when the speakers overlapped.
  const speakerChanged =
    other &&
    !unfinishedInterjection &&
    ((other.startMs >= previous.endMs && other.startMs < next.startMs) ||
      (other.startMs > previous.startMs &&
        other.endMs > previous.endMs &&
        other.endMs <= next.startMs));
  return !speakerChanged && next.startMs - previous.endMs <= TRANSCRIPT_PAUSE_MS;
}

function appendFragment(previous: TranscriptFragment, next: TranscriptFragment): void {
  previous.text += next.text;
  previous.truncated ||= next.truncated;
  previous.endMs = Math.max(previous.endMs, next.endMs);
  previous.receivedAtMs = next.receivedAtMs;
}

function collectTurns(fragments: readonly TranscriptFragment[]): TranscriptFragment[] {
  const byRole = new Map<TranscriptRole, TranscriptFragment>();
  const turns: TranscriptFragment[] = [];
  for (const fragment of fragments) {
    const previous = byRole.get(fragment.role);
    const other = byRole.get(fragment.role === 'user' ? 'assistant' : 'user');
    if (previous && joinsTranscript(previous, fragment, other)) {
      appendFragment(previous, fragment);
    } else {
      const turn = { ...fragment };
      turns.push(turn);
      byRole.set(fragment.role, turn);
    }
  }
  return turns.sort((left, right) => left.startMs - right.startMs);
}

/** Handles an attached GPT-Live call's transcript and client delegation events. */
export class LiveConversation {
  private readonly lifetime = new AbortController();
  private readonly fragments: TranscriptFragment[] = [];
  private readonly transcripts = new Map<TranscriptRole, BufferedTranscript>();
  private readonly pendingDelegations: Delegation[] = [];
  private readonly transcriptIds = new Set<string>();
  private readonly delegationIds = new Set<string>();
  private transcriptWrites = Promise.resolve();
  private delegationTimer: NodeJS.Timeout | undefined;
  private delegationRunning = false;
  private handledThroughMs = 0;
  private archivedTurns: TranscriptFragment[] = [];
  private evictedUserThroughMs = 0;

  constructor(private readonly options: LiveConversationOptions) {}

  handleEvent(event: Record<string, unknown>): void {
    if (this.lifetime.signal.aborted) return;
    switch (event['type']) {
      case 'session.input_transcript.delta':
        this.receiveTranscript('user', event);
        break;
      case 'session.output_transcript.delta':
        this.receiveTranscript('assistant', event);
        break;
      case 'session.delegation.created':
        this.receiveDelegation(event);
        break;
    }
  }

  close(): Promise<void> {
    if (!this.lifetime.signal.aborted) {
      this.lifetime.abort();
      clearTimeout(this.delegationTimer);
      this.pendingDelegations.length = 0;
      const remaining = [...this.transcripts.values()].sort(
        (left, right) => left.startMs - right.startMs,
      );
      for (const transcript of remaining) this.flushTranscript(transcript.role);
    }
    // A delegated hangup can close its own call, so closing only joins journal writes.
    return this.transcriptWrites;
  }

  private receiveTranscript(role: TranscriptRole, event: Record<string, unknown>): void {
    const { delta, start_ms: startMs, end_ms: endMs, event_id: eventId } = event;
    // Zero-duration appended context is historical text, not new audio from the caller.
    if (
      typeof delta !== 'string' ||
      !delta ||
      !isOffset(startMs) ||
      !isOffset(endMs) ||
      endMs <= startMs
    ) {
      return;
    }
    if (typeof eventId === 'string' && !rememberId(this.transcriptIds, eventId)) return;

    const fragment = {
      role,
      text: delta.slice(0, MAX_SEGMENT_CHARS),
      truncated: delta.length > MAX_SEGMENT_CHARS,
      startMs,
      endMs,
      receivedAtMs: Date.now(),
    };
    this.fragments.push(fragment);
    if (this.fragments.length > MAX_RECENT_FRAGMENTS) {
      const oldest = this.fragments.shift()!;
      this.archiveFragment(oldest);
    }

    const previous = this.transcripts.get(role);
    const other = this.transcripts.get(role === 'user' ? 'assistant' : 'user');
    let transcript: BufferedTranscript;
    if (previous && joinsTranscript(previous, fragment, other)) {
      clearTimeout(previous.timer);
      appendFragment(previous, fragment);
      transcript = previous;
    } else {
      this.flushTranscript(role);
      transcript = { ...fragment };
      this.transcripts.set(role, transcript);
    }

    if (transcript.text.length >= MAX_SEGMENT_CHARS) {
      this.flushTranscript(role);
    } else {
      transcript.timer = setTimeout(() => this.flushTranscript(role), TRANSCRIPT_PAUSE_MS);
      transcript.timer.unref();
    }
    this.scheduleDelegation();
  }

  private archiveFragment(fragment: TranscriptFragment): void {
    if (fragment.role === 'user') {
      this.evictedUserThroughMs = Math.max(this.evictedUserThroughMs, fragment.endMs);
    }
    const turns = collectTurns([...this.archivedTurns, fragment]).slice(-MAX_HISTORY_TURNS);
    let remaining = MAX_CONTEXT_CHARS;
    for (let index = turns.length - 1; index >= 0; index -= 1) {
      const turn = turns[index]!;
      if (turn.text.length >= remaining) {
        turn.text = turn.text.slice(-remaining);
        this.archivedTurns = turns.slice(index);
        return;
      }
      remaining -= turn.text.length;
    }
    this.archivedTurns = turns;
  }

  private flushTranscript(role: TranscriptRole): void {
    const transcript = this.transcripts.get(role);
    if (!transcript) return;
    clearTimeout(transcript.timer);
    this.transcripts.delete(role);
    if (!transcript.text.trim()) return;
    this.transcriptWrites = this.transcriptWrites
      .then(() => this.options.onTranscript(role, transcript.text, true))
      .catch((error: unknown) => {
        console.warn('[voice] could not save the Live transcript', error);
      });
  }

  private receiveDelegation(event: Record<string, unknown>): void {
    const { delegation, offset_ms: offsetMs } = event;
    if (!delegation || typeof delegation !== 'object' || !isOffset(offsetMs)) return;
    const { id, target } = delegation as { id?: unknown; target?: unknown };
    if (target !== 'client' || typeof id !== 'string' || !id.trim()) return;
    if (!rememberId(this.delegationIds, id)) return;
    if (this.pendingDelegations.length >= MAX_PENDING_DELEGATIONS) {
      this.sendDelegationUpdate(
        id,
        'I am still working on earlier requests. Please repeat this request in a moment.',
      );
      return;
    }
    if (this.options.suppressAcknowledgements) {
      this.sendDelegationUpdate(id, '', 'session.thinking.append');
    }
    this.pendingDelegations.push({ id, offsetMs, receivedAtMs: Date.now() });
    this.scheduleDelegation();
  }

  private currentRequest(offsetMs: number): TranscriptFragment | undefined {
    // Live can delegate mid-utterance. Keep nearby continuations of the same turn,
    // but don't match a new turn that started after the delegation.
    const available = this.fragments.filter(
      (fragment) =>
        fragment.startMs <= offsetMs + TRANSCRIPT_PAUSE_MS &&
        fragment.startMs >= this.handledThroughMs,
    );
    const turns = collectTurns(available);
    const last = turns
      .filter((turn) => turn.role === 'user' && turn.startMs <= offsetMs && turn.text.trim())
      .at(-1);
    // A delegation carries no task description. Dispatch only if it has fresh, unclaimed speech.
    if (!last || offsetMs - last.endMs > MAX_DELEGATION_SPEECH_LAG_MS) return undefined;
    // Intervening speech may be a clarifying question with a user reply still in transit.
    const assistantTookTurn = available.some(
      (fragment) =>
        fragment.role === 'assistant' &&
        fragment.text.trim() &&
        fragment.startMs >= last.endMs &&
        fragment.startMs <= offsetMs,
    );
    if (assistantTookTurn) return undefined;
    const prefixEvicted =
      this.evictedUserThroughMs > this.handledThroughMs &&
      last.startMs - this.evictedUserThroughMs <= TRANSCRIPT_PAUSE_MS;
    return prefixEvicted ? { ...last, truncated: true } : last;
  }

  private scheduleDelegation(): void {
    clearTimeout(this.delegationTimer);
    const delegation = this.pendingDelegations[0];
    if (this.lifetime.signal.aborted || this.delegationRunning || !delegation) return;

    const request = this.currentRequest(delegation.offsetMs);
    const deadline = delegation.receivedAtMs + TRANSCRIPT_WAIT_MS;
    const readyAt = request
      ? Math.min(
          deadline,
          Math.max(delegation.receivedAtMs, request.receivedAtMs) + DELEGATION_SETTLE_MS,
        )
      : deadline;
    const waitMs = readyAt - Date.now();
    if (waitMs > 0) {
      this.delegationTimer = setTimeout(() => this.scheduleDelegation(), waitMs);
      this.delegationTimer.unref();
      return;
    }

    this.delegationRunning = true;
    this.pendingDelegations.shift();
    this.handledThroughMs = Math.max(
      this.handledThroughMs,
      request?.endMs ?? 0,
      delegation.offsetMs,
    );
    void this.runDelegation(delegation.id, request).finally(() => {
      this.delegationRunning = false;
      this.scheduleDelegation();
    });
  }

  private async runDelegation(id: string, request: TranscriptFragment | undefined): Promise<void> {
    if (!request) {
      this.sendDelegationUpdate(id, 'I did not catch the request. Could you repeat it?');
      return;
    }
    if (request.truncated || request.text.length > MAX_SEGMENT_CHARS) {
      this.sendDelegationUpdate(id, 'Could you repeat the request more briefly?');
      return;
    }

    const earlierFragments = [...this.archivedTurns, ...this.fragments].filter(
      (fragment) => fragment.endMs <= request.startMs,
    );
    const history = collectTurns(earlierFragments)
      .filter((turn) => turn.text.trim())
      .map((turn) => `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.text.trim()}`)
      .join('\n');
    const context = [this.options.priorContext, history]
      .filter(Boolean)
      .join('\n')
      .slice(-MAX_CONTEXT_CHARS);
    try {
      const result = await this.options.onDelegation(
        {
          text: request.text.trim(),
          context,
          durationMs: request.endMs - request.startMs,
        },
        this.lifetime.signal,
      );
      this.sendDelegationUpdate(
        id,
        result.trim() || 'I could not complete the request. Please try again.',
      );
    } catch (error) {
      if (this.lifetime.signal.aborted) return;
      this.options.onDelegationError(error);
      this.sendDelegationUpdate(id, 'I could not complete the request. Please try again.');
    }
  }

  private sendDelegationUpdate(
    id: string,
    content: string,
    type: 'session.commentary.append' | 'session.thinking.append' = 'session.commentary.append',
  ): void {
    if (this.lifetime.signal.aborted) return;
    try {
      this.options.send({
        type,
        event_id: randomUUID(),
        delegation_id: id,
        content,
      });
    } catch (error) {
      this.options.onDelegationError(error);
    }
  }
}
