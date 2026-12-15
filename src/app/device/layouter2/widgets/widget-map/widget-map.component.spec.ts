import { ElementRef } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActionSheetController } from '@ionic/angular';
import { NavController } from '@ionic/angular/standalone';
import * as L from 'leaflet';
import { BehaviorSubject } from 'rxjs';
import { API } from 'src/app/configs/api.config';
import { AppVisibilityService } from 'src/app/core/services/app-visibility.service';
import { DataService } from 'src/app/core/services/data.service';
import { GatewayMapsService } from 'src/app/core/services/gateway-maps.service';
import { ThirdPartyServicesService } from 'src/app/core/services/third-party-services.service';
import { WidgetMapComponent } from './widget-map.component';

vi.mock('@ionic/angular', () => ({ ActionSheetController: class {} }));
vi.mock('@ionic/angular/standalone', () => ({ NavController: class {} }));
vi.mock('leaflet', async (importOriginal) => {
  const actual = await importOriginal<typeof import('leaflet')>();
  return Object.assign({}, actual, {
    map: vi.fn(),
    tileLayer: vi.fn(),
    marker: vi.fn(),
    icon: vi.fn(),
  });
});

describe('WidgetMapComponent tile settlement and initialization', () => {
  let fixture: ComponentFixture<WidgetMapComponent>;
  let component: WidgetMapComponent;
  let layers: L.TileLayer[];
  let mapPort: { remove: ReturnType<typeof vi.fn>; invalidateSize: ReturnType<typeof vi.fn> };
  let markerPort: { addTo: ReturnType<typeof vi.fn>; bindPopup: ReturnType<typeof vi.fn> };
  let localService: { provider: string; key: string } | null;
  let http: HttpTestingController;
  let visible: BehaviorSubject<boolean>;

  // Real TileLayer/GridLayer completion and Evented dispatch; no image src,
  // network, real Map layout, provider key lookup, or marker image loading.
  function layerPort(): L.TileLayer {
    const layer = new L.TileLayer('');
    vi.spyOn(layer, 'addTo').mockReturnValue(layer);
    Object.assign(layer, {
      _map: { _fadeAnimated: false },
      _tiles: {},
      _pruneTiles: vi.fn(),
    });
    return layer;
  }

  function tiles(layer: L.TileLayer, outcomes: boolean[]): () => void {
    const internal = layer as any;
    const pending = outcomes.map((success, index) => {
      const coords = Object.assign(L.point(index, 0), { z: 10 });
      const el = document.createElement('img');
      internal._tiles[`${index}:0:10`] = { el, coords };
      return () => internal._tileReady(coords, success ? null : new Error('synthetic tile failure'), el);
    });
    internal._loading = true;
    return () => pending.forEach((complete) => complete());
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.mocked(L.map).mockReset();
    vi.mocked(L.tileLayer).mockReset();
    vi.mocked(L.marker).mockReset();
    vi.mocked(L.icon).mockReset();
    layers = [];
    localService = { provider: 'geoapify', key: 'synthetic-only' };
    visible = new BehaviorSubject(true);
    mapPort = { remove: vi.fn(), invalidateSize: vi.fn() };
    markerPort = { addTo: vi.fn(), bindPopup: vi.fn() };
    markerPort.addTo.mockReturnValue(markerPort);
    vi.mocked(L.map).mockReturnValue(mapPort as unknown as L.Map);
    vi.mocked(L.marker).mockReturnValue(markerPort as unknown as L.Marker);
    vi.mocked(L.tileLayer).mockImplementation(() => {
      const layer = layerPort();
      layers.push(layer);
      return layer;
    });
    await TestBed.configureTestingModule({
      imports: [WidgetMapComponent],
      providers: [
        provideHttpClient(), provideHttpClientTesting(), DataService, GatewayMapsService,
        { provide: AppVisibilityService, useValue: { active: visible } },
        { provide: ActionSheetController, useValue: {} },
        { provide: NavController, useValue: { navigateForward: vi.fn() } },
        {
          provide: ThirdPartyServicesService,
          useValue: { getActiveGeolocationService: () => localService },
        },
      ],
    }).overrideComponent(WidgetMapComponent, { set: { template: '' } }).compileComponents();
    fixture = TestBed.createComponent(WidgetMapComponent);
    component = fixture.componentInstance;
    http = TestBed.inject(HttpTestingController);
    TestBed.inject(DataService).auth = { uuid: 'synthetic-account', accessToken: 'synthetic-access', refreshToken: '', tokenType: 'bearer' };
    component.device = { config: { customName: 'synthetic', position: { location: [121, 31], address: 'example' } } };
    component.widget = { key: 'map', lstyle: 0 };
    component.map = new ElementRef(document.createElement('div'));
    component.ngOnInit();
  });

  afterEach(() => {
    fixture?.destroy();
    http.verify();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([1, 3])('keeps error after all %i tiles fail and real Leaflet emits load', async (count) => {
    await component.initMap();
    const error = vi.fn();
    const success = vi.fn();
    const settled = vi.fn();
    layers[0].on('tileerror', error).on('tileload', success).on('load', settled);
    tiles(layers[0], Array(count).fill(false))();
    expect(error).toHaveBeenCalledTimes(count);
    expect(success).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledOnce();
    expect(component.mapState).toBe('error');
    expect(component.mapErrorMessage).not.toBe('');
  });

  it.each([[false, false, false, true], [true, false, false, false]])(
    'allows a partially successful base layer in completion order %j', async (...outcomes) => {
      await component.initMap();
      tiles(layers[0], outcomes)();
      expect(component.mapState).toBe('ready');
      expect(component.mapErrorMessage).toBe('');
    },
  );

  it('marks fully successful tiles ready and cancels the loading deadline', async () => {
    component.ngAfterViewInit();
    await component.initMap();
    tiles(layers[0], [true, true, true])();
    expect(component.mapState).toBe('ready');
    expect((component as any).loadingDeadlineTimer).toBeNull();
    vi.advanceTimersByTime(12000);
    expect(component.mapState).toBe('ready');
  });

  it('does not accept an empty load event as evidence of a successful tile', async () => {
    await component.initMap();
    layers[0].fire('load');
    expect(component.mapState).toBe('error');
  });

  it('does not let late events from a failed initialization override its error', async () => {
    markerPort.addTo.mockImplementationOnce(() => { throw new Error('synthetic marker failure'); });
    await component.initMap();
    expect(component.mapState).toBe('error');
    expect(component.mymap).toBeNull();
    tiles(layers[0], [true])();
    expect(component.mapState).toBe('error');
  });

  it('ignores a retired layer while the replacement is still loading', async () => {
    markerPort.addTo.mockImplementationOnce(() => { throw new Error('synthetic marker failure'); });
    await component.initMap();
    const oldLayer = layers[0];
    await component.initMap();
    expect(component.mapState).toBe('loading');
    const state = component.mapState;
    oldLayer.fire('tileerror').fire('tileerror').fire('tileerror').fire('tileload').fire('load');
    expect(component.mapState).toBe(state);
    tiles(layers[1], [true])();
    expect(component.mapState).toBe('ready');
  });

  it('ignores late tile events after destroy and detaches component listeners only', async () => {
    await component.initMap();
    const external = vi.fn();
    layers[0].on('tileerror', external);
    fixture.destroy();
    layers[0].fire('tileload').fire('load').fire('tileerror');
    expect(component.mapState).toBe('loading');
    expect(external).toHaveBeenCalledOnce();
    expect(layers[0].listens('tileload')).toBe(false);
    expect(layers[0].listens('load')).toBe(false);
    expect(mapPort.remove).toHaveBeenCalledOnce();
  });

  it.each([undefined, null, {}, { location: null }, { location: [] }, { location: [121] }, { location: [NaN, 31] }])(
    'uses the existing default center for an unusable position %j', async (position) => {
      component.device.config.position = position;
      expect(() => [component.longitude, component.latitude, component.address]).not.toThrow();
      await expect(component.initMap()).resolves.toBeUndefined();
      expect(L.map).toHaveBeenCalledWith(component.map.nativeElement, expect.objectContaining({ center: [30.67, 104.07] }));
      expect(L.marker).toHaveBeenCalledWith([30.67, 104.07], expect.anything());
      expect(component.address).toBe('');
    },
  );

  it('preserves a valid stored position and address', async () => {
    await component.initMap();
    expect(L.map).toHaveBeenCalledWith(component.map.nativeElement, expect.objectContaining({ center: [31, 121] }));
    expect(component.address).toBe('example');
  });

  it('contains a map-constructor failure and cancels its deadline', async () => {
    component.ngAfterViewInit();
    vi.mocked(L.map).mockImplementationOnce(() => { throw new Error('synthetic map init failure'); });
    await expect(component.initMap()).resolves.toBeUndefined();
    expect(component.mapState).toBe('error');
    expect(component.mapErrorMessage).not.toBe('');
    expect(component.mymap).toBeNull();
    expect((component as any).loadingDeadlineTimer).toBeNull();
    expect(L.tileLayer).not.toHaveBeenCalled();
  });

  it('restarts the deadline after a zero-size container times out then recovers', () => {
    const bounds = vi.spyOn(component.map.nativeElement, 'getBoundingClientRect')
      .mockReturnValue({ width: 0, height: 0 } as DOMRect);
    let resize: () => void;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) {
        resize = () => callback([], this as ResizeObserver);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    try {
      component.ngAfterViewInit();
      vi.advanceTimersByTime(12000);
      expect(component.mapState).toBe('error');
      expect(L.map).not.toHaveBeenCalled();

      bounds.mockReturnValue({ width: 200, height: 200 } as DOMRect);
      resize();
      expect(L.map).toHaveBeenCalledOnce();
      expect(component.mapState).toBe('loading');
      // No tile events arrive after the real component's resize/init path.
      vi.advanceTimersByTime(11999);
      expect(component.mapState).toBe('loading');
      vi.advanceTimersByTime(1);
      expect(component.mapState).toBe('error');
      expect((component as any).loadingDeadlineTimer).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps a user provider/key ahead of the server fallback', async () => {
    component.ngAfterViewInit(); await component.initMap();
    http.expectNone(API.MAPS.CONFIG);
    expect(L.tileLayer).toHaveBeenCalledWith(expect.stringContaining('maps.geoapify.com'), expect.anything());
  });

  it('uses authenticated-source layers only after the server enables the fallback', async () => {
    localService = null;
    component.ngAfterViewInit();
    expect(component.mapState).toBe('loading'); expect(L.map).not.toHaveBeenCalled();
    http.expectOne(API.MAPS.CONFIG).flush({ status: 200, data: { enabled: true, provider: 'tianditu', version: 1,
      layers: ['base', 'annotation'], tileSize: 256, minZoom: 1, maxZoom: 18, crs: 'EPSG:3857',
      attribution: { text: '天地图', href: 'https://www.tianditu.gov.cn/' } } });
    const add = vi.spyOn(L.GridLayer.prototype, 'addTo').mockImplementation(function () { return this; });
    await component.initMap();
    expect(add).toHaveBeenCalledTimes(2);
    expect(L.tileLayer).not.toHaveBeenCalled();
    expect(component.mapState).toBe('loading');
    const base = add.mock.contexts[0] as L.GridLayer;
    base.fire('load'); expect(component.mapState).toBe('error');
    base.fire('tileload'); expect(component.mapState).toBe('ready');
  });

  it('shows no available map when the server disables fallback, without starting tiles', () => {
    localService = null; component.ngAfterViewInit();
    http.expectOne(API.MAPS.CONFIG).flush({ status: 200, data: { enabled: false } });
    expect(component.mapState).toBe('missing-key');
    vi.advanceTimersByTime(13000); expect(L.map).not.toHaveBeenCalled();
  });

  it('cancels pending config on cached Ionic page leave and starts fresh on return', () => {
    localService = null;
    const page = document.createElement('div'); page.className = 'ion-page';
    page.appendChild(component.map.nativeElement);
    component.ngAfterViewInit(); const first = http.expectOne(API.MAPS.CONFIG);
    page.dispatchEvent(new Event('ionViewWillLeave'));
    expect(first.cancelled).toBe(true);
    visible.next(false); visible.next(true); http.expectNone(API.MAPS.CONFIG);
    page.dispatchEvent(new Event('ionViewDidEnter'));
    const next = http.expectOne(API.MAPS.CONFIG);
    fixture.destroy(); expect(next.cancelled).toBe(true);
    page.dispatchEvent(new Event('ionViewDidEnter')); http.expectNone(API.MAPS.CONFIG);
    expect(L.map).not.toHaveBeenCalled();
  });

  it('queue regression: duplicate active and enter preserve the same pending config session', () => {
    localService = null;
    const page = document.createElement('div'); page.className = 'ion-page';
    page.appendChild(component.map.nativeElement);
    const opened = vi.spyOn(TestBed.inject(GatewayMapsService), 'open');
    component.ngAfterViewInit();
    const first = http.expectOne(API.MAPS.CONFIG);
    visible.next(true); visible.next(true);
    page.dispatchEvent(new Event('ionViewDidEnter'));
    page.dispatchEvent(new Event('ionViewDidEnter'));
    const duplicates = http.match(API.MAPS.CONFIG);
    expect(first.cancelled).toBe(false);
    expect(duplicates).toHaveLength(0);
    expect(opened).toHaveBeenCalledOnce();
    page.dispatchEvent(new Event('ionViewWillLeave'));
    expect(first.cancelled).toBe(true);
    page.dispatchEvent(new Event('ionViewDidEnter'));
    http.expectOne(API.MAPS.CONFIG);
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it('preserves enabled-session active tiles on repeated enter, but rebuilds after account change', async () => {
    localService = null;
    const page = document.createElement('div'); page.className = 'ion-page';
    page.appendChild(component.map.nativeElement);
    const opened = vi.spyOn(TestBed.inject(GatewayMapsService), 'open');
    component.ngAfterViewInit();
    http.expectOne(API.MAPS.CONFIG).flush({ status: 200, data: { enabled: true, provider: 'tianditu', version: 1,
      layers: ['base', 'annotation'], tileSize: 256, minZoom: 1, maxZoom: 18, crs: 'EPSG:3857',
      attribution: { text: '天地图', href: 'https://www.tianditu.gov.cn/' } } });
    const add = vi.spyOn(L.GridLayer.prototype, 'addTo').mockImplementation(function () { return this; });
    await component.initMap();
    const session = (component as any).gatewaySession;
    const base = add.mock.contexts[0] as L.GridLayer;
    (base as any).createTile(Object.assign(L.point(0, 1), { z: 2 }), vi.fn());
    const tile = http.expectOne(API.MAPS.TILES + '/base/2/0/1');
    visible.next(true); page.dispatchEvent(new Event('ionViewDidEnter'));
    expect(opened).toHaveBeenCalledOnce(); expect((component as any).gatewaySession).toBe(session);
    expect(tile.cancelled).toBe(false); http.expectNone(API.MAPS.CONFIG);
    TestBed.inject(DataService).auth = { uuid: 'other-account', accessToken: 'other-access', refreshToken: '', tokenType: 'bearer' };
    expect(tile.cancelled).toBe(true);
    page.dispatchEvent(new Event('ionViewDidEnter'));
    http.expectOne(API.MAPS.CONFIG);
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it('cancels config on pause/account change and does not treat that as disabled', () => {
    localService = null; component.ngAfterViewInit();
    const first = http.expectOne(API.MAPS.CONFIG);
    visible.next(false); expect(first.cancelled).toBe(true);
    visible.next(true); const next = http.expectOne(API.MAPS.CONFIG);
    TestBed.inject(DataService).auth = null;
    expect(next.cancelled).toBe(true); expect(component.mapState).toBe('error');
    expect(L.map).not.toHaveBeenCalled();
  });

  it('does not let an already queued resize recreate a local map after pause or leave', async () => {
    const page = document.createElement('div'); page.className = 'ion-page';
    page.appendChild(component.map.nativeElement);
    vi.spyOn(component.map.nativeElement, 'getBoundingClientRect')
      .mockReturnValue({ width: 200, height: 200 } as DOMRect);
    component.ngAfterViewInit();
    visible.next(false);
    (component as any).initializeOrResizeMap(); await component.initMap();
    expect(L.map).not.toHaveBeenCalled();
    page.dispatchEvent(new Event('ionViewWillLeave')); visible.next(true);
    (component as any).initializeOrResizeMap(); await component.initMap();
    expect(L.map).not.toHaveBeenCalled();
    http.expectNone(API.MAPS.CONFIG);
  });

  it.each([false, true])('binds the route host before Ionic adds ion-page (nested=%s)', nested => {
    localService = null;
    const outlet = document.createElement('ion-router-outlet');
    const page = document.createElement('app-device');
    const sibling = document.createElement('app-other-device');
    outlet.append(page, sibling);
    if (nested) {
      const outer = document.createElement('app-tabs'); outer.className = 'ion-page';
      outer.appendChild(outlet);
    }
    page.appendChild(component.map.nativeElement);
    const lifecycle = (target: Element, name: string) => target.dispatchEvent(
      new CustomEvent(name, { bubbles: false, cancelable: false }));
    component.ngAfterViewInit();
    const first = http.expectOne(API.MAPS.CONFIG);
    const boundBeforeClass = (component as any).page === page;
    page.classList.add('ion-page');
    lifecycle(page, 'ionViewDidEnter');
    const entered = http.match(API.MAPS.CONFIG);
    const current = entered.at(-1) ?? first;
    lifecycle(sibling, 'ionViewWillLeave');
    if (nested) lifecycle(outlet.parentElement!, 'ionViewWillLeave');
    component.map.nativeElement.dispatchEvent(new CustomEvent('ionViewWillLeave', { bubbles: true }));
    const unaffectedByOtherTargets = !current.cancelled && (component as any).pageActive;
    lifecycle(page, 'ionViewWillLeave');
    const retiredOnLeave = (component as any).pageActive === false && current.cancelled;
    visible.next(false); visible.next(true);
    const hiddenRequests = http.match(API.MAPS.CONFIG);
    lifecycle(page, 'ionViewDidEnter');
    const returned = http.match(API.MAPS.CONFIG);
    fixture.destroy();
    lifecycle(page, 'ionViewDidEnter');
    http.expectNone(API.MAPS.CONFIG);
    expect(boundBeforeClass).toBe(true);
    expect(unaffectedByOtherTargets).toBe(true);
    expect(retiredOnLeave).toBe(true);
    expect(hiddenRequests).toHaveLength(0);
    expect(returned).toHaveLength(1);
    expect(returned[0].cancelled).toBe(true);
    expect(L.map).not.toHaveBeenCalled();
  });
});
