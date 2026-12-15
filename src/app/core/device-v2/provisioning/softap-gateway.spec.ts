import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitForSoftApGateway } from './softap-network-session';
const account = { authority: 'https://gateway.test' };
afterEach(() => { vi.useRealTimers(); });

describe('real WiFi + Gateway readiness probe', () => {
  function probes(overrides: Record<string, unknown> = {}) {
    const response = () => {
      const r = new Response(JSON.stringify({ status: 'ok', database: { healthy: true } }), { status: 200 });
      Object.defineProperty(r, 'url', { value: account.authority + '/healthz' }); return r;
    };
    return { timeoutMs: 1000, intervalMs: 100,
      getStatus: vi.fn(async () => ({ connected: true, connectionType: 'wifi' as const })),
      fetch: vi.fn(async () => response()) as any, ...overrides };
  }

  it('requires actual exact-origin healthy HTTP over WiFi with no credentials or redirects', async () => {
    const p = probes(); await waitForSoftApGateway(account.authority, new AbortController().signal, p);
    expect(p.fetch).toHaveBeenCalledWith(account.authority + '/healthz', expect.objectContaining({
      method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: expect.any(AbortSignal),
    }));
    expect(p.getStatus).toHaveBeenCalledTimes(2);
  });

  it.each(['cellular', 'none', 'unknown'])('never accepts %s as the local WiFi window', async connectionType => {
    vi.useFakeTimers(); const p = probes({ getStatus: vi.fn(async () => ({ connected: true, connectionType })) });
    const result = expect(waitForSoftApGateway(account.authority, new AbortController().signal, p)).rejects.toThrow('SOFTAP_GATEWAY_UNREACHABLE');
    await vi.runAllTimersAsync(); await result; expect(p.fetch).not.toHaveBeenCalled();
  });

  it.each(['offline', 'redirect', 'html', 'unhealthy', 'status-only'])('rejects %s Gateway responses', async kind => {
    vi.useFakeTimers();
    const p = probes({ fetch: vi.fn(async () => {
      if (kind === 'offline') throw Error('offline');
      const r = new Response(kind === 'html' ? '<html>login</html>' : JSON.stringify(kind === 'status-only'
        ? { status: 'ok' } : { status: 'ok', database: { healthy: false } }), { status: kind === 'redirect' ? 302 : 200 });
      Object.defineProperty(r, 'url', { value: account.authority + '/healthz' }); return r;
    }) });
    const result = expect(waitForSoftApGateway(account.authority, new AbortController().signal, p)).rejects.toThrow('SOFTAP_GATEWAY_UNREACHABLE');
    await vi.runAllTimersAsync(); await result;
  });

  it('does not accept WiFi loss immediately after a good HTTP response', async () => {
    vi.useFakeTimers(); const p = probes();
    p.getStatus.mockResolvedValueOnce({ connected: true, connectionType: 'wifi' })
      .mockResolvedValue({ connected: false, connectionType: 'wifi' });
    const result = expect(waitForSoftApGateway(account.authority, new AbortController().signal, p)).rejects.toThrow('SOFTAP_GATEWAY_UNREACHABLE');
    await vi.runAllTimersAsync(); await result;
  });

  it('aborts the current health request when cancelled', async () => {
    const controller = new AbortController(), p = probes({ fetch: vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(Error('aborted')), { once: true });
    })) });
    const result = expect(waitForSoftApGateway(account.authority, controller.signal, p)).rejects.toThrow('SOFTAP_CANCELLED');
    await vi.waitFor(() => expect(p.fetch).toHaveBeenCalledOnce()); controller.abort(); await result;
  });

  it('supports waiting for WiFi restoration but retries only read-only health requests', async () => {
    vi.useFakeTimers(); const p = probes(); p.getStatus.mockResolvedValueOnce({ connected: false, connectionType: 'wifi' });
    const ready = waitForSoftApGateway(account.authority, new AbortController().signal, p);
    await vi.runAllTimersAsync(); await ready; expect(p.fetch).toHaveBeenCalledOnce();
  });

  it.each(['ftp://gateway.test', account.authority + '/other', 'http://user:password@gateway.test'])
   ('rejects an invalid Gateway authority before network access', async authority => {
      const p = probes();
      await expect(waitForSoftApGateway(authority, new AbortController().signal, p)).rejects.toThrow('SOFTAP_GATEWAY_INVALID');
      expect(p.fetch).not.toHaveBeenCalled(); expect(p.getStatus).not.toHaveBeenCalled();
    });

  it('rejects an already-cancelled readiness wait before network access', async () => {
    const p = probes(), controller = new AbortController(); controller.abort();
    await expect(waitForSoftApGateway(account.authority, controller.signal, p)).rejects.toThrow('SOFTAP_CANCELLED');
    expect(p.fetch).not.toHaveBeenCalled(); expect(p.getStatus).not.toHaveBeenCalled();
  });

  it.each(['before-health', 'after-health'])('ends a stalled %s status read at the original deadline', async phase => {
    vi.useFakeTimers();
    let release!: (status: { connected: boolean; connectionType: 'wifi' }) => void;
    const held = new Promise<{ connected: boolean; connectionType: 'wifi' }>(resolve => { release = resolve; });
    const p = probes(), outcomes: string[] = [];
    if (phase === 'after-health') p.getStatus.mockResolvedValueOnce({ connected: true, connectionType: 'wifi' });
    p.getStatus.mockImplementationOnce(() => held);
    const pending = waitForSoftApGateway(account.authority, new AbortController().signal, p)
      .then(() => { outcomes.push('ready'); }, error => { outcomes.push(error.message); });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(p.timeoutMs);
    try {
      expect(outcomes).toEqual(['SOFTAP_GATEWAY_UNREACHABLE']);
    } finally {
      release({ connected: true, connectionType: 'wifi' });
      await vi.runAllTimersAsync();
      await pending;
    }
    expect(p.fetch).toHaveBeenCalledTimes(phase === 'before-health' ? 0 : 1);
    expect(outcomes).toEqual(['SOFTAP_GATEWAY_UNREACHABLE']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['before-health', 'after-health'])('cancels a stalled %s status read without late health work', async phase => {
    vi.useFakeTimers();
    let release!: (status: { connected: boolean; connectionType: 'wifi' }) => void;
    const held = new Promise<{ connected: boolean; connectionType: 'wifi' }>(resolve => { release = resolve; });
    const controller = new AbortController(), p = probes(), outcomes: string[] = [];
    if (phase === 'after-health') p.getStatus.mockResolvedValueOnce({ connected: true, connectionType: 'wifi' });
    p.getStatus.mockImplementationOnce(() => held);
    const pending = waitForSoftApGateway(account.authority, controller.signal, p)
      .then(() => { outcomes.push('ready'); }, error => { outcomes.push(error.message); });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    try {
      expect(outcomes).toEqual(['SOFTAP_CANCELLED']);
    } finally {
      release({ connected: true, connectionType: 'wifi' });
      await vi.runAllTimersAsync();
      await pending;
    }
    expect(p.fetch).toHaveBeenCalledTimes(phase === 'before-health' ? 0 : 1);
    expect(outcomes).toEqual(['SOFTAP_CANCELLED']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['before-health', 'cancel'], ['after-health', 'cancel'],
    ['before-health', 'deadline'], ['after-health', 'deadline'],
  ])('ignores a late %s status rejection after %s', async (phase, ending) => {
    vi.useFakeTimers();
    let rejectStatus!: (error: Error) => void;
    const held = new Promise<{ connected: boolean; connectionType: 'wifi' }>((_resolve, reject) => { rejectStatus = reject; });
    const controller = new AbortController(), p = probes(), outcomes: string[] = [];
    if (phase === 'after-health') p.getStatus.mockResolvedValueOnce({ connected: true, connectionType: 'wifi' });
    p.getStatus.mockImplementationOnce(() => held);
    const pending = waitForSoftApGateway(account.authority, controller.signal, p)
      .then(() => { outcomes.push('ready'); }, error => { outcomes.push(error.message); });
    await vi.advanceTimersByTimeAsync(0);
    if (ending === 'cancel') controller.abort();
    await vi.advanceTimersByTimeAsync(ending === 'cancel' ? 0 : p.timeoutMs);
    await pending;
    rejectStatus(Error('late native status rejection'));
    await vi.advanceTimersByTimeAsync(0);
    expect(outcomes).toEqual([ending === 'cancel' ? 'SOFTAP_CANCELLED' : 'SOFTAP_GATEWAY_UNREACHABLE']);
    expect(p.fetch).toHaveBeenCalledTimes(phase === 'before-health' ? 0 : 1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves a synchronous status failure and retires its timer and listener', async () => {
    vi.useFakeTimers();
    const controller = new AbortController(), error = Error('native status unavailable');
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const p = probes({ getStatus: vi.fn(() => { throw error; }) });
    await expect(waitForSoftApGateway(account.authority, controller.signal, p)).rejects.toBe(error);
    expect(remove).toHaveBeenCalledExactlyOnceWith('abort', expect.any(Function));
    expect(p.fetch).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
