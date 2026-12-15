export type BleScanPhase = 'permissions' | 'ownership' | 'native-start' | 'discovery' | 'native-stop';
export type BleScanOutcome = 'enter' | 'ok' | 'first-result' | 'completed' | 'stopped' | 'cancelled' | 'failure';
export interface BleScanTiming {
  readonly run: number;
  readonly phase: BleScanPhase;
  readonly outcome: BleScanOutcome;
  readonly elapsedMs: number | null;
  readonly code?: string;
}

const codes = new Set(['BLE_SCAN_BUSY', 'BLE_SCAN_THROTTLED', 'BLE_SCAN_CANCELLED', 'BLE_SCAN_PERMISSION',
  'BLE_SCAN_DISABLED', 'BLE_SCAN_FAILED', 'BLE_SCAN_CLOSE_FAILED', 'BLE_SCAN_BUDGET_STORAGE_FAILED',
  'BLE_SCAN_FILTER_INVALID', 'BLE_SCAN_ID_INVALID', 'BLE_SCAN_DEADLINE']);
export function bleScanFailureCode(error: unknown): string {
  try {
    const fields = error && typeof error === 'object' ? Object.getOwnPropertyDescriptors(error) : undefined;
    const code = typeof error === 'string' ? error
      : fields?.['code'] && Object.hasOwn(fields['code'], 'value') ? fields['code'].value
      : fields?.['message'] && Object.hasOwn(fields['message'], 'value') ? fields['message'].value : undefined;
    return typeof code === 'string' && codes.has(code) ? code : 'BLE_SCAN_FAILED';
  } catch { return 'BLE_SCAN_FAILED'; }
}

function readScanClock(now: () => number): number | undefined {
  try {
    const value = now();
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  } catch { return undefined; }
}

const cooldownMs = 30_000;

export class BleScanCooldown {
  private until: number | null = 0;
  constructor(private readonly now = () => performance.now()) {}
  get remainingMs(): number | null {
    if (this.until === 0) return 0;
    const now = readScanClock(this.now);
    if (now === undefined) return null;
    // A throttle received without a time sample requires a full wait once the clock recovers.
    this.until ??= now + cooldownMs;
    if (now >= this.until) this.until = 0;
    return this.until === 0 ? 0 : this.until - now;
  }
  block(): void {
    const now = readScanClock(this.now);
    this.until = now === undefined ? null : Math.max(this.until ?? 0, now + cooldownMs);
  }
}

// The installed WiFiProv bridge drops native retryAfterMs. Its shared Android
// scanner caps cooldown at 30 seconds; keep that conservative wait across pages.
const sharedCooldown = new BleScanCooldown();

export class BleScanFeedback {
  events: readonly BleScanTiming[] = [];
  active = false;
  private run = 0;
  private phase: BleScanPhase = 'permissions';
  private phaseStarted?: number;
  private firstObserved = false;
  constructor(private readonly cooldown = sharedCooldown, private readonly now = () => performance.now()) {}
  get retrySeconds(): number | null {
    const remaining = this.cooldown.remainingMs;
    return remaining === null ? null : Math.ceil(remaining / 1000);
  }
  begin(): void {
    this.run++;
    this.active = true;
    this.firstObserved = false;
    this.phase = 'permissions';
    this.phaseStarted = readScanClock(this.now);
    this.record('enter');
  }
  advance(phase: BleScanPhase): void {
    if (!this.active) return;
    this.record('ok');
    this.phase = phase;
    this.phaseStarted = readScanClock(this.now);
    this.record('enter');
  }
  firstResult(): void {
    if (!this.active || !['native-start', 'discovery'].includes(this.phase) || this.firstObserved) return;
    this.firstObserved = true;
    this.record('first-result');
  }
  end(outcome: 'completed' | 'stopped' | 'cancelled'): void {
    if (!this.active) return;
    this.record(outcome);
    this.active = false;
  }
  fail(error: unknown): void {
    if (!this.active) return;
    const code = bleScanFailureCode(error);
    if (code === 'BLE_SCAN_THROTTLED') this.cooldown.block();
    this.record('failure', code);
    this.active = false;
  }
  private record(outcome: BleScanOutcome, code?: string): void {
    const now = readScanClock(this.now);
    const elapsedMs = this.phaseStarted !== undefined && now !== undefined && now >= this.phaseStarted
      ? Math.round(now - this.phaseStarted) : null;
    if (elapsedMs === null) this.phaseStarted = undefined;
    this.events = [...this.events.slice(-31), { run: this.run, phase: this.phase, outcome,
      elapsedMs, ...(code ? { code } : {}) }];
  }
}
