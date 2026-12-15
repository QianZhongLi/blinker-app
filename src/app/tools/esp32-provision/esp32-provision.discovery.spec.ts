import '@angular/compiler';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WiFiProv } from 'capacitor-wifiprov';
import { bleScanner } from '../../core/bluetooth/scan';
import { Esp32ProvisionPage } from './esp32-provision.page';
import { BleClient } from '@capacitor-community/bluetooth-le';
import { Capacitor } from '@capacitor/core';

vi.mock('@capacitor-community/bluetooth-le', () => ({ BleClient: {
  initialize: vi.fn(), connect: vi.fn(), getServices: vi.fn(), discoverServices: vi.fn(), disconnect: vi.fn(),
} }));
const candidate = { id: 'android:02:00:00:00:00:11', name: 'BLINKER_TEST', transport: 'ble' as const,
  serviceUuid: '1775244d-6b43-439b-877c-060f2d9bed07' };

vi.mock('capacitor-wifiprov', () => ({ WiFiProv: {
  requestPermissions: vi.fn(), startBleScan: vi.fn(), stopBleScan: vi.fn(), clearState: vi.fn(),
  selectDevice: vi.fn(), createDevice: vi.fn(), connect: vi.fn(), scanWifiNetworks: vi.fn(), addListener: vi.fn(),
} }));
const turn = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const deferred = () => { let resolve!: () => void;
  return { promise: new Promise<void>(done => { resolve = done; }), resolve: () => resolve() }; };

function fixture() {
  const page = new Esp32ProvisionPage({ run: (cb: () => void) => cb() } as any,
    { detectChanges: vi.fn() } as any, {} as any, {} as any, {} as any,
    {} as any, {} as any, {} as any, {} as any, {} as any);
  Object.defineProperty(page, 'nativeSupported', { value: true });
  return page;
}
beforeEach(() => {
  vi.resetAllMocks(); vi.useFakeTimers();
  vi.spyOn(bleScanner, 'acquireExclusive');
  vi.mocked(WiFiProv.requestPermissions).mockResolvedValue({} as any);
  vi.mocked(WiFiProv.startBleScan).mockResolvedValue({ started: true });
  vi.mocked(WiFiProv.stopBleScan).mockResolvedValue(undefined);
  vi.mocked(WiFiProv.clearState).mockResolvedValue(undefined);
  vi.mocked(WiFiProv.selectDevice).mockResolvedValue({ connected: false } as any);
  vi.mocked(WiFiProv.createDevice).mockResolvedValue({ connected: false } as any);
  vi.mocked(WiFiProv.connect).mockResolvedValue({ connected: true } as any);
  vi.mocked(WiFiProv.scanWifiNetworks).mockResolvedValue({ networks: [] });
  vi.mocked(WiFiProv.addListener).mockResolvedValue({ remove: vi.fn().mockResolvedValue(undefined) });
  vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
  vi.mocked(BleClient.initialize).mockResolvedValue(undefined);
  vi.mocked(BleClient.connect).mockResolvedValue(undefined);
  vi.mocked(BleClient.getServices).mockResolvedValue([{ uuid: candidate.serviceUuid, characteristics: [] }]);
  vi.mocked(BleClient.disconnect).mockResolvedValue(undefined);
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllTimers(); vi.useRealTimers(); });

describe('WiFiProv discovery ownership', () => {
  it('keeps the scanner lease during service refresh and closes preflight before SDK connection', async () => {
    const page = fixture(), close = deferred(), release = vi.fn();
    vi.mocked(bleScanner.acquireExclusive).mockResolvedValue(release);
    vi.mocked(BleClient.disconnect).mockReturnValue(close.promise);
    const pending = page.selectBleDevice(candidate); await turn();
    expect(BleClient.getServices).toHaveBeenCalledOnce();
    expect(WiFiProv.selectDevice).not.toHaveBeenCalled(); expect(release).not.toHaveBeenCalled();
    close.resolve(); await pending;
    expect(WiFiProv.selectDevice).toHaveBeenCalledExactlyOnceWith({ id: candidate.id, security: 1 });
    page.ngOnDestroy(); await (page as any).releasePlugin();
    expect(release).toHaveBeenCalledOnce();
  });

  it('refuses SDK handoff and lease release when preflight GATT close is uncertain', async () => {
    const page = fixture(), release = vi.fn();
    vi.mocked(bleScanner.acquireExclusive).mockResolvedValue(release);
    vi.mocked(BleClient.disconnect).mockRejectedValue(Error('native close failed'));
    await page.selectBleDevice(candidate);
    expect(page.statusMessage).toContain('WIFI_PROV_GATT_CLOSE_FAILED');
    expect(WiFiProv.selectDevice).not.toHaveBeenCalled();
    page.ngOnDestroy(); await expect((page as any).releasePlugin()).rejects.toThrow('BLE_SCAN_CLOSE_FAILED');
    expect(release).not.toHaveBeenCalled();
  });

  it('does not start an SDK connection after leaving during preflight', async () => {
    const page = fixture(), connect = deferred(), release = vi.fn();
    vi.mocked(bleScanner.acquireExclusive).mockResolvedValue(release);
    vi.mocked(BleClient.connect).mockReturnValue(connect.promise);
    const pending = page.selectBleDevice(candidate); await turn();
    page.ionViewWillLeave(); await turn(); expect(release).not.toHaveBeenCalled();
    connect.resolve(); await pending; await (page as any).releasePlugin();
    expect(BleClient.disconnect).toHaveBeenCalledOnce(); expect(WiFiProv.selectDevice).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });

  it('drains a pending SoftAP connection on leave and ignores repeated connect requests', async () => {
    const page = fixture(), connection = deferred(), release = vi.fn();
    vi.mocked(bleScanner.acquireExclusive).mockResolvedValue(release);
    vi.mocked(WiFiProv.connect).mockImplementation(async () => { await connection.promise; return { connected: true } as any; });
    page.transport = 'softap'; page.deviceName = 'BLINKER_TEST';
    const pending = page.connectSoftAp(); await turn();
    await page.connectSoftAp(); expect(WiFiProv.createDevice).toHaveBeenCalledOnce();
    page.ionViewWillLeave(); await turn();
    expect(WiFiProv.clearState).not.toHaveBeenCalled(); expect(release).not.toHaveBeenCalled();
    connection.resolve(); await pending; await (page as any).releasePlugin();
    expect(WiFiProv.scanWifiNetworks).not.toHaveBeenCalled(); expect(release).toHaveBeenCalledOnce();
  });

  it('keeps the lease until a pending device WiFi scan finishes after leaving', async () => {
    const page = fixture(), scan = deferred(), release = vi.fn();
    vi.mocked(bleScanner.acquireExclusive).mockResolvedValue(release);
    vi.mocked(WiFiProv.scanWifiNetworks).mockImplementation(async () => { await scan.promise; return { networks: [] }; });
    const pending = page.connectSoftAp(); await turn();
    expect(WiFiProv.scanWifiNetworks).toHaveBeenCalledOnce();
    page.ionViewWillLeave(); await turn(); expect(release).not.toHaveBeenCalled();
    scan.resolve(); await pending; await (page as any).releasePlugin();
    expect(release).toHaveBeenCalledOnce();
  });

  it('releases on Ionic leave and reacquires fresh ownership when the cached page returns', async () => {
    const page = fixture(), release = vi.fn();
    vi.spyOn(page as any, 'loadReconfigureContext').mockReturnValue(true);
    vi.mocked(bleScanner.acquireExclusive).mockResolvedValue(release);
    await page.startBleScan(); page.ionViewWillLeave(); await (page as any).releasePlugin();
    expect(release).toHaveBeenCalledOnce();
    await page.ionViewWillEnter(); await page.startBleScan();
    expect(bleScanner.acquireExclusive).toHaveBeenCalledTimes(2);
    expect(WiFiProv.addListener).toHaveBeenCalledTimes(5);
    expect(WiFiProv.startBleScan).toHaveBeenCalledTimes(2);
    page.ngOnDestroy(); await (page as any).releasePlugin();
  });

  it('does not revive a cached page if it leaves again while cleanup is pending', async () => {
    const page = fixture(), clear = deferred();
    vi.mocked(WiFiProv.clearState).mockReturnValue(clear.promise);
    page.ionViewWillLeave(); const entering = page.ionViewWillEnter();
    page.ionViewWillLeave(); clear.resolve(); await entering;
    await page.startBleScan(); expect(WiFiProv.startBleScan).not.toHaveBeenCalled();
  });

  it('keeps uncertain cleanup fenced on reentry and allows only an explicit cleanup retry', async () => {
    const page = fixture();
    vi.mocked(WiFiProv.clearState).mockRejectedValue(Error('native cleanup failed'));
    page.ionViewWillLeave(); await page.ionViewWillEnter();
    await page.connectSoftAp(); expect(WiFiProv.createDevice).not.toHaveBeenCalled();
    expect(page.statusMessage).toContain('BLE_SCAN_CLOSE_FAILED');
    vi.mocked(WiFiProv.clearState).mockResolvedValue(undefined);
    vi.mocked(bleScanner.acquireExclusive).mockResolvedValue(vi.fn());
    await page.startOver(); await page.connectSoftAp();
    expect(WiFiProv.createDevice).toHaveBeenCalledOnce();
    page.ngOnDestroy(); await (page as any).releasePlugin();
  });

  it('keeps late scan errors out of a newer connection but reports failures owned by the active operation', async () => {
    const page = fixture(), handlers: Record<string, (event: any) => void> = {};
    vi.mocked(WiFiProv.addListener).mockImplementation(async (name: any, listener: any) => {
      handlers[name] = listener; return { remove: vi.fn() };
    });
    await (page as any).bindPluginEvents(); await page.stopBleScan(); page.phase = 'connecting';
    handlers['bleScanState']({ state: 'failed', message: 'BLE_SCAN_CANCELLED' });
    handlers['error']({ operation: 'startBleScan', message: 'BLE_SCAN_CANCELLED' });
    expect(page.phase).toBe('connecting');
    const connectionStatus = page.statusMessage;
    handlers['error']({ operation: 'startBleScan', message: 'BLE_SCAN_BUSY' });
    expect(page.phase).toBe('connecting');
    expect(page.statusMessage).toBe(connectionStatus);
    handlers['error']({ operation: 'connect', message: 'CONNECTION_FAILED' });
    expect(page.phase).toBe('error'); expect(page.statusMessage).toBe('CONNECTION_FAILED');

    await page.startBleScan();
    expect(page.phase).toBe('scanning');
    handlers['error']({ operation: 'startBleScan', message: 'BLE_SCAN_BUSY' });
    expect(page.phase).toBe('error'); expect(page.statusMessage).toBe('BLE_SCAN_BUSY');
    await page.stopBleScan();
  });

  it('waits for the central scanner, reuses the page lease, and releases after native close', async () => {
    const drain = deferred(), release = vi.fn(), closed = deferred(), page = fixture();
    vi.mocked(bleScanner.acquireExclusive).mockImplementation(async () => { await drain.promise; return release; });
    const start = page.startBleScan(); await turn();
    expect(WiFiProv.startBleScan).not.toHaveBeenCalled();
    await page.startBleScan(); expect(bleScanner.acquireExclusive).toHaveBeenCalledOnce();
    drain.resolve(); await start; await page.stopBleScan(); await page.startBleScan();
    expect(bleScanner.acquireExclusive).toHaveBeenCalledOnce(); expect(WiFiProv.startBleScan).toHaveBeenCalledTimes(2);
    vi.mocked(WiFiProv.clearState).mockReturnValue(closed.promise);
    page.ngOnDestroy(); await turn(); expect(release).not.toHaveBeenCalled();
    closed.resolve(); await (page as any).releasePlugin(); expect(release).toHaveBeenCalledOnce();
  });

  it('leaving during acquisition never starts WiFiProv and returns the late lease', async () => {
    const drain = deferred(), release = vi.fn(), page = fixture();
    vi.mocked(bleScanner.acquireExclusive).mockImplementation(async () => { await drain.promise; return release; });
    const start = page.startBleScan(); await turn(); page.ngOnDestroy(); drain.resolve();
    await start; await (page as any).releasePlugin();
    expect(WiFiProv.startBleScan).not.toHaveBeenCalled(); expect(release).toHaveBeenCalledOnce();
  });

  it('leaving during SDK start drains it before stop and release, without a late timer', async () => {
    const started = deferred(), release = vi.fn(), page = fixture();
    vi.mocked(bleScanner.acquireExclusive).mockResolvedValue(release);
    vi.mocked(WiFiProv.startBleScan).mockImplementation(async () => { await started.promise; return { started: true }; });
    const start = page.startBleScan(); await turn(); page.ngOnDestroy(); await turn();
    expect(WiFiProv.stopBleScan).not.toHaveBeenCalled(); expect(release).not.toHaveBeenCalled();
    started.resolve(); await start; await (page as any).releasePlugin();
    expect(WiFiProv.stopBleScan).toHaveBeenCalledOnce(); expect(release).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uncertain native close never releases ownership to Presence or Direct', async () => {
    const release = vi.fn(), page = fixture();
    vi.mocked(bleScanner.acquireExclusive).mockResolvedValue(release);
    await page.startBleScan();
    vi.mocked(WiFiProv.clearState).mockRejectedValue(Error('SDK'));
    page.ngOnDestroy(); await expect((page as any).releasePlugin()).rejects.toThrow('BLE_SCAN_CLOSE_FAILED');
    expect(release).not.toHaveBeenCalled();
  });

  it('permission denial never acquires the scanner', async () => {
    const page = fixture(); vi.mocked(WiFiProv.requestPermissions).mockResolvedValue({ bluetooth: 'denied' } as any);
    await page.startBleScan(); expect(page.phase).toBe('error');
    expect(bleScanner.acquireExclusive).not.toHaveBeenCalled(); expect(WiFiProv.startBleScan).not.toHaveBeenCalled();
  });

  it('leaving during permissions prevents late acquisition and SDK start', async () => {
    const permission = deferred(), page = fixture();
    vi.mocked(WiFiProv.requestPermissions).mockImplementation(async () => { await permission.promise; return {} as any; });
    const start = page.startBleScan(); await turn(); page.ngOnDestroy(); permission.resolve(); await start;
    await (page as any).releasePlugin();
    expect(bleScanner.acquireExclusive).not.toHaveBeenCalled(); expect(WiFiProv.startBleScan).not.toHaveBeenCalled();
  });
});
