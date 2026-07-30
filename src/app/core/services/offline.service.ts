import { Injectable } from '@angular/core';
import { SwUpdate } from '@angular/service-worker';
import { ToastService } from './toast.service';
import { from, Observable, of, Subject } from 'rxjs';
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
  private onlineStatusSubject = new Subject<boolean>();
  public onlineStatus$ = this.onlineStatusSubject.asObservable();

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
    // 初始状态
    this.onlineStatusSubject.next(navigator.onLine);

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

      // 定期检查更新（每小时）
      setInterval(() => {
        this.swUpdate.checkForUpdate().then(() => {
          console.log('检查更新完成');
        }).catch(err => {
          console.error('检查更新失败:', err);
        });
      }, 60 * 60 * 1000);
    }
  }

  /**
   * 提示用户更新应用
   */
  private promptUserToUpdate() {
    // 使用简单的toast提示，因为showConfirm不存在
    this.toastService.show({
      message: '有新版本的应用可用，正在更新...',
      delay: 3000
    });
    
    // 延迟一段时间后自动更新
    setTimeout(() => {
      this.updateApp();
    }, 3000);
  }

  /**
   * 更新应用
   */
  private updateApp() {
    this.swUpdate.activateUpdate().then(() => {
      window.location.reload();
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
}

