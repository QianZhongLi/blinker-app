import { Injectable } from '@angular/core';
import { SwUpdate } from '@angular/service-worker';
import { ToastService } from './toast.service';
import { BehaviorSubject, from, Observable, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';

/**
 * 离线服务
 *
 * 用于管理PWA的离线功能和缓存策略
 */
@Injectable({
  providedIn: 'root'
})
export class OfflineService {
  private onlineStatusSubject = new BehaviorSubject<boolean>(navigator.onLine);
  public onlineStatus$ = this.onlineStatusSubject.asObservable();
  private updatePending = false;
  private updateVisibilityHandler?: () => void;
  private pendingNavigationErrorMessage = '';

  constructor(
    private swUpdate: SwUpdate,
    private toastService: ToastService
  ) {
    this.initOnlineStatusMonitoring();
    this.initServiceWorkerUpdates();
  }

  /**
   * 初始化在线状态监控
   */
  private initOnlineStatusMonitoring() {
    // 监听在线状态变化
    window.addEventListener('online', () => {
      this.onlineStatusSubject.next(true);
      this.toastService.show({
        message: '网络已连接',
        delay: 3000
      });
    });

    window.addEventListener('offline', () => {
      this.onlineStatusSubject.next(false);
      this.toastService.show({
        message: '网络已断开，应用进入离线模式',
        delay: 5000
      });
    });
  }

  /**
   * 初始化Service Worker更新检查
   */
  private initServiceWorkerUpdates() {
    if (this.swUpdate.isEnabled) {
      // 检查更新
      this.swUpdate.available.subscribe(() => {
        this.promptUserToUpdate();
      });

      // The worker registers after the app becomes stable (or after 30s).
      // Check once after that window instead of waiting up to an hour.
      setTimeout(() => this.checkForUpdate(), 35 * 1000);

      // 定期检查更新（每小时）
      setInterval(() => {
        this.checkForUpdate();
      }, 60 * 60 * 1000);
    }
  }

  private checkForUpdate() {
    this.swUpdate.checkForUpdate().catch(err => {
      console.warn('PWA 更新检查失败:', err);
    });
  }

  /**
   * 提示用户更新应用
   */
  private promptUserToUpdate() {
    if (this.updatePending) {
      return;
    }
    this.updatePending = true;

    // Keep visible work intact. The waiting worker is activated as soon as the
    // app moves to the background, so the next foreground starts on one version.
    this.toastService.show({
      message: '新版本已准备，将在 APP 退到后台后自动更新',
      delay: 5000
    });

    if (document.visibilityState === 'hidden') {
      this.updateApp();
      return;
    }

    this.updateVisibilityHandler = () => {
      if (document.visibilityState !== 'hidden') {
        return;
      }
      this.removeUpdateVisibilityHandler();
      this.updateApp();
    };
    document.addEventListener('visibilitychange', this.updateVisibilityHandler);
  }

  private removeUpdateVisibilityHandler() {
    if (!this.updateVisibilityHandler) {
      return;
    }
    document.removeEventListener('visibilitychange', this.updateVisibilityHandler);
    this.updateVisibilityHandler = undefined;
  }

  /**
   * 更新应用
   */
  private updateApp() {
    this.removeUpdateVisibilityHandler();
    this.swUpdate.activateUpdate()
      .then(() => window.location.reload())
      .catch(err => {
        this.updatePending = false;
        console.warn('PWA 更新激活失败:', err);
        this.toastService.show({
          message: '新版本暂未能启用，稍后会自动重试',
          delay: 3000
        });
      });
  }

  /**
   * 检查资源是否已缓存
   */
  public isResourceCached(url: string): Observable<boolean> {
    if (!('caches' in window)) {
      return of(false);
    }

    return from(caches.match(url)).pipe(
      map(response => !!response),
      catchError(() => of(false))
    );
  }

  /**
   * 预缓存资源
   */
  public precacheResources(urls: string[]): Promise<void[]> {
    if (!('caches' in window)) {
      return Promise.resolve([]);
    }

    return caches.open('blinker-dynamic-cache').then(cache => {
      return Promise.all(urls.map(url => {
        return fetch(url)
          .then(response => {
            if (response.ok) {
              return cache.put(url, response);
            }
            throw new Error(`Failed to fetch ${url}`);
          })
          .catch(error => {
            console.error('预缓存资源失败:', error);
          });
      }));
    });
  }

  /**
   * 清除缓存
   */
  public clearCache(): Promise<boolean> {
    if (!('caches' in window)) {
      return Promise.resolve(false);
    }

    return caches.keys().then(cacheNames => {
      return Promise.all(
        cacheNames.map(cacheName => {
          return caches.delete(cacheName);
        })
      ).then(() => true);
    }).catch(() => false);
  }

  /**
   * 获取当前在线状态
   */
  public isOnline(): boolean {
    return navigator.onLine;
  }

  /**
   * Lazy route chunks are intentionally loaded on first use. If that first use
   * happens without a reachable PWA server, keep the cached shell usable and
   * explain why the requested page could not open.
   */
  public handleNavigationError(error: unknown): boolean {
    const message = this.navigationErrorMessage(error);
    if (!this.isLazyRouteLoadError(message)) {
      return false;
    }

    this.pendingNavigationErrorMessage = navigator.onLine
      ? '页面资源暂时无法加载，请稍后重试'
      : '该页面尚未缓存，请联网后重试';
    return true;
  }

  /** Show the route failure only after the cached home page is visible. */
  public showNavigationRecoveryMessage() {
    if (!this.pendingNavigationErrorMessage) {
      return;
    }

    this.toastService.show({
      message: this.pendingNavigationErrorMessage,
      delay: 5000
    });
    this.pendingNavigationErrorMessage = '';
  }

  private navigationErrorMessage(error: unknown): string {
    if (!error) {
      return '';
    }
    if (typeof error === 'string') {
      return error;
    }
    const value = error as {
      message?: unknown;
      name?: unknown;
      ngOriginalError?: unknown;
    };
    return [
      value.name,
      value.message,
      value.ngOriginalError && this.navigationErrorMessage(value.ngOriginalError),
      String(error)
    ].filter(Boolean).join(' ');
  }

  private isLazyRouteLoadError(message: string): boolean {
    return /ChunkLoadError|Loading chunk|dynamically imported module|module script|Failed to fetch/i.test(message);
  }
}

