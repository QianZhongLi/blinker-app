import { describe, expect, it, vi } from 'vitest';
const routing = vi.hoisted(() => ({ port: undefined as any }));
vi.mock('@capacitor-community/bluetooth-le', () => ({
  BleClient: new Proxy({}, { get: (_target, key) => (...args: unknown[]) => routing.port.BleClient[key](...args) }),
  BluetoothLe: new Proxy({}, { get: (_target, key) => (...args: unknown[]) => routing.port.BluetoothLe[key](...args) }),
  ScanMode: { SCAN_MODE_LOW_LATENCY: 2 },
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => 'web', isNativePlatform: () => false },
  registerPlugin: () => ({}),
}));
import { createNormalBleNativePort } from './normal-ble-native-port';
import {
  CapacitorBleDirectRecordLink, fragmentBleRecord, parseBlinkerAdvertisement,
  type BleDirectRecordLink,
} from '../../ble-direct/transport';
import { BleApplicationMode, BLINKER_BLE_SERVICE_UUID as service,
  BLINKER_BLE_RECEIVE_UUID as rx, BLINKER_BLE_TRANSMIT_UUID as tx } from '../../ble-direct/wire';

const advertisement = { device: { deviceId: 'controlled-physical' }, rssi: -42,
  serviceData: { [service]: new DataView(Uint8Array.of(1, BleApplicationMode.Direct, 3, 0x51, 0, 1, 2, 3, 4, 5, 6, 7, 8).buffer) } };
const target = { device: advertisement.device, profile: parseBlinkerAdvertisement(advertisement)! };
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const turn = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
function peripheral(hooks: { connect?: () => Promise<void>; close?: () => Promise<void>; send?: () => Promise<void> } = {}) {
  let replies: Uint8Array[] = [];
  const received: Uint8Array[] = [];
  const link: BleDirectRecordLink & { drainReplies(): Uint8Array[] } = {
    async connect() { await hooks.connect?.(); },
    async disconnect() { await hooks.close?.(); },
    async sendRecord(bytes) { received.push(bytes.slice()); await hooks.send?.(); replies.push(bytes.slice()); },
    async receiveRecord() { throw Error('CONTROLLED_UNUSED'); },
    async waitForMode() { return target; },
    drainReplies() { const result = replies; replies = []; return result; },
  };
  return { link, received };
}

describe('normal BLE controlled native leaf', () => {
  for (const size of [20, 244]) it(`real Capacitor record link round-trips actual fragments at ATT${size}`, async () => {
    const p = peripheral();
    const port = createNormalBleNativePort({ advertisement, createPeripheral: () => p.link, mtu: size + 3 });
    routing.port = port;
    const link = new CapacitorBleDirectRecordLink();
    try {
      await link.connect(target);
      if (size === 244) {
        expect(await link.maxPacketSize()).toBe(size);
        link.preparePacketNegotiation(size); link.applyPacketSize(size);
      }
      const bytes = Uint8Array.from({ length: 500 }, (_, i) => i & 255);
      await link.sendRecord(bytes);
      expect(await link.receiveRecord()).toEqual(bytes);
      expect(p.received).toEqual([bytes]);
      expect(port.stats.records).toBe(1);
      expect(port.stats.writes).toBe(Math.ceil(500 / (size - 4)));
    } finally { await link.disconnect(); await port.dispose(); }
    expect(port.stats.activeOwner).toBe(false);
  });

  it('forwards the original advertisement through the native scan leaf only', async () => {
    const port = createNormalBleNativePort({ advertisement, createPeripheral: () => peripheral().link });
    const seen: unknown[] = [];
    await port.BleClient.requestLEScan({}, value => seen.push(value)); await turn();
    expect(seen).toEqual([advertisement]);
    expect(parseBlinkerAdvertisement(seen[0] as typeof advertisement)).toEqual(target.profile);
    await port.BleClient.stopLEScan(); await port.dispose();
  });

  it('keeps a held disconnect occupied and allocates a fresh peripheral only after its actual ACK', async () => {
    const held = deferred(); let created = 0;
    const port = createNormalBleNativePort({ advertisement, createPeripheral: () => {
      created++; return peripheral(created === 1 ? { close: () => held.promise } : {}).link;
    } });
    await port.BleClient.connect(advertisement.device.deviceId);
    const close = port.BleClient.disconnect(advertisement.device.deviceId); await turn();
    await expect(port.BleClient.connect(advertisement.device.deviceId)).rejects.toThrow('OCCUPIED');
    expect(created).toBe(1); expect(port.stats.releases).toBe(0);
    held.resolve(); await close;
    await port.BleClient.connect(advertisement.device.deviceId); expect(created).toBe(2);
    await port.dispose(); expect(port.stats.releases).toBe(2);
  });

  it('does not release pending connect before late acquisition has been closed', async () => {
    const held = deferred(); let closed = 0;
    const port = createNormalBleNativePort({ advertisement, createPeripheral: () => peripheral({
      connect: () => held.promise, close: async () => { closed++; },
    }).link });
    const connecting = port.BleClient.connect(advertisement.device.deviceId).catch(e => e);
    const closing = port.BleClient.disconnect(advertisement.device.deviceId); await turn();
    expect(closed).toBe(0); expect(port.stats.activeOwner).toBe(true);
    await expect(port.BleClient.connect(advertisement.device.deviceId)).rejects.toThrow('OCCUPIED');
    held.resolve(); await connecting; await closing;
    expect(closed).toBe(1); expect(port.stats.activeOwner).toBe(false); await port.dispose();
  });

  it('quarantines a failed close instead of replacing its owner', async () => {
    const port = createNormalBleNativePort({ advertisement, createPeripheral: () => peripheral({ close: async () => { throw Error('CONTROLLED_CLOSE'); } }).link });
    await port.BleClient.connect(advertisement.device.deviceId);
    await expect(port.BleClient.disconnect(advertisement.device.deviceId)).rejects.toThrow('CONTROLLED_CLOSE');
    await expect(port.BleClient.connect(advertisement.device.deviceId)).rejects.toThrow('OCCUPIED');
    expect(port.stats.activeOwner).toBe(true); expect(port.stats.releases).toBe(0);
    await expect(port.dispose()).rejects.toThrow('CONTROLLED_CLOSE');
    expect(port.stats.nativeOwnerCount).toBe(1);
    await expect(port.BleClient.connect(advertisement.device.deviceId)).rejects.toThrow('OCCUPIED');
  });

  it('provides the service enabled-monitor API without fabricating a connection or radio event', async () => {
    const port = createNormalBleNativePort({ advertisement, createPeripheral: () => peripheral().link });
    const update = vi.fn();
    await port.BleClient.startEnabledNotifications(update);
    expect(await port.BleClient.isEnabled()).toBe(true);
    expect(update).not.toHaveBeenCalled(); expect(port.stats.nativeOwnerCount).toBe(0);
    await port.BleClient.stopEnabledNotifications();
    await port.BleClient.startEnabledNotifications(update);
    await port.dispose(); expect(await port.BleClient.isEnabled()).toBe(false);
  });

  it('never routes a late old send reply to a successor notification callback', async () => {
    const held = deferred(); let count = 0;
    const port = createNormalBleNativePort({ advertisement, createPeripheral: () => peripheral(++count === 1 ? { send: () => held.promise } : {}).link });
    const id = advertisement.device.deviceId, old = vi.fn(), next = vi.fn();
    await port.BleClient.connect(id); await port.BleClient.startNotifications(id, service, tx, old);
    const pending = port.BleClient.write(id, service, rx, view(fragmentBleRecord(Uint8Array.of(9), 20, 1)[0]!));
    await turn(); await port.BleClient.disconnect(id);
    await port.BleClient.connect(id); await port.BleClient.startNotifications(id, service, tx, next);
    held.resolve(); await pending;
    expect(old).not.toHaveBeenCalled(); expect(next).not.toHaveBeenCalled(); expect(port.stats.lateRepliesDropped).toBe(1);
    await port.dispose();
  });

  it('rejects malformed production fragments before the peripheral record port', async () => {
    const p = peripheral(), port = createNormalBleNativePort({ advertisement, createPeripheral: () => p.link });
    await port.BleClient.connect(advertisement.device.deviceId);
    await expect(port.BleClient.write(advertisement.device.deviceId, service, rx, view(Uint8Array.of(0, 1, 2, 3, 4)))).rejects.toThrow('FRAGMENT_INVALID');
    expect(p.received).toEqual([]); await port.dispose();
  });
});
