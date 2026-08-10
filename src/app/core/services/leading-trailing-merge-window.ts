export interface MergeWindowScheduler {
  now(): number;
  setTimeout(callback: () => void, delayMs: number): any;
  clearTimeout(timer: any): void;
}

export type MergeWindowResult = 'immediate' | 'queued' | 'merged-immediate';

interface MergeWindowState<T> {
  nextFlushAt: number;
  lastActivityAt: number;
  flushTimer: any;
  idleTimer: any;
  queued: T | null;
  send: (payload: T) => void;
}

const defaultScheduler: MergeWindowScheduler = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: timer => clearTimeout(timer)
};

/**
 * Sends the first payload after an idle period immediately, then keeps a burst
 * in consecutive fixed windows. A burst returns to leading-immediate mode only
 * after the configured idle period, preventing a new leading packet from being
 * published immediately after the preceding trailing packet.
 */
export class LeadingTrailingMergeWindow<T> {
  private states = new Map<string, MergeWindowState<T>>();

  constructor(
    private readonly intervalMs: number,
    private readonly merge: (current: T, incoming: T) => T,
    private readonly scheduler: MergeWindowScheduler = defaultScheduler,
    private readonly idleMs: number = Math.max(3000, intervalMs * 3)
  ) { }

  push(key: string, payload: T, send: (payload: T) => void): MergeWindowResult {
    const now = this.scheduler.now();
    const state = this.states.get(key);

    if (!state) {
      send(payload);
      this.openBurst(key, now, send);
      return 'immediate';
    }

    if (now - state.lastActivityAt >= this.idleMs) {
      const outgoing = state.queued === null
        ? payload
        : this.merge(state.queued, payload);
      const result: MergeWindowResult = state.queued === null
        ? 'immediate'
        : 'merged-immediate';
      this.deleteState(key, state);
      send(outgoing);
      this.openBurst(key, now, send);
      return result;
    }

    state.lastActivityAt = now;
    state.send = send;
    this.scheduleIdle(key, state);

    if (now >= state.nextFlushAt) {
      if (state.queued !== null) {
        const outgoing = this.merge(state.queued, payload);
        state.queued = null;
        send(outgoing);
        state.nextFlushAt = now + this.intervalMs;
        this.scheduleFlush(key, state);
        return 'merged-immediate';
      }

      while (state.nextFlushAt <= now) {
        state.nextFlushAt += this.intervalMs;
      }
      state.queued = payload;
      this.scheduleFlush(key, state);
      return 'queued';
    }

    state.queued = state.queued === null
      ? payload
      : this.merge(state.queued, payload);
    return 'queued';
  }

  clear(key: string): void {
    const state = this.states.get(key);
    if (!state) return;
    this.deleteState(key, state);
  }

  private openBurst(key: string, now: number, send: (payload: T) => void): void {
    const state: MergeWindowState<T> = {
      nextFlushAt: now + this.intervalMs,
      lastActivityAt: now,
      flushTimer: null,
      idleTimer: null,
      queued: null,
      send
    };
    this.states.set(key, state);
    this.scheduleFlush(key, state);
    this.scheduleIdle(key, state);
  }

  private scheduleFlush(key: string, state: MergeWindowState<T>): void {
    this.scheduler.clearTimeout(state.flushTimer);
    const delay = Math.max(0, state.nextFlushAt - this.scheduler.now());
    state.flushTimer = this.scheduler.setTimeout(
      () => this.flushWindow(key, state),
      delay
    );
  }

  private flushWindow(key: string, expected: MergeWindowState<T>): void {
    const state = this.states.get(key);
    if (state !== expected) return;

    const now = this.scheduler.now();
    if (now < state.nextFlushAt) {
      this.scheduleFlush(key, state);
      return;
    }

    if (state.queued !== null) {
      const outgoing = state.queued;
      state.queued = null;
      state.send(outgoing);
      // Re-anchor a delayed browser timer so the next packet cannot be emitted
      // less than one interval after this actual publish.
      state.nextFlushAt = now + this.intervalMs;
    } else {
      while (state.nextFlushAt <= now) {
        state.nextFlushAt += this.intervalMs;
      }
    }
    this.scheduleFlush(key, state);
  }

  private scheduleIdle(key: string, state: MergeWindowState<T>): void {
    this.scheduler.clearTimeout(state.idleTimer);
    const delay = Math.max(0, state.lastActivityAt + this.idleMs - this.scheduler.now());
    state.idleTimer = this.scheduler.setTimeout(
      () => this.expireIdle(key, state),
      delay
    );
  }

  private expireIdle(key: string, expected: MergeWindowState<T>): void {
    const state = this.states.get(key);
    if (state !== expected) return;

    const now = this.scheduler.now();
    const remaining = state.lastActivityAt + this.idleMs - now;
    if (remaining > 0) {
      this.scheduleIdle(key, state);
      return;
    }

    // A backgrounded browser may run the idle callback before its overdue
    // bucket callback. Publish that queued tail once and keep a short burst
    // guard so a resumed click cannot collide with it.
    if (state.queued !== null) {
      const outgoing = state.queued;
      state.queued = null;
      state.send(outgoing);
      state.lastActivityAt = now;
      state.nextFlushAt = now + this.intervalMs;
      this.scheduleFlush(key, state);
      this.scheduleIdle(key, state);
      return;
    }

    this.deleteState(key, state);
  }

  private deleteState(key: string, expected: MergeWindowState<T>): void {
    const state = this.states.get(key);
    if (state !== expected) return;
    this.scheduler.clearTimeout(state.flushTimer);
    this.scheduler.clearTimeout(state.idleTimer);
    this.states.delete(key);
  }
}
