import { HttpClient, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { Capacitor } from '@capacitor/core';
import { NavController } from '@ionic/angular/standalone';
import { Subject } from 'rxjs';
import { API } from '../../../configs/api.config';
import { BlinkerDevice } from '../../../core/model/device.model';
import { DataService } from '../../../core/services/data.service';
import { DeviceService } from '../../../core/services/device.service';
import { NoticeService } from '../../../core/services/notice.service';
import { DeviceUpdatePage } from './device-update';

describe('DeviceUpdatePage firmware ownership and real metadata', () => {
  const id = 'synthetic-firmware-device';
  let data: DataService;
  let service: DeviceService;
  let http: HttpTestingController;
  let fixture: ComponentFixture<DeviceUpdatePage>;
  let page: DeviceUpdatePage;
  let notices: { showToast: ReturnType<typeof vi.fn> };
  let ui: { connect: ReturnType<typeof vi.fn>; sendCommand: ReturnType<typeof vi.fn>;
    watchState: ReturnType<typeof vi.fn>; watchEvents: ReturnType<typeof vi.fn> };
  const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  const makeDevice = (version: unknown = undefined, preview = false): BlinkerDevice => ({
    id, deviceName: id, config: { mode: 'bbp2', broker: '', isPreview: preview },
    data: { version, enable: true }, storage: {}, subject: new Subject(),
  } as BlinkerDevice);

  function mount(device: BlinkerDevice) {
    data.device = { list: [id], dict: { [id]: device } };
    fixture = TestBed.createComponent(DeviceUpdatePage);
    page = fixture.componentInstance;
    fixture.detectChanges();
  }

  function render() {
    if (fixture.componentRef.hostView.destroyed) return;
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
  }

  async function reply(state = 0, version: string | null = '2.0.0', checkVersion = true) {
    http.expectOne(request => request.url === API.DEVICE.OTA_STATE).flush({ message: 1000, detail: { upgradeData: { step: state } } });
    if (checkVersion) http.expectOne(request => request.url === API.DEVICE.NEW_VERSION)
      .flush({ message: 1000, detail: { version, description: 'Synthetic release' } });
    else http.expectNone(request => request.url === API.DEVICE.NEW_VERSION);
    await tick();
    render();
  }

  function unavailable() {
    render();
    expect(page.usingTestData).toBe(false);
    expect(page.canUpdate).toBe(false);
    expect(page.isWorking).toBe(false);
    const text = fixture.nativeElement.textContent;
    expect(text).not.toMatch(/1\.4\.2|1\.6\.0|优化设备连接稳定性|固件更新完成|已是最新版本/);
    expect(fixture.nativeElement.querySelector('.success-action')).toBeNull();
    expect(fixture.nativeElement.querySelector('.update-progress')).toBeNull();
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    localStorage.clear(); sessionStorage.clear();
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('REAL_NETWORK_FORBIDDEN'); });
    vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => { throw new Error('REAL_NETWORK_FORBIDDEN'); });
    notices = { showToast: vi.fn().mockResolvedValue(undefined) };
    ui = { connect: vi.fn(), sendCommand: vi.fn().mockResolvedValue(undefined),
      watchState: vi.fn(() => new Subject()), watchEvents: vi.fn(() => new Subject()) };
    TestBed.configureTestingModule({ imports: [DeviceUpdatePage], providers: [
      DataService, provideHttpClient(), provideHttpClientTesting(),
      { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id }) } } },
      { provide: NoticeService, useValue: notices },
      { provide: NavController, useValue: { navigateBack: vi.fn() } },
      { provide: DeviceService, useFactory: (client: HttpClient, store: DataService) =>
        new DeviceService(client, {} as never, store, {} as never, {} as never, {} as never,
          notices as never, {} as never, ui as never, {} as never), deps: [HttpClient, DataService] },
    ] });
    // Keep the actual page template; Ionic shell elements have no native/UI side effects here.
    TestBed.overrideComponent(DeviceUpdatePage, { set: { imports: [], schemas: [NO_ERRORS_SCHEMA] } });
    data = TestBed.inject(DataService);
    await data.setAuthData({ accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh',
      tokenType: 'bearer', uuid: 'synthetic-owner' });
    service = TestBed.inject(DeviceService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(async () => {
    fixture?.destroy();
    // Drain only known in-memory requests when an old-source assertion fails early.
    for (const request of http.match(() => true)) {
      expect([API.DEVICE.OTA_STATE, API.DEVICE.NEW_VERSION]).toContain(request.request.url);
      expect(request.request.method).toBe('GET');
      request.flush({ code: 1, message: 'Not found' }, { status: 404, statusText: 'Not Found' });
    }
    await tick();
    http.verify();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(XMLHttpRequest.prototype.send).not.toHaveBeenCalled();
    expect(ui.connect).not.toHaveBeenCalled();
    vi.clearAllTimers(); vi.useRealTimers();
    TestBed.resetTestingModule(); vi.restoreAllMocks();
  });

  it.each([undefined, null, '', '   ', '0.0.0', 142, {}])('never invents real firmware metadata for %j', async version => {
    const device = makeDevice(version); device.data.upgradeData = { step: 100 };
    mount(device);
    unavailable();
    page.updateDevice();
    await vi.advanceTimersByTimeAsync(8000);
    expect(ui.sendCommand).not.toHaveBeenCalled();
    expect(page.progress).toBe(0);
  });

  it.each([-2, -1] as const)('does not let negative state %s bypass missing-version admission', async state => {
    mount(makeDevice()); page.updateState = state;
    page.updateDevice(); await vi.advanceTimersByTimeAsync(8000);
    unavailable(); expect(page.progress).toBe(0);
    expect(ui.sendCommand).not.toHaveBeenCalled();
  });

  it('requires explicit boolean preview, not a truthy marker', () => {
    const device = makeDevice(); device.config.isPreview = 'true' as never;
    mount(device); unavailable();
  });

  it('keeps the explicit preview simulation and default metadata', async () => {
    const device = makeDevice(undefined, true); mount(device);
    expect(page.currentVersion).toBe('1.4.2'); expect(page.latestVersion).toBe('1.6.0');
    page.updateDevice(); await vi.advanceTimersByTimeAsync(8000);
    expect(page.updateState).toBe(100); expect(device.data.version).toBe('1.6.0');
    expect(page.progress).toBe(100); expect(ui.sendCommand).not.toHaveBeenCalled();
    http.expectNone(() => true);
  });

  it('keeps real version, legacy GETs, upgrade command and polled success', async () => {
    const device = makeDevice('1.0.0'); mount(device); await reply();
    expect(page.usingTestData).toBe(false); expect(page.canUpdate).toBe(true);
    page.updateDevice(); await tick();
    expect(ui.sendCommand).toHaveBeenCalledExactlyOnceWith(id, 'upgrade', true);
    expect(page.updateState).toBe(1); expect(page.progress).toBe(0);
    await vi.advanceTimersByTimeAsync(9000); await reply(100, null, false);
    expect(page.updateState).toBe(100); expect(device.data.upgradeData.step).toBe(100);
    expect(device.data.version).toBe('1.0.0');
    expect(page.stateMeta.title).toBe('固件更新完成');
  });

  it.each(['1.0.0', null])('keeps an acknowledged no-update response (%s)', async latest => {
    mount(makeDevice('1.0.0')); await reply(0, latest);
    expect(page.stateMeta.title).toBe('已是最新版本'); expect(page.canUpdate).toBe(false);
    expect(page.latestVersion).not.toBe('1.6.0');
  });

  it.each(['404', 'undefined'])('does not call failed legacy checks %s up-to-date', async failure => {
    mount(makeDevice('1.0.0'));
    for (const request of http.match(() => true)) {
      if (failure === '404') request.flush({ code: 1, message: 'Not found' }, { status: 404, statusText: 'Not Found' });
      else request.flush({ message: 1000, detail: { upgradeData: {}, version: undefined } });
    }
    await tick(); unavailable(); page.updateDevice();
    expect(ui.sendCommand).not.toHaveBeenCalled(); expect(page.checking).toBe(false);
  });

  it('contains refresh rejection and synchronous check failures', async () => {
    mount(makeDevice('1.0.0')); await reply();
    vi.spyOn(service, 'checkDeviceUpdate').mockRejectedValueOnce(new Error('synthetic rejection'));
    await expect(page.refreshStatus()).resolves.toBeUndefined(); unavailable();
    vi.mocked(service.checkDeviceUpdate).mockImplementationOnce(() => { throw new Error('synthetic throw'); });
    await expect(page.refreshStatus()).resolves.toBeUndefined(); unavailable();
  });

  it.each(['replace', 'remove', 'preview-flag', 'destroy'])('retires simulation on %s', async change => {
    const old = makeDevice(undefined, true); mount(old); page.updateDevice();
    await vi.advanceTimersByTimeAsync(350);
    const next = makeDevice();
    if (change === 'replace') data.device.dict[id] = next;
    else if (change === 'remove') delete data.device.dict[id];
    else if (change === 'preview-flag') old.config.isPreview = false;
    else fixture.destroy();
    if (change !== 'destroy') data.deviceDataLoader.next(true);
    await vi.advanceTimersByTimeAsync(8000);
    expect(old.data.version).toBeUndefined(); expect(next.data.version).toBeUndefined();
    expect(next.data.upgradeData).toBeUndefined(); expect(page.progress).not.toBe(100);
    if (change !== 'destroy') expect(page.usingTestData).toBe(false);
  });

  it.each(['replace', 'remove', 'version', 'destroy'])('ignores a late real refresh after %s', async change => {
    const old = makeDevice('1.0.0'); mount(old);
    const next = makeDevice();
    if (change === 'replace') data.device.dict[id] = next;
    else if (change === 'remove') delete data.device.dict[id];
    else if (change === 'version') old.data.version = undefined;
    else fixture.destroy();
    if (change !== 'destroy') data.deviceDataLoader.next(true);
    await reply(100);
    expect(next.data.upgradeData).toBeUndefined(); expect(old.data.upgradeData).toBeUndefined();
    expect(page.updateState).not.toBe(100);
  });

  it('ignores a late poll after replacement, even before a directory notification', async () => {
    const old = makeDevice('1.0.0'); mount(old); await reply();
    page.updateDevice(); await vi.advanceTimersByTimeAsync(9000);
    const next = makeDevice(); data.device.dict[id] = next;
    await reply(100, null, false);
    expect(next.data.upgradeData).toBeUndefined(); expect(old.data.upgradeData.step).toBe(1);
    expect(page.stateMeta.title).not.toBe('固件更新完成');
    expect(notices.showToast).not.toHaveBeenCalled();
  });

  it('contains polling rejection without claiming success or leaving unhandled promises', async () => {
    mount(makeDevice('1.0.0')); await reply(); page.updateDevice();
    vi.spyOn(service, 'checkDeviceUpdate').mockRejectedValue(new Error('synthetic rejection'));
    await vi.advanceTimersByTimeAsync(9000);
    unavailable(); expect(page.updateState).not.toBe(100);
  });

  it('stops a real retry when a previously valid version is invalidated', async () => {
    const device = makeDevice('1.0.0'); mount(device); await reply(-1);
    device.data.version = undefined;
    page.updateDevice(); await tick();
    expect(ui.sendCommand).not.toHaveBeenCalled(); unavailable();
  });

  it('does not let the real version service mutate metadata after the owner version changes', async () => {
    const device = makeDevice('1.0.0'); mount(device);
    const oldState = http.expectOne(request => request.url === API.DEVICE.OTA_STATE);
    const oldVersion = http.expectOne(request => request.url === API.DEVICE.NEW_VERSION);
    device.data.version = '2.0.0'; device.subject.next({ key: 'version' });
    await reply(0, '3.0.0');
    oldVersion.flush({ message: 1000, detail: { version: '1.5.0', description: 'Old release' } });
    oldState.flush({ message: 1000, detail: { upgradeData: { step: 100 } } });
    await tick(); render();
    expect(device.data.newVersion).toBe('3.0.0');
    expect(device.data.newVersionDescription).toBe('Synthetic release');
    expect(page.updateState).toBe(0); expect(page.canUpdate).toBe(true);
  });

  it.each([-2, -1])('keeps valid real retry state %s on the command path', async state => {
    mount(makeDevice('1.0.0')); await reply(state);
    page.updateDevice(); await tick();
    expect(ui.sendCommand).toHaveBeenCalledExactlyOnceWith(id, 'upgrade', true);
    expect(page.usingTestData).toBe(false); expect(page.updateState).toBe(1);
  });

  it.each([
    { cached: null, outcome: '404' },
    { cached: null, outcome: 'undefined' },
    { cached: '1.0.0', outcome: '404' },
    { cached: '2.0.0', outcome: 'undefined' },
    { cached: null, outcome: 'success' },
    { cached: '1.0.0', outcome: 'success' },
  ])('requeries legacy version metadata with $cached cached and $outcome response', async ({ cached, outcome }) => {
    const device = makeDevice('1.0.0'); mount(device); await reply(0, cached);
    const before = { version: device.data.newVersion, description: device.data.newVersionDescription,
      newer: device.data.hasNewVersion };
    expect(before.version).toBe(cached);
    const refreshing = page.refreshStatus();
    expect({ version: device.data.newVersion, description: device.data.newVersionDescription,
      newer: device.data.hasNewVersion }).toEqual(before);
    http.expectOne(request => request.url === API.DEVICE.OTA_STATE)
      .flush({ message: 1000, detail: { upgradeData: { step: 0 } } });
    const versionRequest = http.expectOne(request => request.url === API.DEVICE.NEW_VERSION);
    expect(versionRequest.request.method).toBe('GET');
    if (outcome === '404') versionRequest.flush({ code: 1, message: 'Not found' }, { status: 404, statusText: 'Not Found' });
    else versionRequest.flush({ message: 1000, detail: {
      version: outcome === 'success' ? '3.0.0' : undefined, description: 'Fresh release',
    } });
    await refreshing; await tick(); render();
    if (outcome === 'success') {
      expect(device.data.newVersion).toBe('3.0.0');
      expect(device.data.newVersionDescription).toBe('Fresh release');
      expect(device.data.hasNewVersion).toBe(true); expect(page.canUpdate).toBe(true);
    } else {
      unavailable(); expect(page.stateMeta.title).toBe('更新状态未确认');
      expect({ version: device.data.newVersion, description: device.data.newVersionDescription,
        newer: device.data.hasNewVersion }).toEqual(before);
    }
    expect(page.checking).toBe(false); expect(ui.sendCommand).not.toHaveBeenCalled();
  });
});
