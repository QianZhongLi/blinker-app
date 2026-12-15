import { Inject, Injectable } from '@angular/core';
import { WiFiProv } from 'capacitor-wifiprov';
import { bleScanner } from '../bluetooth/scan';
import { DeviceV2BleService } from './device-v2-ble.service';
import { BleDirectCrypto } from '../device-v2/ble-direct/crypto';
import { base64UrlEncode } from '../device-v2/ble-direct/wire';
import { NETWORK_MAINTENANCE_ENABLED } from '../device-v2/ble-direct/network-maintenance-profile';
import { MaintenanceEndpointCapabilities, MaintenanceResult, MaintenanceState, MaintenanceWindow,
  NETWORK_MAINTENANCE_ENDPOINT, ProvisioningMode, maintenanceEndpointSupported } from '../device-v2/ble-direct/network-maintenance';

type NativePort = Pick<typeof WiFiProv, 'getCapabilities' | 'requestPermissions' | 'createDevice' | 'connect' | 'sendCustomData' | 'clearState'>;
export function maintenanceWindow(milliseconds: number, assertCurrent = () => {}): MaintenanceWindow {
  const wall = Date.now(), mono = performance.now(); let high = 0, last = mono, failed = false;
  const remaining = () => {
    const w = Date.now(), m = performance.now();
    if (!Number.isFinite(w) || !Number.isFinite(m) || m < last) failed = true;
    last = m; high = Math.max(high, w - wall, m - mono, 0);
    return failed ? 0 : milliseconds - high;
  };
  return {remaining, check: () => { assertCurrent(); if (remaining() <= 0) throw Error('NETWORK_MAINTENANCE_UNKNOWN'); }};
}
export function withinMaintenance<T>(work: Promise<T>, window: MaintenanceWindow): Promise<T> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    try { window.check(); timer = setTimeout(() => reject(Error('NETWORK_MAINTENANCE_UNKNOWN')), Math.max(1, window.remaining())); }
    catch (e) { void work.catch(() => undefined); reject(e); return; }
    work.then(value => { clearTimeout(timer); try { window.check(); resolve(value); } catch (e) { reject(e); } },
      e => { clearTimeout(timer); reject(e); });
  });
}

// One actual native owner. Retirement drains its original promises before
// clearState ACK; a late connect cannot escape cleanup or release the radio early.
export class MaintenanceNativeConnection {
  private retired = false;
  private pending: Promise<unknown> = Promise.resolve();
  private closing?: Promise<void>;
  private release?: () => void;
  private nativeTouched = false;
  constructor(private readonly native: NativePort = WiFiProv,
    private readonly acquire: () => Promise<() => void> = () => bleScanner.acquireExclusive()) {}
  private call<T>(work: () => Promise<T>, check = () => {}): Promise<T> {
    if (this.retired) return Promise.reject(Error('NETWORK_MAINTENANCE_RETIRED'));
    const p = Promise.resolve().then(() => {
      if (this.retired) throw Error('NETWORK_MAINTENANCE_RETIRED'); check(); return work();
    });
    this.pending = p.then(() => undefined, () => undefined); return p;
  }
  async connect(mode: ProvisioningMode, name: string, pop: string, password: string, window: MaintenanceWindow): Promise<void> {
    window.check();
    if (!/^BLINKER_[0-9A-F]{12}$/.test(name)) throw Error('NETWORK_MAINTENANCE_INVALID');
    const caps = await withinMaintenance(this.call(() => this.native.getCapabilities(), () => window.check()), window); window.check();
    if (!maintenanceEndpointSupported(caps as MaintenanceEndpointCapabilities, mode)) throw Error('NETWORK_MAINTENANCE_UNSUPPORTED');
    const permissions = await withinMaintenance(this.call(() => this.native.requestPermissions(), () => window.check()), window); window.check();
    if (Object.values(permissions).some(v => v !== 'granted')) throw Error('NETWORK_MAINTENANCE_PERMISSION');
    const acquired = this.call(async () => {
      const release = await this.acquire(); this.release = release;
      window.check();
      if (this.retired) throw Error('NETWORK_MAINTENANCE_RETIRED');
    }, () => window.check());
    await withinMaintenance(acquired, window); window.check();
    // Fixed SDK-managed owner only. Neither system-connected read-only nor
    // initialCloudCandidate capabilities authorize this endpoint.
    await withinMaintenance(this.call(() => {
      if (!this.release) throw Error('NETWORK_MAINTENANCE_RETIRED');
      this.nativeTouched = true;
      return this.native.createDevice({name, transport: mode, security: 1,
        pop: pop || undefined, softApPassword: mode === 'softap' ? password || undefined : undefined});
    }, () => window.check()), window); window.check();
    await withinMaintenance(this.call(() => this.native.connect({pop: pop || undefined,
      softApPassword: mode === 'softap' ? password || undefined : undefined}), () => window.check()), window); window.check();
  }
  async exchange(body: Uint8Array, window: MaintenanceWindow): Promise<Uint8Array> {
    const response = await this.call(() => this.native.sendCustomData({endpoint: NETWORK_MAINTENANCE_ENDPOINT,
      encoding: 'base64', data: encodeBase64(body)}), () => window.check());
    if (this.retired) throw Error('NETWORK_MAINTENANCE_RETIRED');
    if (typeof response.base64 !== 'string' || response.base64.length > 156) throw Error('NETWORK_MAINTENANCE_INVALID');
    const bytes = decodeBase64(response.base64);
    if (bytes.length > 117) throw Error('NETWORK_MAINTENANCE_INVALID'); return bytes;
  }
  close(): Promise<void> {
    if (!this.closing) {
      this.retired = true;
      this.closing = this.pending.then(async () => {
        // No release on an uncertain close. The coordinator holds this object
        // and refuses a replacement native owner until this exact promise ACKs.
        if (this.nativeTouched) await this.native.clearState();
        this.release?.(); this.release = undefined;
      });
      void this.closing.catch(() => undefined);
    }
    return this.closing;
  }
}
function encodeBase64(b: Uint8Array): string { return btoa(String.fromCharCode(...b)); }
function decodeBase64(s: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(s)) throw Error('NETWORK_MAINTENANCE_INVALID');
  const b = Uint8Array.from(atob(s), c => c.charCodeAt(0));
  if (encodeBase64(b) !== s) throw Error('NETWORK_MAINTENANCE_INVALID'); return b;
}

type Source = Awaited<ReturnType<DeviceV2BleService['captureNetworkMaintenance']>>;
interface Operation {
  logicalDeviceId: string; id: Uint8Array; target: ProvisioningMode; source: Source;
  state: MaintenanceState; origin?: Uint8Array;
}
export interface MaintenanceView { operationId: string; target: ProvisioningMode; state: MaintenanceState; }

@Injectable({providedIn: 'root'})
export class NetworkMaintenanceService {
  private operation?: Operation;
  private busy = false;
  private generation = 0;
  private native?: MaintenanceNativeConnection;
  private nativeClosing?: Promise<void>;
  private preparing?: AbortController;
  private view?: symbol;
  constructor(private readonly ble: DeviceV2BleService,
    @Inject(NETWORK_MAINTENANCE_ENABLED) readonly enabled: boolean,
  ) {}
  claimView(): symbol {
    const previous = this.view;
    if (previous) void this.leave(previous).catch(() => undefined);
    return this.view = Symbol('network-maintenance-view');
  }
  private assertView(owner?: symbol) { if (owner !== undefined && owner !== this.view) throw Error('NETWORK_MAINTENANCE_RETIRED'); }
  current(logicalDeviceId: string): MaintenanceView | undefined {
    const op = this.operation;
    if (!this.enabled || !op || op.logicalDeviceId !== logicalDeviceId) return;
    op.source.check(); return {operationId: base64UrlEncode(op.id), target: op.target, state: op.state};
  }
  private assertEnabled() { if (this.enabled !== true) throw Error('NETWORK_MAINTENANCE_UNSUPPORTED'); }
  private async capabilities(mode: ProvisioningMode): Promise<void> {
    const caps = await WiFiProv.getCapabilities();
    if (!maintenanceEndpointSupported(caps as MaintenanceEndpointCapabilities, mode)) throw Error('NETWORK_MAINTENANCE_UNSUPPORTED');
  }
  async start(id: string, target: ProvisioningMode, owner?: symbol): Promise<MaintenanceView> {
    this.assertEnabled(); this.assertView(owner);
    if (target !== 'ble' && target !== 'softap') throw Error('NETWORK_MAINTENANCE_INVALID');
    if (this.busy || this.nativeClosing) throw Error('NETWORK_MAINTENANCE_BUSY');
    if (this.operation && !['ready', 'rejected'].includes(this.operation.state)) throw Error('NETWORK_MAINTENANCE_QUERY_ORIGINAL');
    const generation = this.generation; this.busy = true;
    const check = () => { this.assertView(owner); if (generation !== this.generation) throw Error('NETWORK_MAINTENANCE_RETIRED'); };
    const window = maintenanceWindow(30000, check);
    const preparing = this.preparing = new AbortController();
    let op: Operation | undefined;
    try {
      await withinMaintenance(this.capabilities(target), window); window.check();
      // Once in provisioning, mutation uses the already authenticated bearer;
      // it never attempts to resurrect the retired Direct connection.
      const previous = this.operation;
      const source = previous?.logicalDeviceId === id && this.native ? previous.source
        : await withinMaintenance(this.ble.captureNetworkMaintenance(id, {check: () => window.check(), signal: preparing.signal}), window);
      window.check(); source.check();
      op = {logicalDeviceId: id, id: new BleDirectCrypto().random(16), target, source, state: 'unknown'};
      this.operation = op;
      const originalNative = this.native;
      const result = await source.run(1, target, op.id,
        originalNative ? (body, dispatchWindow) => originalNative.exchange(body, dispatchWindow)
          : (body, dispatchWindow) => source.direct(body, dispatchWindow), window);
      window.check(); source.check(); this.accept(op, result);
      // A ready response never substitutes for retirement of this exact owner.
      if (originalNative) await withinMaintenance(this.closeNative(originalNative), window);
      else await withinMaintenance(source.retireConnection(), window);
      window.check(); return this.current(id)!;
    } catch (error) {
      preparing.abort();
      if (op && this.operation === op) op.state = 'unknown';
      if (op) void op.source.retireConnection().catch(() => undefined);
      throw error;
    } finally { if (this.preparing === preparing) this.preparing = undefined; this.busy = false; }
  }
  async query(id: string, operationId: string, pop: string, password: string, owner?: symbol): Promise<MaintenanceView> {
    this.assertEnabled(); this.assertView(owner);
    const op = this.operation;
    if (this.busy || this.nativeClosing) throw Error('NETWORK_MAINTENANCE_BUSY');
    if (!op || op.logicalDeviceId !== id || base64UrlEncode(op.id) !== operationId) throw Error('NETWORK_MAINTENANCE_ORIGINAL_REQUIRED');
    op.source.check();
    this.busy = true; const generation = this.generation;
    const check = () => { this.assertView(owner); op.source.check(); if (generation !== this.generation || this.operation !== op) throw Error('NETWORK_MAINTENANCE_RETIRED'); };
    const window = maintenanceWindow(30000, check);
    let native = this.native;
    try {
      await withinMaintenance(op.source.retireConnection(), window); check();
      if (!native) {
        native = this.native = new MaintenanceNativeConnection();
        await native.connect(op.target, op.source.serviceName, pop, password, window); check();
      }
      const result = await op.source.run(2, op.target, op.id,
        (body, dispatchWindow) => native!.exchange(body, dispatchWindow), window, op.origin);
      window.check(); this.accept(op, result); window.check(); return this.current(id)!;
    } catch (error) {
      if (this.operation === op) op.state = 'unknown';
      if (native) void this.closeNative(native).catch(() => undefined);
      throw error;
    } finally { this.busy = false; }
  }
  async queryDirect(id: string, operationId: string, owner?: symbol): Promise<MaintenanceView> {
    this.assertEnabled(); this.assertView(owner);
    const op = this.operation;
    if (this.busy || this.nativeClosing) throw Error('NETWORK_MAINTENANCE_BUSY');
    if (!op || op.logicalDeviceId !== id || base64UrlEncode(op.id) !== operationId) throw Error('NETWORK_MAINTENANCE_ORIGINAL_REQUIRED');
    op.source.check(); this.busy = true;
    const generation = this.generation, preparing = this.preparing = new AbortController();
    const check = () => {this.assertView(owner); op.source.check(); if (generation !== this.generation || this.operation !== op) throw Error('NETWORK_MAINTENANCE_RETIRED');};
    const window = maintenanceWindow(30000, check);
    let fresh: Source | undefined;
    try {
      if (this.native) await withinMaintenance(this.closeNative(this.native), window);
      await withinMaintenance(op.source.retireConnection(), window); window.check();
      // Explicit user query: a NEW Method2/Hello connection, same account/root
      // guard and original opId, action=Query only. Never resend Begin Mutate.
      fresh = await withinMaintenance(this.ble.captureNetworkMaintenance(id,
        {check: () => window.check(), signal: preparing.signal}), window);
      window.check();
      const result = await fresh.run(2, op.target, op.id,
        (body, dispatchWindow) => fresh!.direct(body, dispatchWindow), window, op.origin);
      window.check(); this.accept(op, result);
      await withinMaintenance(fresh.retireConnection(), window); window.check(); return this.current(id)!;
    } catch (error) {
      preparing.abort(); if (this.operation === op) op.state = 'unknown'; throw error;
    } finally {
      if (fresh) void fresh.retireConnection().catch(() => undefined);
      if (this.preparing === preparing) this.preparing = undefined; this.busy = false;
    }
  }
  private accept(op: Operation, result: MaintenanceResult) {
    op.source.check(); op.origin ??= result.origin.slice(); op.state = result.state;
  }
  private closeNative(native: MaintenanceNativeConnection): Promise<void> {
    if (this.native !== native) return native.close();
    if (!this.nativeClosing) {
      const p = native.close(); this.nativeClosing = p;
      void p.then(() => { if (this.native === native) this.native = undefined; if (this.nativeClosing === p) this.nativeClosing = undefined; }, () => undefined);
    }
    return this.nativeClosing;
  }
  async leave(owner?: symbol): Promise<void> {
    if (owner !== undefined && owner !== this.view) return;
    this.view = undefined;
    this.generation++;
    this.preparing?.abort();
    const op = this.operation;
    if (this.busy && op) op.state = 'unknown';
    const native = this.native;
    if (native) await withinMaintenance(this.closeNative(native), maintenanceWindow(5000));
    // This closes only the captured source; account changes cannot redirect it.
    if (op) await withinMaintenance(op.source.retireConnection(), maintenanceWindow(5000));
  }
}
