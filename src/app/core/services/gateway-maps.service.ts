import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable } from '@angular/core';
import * as L from 'leaflet';
import { Observable, Subject, Subscription, catchError, defer, map, takeUntil, throwError, timeout } from 'rxjs';
import { API, isGatewayMapsUrl } from '../../configs/api.config';
import { getServiceRegion } from '../../configs/service-region.config';
import { GatewayHttpError } from '../model/response.model';
import { DataService } from './data.service';

type MapFailureCode = 'SESSION' | 'AUTH' | 'FORBIDDEN' | 'LIMIT' | 'UNAVAILABLE' | 'INVALID';
type TileScheduler = <T>(load: () => Observable<T>, current: () => boolean) => Observable<T>;
export class GatewayMapError extends Error {
  constructor(readonly code: MapFailureCode) { super(code); }
}

function failure(error: unknown): GatewayMapError {
  if (error instanceof GatewayMapError) return error;
  // Blob error bodies are deliberately not parsed or exposed to the widget.
  const status = error instanceof GatewayHttpError ? error.httpStatus
    : error instanceof HttpErrorResponse ? error.status : 0;
  return new GatewayMapError(status === 401 ? 'AUTH' : status === 403 ? 'FORBIDDEN'
    : status === 429 ? 'LIMIT' : 'UNAVAILABLE');
}

export function gatewayMapErrorText(error: unknown): string {
  switch (failure(error).code) {
    case 'SESSION': case 'AUTH': return '\u8bf7\u767b\u5f55\u540e\u91cd\u65b0\u6253\u5f00\u5730\u56fe';
    case 'FORBIDDEN': return '\u5f53\u524d\u8d26\u53f7\u6682\u65e0\u5730\u56fe\u8bbf\u95ee\u6743\u9650';
    case 'LIMIT': return '\u5730\u56fe\u8bf7\u6c42\u8fc7\u4e8e\u9891\u7e41\uff0c\u8bf7\u7a0d\u540e\u91cd\u8bd5';
    default: return '\u5730\u56fe\u670d\u52a1\u6682\u4e0d\u53ef\u7528\uff0c\u8bf7\u7a0d\u540e\u91cd\u8bd5';
  }
}

function enabledConfig(value: unknown): boolean {
  const envelope = value as any;
  const c = envelope?.data;
  if (envelope?.status !== 200 || !c || typeof c !== 'object' || Array.isArray(c)) {
    throw new GatewayMapError('INVALID');
  }
  if (c.enabled === false && Object.keys(c).length === 1) return false;
  const keys = ['enabled', 'provider', 'version', 'layers', 'tileSize', 'minZoom', 'maxZoom', 'crs', 'attribution'];
  if (Object.keys(c).length !== keys.length || !keys.every(key => Object.prototype.hasOwnProperty.call(c, key))
    || c.enabled !== true || c.provider !== 'tianditu' || c.version !== 1
    || !Array.isArray(c.layers) || c.layers.length !== 2 || c.layers[0] !== 'base' || c.layers[1] !== 'annotation'
    || c.tileSize !== 256 || c.minZoom !== 1 || c.maxZoom !== 18 || c.crs !== 'EPSG:3857'
    || c.attribution?.text !== '\u5929\u5730\u56fe' || c.attribution?.href !== 'https://www.tianditu.gov.cn/'
    || Object.keys(c.attribution).length !== 2) throw new GatewayMapError('INVALID');
  return true;
}

@Injectable({ providedIn: 'root' })
export class GatewayMapsService {
  private activeTiles = 0;
  private readonly tileQueue: Array<() => void> = [];
  private drainScheduled = false;

  constructor(private readonly http: HttpClient, private readonly data: DataService) {}

  open(): GatewayMapSession {
    return new GatewayMapSession(this.http, this.data, (load, current) => this.queueTile(load, current));
  }

  private drainTiles(): void {
    while (this.activeTiles < 2 && this.tileQueue.length) this.tileQueue.shift()!();
  }

  private queueTile<T>(load: () => Observable<T>, current: () => boolean): Observable<T> {
    return new Observable<T>(subscriber => {
      if (this.tileQueue.length >= 32) { subscriber.error(new GatewayMapError('LIMIT')); return; }
      const deadline = Date.now() + 12000;
      const work = new Subscription();
      let running = false;
      const start = () => {
        if (subscriber.closed) return;
        if (!current()) { subscriber.error(new GatewayMapError('SESSION')); return; }
        if (Date.now() >= deadline) { subscriber.error(new GatewayMapError('UNAVAILABLE')); return; }
        running = true;
        this.activeTiles++;
        work.add(defer(load).subscribe({
          next: value => {
            if (Date.now() >= deadline) subscriber.error(new GatewayMapError('UNAVAILABLE'));
            else subscriber.next(value);
          },
          error: error => subscriber.error(error),
          complete: () => subscriber.complete(),
        }));
      };
      subscriber.add(() => {
        const index = this.tileQueue.indexOf(start);
        if (index !== -1) this.tileQueue.splice(index, 1);
        work.unsubscribe();
        if (!running) return;
        running = false;
        this.activeTiles--;
        // Let a synchronous layer/session retirement cancel all its queued work
        // before filling a slot released by an active request cancellation.
        if (!this.drainScheduled) {
          this.drainScheduled = true;
          void Promise.resolve().then(() => {
            this.drainScheduled = false;
            this.drainTiles();
          });
        }
      });
      this.tileQueue.push(start);
      this.drainTiles();
    });
  }
}

// A page-owned session. Refresh within the same account epoch remains valid;
// logout, account/region changes and page retirement cancel its entire scope.
export class GatewayMapSession {
  private readonly epoch: number;
  private readonly account: string;
  private readonly region = getServiceRegion();
  private readonly origin = API.BASE_URL;
  private readonly stopped = new Subject<void>();
  readonly closed$ = this.stopped.asObservable();
  private readonly authSubscription: Subscription;
  private readonly layers = new Set<AuthenticatedMapLayer>();
  private active = true;
  private enabled = false;

  constructor(private readonly http: HttpClient, private readonly data: DataService,
    private readonly scheduleTile: TileScheduler) {
    this.epoch = data.sessionEpoch;
    this.account = data.auth?.uuid ?? '';
    this.authSubscription = data.authDataChanged.subscribe(() => { if (!this.current()) this.close(); });
  }

  current(): boolean {
    return this.active && !!this.account && !!this.data.auth?.accessToken
      && this.epoch === this.data.sessionEpoch && this.account === this.data.auth?.uuid
      && this.region === getServiceRegion() && this.origin === API.BASE_URL;
  }

  private request<T>(load: () => Observable<T>): Observable<T> {
    return defer(() => {
      if (!this.current()) throw new GatewayMapError('SESSION');
      return load();
    }).pipe(timeout(12000), map(value => {
      if (!this.current()) throw new GatewayMapError('SESSION');
      return value;
    }), catchError(error => throwError(() => failure(error))), takeUntil(this.stopped));
  }

  config(): Observable<boolean> {
    return this.request(() => this.http.get<unknown>(API.MAPS.CONFIG)).pipe(map(value => {
      this.enabled = enabledConfig(value);
      return this.enabled;
    }));
  }

  tile(layer: 'base' | 'annotation', coords: L.Coords): Observable<Blob> {
    return this.request(() => {
      const url = `${API.MAPS.TILES}/${layer}/${coords.z}/${coords.x}/${coords.y}`;
      if (!this.enabled || !isGatewayMapsUrl(url)) throw new GatewayMapError('INVALID');
      return this.scheduleTile(() => this.http.get(url, { responseType: 'blob', observe: 'response' }),
        () => this.current());
    }).pipe(map(response => {
      const blob = response.body;
      const mime = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
      if (!(blob instanceof Blob) || blob.size === 0 || blob.size > 512 * 1024
        || (mime !== 'image/png' && mime !== 'image/jpeg') || blob.type !== mime) {
        throw new GatewayMapError('INVALID');
      }
      return blob;
    }));
  }

  layer(kind: 'base' | 'annotation'): L.GridLayer {
    if (!this.current() || !this.enabled) throw new GatewayMapError('SESSION');
    const layer = new AuthenticatedMapLayer(this, kind);
    this.layers.add(layer);
    return layer;
  }

  close(): void {
    if (!this.active) return;
    this.active = false;
    this.authSubscription.unsubscribe();
    this.stopped.next();
    this.stopped.complete();
    for (const layer of this.layers) layer.dispose();
    this.layers.clear();
  }
}

class AuthenticatedMapLayer extends L.GridLayer {
  private readonly pending = new Map<HTMLElement, () => void>();
  private retired = false;

  constructor(private readonly session: GatewayMapSession, private readonly kind: 'base' | 'annotation') {
    super({ minZoom: 1, maxZoom: 18, tileSize: 256, noWrap: true,
      attribution: kind === 'base' ? '&copy; \u5929\u5730\u56fe' : '' });
    this.on('tileunload', event => this.pending.get(event.tile)?.());
    this.on('remove', () => this.dispose());
  }

  override createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement {
    const img = document.createElement('img');
    img.alt = '';
    const subscription = new Subscription();
    let url: string | null = null;
    let finished = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      finished = true;
      clearTimeout(deadline);
      subscription.unsubscribe();
      img.onload = img.onerror = null;
      img.removeAttribute('src');
      if (url !== null) { URL.revokeObjectURL(url); url = null; }
      this.pending.delete(img);
    };
    const settle = (error?: GatewayMapError) => {
      if (finished) return;
      if (this.retired || !this.session.current()) { cleanup(); return; }
      // Keep the decoded image displayed, but retain no object URL after load.
      finished = true;
      clearTimeout(deadline);
      subscription.unsubscribe();
      img.onload = img.onerror = null;
      if (error) img.removeAttribute('src');
      if (url !== null) { URL.revokeObjectURL(url); url = null; }
      this.pending.delete(img);
      done(error, img);
    };
    this.pending.set(img, cleanup);
    if (this.retired || !this.session.current()) { cleanup(); return img; }
    // Covers image decoding too: an HTTP response alone must not retain a URL
    // indefinitely when the host never delivers load/error.
    deadline = setTimeout(() => settle(new GatewayMapError('UNAVAILABLE')), 12000);
    subscription.add(this.session.tile(this.kind, coords).subscribe({
      next: blob => {
        if (finished || this.retired || !this.session.current()) { cleanup(); return; }
        try {
          url = URL.createObjectURL(blob);
          img.onload = () => settle();
          img.onerror = () => settle(new GatewayMapError('INVALID'));
          img.src = url;
        } catch { settle(new GatewayMapError('UNAVAILABLE')); }
      },
      error: error => settle(failure(error)),
    }));
    return img;
  }

  dispose(): void {
    this.retired = true;
    for (const cleanup of [...this.pending.values()]) cleanup();
  }
}
