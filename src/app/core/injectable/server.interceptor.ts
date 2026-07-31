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

@Injectable()
export class ServerInterceptor implements HttpInterceptor {

  get uuid() {
    if (this.dataService.auth != null)
      return this.dataService.auth.uuid
  }

  get token() {
    if (this.dataService.auth != null)
      return this.dataService.auth.token
  }

  private isGatewayRequest(req: HttpRequest<any>): boolean {
    return req.url.startsWith(environment.apiBase);
  }

  private isDeviceBackendRequest(req: HttpRequest<any>): boolean {
    return req.url.startsWith(environment.deviceApiBase);
  }

  private isPublicAuthRequest(req: HttpRequest<any>): boolean {
    return req.url.indexOf('/api/v1/auth/altcha/challenge') > -1
      || req.url.indexOf('/api/v1/auth/email/code') > -1
      || req.url.indexOf('/api/v1/auth/email/login') > -1;
  }

  private isAuthRequest(req: HttpRequest<any>): boolean {
    return req.url.indexOf('/api/v1/auth/') > -1;
  }

  constructor(
    private authService: AuthService,
    private navCtrl: NavController,
    private noticeService: NoticeService,
    private dataService: DataService
  ) { }

  intercept(req: HttpRequest<any>, next: HttpHandler): Observable<HttpEvent<any>> {
    let newReq = req.clone();

    if (this.isGatewayRequest(req)) {
      const authToken = this.isPublicAuthRequest(req) ? undefined : this.token;
      if (authToken) {
        newReq = newReq.clone({
          headers: newReq.headers.set('Authorization', 'Bearer ' + authToken)
        });
      }
    } else if (this.isDeviceBackendRequest(req)) {
      const authToken = this.token || environment.userToken;
      if (authToken) {
        newReq = newReq.clone({
          headers: newReq.headers.set('Authorization', 'Bearer ' + authToken)
        });
      }
    } else {
      // 旧版云端接口保持原来的 query 参数鉴权
      if (!req.params.has('uuid') && typeof this.token != 'undefined') {
        newReq = req.clone({
          params: new HttpParams({ fromString: req.params.toString() }).append('uuid', this.uuid).append('token', this.token)
        });
      }
    }

    return next.handle(newReq).pipe(
      map((event: HttpEvent<any>) => {
        if (event instanceof HttpResponse && event.status == 200) {
          if (event.body && typeof event.body.message != 'undefined' && event.body.message != 1000) {
            this.processErrorCode(event.body.message)
          }
          return event;
        }
        return event;
      }),
      catchError((err: any, caught) => {
        if (err instanceof HttpErrorResponse) {
          console.log('ErrorResponse', err.status, err);
          const suppressToast = newReq.headers.get('X-Silent-Error') === '1';
          if (err.status === 401 && this.token && !this.isAuthRequest(newReq)) {
            this.authService.logout();
            return throwError(err);
          }
          if (!suppressToast) {
            this.processErrorResponse(err.status);
          }
          return throwError(err);
        }
        return throwError(err);
      })
    );
  }

  processErrorResponse(statusCode) {
    this.noticeService.showToast(9999)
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
