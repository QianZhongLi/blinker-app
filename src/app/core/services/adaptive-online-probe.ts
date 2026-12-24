const FIVE_MINUTES_MS = 5 * 60 * 1000;
const TEN_MINUTES_MS = 10 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_MINUTE_MS = 60 * 1000;
const FIVE_MINUTE_INTERVAL_MS = 5 * 60 * 1000;
const SLOW_PROBE_JITTER_MS = 5000;
const MAX_PROBE_RETRIES = 1;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function interpolate(start: number, end: number, progress: number): number {
  return Math.round(start + (end - start) * clamp(progress, 0, 1));
}

export function getAdaptiveProbeIntervalMs(
  configuredIntervalMs: number,
  foregroundDurationMs: number
): number {
  const baseIntervalMs = clamp(
    Math.round(Number(configuredIntervalMs) || 30000),
    1000,
    FIVE_MINUTE_INTERVAL_MS
  );
  const activeMs = Math.max(0, Number(foregroundDurationMs) || 0);
  if (activeMs <= FIVE_MINUTES_MS) return baseIntervalMs;

  const firstStageTargetMs = Math.max(baseIntervalMs, ONE_MINUTE_MS);
  if (activeMs <= TEN_MINUTES_MS) {
    return interpolate(
      baseIntervalMs,
      firstStageTargetMs,
      (activeMs - FIVE_MINUTES_MS) / FIVE_MINUTES_MS
    );
  }

  return interpolate(
    firstStageTargetMs,
    FIVE_MINUTE_INTERVAL_MS,
    (activeMs - TEN_MINUTES_MS) / (ONE_HOUR_MS - TEN_MINUTES_MS)
  );
}

export function getEffectiveRecentDataWindowMs(
  configuredWindowMs: number,
  configuredProbeIntervalMs: number,
  activeProbeIntervalMs: number,
  replyTimeoutMs: number
): number {
  const configuredMs = Math.max(1000, Number(configuredWindowMs) || 40000);
  const baseProbeMs = Math.max(1000, Number(configuredProbeIntervalMs) || 30000);
  const activeProbeMs = Math.max(baseProbeMs, Number(activeProbeIntervalMs) || baseProbeMs);

  // Keep the user's normal validity window unchanged. Once foreground polling
  // slows down, cover one complete slow interval plus its fixed reply wait.
  if (activeProbeMs <= baseProbeMs) return configuredMs;
  return Math.max(
    configuredMs,
    activeProbeMs + Math.max(0, Number(replyTimeoutMs) || 0) + SLOW_PROBE_JITTER_MS
  );
}

export function isPendingProbeGraceActive(status: any, now: number = Date.now()): boolean {
  return !!status
    && status.lastRequestResult === 'pending'
    && typeof status.pendingGreenUntil === 'number'
    && now < status.pendingGreenUntil;
}

export function isSameProbePending(
  pending: { scope?: string; requestAt?: number } | null | undefined,
  scope: string,
  now: number,
  replyTimeoutMs: number
): boolean {
  if (!pending || pending.scope !== scope) return false;
  const requestAt = Number(pending.requestAt) || 0;
  const timeoutMs = Math.max(0, Number(replyTimeoutMs) || 0);
  return requestAt > 0 && timeoutMs > 0 && now - requestAt < timeoutMs;
}

export function canRetryDeviceProbe(attempt: number): boolean {
  return Math.max(0, Math.floor(Number(attempt) || 0)) < MAX_PROBE_RETRIES;
}

export function shouldQueryBrokerAfterProbeTimeout(attempt: number, lowPower: boolean): boolean {
  return !lowPower && !canRetryDeviceProbe(attempt);
}

const NON_ACTIVITY_ROOT_KEYS = new Set([
  'c',
  'error',
  'onlineStatus',
  'tlv',
  'tlvControl',
  'tlvSchema'
]);

export function isBusinessDevicePayload(data: any): boolean {
  if (data === null || typeof data === 'undefined') return false;
  if (typeof data !== 'object' || Array.isArray(data)) return true;

  const keys = Object.keys(data);
  if (keys.length === 0) return false;
  return keys.some(key => !NON_ACTIVITY_ROOT_KEYS.has(key));
}
