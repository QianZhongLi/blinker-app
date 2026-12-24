export type ToggleReleaseAction = 'click' | 'commit-drag' | 'cancel-drag';

export const TOGGLE_DRAG_HOLD_MS = 300;
export const TOGGLE_DRAG_START_DISTANCE = 4;
export const TOGGLE_REVERSE_MIN_PEAK = 0.35;
export const TOGGLE_REVERSE_MIN_RETURN = 0.2;

export function canStartToggleDrag(
  heldMs: number,
  directionalDistance: number,
  holdMs: number = TOGGLE_DRAG_HOLD_MS,
  startDistance: number = TOGGLE_DRAG_START_DISTANCE
): boolean {
  return heldMs >= holdMs && directionalDistance >= startDistance;
}

export function isExplicitToggleDragReversal(
  maxForwardProgress: number,
  currentForwardProgress: number,
  minimumPeak: number = TOGGLE_REVERSE_MIN_PEAK,
  minimumReturn: number = TOGGLE_REVERSE_MIN_RETURN
): boolean {
  return maxForwardProgress >= minimumPeak
    && maxForwardProgress - currentForwardProgress >= minimumReturn;
}

export function resolveToggleReleaseAction(
  dragging: boolean,
  committed: boolean,
  explicitlyReversed: boolean
): ToggleReleaseAction {
  if (!dragging) return 'click';
  if (committed) return 'commit-drag';
  return explicitlyReversed ? 'cancel-drag' : 'click';
}

export function resolveToggleLandingState(
  intendedState: string,
  feedbackState: string | null | undefined
): string {
  return feedbackState === 'on' || feedbackState === 'off'
    ? feedbackState
    : intendedState;
}
