import { Network } from '@capacitor/network';
import type { DeviceOptions, WiFiProvPlugin, ProvisioningDevice, ProvisionResult } from 'capacitor-wifiprov';
import { DeviceV2AccountContext, validateDeviceV2AccountScope } from '../account-scope';
import { base64UrlDecode, base64UrlEncode } from '../ble-direct/wire';
import { BLINKER_CONFIG_ENDPOINT, BlinkerConfigInfo, decodeBlinkerConfigInfo,
  encodeBlinkerConfigInfoRequest, Esp32ProvisioningTransport, BlinkerConfigOperation,
  decodeBlinkerConfigStatus } from './esp32-wifiprov';
import type { DeviceV2ManagementService } from '../../services/device-v2-management.service';

export interface SoftApRoot {
  deviceInstanceId: string;
  accessEpoch: number;
  hasDeviceKey: boolean;
  hasAccessState: boolean;
  supportsAccessBootstrap: boolean;
}

export interface SoftApTarget { id: string; name: string; security: 0 | 1 | 2; }
type Session = Pick<WiFiProvPlugin, 'getDeviceInfo' | 'disconnect' | 'createDevice' | 'connect' | 'clearState'>;
export type SoftApWindowPhase = 'idle' | 'reading' | 'disconnecting' | 'waiting-gateway' | 'cloud'
  | 'reconnecting' | 'revalidating' | 'installing' | 'configuring' | 'releasing' | 'complete' | 'failed';

export class SoftApWindowError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'SoftApWindowError'; }
}

// Network routing only. Allocation/Admin coordinators retain their existing durable
// request IDs, recovery and device-write semantics; this layer never retries them.
export class SoftApNetworkSession implements Esp32ProvisioningTransport {
  private static owner?: SoftApNetworkSession;
  private readonly expectedAccount: DeviceV2AccountContext;
  private readonly target: SoftApTarget;
  private creation?: Readonly<DeviceOptions>;
  private readonly abort = new AbortController();
  private active?: Promise<unknown>;
  private closing?: Promise<void>;
  private root?: SoftApRoot;
  private mode: 'device' | 'cloud' = 'device';
  private failed = false;
  private released = false;
  private identityWritten = false;
  private configured = false;
  private phaseValue: SoftApWindowPhase = 'idle';

  constructor(private readonly deps: {
    session: Session;
    transport: Esp32ProvisioningTransport;
    target: SoftApTarget;
    creation: Readonly<DeviceOptions>;
    account: () => DeviceV2AccountContext;
    waitForGateway?: (authority: string, signal: AbortSignal) => Promise<void>;
    onPhase?: (phase: SoftApWindowPhase) => void;
  }) {
    this.target = validateTarget(deps.target);
    if (!deps.creation || deps.creation.transport !== 'softap'
      || deps.creation.name !== this.target.name || deps.creation.security !== this.target.security)
      fail('SOFTAP_TARGET_INVALID');
    this.creation = Object.freeze({ ...deps.creation });
    this.expectedAccount = context(deps.account());
    if (SoftApNetworkSession.owner) fail('SOFTAP_WINDOW_BUSY');
    SoftApNetworkSession.owner = this;
  }

  get phase(): SoftApWindowPhase { return this.phaseValue; }
  get switchingNetworks(): boolean {
    return ['disconnecting', 'waiting-gateway', 'cloud', 'reconnecting', 'revalidating', 'releasing'].includes(this.phaseValue);
  }

  request(endpoint: string, payload: Uint8Array): Promise<Uint8Array> {
    return this.perform(async () => {
      if (endpoint !== BLINKER_CONFIG_ENDPOINT || payload[0] !== 2
        || ![BlinkerConfigOperation.GetInfo, BlinkerConfigOperation.Install, BlinkerConfigOperation.Bootstrap].includes(payload[1]))
        fail('SOFTAP_ENDPOINT_INVALID');
      await this.deviceWindow();
      const reading = payload[1] === BlinkerConfigOperation.GetInfo;
      if ((!this.root && !reading) || this.identityWritten) fail('SOFTAP_IDENTITY_PHASE_INVALID');
      const response = await this.deps.transport.request(endpoint, payload); this.check();
      if (reading) {
        const actual = softApRoot(decodeBlinkerConfigInfo(response));
        if (this.root) sameRoot(this.root, actual);
        else this.root = actual;
      } else {
        decodeBlinkerConfigStatus(response, payload[1]);
        // All server preparation must precede this write. Only WiFi configure is
        // permitted afterwards; do not rebind against a stale pre-install root.
        this.identityWritten = true;
      }
      return response;
    });
  }

  async cloud<T>(work: () => Promise<T>): Promise<T> {
    const result = await this.perform(async () => {
      if (!this.root || this.identityWritten) fail('SOFTAP_IDENTITY_PHASE_INVALID');
      if (this.mode !== 'cloud') {
        await this.selected(true);
        this.phaseTo('disconnecting');
        await this.deps.session.disconnect(); this.check();
        // A confirmed disconnect retires the worker, including its descriptor RPCs.
        this.phaseTo('waiting-gateway');
        await (this.deps.waitForGateway ?? waitForSoftApGateway)(this.expectedAccount.authority, this.abort.signal);
        this.check(); this.mode = 'cloud';
      }
      this.check();
      this.phaseTo('cloud');
      // Business errors (for example an absent Admin record) belong to the
      // existing coordinator. Do not close a healthy network session on 404.
      try { return { ok: true as const, value: await work() }; }
      catch (error) { return { ok: false as const, error }; }
    });
    if (!result.ok) throw result.error;
    return result.value;
  }

  configure(work: () => Promise<ProvisionResult>): Promise<ProvisionResult> {
    return this.perform(async () => {
      if (!this.root || this.configured) fail('SOFTAP_IDENTITY_PHASE_INVALID');
      await this.deviceWindow();
      this.phaseTo('configuring');
      const result = await work(); this.check();
      if (!result?.success) fail('SOFTAP_CONFIGURE_FAILED');
      this.configured = true;
      return result;
    });
  }

  cancel(): void { this.abort.abort(); }

  close(): Promise<void> {
    this.cancel();
    if (!this.closing) {
      this.closing = this.release().catch(error => {
        // Only cleanup can be retried. No server/device mutation is replayed.
        this.closing = undefined;
        throw error;
      });
    }
    return this.closing;
  }

  private async release(): Promise<void> {
    await this.active?.catch(() => undefined);
    if (this.released) return;
    this.phaseTo('releasing');
    try { await this.deps.session.clearState(); }
    catch { this.phaseTo('failed'); fail('SOFTAP_RELEASE_UNCONFIRMED'); }
    this.released = true;
    this.creation = undefined;
    if (SoftApNetworkSession.owner === this) SoftApNetworkSession.owner = undefined;
    this.phaseTo('complete');
  }

  private async deviceWindow(): Promise<void> {
    if (this.mode === 'cloud') {
      this.check();
      this.phaseTo('reconnecting');
      const created = await this.deps.session.createDevice({ ...this.creation! }); this.check();
      if (!matchesTarget(created, this.target) || created.connected !== false) fail('SOFTAP_RECONNECT_FAILED');
      const device = await this.deps.session.connect({}); this.check();
      if (!matchesTarget(device, this.target) || !device.connected) fail('SOFTAP_RECONNECT_FAILED');
      this.phaseTo('revalidating');
      await this.selected(true);
      const bytes = await this.deps.transport.request(BLINKER_CONFIG_ENDPOINT, encodeBlinkerConfigInfoRequest());
      this.check();
      sameRoot(this.root!, softApRoot(decodeBlinkerConfigInfo(bytes)));
      this.mode = 'device';
    }
    await this.selected(true);
    this.phaseTo('reading');
  }

  private async selected(connected: boolean): Promise<void> {
    this.check();
    const device = await this.deps.session.getDeviceInfo(); this.check();
    if (!matchesTarget(device, this.target) || device.connected !== connected) fail('SOFTAP_SELECTED_DEVICE_CHANGED');
  }

  private async perform<T>(work: () => Promise<T>): Promise<T> {
    this.check();
    if (this.active) fail('SOFTAP_WINDOW_BUSY');
    const pending = (async () => {
      try { const value = await work(); this.check(); return value; }
      catch (error) { this.failed = true; throw error; }
    })();
    this.active = pending;
    try { return await pending; }
    finally { if (this.active === pending) this.active = undefined; }
  }

  private check(): void {
    checkAbort(this.abort.signal);
    if (this.failed || this.released || SoftApNetworkSession.owner !== this) fail('SOFTAP_SESSION_CLOSED');
    const now = context(this.deps.account());
    if (now.authority !== this.expectedAccount.authority || now.accountId !== this.expectedAccount.accountId
      || now.sessionEpoch !== this.expectedAccount.sessionEpoch) fail('SOFTAP_ACCOUNT_CHANGED');
  }

  private phaseTo(phase: SoftApWindowPhase): void {
    this.phaseValue = phase;
    try { this.deps.onPhase?.(phase); } catch { /* UI observers cannot prevent native cleanup. */ }
  }
}

export type ProvisioningManagement = Pick<DeviceV2ManagementService,
  'getDirectAdminV2' | 'registerDirectAdminV2' | 'resetDirectAdminV2' | 'rotateDeviceKeyV2'
  | 'revealDeviceKeyV2' | 'resolveDeviceInstanceV2' | 'enableDeviceCloudV2' | 'createDeviceKeyV2'
  | 'deleteDeviceV2' | 'readDeviceStateV2'>;

export function provisioningCloudWindows(management: ProvisioningManagement,
  cloud: <T>(work: () => Promise<T>) => Promise<T>): ProvisioningManagement {
  return {
    getDirectAdminV2: (...args) => cloud(() => management.getDirectAdminV2(...args)),
    registerDirectAdminV2: (...args) => cloud(() => management.registerDirectAdminV2(...args)),
    resetDirectAdminV2: (...args) => cloud(() => management.resetDirectAdminV2(...args)),
    rotateDeviceKeyV2: (...args) => cloud(() => management.rotateDeviceKeyV2(...args)),
    revealDeviceKeyV2: (...args) => cloud(() => management.revealDeviceKeyV2(...args)),
    resolveDeviceInstanceV2: (...args) => cloud(() => management.resolveDeviceInstanceV2(...args)),
    enableDeviceCloudV2: (...args) => cloud(() => management.enableDeviceCloudV2(...args)),
    createDeviceKeyV2: (...args) => cloud(() => management.createDeviceKeyV2(...args)),
    deleteDeviceV2: (...args) => cloud(() => management.deleteDeviceV2(...args)),
    readDeviceStateV2: (...args) => cloud(() => management.readDeviceStateV2(...args)),
  };
}

export async function waitForSoftApGateway(authority: string, signal: AbortSignal, options: {
  timeoutMs?: number; intervalMs?: number;
  getStatus?: typeof Network.getStatus; fetch?: typeof fetch;
} = {}): Promise<void> {
  const url = new URL('/healthz', authority);
  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== authority || url.username || url.password) fail('SOFTAP_GATEWAY_INVALID');
  const timeout = options.timeoutMs ?? 15000, interval = options.intervalMs ?? 300;
  if (!Number.isFinite(timeout) || timeout <= 0 || !Number.isFinite(interval) || interval <= 0) fail('SOFTAP_WAIT_INVALID');
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    checkAbort(signal);
    const status = await readSoftApProbe(options.getStatus ?? (() => Network.getStatus()), signal, deadline);
    checkAbort(signal);
    if (status.connected && status.connectionType === 'wifi') {
      const attempt = new AbortController(), abort = () => attempt.abort();
      const attemptDeadline = Math.min(deadline, Date.now() + 1500);
      signal.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(abort, Math.max(1, Math.min(1500, deadline - Date.now())));
      try {
        const response = await readSoftApProbe(() => (options.fetch ?? fetch)(url.href, {
          method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error', signal: attempt.signal,
        }), attempt.signal, attemptDeadline);
        checkAbort(signal);
        const body = response.status === 200 && response.url === url.href
          ? await readSoftApProbe(() => response.json(), attempt.signal, attemptDeadline) : undefined;
        const reachable = body?.status === 'ok' && body?.database?.healthy === true;
        if (response.body) await readSoftApProbe(() => response.body!.cancel(), attempt.signal, attemptDeadline).catch(() => undefined);
        const after = await readSoftApProbe(options.getStatus ?? (() => Network.getStatus()), signal, deadline);
        checkAbort(signal);
        if (reachable && after.connected && after.connectionType === 'wifi' && Date.now() < deadline) return;
      } catch { checkAbort(signal); }
      finally { attempt.abort(); clearTimeout(timer); signal.removeEventListener('abort', abort); }
    }
    if (Date.now() >= deadline) break;
    await pause(Math.min(interval, Math.max(1, deadline - Date.now())), signal);
  }
  fail('SOFTAP_GATEWAY_UNREACHABLE');
}

// The native status API has no cancellation parameter. Late replies must not
// continue the readiness probe after its original deadline or page cancellation.
function readSoftApProbe<T>(read: () => Promise<T>, signal: AbortSignal,
  deadline: number): Promise<T> {
  checkAbort(signal);
  if (Date.now() >= deadline) fail('SOFTAP_GATEWAY_UNREACHABLE');
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (complete: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      complete();
    };
    const refuse = (code: string) => finish(() => reject(new SoftApWindowError(code)));
    const abort = () => refuse('SOFTAP_CANCELLED');
    const timer = setTimeout(() => refuse(signal.aborted ? 'SOFTAP_CANCELLED' : 'SOFTAP_GATEWAY_UNREACHABLE'),
      Math.max(1, deadline - Date.now()));
    const deliver = (complete: () => void) => {
      if (signal.aborted) abort();
      else if (Date.now() >= deadline) refuse('SOFTAP_GATEWAY_UNREACHABLE');
      else finish(complete);
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      Promise.resolve(read()).then(value => deliver(() => resolve(value)), error => deliver(() => reject(error)));
    } catch (error) { deliver(() => reject(error)); }
  });
}

export function softApRoot(info: BlinkerConfigInfo): SoftApRoot {
  return validateRoot({ deviceInstanceId: base64UrlEncode(info.deviceInstanceId), accessEpoch: info.accessEpoch,
    hasDeviceKey: info.hasDeviceKey, hasAccessState: info.hasAccessState, supportsAccessBootstrap: info.supportsAccessBootstrap });
}

function validateRoot(root: SoftApRoot): SoftApRoot {
  const instance = base64UrlDecode(root.deviceInstanceId, 16);
  if (!instance.some(Boolean) || base64UrlEncode(instance) !== root.deviceInstanceId
    || !Number.isSafeInteger(root.accessEpoch) || root.accessEpoch < 0 || root.accessEpoch > 0xffffffff
    || [root.hasDeviceKey, root.hasAccessState, root.supportsAccessBootstrap].some(v => typeof v !== 'boolean')
    || (root.hasAccessState ? root.accessEpoch === 0 : root.accessEpoch !== 0)) fail('SOFTAP_ROOT_INVALID');
  return { deviceInstanceId: root.deviceInstanceId, accessEpoch: root.accessEpoch, hasDeviceKey: root.hasDeviceKey,
    hasAccessState: root.hasAccessState, supportsAccessBootstrap: root.supportsAccessBootstrap };
}

function validateTarget(target: SoftApTarget): SoftApTarget {
  if (!target || typeof target.name !== 'string' || !target.name || target.name.includes('\0')
    || new TextEncoder().encode(target.name).length > 32 || target.id !== 'softap:' + target.name
    || ![0, 1, 2].includes(target.security)) fail('SOFTAP_TARGET_INVALID');
  return { id: target.id, name: target.name, security: target.security };
}

function sameRoot(expected: SoftApRoot, actual: SoftApRoot): void {
  if (expected.deviceInstanceId !== actual.deviceInstanceId) fail('SOFTAP_INSTANCE_CHANGED');
  if (expected.accessEpoch !== actual.accessEpoch || expected.hasDeviceKey !== actual.hasDeviceKey
    || expected.hasAccessState !== actual.hasAccessState || expected.supportsAccessBootstrap !== actual.supportsAccessBootstrap)
    fail('SOFTAP_ROOT_CHANGED');
}

function matchesTarget(device: ProvisioningDevice, expected: SoftApTarget): boolean {
  return device?.transport === 'softap' && device.id === expected.id && device.name === expected.name && device.security === expected.security;
}

function context(value: DeviceV2AccountContext): DeviceV2AccountContext {
  const scope = validateDeviceV2AccountScope(value);
  if (!Number.isSafeInteger(value.sessionEpoch) || value.sessionEpoch < 0) fail('SOFTAP_ACCOUNT_INVALID');
  return { ...scope, sessionEpoch: value.sessionEpoch };
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(new SoftApWindowError('SOFTAP_CANCELLED')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

function checkAbort(signal: AbortSignal): void { if (signal.aborted) fail('SOFTAP_CANCELLED'); }
function fail(code: string): never { throw new SoftApWindowError(code); }
