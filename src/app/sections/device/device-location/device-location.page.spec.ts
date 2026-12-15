import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { ActionSheetController } from '@ionic/angular';
import { NavController, provideIonicAngular } from '@ionic/angular/standalone';
import * as L from 'leaflet';
import { Subject } from 'rxjs';
import { BlinkerDevice } from 'src/app/core/model/device.model';
import { DataService } from 'src/app/core/services/data.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { NoticeService } from 'src/app/core/services/notice.service';
import { ThirdPartyServicesService } from 'src/app/core/services/third-party-services.service';
import { WidgetMapComponent } from 'src/app/device/layouter2/widgets/widget-map/widget-map.component';
import { DeviceLocationPage } from './device-location.page';

vi.mock('leaflet', async (importOriginal) => Object.assign({}, await importOriginal<typeof import('leaflet')>(), {
  map: vi.fn(), tileLayer: vi.fn(), marker: vi.fn(), icon: vi.fn(),
}));

describe('DeviceLocationPage actual template and map component', () => {
  let fixture: ComponentFixture<DeviceLocationPage>;
  let page: DeviceLocationPage;
  let device: BlinkerDevice;
  let layers: L.TileLayer[];
  let maps: { remove: ReturnType<typeof vi.fn>; invalidateSize: ReturnType<typeof vi.fn> }[];
  const getter = vi.fn();
  const save = vi.fn();
  const navigate = vi.fn();
  const toast = vi.fn();

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    getter.mockReturnValue({ provider: 'tianditu', key: 'synthetic-only-not-a-credential' });
    save.mockResolvedValue(true);
    device = {
      deviceName: 'fixture', config: { broker: '', mode: '', customName: 'Fixture', position: { location: [121, 31], address: 'saved' } },
      data: {}, storage: {}, subject: new Subject(),
    };
    layers = [];
    maps = [];
    vi.mocked(L.map).mockImplementation(() => {
      const map = { remove: vi.fn(), invalidateSize: vi.fn() };
      maps.push(map);
      return map as unknown as L.Map;
    });
    vi.mocked(L.marker).mockImplementation(() => {
      const marker = { addTo: vi.fn(), bindPopup: vi.fn() };
      marker.addTo.mockReturnValue(marker);
      return marker as unknown as L.Marker;
    });
    vi.mocked(L.tileLayer).mockImplementation(() => {
      const layer = new L.TileLayer('');
      vi.spyOn(layer, 'addTo').mockReturnValue(layer);
      Object.assign(layer, { _map: { _fadeAnimated: false }, _tiles: {}, _pruneTiles: vi.fn() });
      layers.push(layer);
      return layer;
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 360, bottom: 280, width: 360, height: 280, toJSON() {},
    });
    await TestBed.configureTestingModule({
      imports: [DeviceLocationPage],
      providers: [
        provideIonicAngular(), provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: new Map([['id', 'fixture']]) } } },
        { provide: DataService, useValue: { device: { dict: { fixture: device } }, userDataLoader: new Subject() } },
        { provide: DeviceService, useValue: { saveDeviceConfig: save } },
        { provide: NoticeService, useValue: { showToast: toast } },
        { provide: ThirdPartyServicesService, useValue: { getActiveGeolocationService: getter } },
        { provide: NavController, useValue: { navigateForward: navigate, back: vi.fn(), canGoBack: () => true } },
        { provide: ActionSheetController, useValue: {} },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(DeviceLocationPage);
    page = fixture.componentInstance;
  });

  afterEach(() => {
    fixture?.destroy();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function renderPreview(): Promise<void> {
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(300);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(100);
    fixture.detectChanges();
  }
  function child(): WidgetMapComponent {
    return fixture.debugElement.query(By.directive(WidgetMapComponent)).componentInstance;
  }
  function complete(layer: L.TileLayer, success: boolean): void {
    // Exercise real GridLayer completion/Evented dispatch; never assign an image URL.
    const internal = layer as any;
    const coords = Object.assign(L.point(0, 0), { z: 10 });
    const el = document.createElement('img');
    internal._tiles['0:0:10'] = { el, coords };
    internal._loading = true;
    internal._tileReady(coords, success ? null : new Error('synthetic'), el);
    fixture.detectChanges();
  }

  it('renders missing configuration and the normal settings route, not a fake grid', async () => {
    getter.mockReturnValue(null);
    await renderPreview();
    expect(fixture.nativeElement.textContent).toContain('未配置地图 API Key');
    expect(fixture.nativeElement.querySelector('.map-grid')).toBeNull();
    expect(L.map).not.toHaveBeenCalled();
    fixture.nativeElement.querySelector('[aria-label="配置地图 API Key"]').click();
    expect(navigate).toHaveBeenCalledWith('/third-party-services');
    expect(save).not.toHaveBeenCalled();
  });

  it('passes a detached valid draft to the actual map and keeps saving explicit', async () => {
    await renderPreview();
    expect(child().device).not.toBe(device);
    expect(child().device.config.position).not.toBe(device.config.position);
    expect(L.map).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ center: [31, 121] }));
    expect(vi.mocked(L.tileLayer).mock.calls[0][0]).toContain('/vec_w/wmts?');
    fixture.nativeElement.querySelectorAll('.preset-list button')[1].click();
    await renderPreview();
    expect(child().device.config.position.location).toEqual([121.4737, 31.2304]);
    expect(device.config.position.location).toEqual([121, 31]);
    expect(device.config.position.address).toBe('saved');
    expect(save).not.toHaveBeenCalled();
    fixture.nativeElement.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await Promise.resolve();
    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith(device, { position: { location: [121.4737, 31.2304], address: 'saved' } });
  });

  it.each(['input', 'preset'])('keeps draft B after deferred save A succeeds (%s)', async (edit) => {
    await renderPreview();
    fixture.nativeElement.querySelectorAll('.preset-list button')[1].click();
    await renderPreview();
    const submitted = [page.longitude, page.latitude];
    let resolveSave!: (saved: boolean) => void;
    save.mockReturnValueOnce(new Promise<boolean>((resolve) => { resolveSave = resolve; }));
    const submit = vi.spyOn(page, 'saveGeolocation');
    fixture.nativeElement.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    const pending = submit.mock.results[0].value as Promise<void>;
    expect(save).toHaveBeenCalledWith(device, { position: { location: submitted, address: 'saved' } });
    expect(page.saving).toBe(true);

    if (edit === 'input') {
      const input: HTMLInputElement = fixture.nativeElement.querySelector('[name="longitude"]');
      input.value = '122.25';
      input.dispatchEvent(new Event('input'));
    } else {
      fixture.nativeElement.querySelectorAll('.preset-list button')[2].click();
    }
    await renderPreview();
    const draft = [page.longitude, page.latitude];
    expect(draft).not.toEqual(submitted);
    resolveSave(true);
    await pending;
    fixture.detectChanges();

    expect(device.config.position.location).toEqual(submitted);
    expect([page.savedLongitude, page.savedLatitude]).toEqual(submitted);
    expect([page.longitude, page.latitude]).toEqual(draft);
    expect(child().device.config.position.location).toEqual(draft);
    expect(page.hasChanges).toBe(true);
    expect(page.saving).toBe(false);
    expect(fixture.nativeElement.querySelector('.coordinate-badge').textContent).toContain('未保存');
    expect(fixture.nativeElement.querySelector('button[type="submit"]').disabled).toBe(false);
    expect(save).toHaveBeenCalledOnce();
  });

  it('ignores a deferred save after userDataLoader replaces the device at the same id', async () => {
    await renderPreview();
    fixture.nativeElement.querySelectorAll('.preset-list button')[1].click();
    await renderPreview();
    let resolveSave!: (saved: boolean) => void;
    save.mockReturnValueOnce(new Promise<boolean>((resolve) => { resolveSave = resolve; }));
    const pending = page.saveGeolocation();
    const replacement = { ...device, config: { ...device.config, position: { location: [104, 30], address: 'replacement' } } };
    const data = TestBed.inject(DataService);
    data.device.dict['fixture'] = replacement;
    data.userDataLoader.next(true);
    await renderPreview();
    expect(page.device).toBe(replacement);
    resolveSave(true);
    await pending;
    fixture.detectChanges();

    expect(replacement.config.position).toEqual({ location: [104, 30], address: 'replacement' });
    expect(device.config.position).toEqual({ location: [121, 31], address: 'saved' });
    expect([page.longitude, page.latitude, page.savedLongitude, page.savedLatitude]).toEqual([104, 30, 104, 30]);
    expect(child().device.config.position.location).toEqual([104, 30]);
    expect(page.saving).toBe(false);
    expect(toast).not.toHaveBeenCalled();
  });

  it('ignores a deferred save after the page id changes', async () => {
    await renderPreview();
    fixture.nativeElement.querySelectorAll('.preset-list button')[1].click();
    await renderPreview();
    let resolveSave!: (saved: boolean) => void;
    save.mockReturnValueOnce(new Promise<boolean>((resolve) => { resolveSave = resolve; }));
    const pending = page.saveGeolocation();
    page.id = 'different-page-device';
    resolveSave(true);
    await pending;
    expect(device.config.position.location).toEqual([121, 31]);
    expect([page.savedLongitude, page.savedLatitude]).toEqual([121, 31]);
    expect(page.saving).toBe(false);
    expect(toast).not.toHaveBeenCalled();
  });

  it('updates through the real numeric input binding and rejects empty/out-of-range drafts', async () => {
    await renderPreview();
    const input: HTMLInputElement = fixture.nativeElement.querySelector('[name="longitude"]');
    input.value = '122.25'; input.dispatchEvent(new Event('input')); await renderPreview();
    expect(child().longitude).toBe(122.25);
    input.value = ''; input.dispatchEvent(new Event('input')); await renderPreview();
    expect(fixture.debugElement.query(By.directive(WidgetMapComponent))).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('请输入有效经纬度');
    expect(fixture.nativeElement.querySelector('.preview-retry').disabled).toBe(true);
    input.value = '181'; input.dispatchEvent(new Event('input')); await renderPreview();
    expect(page.coordinatesValid).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(device.config.position.location).toEqual([121, 31]);
  });

  it('never reports ready on failed tiles or an empty load event, and can retry safely', async () => {
    await renderPreview();
    const oldChild = child(); const oldLayer = layers[0];
    complete(oldLayer, false);
    expect(oldChild.mapState).toBe('error');
    expect(fixture.nativeElement.textContent).toContain('天地图加载失败');
    expect(fixture.nativeElement.textContent).not.toContain('synthetic-only-not-a-credential');
    fixture.nativeElement.querySelector('.preview-retry').click(); await renderPreview();
    expect(getter).toHaveBeenCalledTimes(2);
    expect(maps[0].remove).toHaveBeenCalledOnce();
    oldLayer.fire('tileload'); fixture.detectChanges();
    expect(child().mapState).toBe('loading');
    layers[2].fire('load'); fixture.detectChanges();
    expect(child().mapState).toBe('error');
    complete(layers[2], true);
    expect(child().mapState).toBe('ready');
    expect(fixture.nativeElement.querySelector('.map-status')).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

  it('shows a bounded loading error and tears down cached-page previews on leave', async () => {
    await renderPreview();
    vi.advanceTimersByTime(12000); fixture.detectChanges();
    expect(child().mapState).toBe('error');
    expect(fixture.nativeElement.textContent).toContain('加载超时');
    page.ionViewWillLeave(); fixture.detectChanges();
    expect(maps[0].remove).toHaveBeenCalledOnce();
    page.refreshMapPreview(); await renderPreview();
    expect(fixture.debugElement.query(By.directive(WidgetMapComponent))).toBeNull();
    getter.mockReturnValue(null);
    page.ionViewDidEnter(); await renderPreview();
    expect(child().mapState).toBe('missing-key');
    expect(save).not.toHaveBeenCalled();
  });

  it('marks the empty-device fallback as test coordinates without persisting them', async () => {
    delete device.config.position;
    await renderPreview();
    expect(page.usingTestData).toBe(true);
    expect(child().device.config.position.location).toEqual([120.1551, 30.2741]);
    expect(device.config.position).toBeUndefined();
    expect(page.hasChanges).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });
});
