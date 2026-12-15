import { HTTP_INTERCEPTORS, HttpClient, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { NavController } from '@ionic/angular/standalone';
import * as L from 'leaflet';
import { BehaviorSubject, Subject } from 'rxjs';
import { API } from '../../configs/api.config';
import { setServiceRegion } from '../../configs/service-region.config';
import { ServerInterceptor } from '../injectable/server.interceptor';
import { DataService } from './data.service';
import { GatewayMapSession, GatewayMapsService, gatewayMapErrorText } from './gateway-maps.service';

vi.mock('@ionic/angular/standalone', () => ({ NavController: class {} }));

describe('Gateway maps real HttpClient/interceptor and Leaflet boundary', () => {
  let http: HttpTestingController;
  let data: DataService;
  let service: GatewayMapsService;
  let sessions: GatewayMapSession[];
  let createUrl: ReturnType<typeof vi.fn<(value: Blob | MediaSource) => string>>;
  let revokeUrl: ReturnType<typeof vi.fn<(value: string) => void>>;
  const config = () => ({ status: 200, data: { enabled: true, provider: 'tianditu', version: 1,
    layers: ['base', 'annotation'], tileSize: 256, minZoom: 1, maxZoom: 18, crs: 'EPSG:3857',
    attribution: { text: '\u5929\u5730\u56fe', href: 'https://www.tianditu.gov.cn/' } } });
  const coords = () => Object.assign(L.point(0, 1), { z: 2 });
  const tileUrl = API.MAPS.TILES + '/base/2/0/1';

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [DataService, GatewayMapsService,
      { provide: NavController, useValue: { navigateRoot: vi.fn().mockResolvedValue(true) } },
      { provide: HTTP_INTERCEPTORS, useClass: ServerInterceptor, multi: true },
      provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    data = TestBed.inject(DataService);
    data.auth = { uuid: 'synthetic-account', accessToken: 'synthetic-access', refreshToken: '', tokenType: 'bearer' };
    service = TestBed.inject(GatewayMapsService);
    sessions = [];
    createUrl = vi.fn().mockReturnValue('blob:synthetic-map');
    revokeUrl = vi.fn();
    vi.stubGlobal('URL', class extends URL {
      static override createObjectURL(value: Blob | MediaSource): string { return createUrl(value) as string; }
      static override revokeObjectURL(value: string): void { revokeUrl(value); }
    });
  });
  afterEach(() => {
    sessions.forEach(s => s.close());
    http.verify();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  function open(enabled = true) {
    const s = service.open(); sessions.push(s);
    if (enabled) {
      const received = vi.fn();
      s.config().subscribe(received);
      http.expectOne(API.MAPS.CONFIG).flush(config());
      expect(received).toHaveBeenCalledWith(true);
    }
    return s;
  }
  function image(s: GatewayMapSession) {
    const layer = s.layer('base');
    const done = vi.fn();
    const img = (layer as any).createTile(coords(), done) as HTMLImageElement;
    return { layer, done, img };
  }
  function flushTile(mime = 'image/png', size = 16) {
    const request = http.expectOne(tileUrl);
    request.flush(new Blob([new Uint8Array(size)], { type: mime }), { headers: { 'Content-Type': mime } });
    return request;
  }

  it('queue regression: completes eight base/annotation tiles with at most two HTTP requests', async () => {
    const s = open(), received = vi.fn();
    for (let i = 0; i < 8; i++) {
      s.tile(i < 4 ? 'base' : 'annotation', Object.assign(L.point(i % 4, 1), { z: 2 })).subscribe(received);
    }
    let completed = 0;
    while (completed < 8) {
      const batch = http.match(r => r.url.startsWith(API.MAPS.TILES + '/'));
      expect(batch.length).toBeGreaterThan(0);
      expect(batch.length).toBeLessThanOrEqual(2);
      for (const request of batch) {
        request.flush(new Blob(['tile'], { type: 'image/png' }), { headers: { 'Content-Type': 'image/png' } });
        completed++;
      }
      await Promise.resolve();
    }
    expect(received).toHaveBeenCalledTimes(8);
    http.expectNone(r => r.url.startsWith(API.MAPS.TILES + '/'));
  });

  it('shares two slots across sessions and removes a cancelled queued tile before dispatch', async () => {
    const first = open(), second = open(), received = vi.fn();
    first.tile('base', coords()).subscribe(received);
    first.tile('annotation', coords()).subscribe(received);
    const cancelled = second.tile('base', coords()).subscribe(received);
    second.tile('annotation', coords()).subscribe(received);
    const active = http.match(r => r.url.startsWith(API.MAPS.TILES + '/'));
    expect(active).toHaveLength(2);
    cancelled.unsubscribe();
    for (const r of active) r.flush(new Blob(['tile'], { type: 'image/png' }), { headers: { 'Content-Type': 'image/png' } });
    await Promise.resolve();
    const next = http.match(r => r.url.startsWith(API.MAPS.TILES + '/'));
    expect(next).toHaveLength(1);
    expect(next[0].request.url).toContain('/annotation/');
    next[0].flush(new Blob(['tile'], { type: 'image/png' }), { headers: { 'Content-Type': 'image/png' } });
    expect(received).toHaveBeenCalledTimes(3);
  });

  it.each(['remove', 'close', 'account'])(
    'cancels active and queued layer tiles without sending retired queue entries on %s', async action => {
      const s = open(), layer = s.layer('base'), done = vi.fn();
      for (let i = 0; i < 8; i++) (layer as any).createTile(Object.assign(L.point(i % 4, 1), { z: 2 }), done);
      const active = http.match(r => r.url.startsWith(API.MAPS.TILES + '/'));
      expect(active).toHaveLength(2);
      if (action === 'remove') layer.fire('remove');
      else if (action === 'close') s.close();
      else data.auth = null;
      expect(active.every(r => r.cancelled)).toBe(true);
      await Promise.resolve();
      http.expectNone(r => r.url.startsWith(API.MAPS.TILES + '/'));
      expect(done).not.toHaveBeenCalled(); expect(createUrl).not.toHaveBeenCalled();
      expect(() => active[0].flush(new Blob(['late'], { type: 'image/png' }))).toThrow();
      expect(createUrl).not.toHaveBeenCalled();
    });

  it('bounds pending tiles at 32 in addition to two active requests, without retry', async () => {
    const s = open(), error = vi.fn();
    for (let i = 0; i < 35; i++) s.tile('base', coords()).subscribe({ error });
    const active = http.match(r => r.url.startsWith(API.MAPS.TILES + '/'));
    expect(active).toHaveLength(2);
    expect(error).toHaveBeenCalledOnce(); expect(error.mock.calls[0][0].code).toBe('LIMIT');
    s.close(); await Promise.resolve();
    expect(active.every(r => r.cancelled)).toBe(true);
    http.expectNone(r => r.url.startsWith(API.MAPS.TILES + '/'));
  });

  it('includes queue wait in the original 12-second budget and cancels a just-started tile at that deadline', async () => {
    vi.useFakeTimers();
    const s = open(), received = vi.fn(), error = vi.fn();
    for (let i = 0; i < 3; i++) s.tile('base', coords()).subscribe({ next: received, error });
    const active = http.match(tileUrl);
    expect(active).toHaveLength(2);
    vi.advanceTimersByTime(11999);
    active[0].flush(new Blob(['tile'], { type: 'image/png' }), { headers: { 'Content-Type': 'image/png' } });
    await Promise.resolve();
    const queued = http.expectOne(tileUrl);
    vi.advanceTimersByTime(1); await Promise.resolve();
    expect(active[1].cancelled).toBe(true); expect(queued.cancelled).toBe(true);
    expect(received).toHaveBeenCalledOnce(); expect(error).toHaveBeenCalledTimes(2);
    expect(error.mock.calls.every(([e]) => e.code === 'UNAVAILABLE')).toBe(true);
    http.expectNone(tileUrl);
    expect(() => queued.flush(new Blob(['late'], { type: 'image/png' }))).toThrow();
  });

  it('does not dispatch an expired queue entry when completion runs before the timeout callback', async () => {
    vi.useFakeTimers();
    const s = open(), error = vi.fn(), received = vi.fn();
    for (let i = 0; i < 3; i++) s.tile('base', coords()).subscribe({ next: received, error });
    const active = http.match(tileUrl);
    expect(active).toHaveLength(2);
    vi.setSystemTime(Date.now() + 12000);
    active[0].flush(new Blob(['late'], { type: 'image/png' }), { headers: { 'Content-Type': 'image/png' } });
    await Promise.resolve();
    expect(received).not.toHaveBeenCalled(); expect(error).toHaveBeenCalledTimes(2);
    http.expectNone(tileUrl);
  });

  it('uses normal account Bearer for config and binary tiles, not URL credentials', () => {
    const s = open(false);
    s.config().subscribe();
    const request = http.expectOne(API.MAPS.CONFIG);
    expect(request.request.headers.get('Authorization')).toBe('Bearer synthetic-access');
    expect(request.request.headers.get('X-Request-ID')).toBeTruthy();
    expect(request.request.method).toBe('GET');
    expect(request.request.body).toBeNull();
    request.flush(config());
    const { img, done } = image(s);
    const tile = http.expectOne(tileUrl);
    expect(tile.request.headers.get('Authorization')).toBe('Bearer synthetic-access');
    expect(tile.request.responseType).toBe('blob');
    expect(tile.request.params.keys()).toEqual([]);
    tile.flush(new Blob(['test'], { type: 'image/png' }), { headers: { 'Content-Type': 'image/png' } });
    expect(done).not.toHaveBeenCalled();
    expect(img.getAttribute('src')).toBe('blob:synthetic-map');
    img.dispatchEvent(new Event('load'));
    expect(done).toHaveBeenCalledExactlyOnceWith(undefined, img);
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith('blob:synthetic-map');
    img.dispatchEvent(new Event('error'));
    s.close();
    expect(done).toHaveBeenCalledOnce();
    expect(revokeUrl).toHaveBeenCalledOnce();
  });
  it('does not make maps anonymous or attach Bearer to lookalikes', () => {
    const client = TestBed.inject(HttpClient);
    for (const url of ['https://foreign.invalid/api/v2/maps/config', API.MAPS.CONFIG + '?token=x']) {
      client.get(url).subscribe(); const r = http.expectOne(url);
      expect(r.request.headers.has('Authorization')).toBe(false); r.flush({});
    }
    data.auth = null;
    const s = open(false); const error = vi.fn();
    s.config().subscribe({ error });
    http.expectNone(API.MAPS.CONFIG);
    expect(error.mock.calls[0][0].code).toBe('SESSION');
  });
  it('does not request any tile when the server disables maps', () => {
    const s = open(false); const got = vi.fn();
    s.config().subscribe(got);
    http.expectOne(API.MAPS.CONFIG).flush({ status: 200, data: { enabled: false } });
    expect(got).toHaveBeenCalledWith(false);
    expect(() => s.layer('base')).toThrow();
    http.expectNone(tileUrl);
  });
  it('validates the real config response when Object.hasOwn is unavailable', () => {
    const s = open(false), values: boolean[] = [], errors: unknown[] = [];
    s.config().subscribe({ next: value => values.push(value), error: error => errors.push(error) });
    const request = http.expectOne(API.MAPS.CONFIG);
    const descriptor = Object.getOwnPropertyDescriptor(Object, 'hasOwn');
    try {
      Reflect.deleteProperty(Object, 'hasOwn');
      request.flush(config());
    } finally {
      if (descriptor) Object.defineProperty(Object, 'hasOwn', descriptor);
    }
    expect(errors).toEqual([]);
    expect(values).toEqual([true]);
    expect(() => s.layer('base')).not.toThrow();
  });
  it('uses the actual non-replaying auth Subject and closes only after construction', () => {
    data.auth = null;
    expect(data.authDataChanged).toBeInstanceOf(Subject);
    expect(data.authDataChanged).not.toBeInstanceOf(BehaviorSubject);
    const closed = vi.spyOn(GatewayMapSession.prototype, 'close');
    const s = open(false);
    expect(closed).not.toHaveBeenCalled();
    data.authDataChanged.next();
    expect(closed).toHaveBeenCalledOnce();
    expect(s.current()).toBe(false);
    http.expectNone(API.MAPS.CONFIG);
  });
  it.each(['key', 'provider', 'version', 'layers', 'tileSize', 'crs', 'attribution'])(
    'fails closed for incompatible config %s', field => {
      const s = open(false), got = vi.fn(), error = vi.fn();
      const value = config(); (value.data as any)[field] = 'private-sentinel';
      s.config().subscribe({ next: got, error });
      http.expectOne(API.MAPS.CONFIG).flush(value);
      expect(got).not.toHaveBeenCalled();
      expect(error.mock.calls[0][0].message).toBe('INVALID');
      expect(() => s.layer('base')).toThrow();
    });
  it('unsubscribes pending config on account change without accepting a late result', () => {
    const s = open(false), got = vi.fn();
    s.config().subscribe(got); const r = http.expectOne(API.MAPS.CONFIG);
    data.auth = { uuid: 'other', accessToken: 'other', refreshToken: '', tokenType: 'bearer' };
    expect(r.cancelled).toBe(true); expect(got).not.toHaveBeenCalled();
    expect(s.current()).toBe(false); expect(() => s.layer('base')).toThrow();
  });
  it.each(['tileunload', 'remove', 'close', 'account'])(
    'cancels outstanding HttpClient tile on %s', action => {
      const s = open(), { layer, img, done } = image(s);
      const r = http.expectOne(tileUrl);
      if (action === 'close') s.close();
      else if (action === 'account') data.auth = null;
      else layer.fire(action, { tile: img });
      expect(r.cancelled).toBe(true);
      expect(createUrl).not.toHaveBeenCalled(); expect(done).not.toHaveBeenCalled();
    });
  it.each(['tileunload', 'remove', 'close', 'account'])(
    'revokes a pending image URL and rejects its late callback on %s', action => {
      const s = open(), { layer, img, done } = image(s);
      flushTile(); const late = img.onload!;
      if (action === 'close') s.close();
      else if (action === 'account') data.auth = null;
      else layer.fire(action, { tile: img });
      late.call(img, new Event('load'));
      expect(revokeUrl).toHaveBeenCalledOnce(); expect(done).not.toHaveBeenCalled();
      expect(img.hasAttribute('src')).toBe(false);
    });
  it('rejects region drift at response and image completion boundaries', () => {
    const s = open(), first = image(s);
    setServiceRegion('Development'); flushTile();
    expect(createUrl).not.toHaveBeenCalled(); expect(first.done).not.toHaveBeenCalled();
    s.close();
    const next = open(), second = image(next);
    flushTile(); setServiceRegion('Global'); second.img.dispatchEvent(new Event('load'));
    expect(second.done).not.toHaveBeenCalled(); expect(revokeUrl).toHaveBeenCalledOnce();
  });
  it.each([['text/html', 16], ['image/png', 0], ['image/png', 524289]])(
    'rejects non-image/empty/oversized bodies (%s, %i)', (mime, size) => {
      const s = open(), { done } = image(s); flushTile(mime as string, size as number);
      expect(done.mock.calls[0][0].code).toBe('INVALID');
      expect(createUrl).not.toHaveBeenCalled();
    });
  it.each([[401, 'AUTH'], [403, 'FORBIDDEN'], [429, 'LIMIT'], [503, 'UNAVAILABLE']])(
    'projects Blob HTTP error %i without parsing/exposing its content', (status, code) => {
      const { done } = image(open());
      const blob = new Blob(['{"message":"PRIVATE_SENTINEL"}'], { type: 'application/json' });
      const text = vi.spyOn(blob, 'text');
      http.expectOne(tileUrl).flush(blob, { status: status as number, statusText: 'Failure' });
      const error = done.mock.calls[0][0];
      expect(error.code).toBe(code); expect(error.message).toBe(code);
      expect(gatewayMapErrorText(error)).not.toContain('PRIVATE_SENTINEL');
      expect(text).not.toHaveBeenCalled(); expect(createUrl).not.toHaveBeenCalled();
    });
  it('settles image decode failure once and revokes its URL', () => {
    const { img, done } = image(open()); flushTile();
    img.dispatchEvent(new Event('error')); img.dispatchEvent(new Event('load'));
    expect(done).toHaveBeenCalledOnce(); expect(done.mock.calls[0][0].code).toBe('INVALID');
    expect(revokeUrl).toHaveBeenCalledOnce();
  });
  it('cancels a timed-out tile with no automatic retry', () => {
    vi.useFakeTimers();
    const { done } = image(open()); const r = http.expectOne(tileUrl);
    vi.advanceTimersByTime(12000);
    expect(r.cancelled).toBe(true); expect(done.mock.calls[0][0].code).toBe('UNAVAILABLE');
    http.expectNone(tileUrl);
  });
  it('uses real Leaflet tile removal to cancel the associated request', () => {
    const { layer, img, done } = image(open()); const r = http.expectOne(tileUrl);
    const parent = document.createElement('div'); parent.appendChild(img);
    const internal = layer as any;
    internal._tiles = { '0:1:2': { el: img, coords: coords() } };
    internal._removeTile('0:1:2');
    expect(r.cancelled).toBe(true); expect(img.parentNode).toBeNull();
    expect(done).not.toHaveBeenCalled(); expect(internal._tiles).toEqual({});
  });
  it('expires an image that never loads, revokes its URL and ignores a late load', () => {
    vi.useFakeTimers();
    const { img, done } = image(open()); flushTile(); const late = img.onload!;
    vi.advanceTimersByTime(12000);
    expect(revokeUrl).toHaveBeenCalledOnce(); expect(img.hasAttribute('src')).toBe(false);
    expect(done).toHaveBeenCalledOnce(); expect(done.mock.calls[0][0].code).toBe('UNAVAILABLE');
    late.call(img, new Event('load')); expect(done).toHaveBeenCalledOnce();
  });
});
