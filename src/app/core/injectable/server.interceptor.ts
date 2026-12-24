import { Injectable } from "@angular/core";
import {
  HttpRequest,
  HttpResponse,
  HttpErrorResponse,
  HttpEvent,
  HttpHandler,
  HttpInterceptor,
  HttpParams,
  HttpHeaders
} from "@angular/common/http";
import { Observable } from "rxjs";
import { map, catchError } from 'rxjs/operators';
import { throwError } from 'rxjs';
import { NavController } from '@ionic/angular';
import { AuthService } from "../services/auth.service";
import { NoticeService } from "../services/notice.service";
import { DataService } from "../services/data.service";
import { environment } from 'src/environments/environment';
import { TrafficStatisticsService } from '../services/traffic-statistics.service';
import { BLINKER_DEMO_ENABLED, isDemoBackendRequestAllowed } from '../services/demo-mode';

@Injectable()
export class ServerInterceptor implements HttpInterceptor {
  private startupErrorTimer: any = null;
  private lastTransportErrorNoticeAt = 0;
  private readonly startupErrorGraceMs = 9000;
  private readonly transportErrorNoticeCooldownMs = 8000;

  get uuid() {
    if (this.dataService.auth != null)
      return this.dataService.auth.uuid
  }

  get token() {
    if (this.dataService.auth != null)
      return this.dataService.auth.token
  }

  // 判断是否是新版本地后端请求
  private isLocalBackend(req: HttpRequest<any>): boolean {
    return this.matchesBackendEndpoint(req.url, environment.apiBase)
      || this.matchesBackendEndpoint(req.url, environment.deviceApiBase);
  }

  private isAilyAuthBackend(req: HttpRequest<any>): boolean {
    return environment.authMode === 'aily'
      && this.matchesBackendEndpoint(req.url, environment.authApiBase);
  }

  private matchesBackendEndpoint(requestUrl: string, configuredEndpoint: string): boolean {
    try {
      const request = new URL(requestUrl, typeof window !== 'undefined' ? window.location.origin : undefined);
      const configured = new URL(configuredEndpoint);
      if (request.origin === configured.origin) return true;

      if (typeof window === 'undefined') return false;
      const configuredHost = configured.hostname.toLowerCase();
      const configuredIsLoopback = configuredHost === 'localhost'
        || configuredHost === '127.0.0.1'
        || configuredHost === '::1';
      return configuredIsLoopback
        && request.hostname.toLowerCase() === window.location.hostname.toLowerCase()
        && request.protocol === configured.protocol
        && request.port === configured.port;
    } catch (_error) {
      return requestUrl.startsWith(configuredEndpoint);
    }
  }

  private isPublicAilyAuthRequest(req: HttpRequest<any>): boolean {
    return req.url.indexOf('/api/v1/auth/altcha/challenge') > -1
      || req.url.indexOf('/api/v1/auth/email/code') > -1
      || req.url.indexOf('/api/v1/auth/email/login') > -1;
  }

  private isAilyAuthRequest(req: HttpRequest<any>): boolean {
    return req.url.indexOf('/api/v1/auth/') > -1;
  }

  constructor(
    private authService: AuthService,
    private navCtrl: NavController,
    private noticeService: NoticeService,
    private dataService: DataService,
    private trafficStatistics: TrafficStatisticsService
  ) { }

  intercept(req: HttpRequest<any>, next: HttpHandler): Observable<HttpEvent<any>> {
    if (BLINKER_DEMO_ENABLED && !isDemoBackendRequestAllowed(req.method, req.url)) {
      return throwError(new HttpErrorResponse({
        status: 403, statusText: 'Device demo is read-only', url: req.url,
        error: { simulated: true, message: 'Physical device/account changes are disabled in demo mode.' }
      }));
    }
    const skipAuth = req.headers.get('X-Blinker-No-Auth') === '1';
    const suppressErrorToast = req.headers.get('X-Silent-Error') === '1'
      || req.params.get('_silent') === '1';
    const cleanHeaders = req.headers
      .delete('X-Blinker-No-Auth')
      .delete('X-Silent-Error');
    let newReq = req.clone({ headers: cleanHeaders });

    if (skipAuth) {
      // Explicitly unauthenticated local integrations must never receive the
      // Blinker account token or legacy uuid/token query parameters.
    } else if (this.isAilyAuthBackend(req)) {
      const authToken = this.isPublicAilyAuthRequest(req) ? undefined : this.token;
      if (authToken) {
        newReq = newReq.clone({
          headers: newReq.headers.set('Authorization', 'Bearer ' + authToken)
        });
      }
    } else if (this.isLocalBackend(req)) {
      // 新版后端使用 Bearer token 鉴权
      const authToken = this.token || environment.userToken;
      if (authToken) {
        newReq = newReq.clone({
          headers: newReq.headers.set('Authorization', 'Bearer ' + authToken)
        });
      }
      // 不再追加旧版的 uuid/token query
    } else {
      // 旧版云端接口保持原来的 query 参数鉴权
      if (!req.params.has('uuid') && typeof this.token != 'undefined') {
        newReq = newReq.clone({
          params: new HttpParams({ fromString: req.params.toString() }).append('uuid', this.uuid).append('token', this.token)
        });
      }
    }

    const trafficToken = this.trafficStatistics.beginHttp(
      newReq.method,
      newReq.urlWithParams,
      newReq.body,
      newReq.headers
    );
    let trafficRecorded = false;
    const finishTraffic = (status: number, body: any, headers: any) => {
      if (trafficRecorded) return;
      trafficRecorded = true;
      this.trafficStatistics.finishHttp(trafficToken, status, body, headers);
    };

    return next.handle(newReq).pipe(
      map((event: HttpEvent<any>) => {
        if (event instanceof HttpResponse) {
          finishTraffic(event.status, event.body, event.headers);
        }
        if (event instanceof HttpResponse && event.status == 200) {
          if (!BLINKER_DEMO_ENABLED && event.body && typeof event.body.message === 'number' && event.body.message != 1000) {
            this.processErrorCode(event.body.message)
          }
          return event;
        }
        return event;
      }),
      catchError((err: any, caught) => {
        if (err instanceof HttpErrorResponse) {
          finishTraffic(err.status, err.error, err.headers);
          if (!BLINKER_DEMO_ENABLED && err.status === 401 && this.token && !this.isAilyAuthRequest(newReq)) {
            this.authService.logout();
            return throwError(err);
          }
          if (!suppressErrorToast) {
            console.log('ErrorResponse', err.status, err);
            this.processErrorResponse(err.status);
          }
          return throwError(err);
        }
        finishTraffic(0, null, null);
        return throwError(err);
      })
    );
  }

  processErrorResponse(statusCode) {
    if (!this.dataService.initCompleted.value) {
      this.scheduleStartupErrorNotice();
      return;
    }
    this.showTransportErrorOnce();
  }

  private scheduleStartupErrorNotice() {
    if (this.startupErrorTimer != null) return;
    this.startupErrorTimer = window.setTimeout(() => {
      this.startupErrorTimer = null;
      if (this.dataService.initCompleted.value) return;
      this.showTransportErrorOnce();
    }, this.startupErrorGraceMs);
  }

  private showTransportErrorOnce() {
    const now = Date.now();
    if (now - this.lastTransportErrorNoticeAt < this.transportErrorNoticeCooldownMs) return;
    this.lastTransportErrorNoticeAt = now;
    void this.noticeService.showToast(9999);
  }

  processErrorCode(code) {
    // 跳转到登录页
    if (code == 1408 || code == 1008) {
      this.authService.logout();
      this.navCtrl.navigateRoot('/login');
    } else {
      this.noticeService.showToast(code)
    }
  }

}
