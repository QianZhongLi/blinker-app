import { BleDirectCrypto, constantTimeEqual } from './crypto';

export const NETWORK_MAINTENANCE_FEATURE = 1 << 29;
export const NETWORK_MAINTENANCE_ENDPOINT = 'blinker-maint-v1';
export type ProvisioningMode = 'ble' | 'softap';
export type MaintenanceState = 'accepted' | 'pending' | 'ready' | 'unknown' | 'rejected';
export interface MaintenanceRoot {
  deviceInstanceId: Uint8Array; controllerId: Uint8Array; controllerSecret: Uint8Array;
  accessEpoch: number; credentialVersion: number; permissions: number;
}
export interface MaintenanceResult {
  state: MaintenanceState; error: number; origin: Uint8Array;
}
export interface MaintenanceWindow { check(): void; remaining(): number; }
export interface MaintenanceEndpointCapabilities {
  customEndpoints?: boolean;
  customEndpointCapabilities?: readonly {
    endpoint: string; ble?: boolean; softApSdkManaged?: boolean; softApSystemConnected?: boolean; initialCloudCandidate?: boolean;
  }[];
}
export function maintenanceEndpointSupported(c: MaintenanceEndpointCapabilities, mode: ProvisioningMode): boolean {
  const entries = c.customEndpointCapabilities;
  if (!Array.isArray(entries)) return false;
  const matching = entries.filter(entry => entry?.endpoint === NETWORK_MAINTENANCE_ENDPOINT);
  if (matching.length !== 1) return false;
  const entry = matching[0];
  return c.customEndpoints === true && (mode === 'ble' ? entry?.ble === true : entry?.softApSdkManaged === true);
}
function need(value: unknown): asserts value { if (!value) throw Error('NETWORK_MAINTENANCE_INVALID'); }
function fixed(v: Uint8Array, length: number): Uint8Array {
  need(v instanceof Uint8Array && v.length === length && v.some(x => x !== 0)); return v.slice();
}
export function maintenanceServiceName(instance: Uint8Array): string {
  return 'BLINKER_' + Array.from(fixed(instance, 16).subarray(0, 6), n => n.toString(16).padStart(2, '0')).join('').toUpperCase();
}
export function maintenanceBegin(root: MaintenanceRoot, action: 1 | 2, target: ProvisioningMode,
  operationId: Uint8Array, clientNonce: Uint8Array): Uint8Array {
  need(root.permissions === 15 && (action === 1 || action === 2) && (target === 'ble' || target === 'softap'));
  need(Number.isInteger(root.accessEpoch) && root.accessEpoch > 0 && root.accessEpoch <= 0xffffffff
    && Number.isInteger(root.credentialVersion) && root.credentialVersion > 0 && root.credentialVersion <= 0xffffffff);
  const q = new Uint8Array(60), view = new DataView(q.buffer);
  q.set([1, 1, action, target === 'ble' ? 0 : 1]); view.setUint32(4, root.accessEpoch); view.setUint32(8, root.credentialVersion);
  q.set(fixed(root.controllerId, 16), 12); q.set(fixed(operationId, 16), 28); q.set(fixed(clientNonce, 16), 44); return q;
}

// Dedicated SDK v1 purpose, not a generic write/cast or TaskGrant. The exact
// Begin and Proof are dispatched ONCE. Only Collect is repeated for that mailbox.
export async function exchangeNetworkMaintenance(rootInput: MaintenanceRoot, action: 1 | 2,
  target: ProvisioningMode, operationId: Uint8Array, exchange: (body: Uint8Array) => Promise<Uint8Array>,
  window: MaintenanceWindow, expectedOrigin?: Uint8Array, crypto = new BleDirectCrypto()): Promise<MaintenanceResult> {
  window.check();
  const root = {...rootInput, deviceInstanceId: fixed(rootInput.deviceInstanceId, 16),
    controllerId: fixed(rootInput.controllerId, 16), controllerSecret: fixed(rootInput.controllerSecret, 32)};
  const q = maintenanceBegin(root, action, target, fixed(operationId, 16), crypto.random(16));
  const origin = expectedOrigin?.slice();
  const wall = Date.now(), mono = performance.now(); let last = mono, high = 0;
  const check = () => {
    window.check(); const w = Date.now(), m = performance.now();
    if (!Number.isFinite(w) || !Number.isFinite(m) || m < last) throw Error('NETWORK_MAINTENANCE_UNKNOWN');
    last = m; high = Math.max(high, w - wall, m - mono, 0);
    if (high >= 5000 || window.remaining() <= 0) throw Error('NETWORK_MAINTENANCE_UNKNOWN');
  };
  const wait = <T>(p: Promise<T>) => new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    try { check(); timer = setTimeout(() => reject(Error('NETWORK_MAINTENANCE_UNKNOWN')),
      Math.max(1, Math.min(5000 - high, window.remaining()))); }
    catch (error) { void p.catch(() => undefined); reject(error); return; }
    p.then(value => { clearTimeout(timer); try { check(); resolve(value); } catch (e) { reject(e); } },
      error => { clearTimeout(timer); reject(error); });
  });
  const send = async (body: Uint8Array) => {
    check(); const response = await wait(exchange(body.slice())); check();
    need(response instanceof Uint8Array && response.length <= 117); return response.slice();
  };
  const collect = async (body: Uint8Array): Promise<Uint8Array> => {
    let response = await send(body);
    const ticket = new Uint8Array(18); ticket.set([1, 3]); ticket.set(q.subarray(44), 2);
    for (let i = 0; response.length === 2 && response[0] === 1 && response[1] === 0x80; i++) {
      if (i >= 48) throw Error('NETWORK_MAINTENANCE_UNKNOWN');
      await wait(new Promise<void>(resolve => setTimeout(resolve, 75))); check(); response = await send(ticket);
    }
    // An unauthenticated finite refusal is never a trusted nonexecution receipt.
    // The caller retains UNKNOWN; it must not issue a replacement mutation.
    if (response.length === 3 && response[0] === 1 && response[1] === 0xff) throw Error('NETWORK_MAINTENANCE_UNKNOWN');
    return response;
  };
  const mac = async (domain: string, nonce: Uint8Array, digest: Uint8Array) => {
    check(); const result = await wait(crypto.hmac(root.controllerSecret, new TextEncoder().encode(domain),
      root.deviceInstanceId, q, nonce, digest)); check(); return result;
  };
  try {
    const challenge = await collect(q); need(challenge.length === 82 && challenge[0] === 1 && challenge[1] === 0x81);
    const nonce = fixed(challenge.subarray(2, 18), 16), digest = fixed(challenge.subarray(18, 50), 32);
    const challengeMac = await mac('blinker.provision-mode.challenge.v1', nonce, digest);
    try { need(constantTimeEqual(challengeMac, challenge.subarray(50))); } finally { challengeMac.fill(0); }
    const proof = new Uint8Array(50); proof.set([1, 2]); proof.set(nonce, 2);
    const proofMac = await mac(action === 1 ? 'blinker.provision-mode.mutate.v1' : 'blinker.provision-mode.query.v1', nonce, digest);
    proof.set(proofMac, 18); proofMac.fill(0);
    let response: Uint8Array;
    try { response = await collect(proof); } finally { proof.fill(0); }
    need(response.length === 117 && response[0] === 1 && response[1] === 0x82
      && response[2] >= 1 && response[2] <= 5 && response[3] === q[3]
      && constantTimeEqual(response.subarray(5, 21), q.subarray(28, 44))
      && constantTimeEqual(response.subarray(53, 85), digest));
    const binding = await mac('blinker.provision-mode.response.v1', nonce, digest);
    try {
      const responseMac = await wait(crypto.hmac(binding, response.subarray(0, 85))); check();
      try { need(constantTimeEqual(responseMac, response.subarray(85))); } finally { responseMac.fill(0); }
    } finally { binding.fill(0); }
    const observedOrigin = response.subarray(21, 53).slice();
    need(origin ? origin.length === 32 && constantTimeEqual(origin, observedOrigin)
      : action !== 1 || constantTimeEqual(digest, observedOrigin));
    if (response[2] === 5) need(response[4] >= 1 && response[4] <= 26);
    else need(response[4] === 0);
    check(); return {state: (['accepted', 'pending', 'ready', 'unknown', 'rejected'] as const)[response[2] - 1],
      error: response[4], origin: observedOrigin};
  } finally { root.controllerSecret.fill(0); }
}
