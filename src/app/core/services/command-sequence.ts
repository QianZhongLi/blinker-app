export const COMMAND_SEQUENCE_MAX = 0xff;

export type CommandSequenceFeedbackDisposition =
  | 'accepted'
  | 'stale'
  | 'duplicate'
  | 'untracked';

export function normalizeCommandSequence(value: number): number {
  return Math.round(Number(value)) & COMMAND_SEQUENCE_MAX;
}

export function nextCommandSequence(previous?: number | null): number {
  return previous == null
    ? 0
    : (normalizeCommandSequence(previous) + 1) & COMMAND_SEQUENCE_MAX;
}

export function classifyCommandSequenceFeedback(
  incoming: number,
  state: {
    hasPending: boolean;
    pending?: number | null;
    issued?: number;
    acknowledged?: number;
  }
): CommandSequenceFeedbackDisposition {
  const sequence = normalizeCommandSequence(incoming);
  if (state.hasPending) {
    return state.pending != null && normalizeCommandSequence(state.pending) === sequence
      ? 'accepted'
      : 'stale';
  }
  if (state.acknowledged != null
    && normalizeCommandSequence(state.acknowledged) === sequence) return 'duplicate';
  if (state.issued != null) {
    return normalizeCommandSequence(state.issued) === sequence ? 'accepted' : 'stale';
  }
  return 'untracked';
}
