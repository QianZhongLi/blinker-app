import { Injectable } from '@angular/core';
import { Platform } from '@ionic/angular';

/**
 * WebAdapterService
 * 
 * 这个服务用于在PWA环境中模拟Cordova插件的功能，
 * 使用Web API替代原生功能，实现跨平台兼容。
 */
@Injectable({
  providedIn: 'root'
})
export class WebAdapterService {

  constructor(private platform: Platform) { }

  /**
   * 检查当前环境是否为PWA
   */
  isPwa(): boolean {
    return !this.platform.is('cordova') && window.matchMedia('(display-mode: standalone)').matches;
  }

  /**
   * 检查当前环境是否为浏览器
   */
  isBrowser(): boolean {
    return !this.platform.is('cordova');
  }

  /**
   * 获取设备信息
   */
  getDeviceInfo() {
    return {
      uuid: this.generateUUID(),
      model: navigator.userAgent,
      platform: navigator.platform,
      version: navigator.appVersion,
      manufacturer: 'Web Browser',
      isVirtual: false,
      serial: this.generateUUID()
    };
  }

  /**
   * 获取网络状态
   */
  getNetworkType() {
    // 安全检查navigator.connection
    const nav = navigator as any;
    if (nav && typeof nav.connection !== 'undefined') {
      return nav.connection.effectiveType || 'unknown';
    }
    return navigator.onLine ? 'online' : 'offline';
  }

  /**
   * 获取地理位置
   */
  async getGeolocation() {
    return new Promise((resolve, reject) => {
      if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (position) => {
            resolve({
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
              accuracy: position.coords.accuracy,
              altitude: position.coords.altitude,
              timestamp: position.timestamp
            });
          },
          (error) => {
            reject(error);
          }
        );
      } else {
        reject(new Error('Geolocation is not supported by this browser.'));
      }
    });
  }

  /**
   * 请求通知权限
   */
  async requestNotificationPermission() {
    if ('Notification' in window) {
      const permission = await Notification.requestPermission();
      return permission;
    }
    return 'denied';
  }

  /**
   * 显示通知
   */
  showNotification(title: string, options: NotificationOptions = {}) {
    if ('Notification' in window && Notification.permission === 'granted') {
      return new Notification(title, options);
    }
    return null;
  }

  /**
   * 生成UUID
   */
  private generateUUID() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
      const r = Math.random() * 16 | 0;
      const v = c === 'x' ? r : (r & 0x3 | 0x8);
      return v.toString(16);
    });
  }

  /**
   * 检查是否支持蓝牙
   */
  hasBluetoothSupport() {
    return 'bluetooth' in navigator;
  }

  /**
   * 检查是否支持Web蓝牙
   */
  hasWebBluetoothSupport() {
    return 'bluetooth' in navigator && 'requestDevice' in (navigator as any).bluetooth;
  }

  /**
   * 检查是否支持振动
   */
  hasVibrationSupport() {
    return 'vibrate' in navigator;
  }

  /**
   * 振动
   */
  vibrate(pattern: number | number[]) {
    if (this.hasVibrationSupport()) {
      navigator.vibrate(pattern);
      return true;
    }
    return false;
  }

  /**
   * 检查是否支持屏幕方向控制
   */
  hasScreenOrientationSupport() {
    return 'screen' in window && 'orientation' in window.screen;
  }

  /**
   * 锁定屏幕方向
   */
  lockScreenOrientation(orientation: OrientationLockType) {
    if (this.hasScreenOrientationSupport()) {
      try {
        screen.orientation.lock(orientation);
        return true;
      } catch (error) {
        console.error('Failed to lock screen orientation:', error);
      }
    }
    return false;
  }

  /**
   * 解锁屏幕方向
   */
  unlockScreenOrientation() {
    if (this.hasScreenOrientationSupport()) {
      try {
        screen.orientation.unlock();
        return true;
      } catch (error) {
        console.error('Failed to unlock screen orientation:', error);
      }
    }
    return false;
  }

  /**
   * 检查是否支持文件系统访问
   */
  hasFileSystemSupport() {
    return 'showOpenFilePicker' in window;
  }

  /**
   * 打开文件选择器
   */
  async openFilePicker(options: any = {}) {
    if (this.hasFileSystemSupport()) {
      try {
        const fileHandles = await (window as any).showOpenFilePicker(options);
        const files = await Promise.all(fileHandles.map(async (handle: any) => {
          return await handle.getFile();
        }));
        return files;
      } catch (error) {
        console.error('Failed to open file picker:', error);
        return [];
      }
    }
    return [];
  }

  /**
   * 检查是否支持共享
   */
  hasShareSupport() {
    return 'share' in navigator;
  }

  /**
   * 分享内容
   */
  async share(data: ShareData) {
    if (this.hasShareSupport()) {
      try {
        await navigator.share(data);
        return true;
      } catch (error) {
        console.error('Failed to share:', error);
      }
    }
    return false;
  }
  
  /**
   * 模拟权限服务的蓝牙权限请求
   */
  checkBluetoothPermission() {
    return new Promise<boolean>((resolve) => {
      if (this.isBrowser()) {
        console.log('Web环境不支持蓝牙权限请求');
        resolve(false);
      } else {
        resolve(true);
      }
    });
  }
}

