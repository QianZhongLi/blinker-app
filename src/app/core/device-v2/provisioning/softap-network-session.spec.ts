import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceOptions, ProvisioningDevice, ProvisionResult, WiFiProvPlugin } from 'capacitor-wifiprov';
import type { DeviceV2AccountContext } from '../account-scope';
import type { DirectAdminResetRequest } from '../../services/device-v2-management.service';

const external = vi.hoisted(() => ({ storageRead: vi.fn(), storageWrite: vi.fn(), network: vi.fn() }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock('@capacitor/network', () => ({ Network: { getStatus: external.network } }));
vi.mock('@aparajita/capacitor-secure-storage', () => ({ SecureStorage: {
  getItem: external.storageRead, setItem: external.storageWrite,
} }));

import { base64UrlEncode } from '../ble-direct/wire';
import { BLINKER_CONFIG_ENDPOINT, BlinkerConfigOperation, encodeBlinkerConfigBootstrap,
  encodeBlinkerConfigInfoRequest, encodeBlinkerConfigInstall } from './esp32-wifiprov';
import type { BlinkerConfigInfo } from './esp32-wifiprov';
import { provisioningCloudWindows, SoftApNetworkSession } from './softap-network-session';
import type { ProvisioningManagement, SoftApTarget, SoftApWindowPhase } from './softap-network-session';

const account: DeviceV2AccountContext = { authority: 'https://gateway.test', accountId: 'synthetic-owner', sessionEpoch: 4 };
const target: SoftApTarget = { id: 'softap:BLINKER_SYNTHETIC', name: 'BLINKER_SYNTHETIC', security: 1 };
const logicalId = 'device_11111111-1111-4111-8111-111111111111';
const syntheticKey = base64UrlEncode(new Uint8Array(32).fill(42));
const identityOperations = [BlinkerConfigOperation.Install, BlinkerConfigOperation.Bootstrap] as const;
const releaseGates: (() => void)[] = [];
const cleanup: (() => Promise<void>)[] = [];

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(yes => { resolve = yes; });
  releaseGates.push(resolve);
  return { promise, resolve };
}

function infoBytes(info: BlinkerConfigInfo): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([2, BlinkerConfigOperation.GetInfo, 0,
    Number(info.hasDeviceKey) | Number(info.supportsAccessBootstrap) << 1 | Number(info.hasAccessState) << 2]);
  bytes.set(info.deviceInstanceId, 4);
  new DataView(bytes.buffer).setUint32(20, info.accessEpoch, false);
  return bytes;
}

function identityPayload(operation: typeof identityOperations[number]): Uint8Array {
  return operation === BlinkerConfigOperation.Install ? encodeBlinkerConfigInstall(syntheticKey)
    : encodeBlinkerConfigBootstrap(syntheticKey, { accessEpoch: 8, credentialVersion: 1,
      controllerId: new Uint8Array(16).fill(3), controllerSecret: new Uint8Array(32).fill(4) });
}

type Hook = 'selected' | 'disconnect' | 'create' | 'connect' | 'clear' | 'get-info' | 'identity' | 'gateway' | 'configure';
type NativeSession = Pick<WiFiProvPlugin, 'getDeviceInfo' | 'disconnect' | 'createDevice' | 'connect' | 'clearState'>;

function harness() {
  const creation: DeviceOptions = { name: target.name, transport: 'softap', security: target.security,
    softApPassword: 'synthetic-ap-password' };
  const state = {
    generation: 1, alive: true,
    account: { ...account },
    device: { ...target, transport: 'softap', connected: true, capabilities: [] } as ProvisioningDevice | undefined,
    info: { deviceInstanceId: new Uint8Array(16).fill(17), accessEpoch: 7,
      hasDeviceKey: true, hasAccessState: true, supportsAccessBootstrap: true } as BlinkerConfigInfo,
    events: [] as string[], phases: [] as SoftApWindowPhase[],
    hooks: {} as Partial<Record<Hook, () => void | Promise<void>>>,
    onPhase: undefined as ((phase: SoftApWindowPhase) => void) | undefined,
  };
  const event = async (name: Hook) => { state.events.push(name); await state.hooks[name]?.(); };
  const descriptor = () => {
    if (!state.alive || !state.device) throw Error('WIFIPROV_SESSION_QUARANTINED');
    return { ...state.device, capabilities: [...state.device.capabilities] };
  };
  const native = {
    getDeviceInfo: vi.fn<NativeSession['getDeviceInfo']>(async () => { await event('selected'); return descriptor(); }),
    disconnect: vi.fn<NativeSession['disconnect']>(async () => {
      descriptor(); await event('disconnect'); state.alive = false; state.device!.connected = false;
    }),
    createDevice: vi.fn<NativeSession['createDevice']>(async options => {
      if (state.alive) throw Error('WIFIPROV_BUSY');
      await event('create'); state.generation++; state.alive = true;
      state.device = { id: 'softap:' + options.name, name: options.name, transport: options.transport,
        security: options.security ?? 1, connected: false, capabilities: [] };
      return descriptor();
    }),
    connect: vi.fn<NativeSession['connect']>(async () => {
      descriptor(); const generation = state.generation; await event('connect');
      if (generation !== state.generation) throw Error('WIFIPROV_SESSION_QUARANTINED');
      descriptor(); state.device!.connected = true; return descriptor();
    }),
    clearState: vi.fn<NativeSession['clearState']>(async () => { await event('clear'); state.alive = false; state.device = undefined; }),
  };
  const transport = { request: vi.fn(async (_endpoint: string, payload: Uint8Array) => {
    descriptor();
    if (payload[1] === BlinkerConfigOperation.GetInfo) { await event('get-info'); return infoBytes(state.info); }
    await event('identity'); return Uint8Array.of(2, payload[1], 0);
  }) };
  const waitForGateway = vi.fn(async (authority: string, signal: AbortSignal) => {
    expect(authority).toBe(account.authority); expect(signal.aborted).toBe(false);
    expect(state.device?.connected).toBe(false); await event('gateway');
  });
  const configuration: ProvisionResult = { success: true, ipAddress: '192.0.2.22' };
  const configure = vi.fn(async () => { await event('configure'); return configuration; });
  const deps = { session: native, transport, target: { ...target }, creation, account: () => state.account,
    waitForGateway, onPhase: (phase: SoftApWindowPhase) => { state.phases.push(phase); state.onPhase?.(phase); } };
  const clients: SoftApNetworkSession[] = [];
  const create = () => { const client = new SoftApNetworkSession(deps); clients.push(client); return client; };
  const client = create();
  cleanup.push(async () => {
    // A failed assertion must not leave synthetic native gates or the static owner alive.
    native.clearState.mockReset().mockImplementation(async () => { state.device = undefined; });
    await Promise.all(clients.map(value => value.close()));
  });
  return { state, native, transport, waitForGateway, configure, configuration, client, create, creation,
    read: () => client.request(BLINKER_CONFIG_ENDPOINT, encodeBlinkerConfigInfoRequest()),
    install: (operation: typeof identityOperations[number]) => client.request(BLINKER_CONFIG_ENDPOINT, identityPayload(operation)),
    order: () => state.events.filter(value => value !== 'selected'),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('Unexpected real network access'); }));
});

afterEach(async () => {
  const closing = cleanup.splice(0).map(close => close());
  for (const resolve of releaseGates.splice(0)) resolve();
  try {
    await Promise.all(closing);
    expect(external.storageRead).not.toHaveBeenCalled();
    expect(external.storageWrite).not.toHaveBeenCalled();
    expect(external.network).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

describe('SoftApNetworkSession routing and physical continuity', () => {
  it('owns one already-connected session without scanning, cloud work or journal access', async () => {
    const h = harness();
    expect(h.client.phase).toBe('idle'); expect(h.client.switchingNetworks).toBe(false);
    expect(h.state.events).toEqual([]);
    expect(() => h.create()).toThrow('SOFTAP_WINDOW_BUSY');
    await h.client.close();
    const next = h.create(); await next.close();
    expect(h.native.clearState).toHaveBeenCalledTimes(2);
  });

  it('requires a successful GetInfo before any cloud callback or AP disconnect', async () => {
    const h = harness(), work = vi.fn(async () => 'not called');
    await expect(h.client.cloud(work)).rejects.toThrow('SOFTAP_IDENTITY_PHASE_INVALID');
    expect(work).not.toHaveBeenCalled(); expect(h.native.disconnect).not.toHaveBeenCalled();
    expect(h.waitForGateway).not.toHaveBeenCalled();
  });

  it('orders GetInfo, disconnect, Gateway readiness and only then the cloud call', async () => {
    const h = harness(), waiting = gate(), reply = { synthetic: true };
    h.state.hooks.gateway = () => waiting.promise;
    await h.read();
    const work = vi.fn(async () => { h.state.events.push('cloud'); return reply; });
    const pending = h.client.cloud(work);
    await vi.waitFor(() => expect(h.waitForGateway).toHaveBeenCalledOnce());
    expect(h.order()).toEqual(['get-info', 'disconnect', 'gateway']);
    expect(work).not.toHaveBeenCalled(); expect(h.client.phase).toBe('waiting-gateway');
    expect(h.client.switchingNetworks).toBe(true);
    waiting.resolve(); await expect(pending).resolves.toBe(reply);
    expect(work).toHaveBeenCalledOnce(); expect(h.order()).toEqual(['get-info', 'disconnect', 'gateway', 'cloud']);
  });

  it('keeps consecutive cloud calls in one Gateway window without replaying either call', async () => {
    const h = harness(), first = vi.fn(async () => 1), second = vi.fn(async () => 2);
    await h.read();
    await expect(h.client.cloud(first)).resolves.toBe(1);
    await expect(h.client.cloud(second)).resolves.toBe(2);
    expect(first).toHaveBeenCalledOnce(); expect(second).toHaveBeenCalledOnce();
    expect(h.native.disconnect).toHaveBeenCalledOnce(); expect(h.waitForGateway).toHaveBeenCalledOnce();
    expect(h.native.connect).not.toHaveBeenCalled();
  });

  it('worker recreation revalidates GetInfo before forwarding exact Install bytes', async () => {
    const h = harness(), payload = identityPayload(BlinkerConfigOperation.Install);
    await h.read(); await h.client.cloud(async () => undefined);
    await h.client.request(BLINKER_CONFIG_ENDPOINT, payload);
    expect(h.native.connect).toHaveBeenCalledExactlyOnceWith({});
    expect(h.native.createDevice).toHaveBeenCalledExactlyOnceWith(h.creation);
    expect(h.state.generation).toBe(2);
    expect(h.order()).toEqual(['get-info', 'disconnect', 'gateway', 'create', 'connect', 'get-info', 'identity']);
    expect(h.transport.request.mock.calls[2][0]).toBe(BLINKER_CONFIG_ENDPOINT);
    expect(h.transport.request.mock.calls[2][1]).toBe(payload);
    expect(h.state.phases).toContain('revalidating'); expect(h.client.switchingNetworks).toBe(false);
  });

  it('snapshots creation parameters and never queries the retired generation in a cloud window', async () => {
    const h = harness(), original = { ...h.creation };
    h.creation.name = 'CHANGED'; h.creation.softApPassword = 'changed-after-capture';
    await h.read(); await h.client.cloud(async () => undefined);
    const queries = h.native.getDeviceInfo.mock.calls.length;
    await h.client.cloud(async () => undefined);
    expect(h.native.getDeviceInfo).toHaveBeenCalledTimes(queries);
    expect(h.native.createDevice).not.toHaveBeenCalled();
    await h.client.configure(h.configure);
    expect(h.native.createDevice).toHaveBeenCalledExactlyOnceWith(original);
    expect(h.state.generation).toBe(2);
  });

  const descriptorChanges: { label: string; change: Partial<ProvisioningDevice> }[] = [
    { label: 'id', change: { id: 'softap:OTHER' } },
    { label: 'name', change: { name: 'OTHER' } },
    { label: 'transport', change: { transport: 'ble' } },
    { label: 'security', change: { security: 0 } },
  ];

  it.each(descriptorChanges)('rejects a changed selected $label before disconnect and cloud work', async ({ change }) => {
    const h = harness(), work = vi.fn(async () => undefined);
    await h.read(); Object.assign(h.state.device!, change);
    await expect(h.client.cloud(work)).rejects.toThrow('SOFTAP_SELECTED_DEVICE_CHANGED');
    expect(work).not.toHaveBeenCalled(); expect(h.waitForGateway).not.toHaveBeenCalled();
  });

  it('rejects an unconfirmed disconnect without querying or recreating the worker', async () => {
    const h = harness(), work = vi.fn(async () => undefined);
    await h.read(); h.native.disconnect.mockRejectedValueOnce(Error('WIFIPROV_CLOSE_UNCONFIRMED'));
    await expect(h.client.cloud(work)).rejects.toThrow('WIFIPROV_CLOSE_UNCONFIRMED');
    expect(work).not.toHaveBeenCalled(); expect(h.native.createDevice).not.toHaveBeenCalled();
    expect(h.waitForGateway).not.toHaveBeenCalled();
  });

  it.each([...descriptorChanges, { label: 'connected flag', change: { connected: true } }])
    ('rejects a changed created $label before connect or device writes', async ({ change }) => {
      const h = harness(); await h.read(); await h.client.cloud(async () => undefined);
      h.native.createDevice.mockResolvedValueOnce({ ...h.state.device!, connected: false, ...change });
      await expect(h.install(BlinkerConfigOperation.Install)).rejects.toThrow('SOFTAP_RECONNECT_FAILED');
      expect(h.native.connect).not.toHaveBeenCalled(); expect(h.configure).not.toHaveBeenCalled();
      expect(h.transport.request).toHaveBeenCalledOnce();
    });

  it.each([...descriptorChanges, { label: 'connected flag', change: { connected: false } }])
    ('rejects a changed reconnect $label before any device write', async ({ change }) => {
      const h = harness(); await h.read(); await h.client.cloud(async () => undefined);
      h.native.connect.mockResolvedValueOnce({ ...h.state.device!, connected: true, ...change });
      await expect(h.install(BlinkerConfigOperation.Install)).rejects.toThrow('SOFTAP_RECONNECT_FAILED');
      expect(h.transport.request).toHaveBeenCalledOnce(); expect(h.configure).not.toHaveBeenCalled();
    });

  it('rechecks the selected descriptor after a matching reconnect response', async () => {
    const h = harness(); await h.read(); await h.client.cloud(async () => undefined);
    h.native.connect.mockImplementationOnce(async () => {
      const response = { ...h.state.device!, connected: true };
      h.state.device = { ...response, id: 'softap:OTHER' }; return response;
    });
    await expect(h.client.configure(h.configure)).rejects.toThrow('SOFTAP_SELECTED_DEVICE_CHANGED');
    expect(h.configure).not.toHaveBeenCalled(); expect(h.transport.request).toHaveBeenCalledOnce();
  });

  const rootChanges: { label: string; change: Partial<BlinkerConfigInfo>; error: string }[] = [
    { label: 'instance', change: { deviceInstanceId: new Uint8Array(16).fill(34) }, error: 'SOFTAP_INSTANCE_CHANGED' },
    { label: 'epoch', change: { accessEpoch: 8 }, error: 'SOFTAP_ROOT_CHANGED' },
    { label: 'hasDeviceKey', change: { hasDeviceKey: false }, error: 'SOFTAP_ROOT_CHANGED' },
    { label: 'hasAccessState', change: { hasAccessState: false, accessEpoch: 0 }, error: 'SOFTAP_ROOT_CHANGED' },
    { label: 'Bootstrap capability', change: { supportsAccessBootstrap: false }, error: 'SOFTAP_ROOT_CHANGED' },
  ];

  it.each(rootChanges)('rejects changed $label after reconnect before configure or identity writes', async ({ change, error }) => {
    const h = harness(); await h.read(); await h.client.cloud(async () => undefined);
    h.state.hooks.connect = () => { h.state.info = { ...h.state.info, ...change }; };
    await expect(h.client.configure(h.configure)).rejects.toThrow(error);
    expect(h.configure).not.toHaveBeenCalled(); expect(h.order()).not.toContain('identity');
    expect(h.transport.request).toHaveBeenCalledTimes(2);
    await expect(h.install(BlinkerConfigOperation.Install)).rejects.toThrow('SOFTAP_SESSION_CLOSED');
  });
});

describe('SoftApNetworkSession failures, ACK fences and cancellation', () => {
  it.each(['404', 'unknown response'])('returns the original cloud %s error and allows upper-layer recovery', async label => {
    const h = harness(), error = Object.assign(Error(label), { status: label === '404' ? 404 : 503 });
    await h.read();
    const failed = vi.fn(async () => { throw error; }), recover = vi.fn(async () => 'recovered');
    await expect(h.client.cloud(failed)).rejects.toBe(error);
    await expect(h.client.cloud(recover)).resolves.toBe('recovered');
    expect(failed).toHaveBeenCalledOnce(); expect(recover).toHaveBeenCalledOnce();
    expect(h.native.disconnect).toHaveBeenCalledOnce(); expect(h.waitForGateway).toHaveBeenCalledOnce();
    await expect(h.client.configure(h.configure)).resolves.toBe(h.configuration);
  });

  it('also permits recovery from a synchronously throwing cloud callback', async () => {
    const h = harness(), error = Error('synchronous management failure'); await h.read();
    await expect(h.client.cloud(() => { throw error; })).rejects.toBe(error);
    await expect(h.client.cloud(async () => 'recovered')).resolves.toBe('recovered');
    await h.client.close(); expect(h.native.clearState).toHaveBeenCalledOnce();
  });

  it.each(['disconnect', 'gateway', 'create', 'connect', 'revalidation'] as const)
    ('closes the routing session after %s failure without retrying cloud or device work', async point => {
      const h = harness(), error = Error('synthetic network failure'), cloud = vi.fn(async () => undefined);
      await h.read();
      if (point === 'disconnect') h.native.disconnect.mockRejectedValueOnce(error);
      if (point === 'gateway') h.waitForGateway.mockRejectedValueOnce(error);
      if (point === 'disconnect' || point === 'gateway') await expect(h.client.cloud(cloud)).rejects.toBe(error);
      else {
        await h.client.cloud(cloud);
        if (point === 'create') h.native.createDevice.mockRejectedValueOnce(error);
        else if (point === 'connect') h.native.connect.mockRejectedValueOnce(error);
        else h.transport.request.mockRejectedValueOnce(error);
        await expect(h.client.configure(h.configure)).rejects.toBe(error);
      }
      const next = vi.fn(async () => undefined);
      await expect(h.client.cloud(next)).rejects.toThrow('SOFTAP_SESSION_CLOSED');
      await expect(h.client.configure(h.configure)).rejects.toThrow('SOFTAP_SESSION_CLOSED');
      expect(next).not.toHaveBeenCalled(); expect(h.configure).not.toHaveBeenCalled();
      expect(cloud).toHaveBeenCalledTimes(point === 'create' || point === 'connect' || point === 'revalidation' ? 1 : 0);
      await h.client.close(); expect(h.native.clearState).toHaveBeenCalledOnce();
    });

  it.each(identityOperations)('allows configure after operation %s ACK without another GetInfo or reconnect', async operation => {
    const h = harness(); await h.read(); await h.client.cloud(async () => undefined); await h.install(operation);
    const reads = h.transport.request.mock.calls.length;
    h.state.info = { ...h.state.info, accessEpoch: 8 };
    await expect(h.client.configure(h.configure)).resolves.toBe(h.configuration);
    expect(h.transport.request).toHaveBeenCalledTimes(reads); expect(h.native.connect).toHaveBeenCalledOnce();
    expect(h.configure).toHaveBeenCalledOnce();
  });

  it.each(identityOperations)('does not open a new cloud window after operation %s ACK', async operation => {
    const h = harness(); await h.read(); await h.install(operation);
    const work = vi.fn(async () => undefined);
    await expect(h.client.cloud(work)).rejects.toThrow('SOFTAP_IDENTITY_PHASE_INVALID');
    expect(work).not.toHaveBeenCalled(); expect(h.native.disconnect).not.toHaveBeenCalled();
    expect(h.waitForGateway).not.toHaveBeenCalled();
  });

  it('does not repeat configure after success', async () => {
    const h = harness(); await h.read(); await h.client.configure(h.configure);
    await expect(h.client.configure(h.configure)).rejects.toThrow('SOFTAP_IDENTITY_PHASE_INVALID');
    expect(h.configure).toHaveBeenCalledOnce();
  });

  it('rejects a negative configure result and never automatically retries it', async () => {
    const h = harness(); await h.read(); h.configure.mockResolvedValueOnce({ success: false });
    await expect(h.client.configure(h.configure)).rejects.toThrow('SOFTAP_CONFIGURE_FAILED');
    await expect(h.client.configure(h.configure)).rejects.toThrow('SOFTAP_SESSION_CLOSED');
    expect(h.configure).toHaveBeenCalledOnce();
  });

  it('rejects overlapping operations without poisoning the in-flight cloud operation', async () => {
    const h = harness(), waiting = gate(); await h.read();
    const pending = h.client.cloud(async () => { await waiting.promise; return 'done'; });
    await vi.waitFor(() => expect(h.client.phase).toBe('cloud'));
    await expect(h.client.configure(h.configure)).rejects.toThrow('SOFTAP_WINDOW_BUSY');
    expect(h.configure).not.toHaveBeenCalled(); waiting.resolve(); await expect(pending).resolves.toBe('done');
    await expect(h.client.configure(h.configure)).resolves.toBe(h.configuration);
  });

  it('fences cloud and device writes after cancellation', async () => {
    const h = harness(), work = vi.fn(async () => undefined); await h.read(); h.client.cancel();
    await expect(h.client.cloud(work)).rejects.toThrow('SOFTAP_CANCELLED');
    await expect(h.install(BlinkerConfigOperation.Install)).rejects.toThrow('SOFTAP_CANCELLED');
    await expect(h.client.configure(h.configure)).rejects.toThrow('SOFTAP_CANCELLED');
    expect(work).not.toHaveBeenCalled(); expect(h.configure).not.toHaveBeenCalled();
    expect(h.transport.request).toHaveBeenCalledOnce(); await h.client.close();
  });

  it('fences cancellation during Gateway wait before invoking cloud work', async () => {
    const h = harness(), waiting = gate(), work = vi.fn(async () => undefined); await h.read();
    h.state.hooks.gateway = () => waiting.promise;
    const pending = h.client.cloud(work), rejected = expect(pending).rejects.toThrow('SOFTAP_CANCELLED');
    await vi.waitFor(() => expect(h.waitForGateway).toHaveBeenCalledOnce());
    h.client.cancel(); expect(h.waitForGateway.mock.calls[0][1].aborted).toBe(true);
    waiting.resolve(); await rejected; expect(work).not.toHaveBeenCalled();
  });

  const accountChanges: { label: string; change: Partial<DeviceV2AccountContext> }[] = [
    { label: 'account', change: { accountId: 'other-owner' } },
    { label: 'authority', change: { authority: 'https://other-gateway.test' } },
    { label: 'same-account login epoch', change: { sessionEpoch: 5 } },
  ];

  it.each(accountChanges)('fences changed $label after cloud completion before device writes', async ({ change }) => {
    const h = harness(); await h.read();
    await expect(h.client.cloud(async () => { Object.assign(h.state.account, change); return 'response'; }))
      .rejects.toThrow('SOFTAP_ACCOUNT_CHANGED');
    await expect(h.install(BlinkerConfigOperation.Install)).rejects.toThrow();
    await expect(h.client.configure(h.configure)).rejects.toThrow();
    expect(h.native.connect).not.toHaveBeenCalled(); expect(h.configure).not.toHaveBeenCalled();
    expect(h.transport.request).toHaveBeenCalledOnce();
  });

  it.each(accountChanges.flatMap(value => (['create', 'connect'] as const).map(point => ({ ...value, point }))))
    ('fences changed $label during native $point before device writes', async ({ change, point }) => {
    const h = harness(); await h.read(); await h.client.cloud(async () => undefined);
    h.state.hooks[point] = () => { Object.assign(h.state.account, change); };
    await expect(h.install(BlinkerConfigOperation.Bootstrap)).rejects.toThrow('SOFTAP_ACCOUNT_CHANGED');
    expect(h.transport.request).toHaveBeenCalledOnce(); expect(h.configure).not.toHaveBeenCalled();
    if (point === 'create') expect(h.native.connect).not.toHaveBeenCalled();
  });
});

describe('SoftApNetworkSession cleanup ownership', () => {
  it.each((['create', 'connect'] as const).flatMap(point =>
    (['resolve', 'reject'] as const).map(outcome => ({ point, outcome }))))
    ('drains a pending native $point that will $outcome before clearState', async ({ point, outcome }) => {
    const h = harness(), waiting = gate(), error = Error('synthetic connect failure');
    await h.read(); await h.client.cloud(async () => undefined);
    h.state.hooks[point] = async () => { await waiting.promise; if (outcome === 'reject') throw error; };
    const pending = h.client.configure(h.configure);
    const rejected = expect(pending).rejects.toThrow(outcome === 'reject' ? error.message : 'SOFTAP_CANCELLED');
    await vi.waitFor(() => expect(point === 'create' ? h.native.createDevice : h.native.connect).toHaveBeenCalledOnce());
    const closing = h.client.close(); expect(h.native.clearState).not.toHaveBeenCalled();
    expect(() => h.create()).toThrow('SOFTAP_WINDOW_BUSY');
    waiting.resolve(); await rejected; await closing;
    expect(h.order().at(-1)).toBe('clear'); expect(h.native.clearState).toHaveBeenCalledOnce();
    expect(h.configure).not.toHaveBeenCalled(); expect(h.state.device).toBeUndefined();
    if (point === 'create') expect(h.native.connect).not.toHaveBeenCalled();
  });

  it('retains ownership if clearing a late-created worker is unconfirmed', async () => {
    const h = harness(), waiting = gate(); await h.read(); await h.client.cloud(async () => undefined);
    h.state.hooks.create = () => waiting.promise;
    const pending = h.client.configure(h.configure);
    const rejected = expect(pending).rejects.toThrow('SOFTAP_CANCELLED');
    await vi.waitFor(() => expect(h.native.createDevice).toHaveBeenCalledOnce());
    h.native.clearState.mockRejectedValueOnce(Error('WIFIPROV_CLOSE_UNCONFIRMED'));
    const closing = h.client.close(), closeFailed = expect(closing).rejects.toThrow('SOFTAP_RELEASE_UNCONFIRMED');
    waiting.resolve(); await rejected; await closeFailed;
    expect(() => h.create()).toThrow('SOFTAP_WINDOW_BUSY');
    expect(h.native.connect).not.toHaveBeenCalled(); expect(h.configure).not.toHaveBeenCalled();
    expect(h.state.alive).toBe(true);
    await h.client.close(); expect(h.state.alive).toBe(false);
  });

  it.each(['resolve', 'reject'] as const)('drains pending cloud work that will %s before clearState', async outcome => {
    const h = harness(), waiting = gate(); await h.read();
    const work = vi.fn(async () => { await waiting.promise; if (outcome === 'reject') throw Error('synthetic 404'); return 'response'; });
    const pending = h.client.cloud(work), rejected = expect(pending).rejects.toThrow('SOFTAP_CANCELLED');
    await vi.waitFor(() => expect(work).toHaveBeenCalledOnce());
    const closing = h.client.close(); expect(h.native.clearState).not.toHaveBeenCalled();
    waiting.resolve(); await rejected; await closing;
    expect(h.native.clearState).toHaveBeenCalledOnce(); expect(h.native.connect).not.toHaveBeenCalled();
    expect(h.configure).not.toHaveBeenCalled();
  });

  it('drains a pending native GetInfo before clearing the selection', async () => {
    const h = harness(), waiting = gate(); h.state.hooks['get-info'] = () => waiting.promise;
    const pending = h.read(), rejected = expect(pending).rejects.toThrow('SOFTAP_CANCELLED');
    await vi.waitFor(() => expect(h.transport.request).toHaveBeenCalledOnce());
    const closing = h.client.close(); expect(h.native.clearState).not.toHaveBeenCalled();
    waiting.resolve(); await rejected; await closing;
    expect(h.order()).toEqual(['get-info', 'clear']);
  });

  it('retains ownership after failed clearState and permits a cleanup-only close retry', async () => {
    const h = harness(); await h.read(); await h.client.cloud(async () => undefined);
    h.native.clearState.mockRejectedValueOnce(Error('synthetic cleanup failure'));
    await expect(h.client.close()).rejects.toThrow('SOFTAP_RELEASE_UNCONFIRMED');
    expect(h.client.phase).toBe('failed'); expect(() => h.create()).toThrow('SOFTAP_WINDOW_BUSY');
    await expect(h.client.configure(h.configure)).rejects.toThrow('SOFTAP_CANCELLED');
    await h.client.close(); expect(h.native.clearState).toHaveBeenCalledTimes(2);
    expect(h.client.phase).toBe('complete'); expect(h.configure).not.toHaveBeenCalled();
    expect(h.native.disconnect).toHaveBeenCalledOnce(); expect(h.native.connect).not.toHaveBeenCalled();
    await h.client.close(); expect(h.native.clearState).toHaveBeenCalledTimes(2);
    await h.create().close();
  });

  it('coalesces concurrent closes and holds ownership until the clearState ACK', async () => {
    const h = harness(), waiting = gate(); h.state.hooks.clear = () => waiting.promise;
    const first = h.client.close(), second = h.client.close(); expect(first).toBe(second);
    await vi.waitFor(() => expect(h.native.clearState).toHaveBeenCalledOnce());
    expect(() => h.create()).toThrow('SOFTAP_WINDOW_BUSY');
    waiting.resolve(); await first; await second;
    expect(h.native.clearState).toHaveBeenCalledOnce(); await h.create().close();
  });

  it('does not let throwing phase callbacks prevent routing or cleanup', async () => {
    const h = harness(); h.state.onPhase = () => { throw Error('synthetic UI observer failure'); };
    await h.read(); await h.client.cloud(async () => undefined); await h.client.configure(h.configure);
    await expect(h.client.close()).resolves.toBeUndefined();
    expect(h.native.clearState).toHaveBeenCalledOnce(); expect(h.client.phase).toBe('complete');
    await h.create().close();
  });

  it('keeps the cleanup error and retry path even if failed/releasing observers throw', async () => {
    const h = harness(); h.state.onPhase = () => { throw Error('synthetic UI observer failure'); };
    h.native.clearState.mockRejectedValueOnce(Error('synthetic native cleanup failure'));
    await expect(h.client.close()).rejects.toThrow('SOFTAP_RELEASE_UNCONFIRMED');
    expect(() => h.create()).toThrow('SOFTAP_WINDOW_BUSY');
    await h.client.close(); expect(h.native.clearState).toHaveBeenCalledTimes(2);
  });
});

const controllerId = new Uint8Array(16).fill(3), fingerprint = new Uint8Array(32).fill(5);
const instanceId = new Uint8Array(16).fill(17);
const keyContext = { logicalDeviceId: logicalId, credentialVersion: 2, locator: base64UrlEncode(new Uint8Array(16).fill(6)) };
const requestId = 'wifiprov-11111111111111111111111111111111';
const reset: DirectAdminResetRequest = {
  operationId: base64UrlEncode(new Uint8Array(16).fill(7)), deviceInstanceId: base64UrlEncode(instanceId),
  expectedAccessEpoch: 7, expectedControllerId: base64UrlEncode(new Uint8Array(16).fill(8)), cloudCredentialVersion: 2,
  controllerId: base64UrlEncode(controllerId), credentialVersion: 1, fingerprint: base64UrlEncode(fingerprint),
};
const managementCases: { name: keyof ProvisioningManagement; args: unknown[];
  invoke: (management: ProvisioningManagement) => Promise<unknown> }[] = [
  { name: 'getDirectAdminV2', args: [logicalId], invoke: m => m.getDirectAdminV2(logicalId) },
  { name: 'registerDirectAdminV2', args: [logicalId, controllerId, fingerprint], invoke: m => m.registerDirectAdminV2(logicalId, controllerId, fingerprint) },
  { name: 'resetDirectAdminV2', args: [logicalId, reset], invoke: m => m.resetDirectAdminV2(logicalId, reset) },
  { name: 'rotateDeviceKeyV2', args: [keyContext, requestId], invoke: m => m.rotateDeviceKeyV2(keyContext, requestId) },
  { name: 'revealDeviceKeyV2', args: [keyContext], invoke: m => m.revealDeviceKeyV2(keyContext) },
  { name: 'resolveDeviceInstanceV2', args: [instanceId], invoke: m => m.resolveDeviceInstanceV2(instanceId) },
  { name: 'enableDeviceCloudV2', args: [instanceId], invoke: m => m.enableDeviceCloudV2(instanceId) },
  { name: 'createDeviceKeyV2', args: ['Synthetic device', requestId, 'diy'], invoke: m => m.createDeviceKeyV2('Synthetic device', requestId, 'diy') },
  { name: 'deleteDeviceV2', args: [logicalId], invoke: m => m.deleteDeviceV2(logicalId) },
  { name: 'readDeviceStateV2', args: [logicalId], invoke: m => m.readDeviceStateV2(logicalId) },
];

function managementHarness() {
  const response = Object.freeze({ synthetic: true });
  // Opaque responses isolate routing from the management service's response schemas.
  const methods = Object.fromEntries(managementCases.map(({ name }) => [name, vi.fn(function (this: unknown) {
    expect(this).toBe(management); return Promise.resolve(response);
  })])) as Record<keyof ProvisioningManagement, ReturnType<typeof vi.fn>>;
  const management = methods as unknown as ProvisioningManagement;
  return { management, methods, response };
}

describe('provisioningCloudWindows forwarding', () => {
  it.each(managementCases)('routes $name exactly once with the original receiver, argument references and response', async test => {
    const h = managementHarness(), waiting = gate(), callbacks: (() => Promise<unknown>)[] = [];
    const cloud = <T>(work: () => Promise<T>): Promise<T> => { callbacks.push(work); return waiting.promise.then(work); };
    const wrapped = provisioningCloudWindows(h.management, cloud), pending = test.invoke(wrapped);
    expect(callbacks).toHaveLength(1); expect(h.methods[test.name]).not.toHaveBeenCalled();
    waiting.resolve(); await expect(pending).resolves.toBe(h.response);
    expect(h.methods[test.name]).toHaveBeenCalledExactlyOnceWith(...test.args);
    test.args.forEach((argument, index) => expect(h.methods[test.name].mock.calls[0][index]).toBe(argument));
    for (const { name } of managementCases) if (name !== test.name) expect(h.methods[name]).not.toHaveBeenCalled();
  });

  it.each(managementCases)('propagates $name failure unchanged without retry or replacement request IDs', async test => {
    const h = managementHarness(), error = Object.assign(Error('synthetic management response lost'), { status: 404 });
    h.methods[test.name].mockRejectedValueOnce(error);
    const wrapped = provisioningCloudWindows(h.management, work => work());
    await expect(test.invoke(wrapped)).rejects.toBe(error);
    expect(h.methods[test.name]).toHaveBeenCalledExactlyOnceWith(...test.args);
    test.args.forEach((argument, index) => expect(h.methods[test.name].mock.calls[0][index]).toBe(argument));
  });

  it('does not invoke the original method if the cloud window is rejected', async () => {
    const h = managementHarness(), error = Error('SOFTAP_ACCOUNT_CHANGED');
    const wrapped = provisioningCloudWindows(h.management, async () => { throw error; });
    await expect(wrapped.rotateDeviceKeyV2(keyContext, requestId)).rejects.toBe(error);
    expect(h.methods.rotateDeviceKeyV2).not.toHaveBeenCalled();
  });

  it('preserves omitted optional arguments instead of manufacturing defaults', async () => {
    const h = managementHarness(), wrapped = provisioningCloudWindows(h.management, work => work());
    await wrapped.createDeviceKeyV2('Synthetic device', requestId);
    expect(h.methods.createDeviceKeyV2).toHaveBeenCalledExactlyOnceWith('Synthetic device', requestId);
  });

  it('allows an upper-layer 404 catch to continue with registration in the same healthy session', async () => {
    const h = harness(), m = managementHarness(), missing = Object.assign(Error('synthetic Admin absent'), { status: 404 });
    m.methods.getDirectAdminV2.mockRejectedValueOnce(missing);
    await h.read();
    const wrapped = provisioningCloudWindows(m.management, work => h.client.cloud(work));
    const result = await wrapped.getDirectAdminV2(logicalId).catch(error => {
      expect(error).toBe(missing); return wrapped.registerDirectAdminV2(logicalId, controllerId, fingerprint);
    });
    expect(result).toBe(m.response);
    expect(m.methods.getDirectAdminV2).toHaveBeenCalledExactlyOnceWith(logicalId);
    expect(m.methods.registerDirectAdminV2).toHaveBeenCalledExactlyOnceWith(logicalId, controllerId, fingerprint);
    expect(h.native.disconnect).toHaveBeenCalledOnce(); expect(h.waitForGateway).toHaveBeenCalledOnce();
    await h.install(BlinkerConfigOperation.Bootstrap); await h.client.configure(h.configure);
    expect(h.configure).toHaveBeenCalledOnce();
  });
});
