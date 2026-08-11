import { Injectable } from '@angular/core';
import { Geolocation } from '@ionic-native/geolocation/ngx';
import { Diagnostic } from '@awesome-cordova-plugins/diagnostic/ngx';
import { Platform } from '@ionic/angular';
import coordtransform from 'coordtransform';
import { environment } from 'src/environments/environment';

declare var AMap: any;

@Injectable({
  providedIn: 'root'
})
export class GeolocationService {

  private readonly defaultAmapApiUrl = environment.amapApiUrl || '';
  amapApiUrl = this.defaultAmapApiUrl;
  amapKey = environment.amapKey || ''
  amapSecurityKey = environment.amapSecurityKey || ''

  currentPosition = [103.9787507031, 30.6336840719]

  get latitude() {
    return this.currentPosition[1]
  }

  set latitude(latitude) {
    this.currentPosition[1] = latitude
  }

  get longitude() {
    return this.currentPosition[0]
  }

  set longitude(longitude) {
    this.currentPosition[0] = longitude
  }

  address;
  addressString;

  private amapReady: Promise<any> | null = null;
  private readonly amapConfigStorageKey = 'blinker.map.amapConfig';

  constructor(
    private geolocation: Geolocation,
    private diagnostic: Diagnostic,
    private platform: Platform
  ) {
    this.restoreAmapConfig();
  }

  getAmapConfig() {
    return {
      apiUrl: this.amapApiUrl,
      apiKey: this.amapKey,
      securityKey: this.amapSecurityKey
    };
  }

  setAmapConfig(apiUrl: string, apiKey: string, securityKey = ''): boolean {
    const nextApiUrl = this.normalizeAmapApiUrl(apiUrl);
    const nextApiKey = String(apiKey || '').trim();
    const nextSecurityKey = String(securityKey || '').trim();
    if (nextApiUrl === this.amapApiUrl
      && nextApiKey === this.amapKey
      && nextSecurityKey === this.amapSecurityKey) return false;
    this.amapApiUrl = nextApiUrl;
    this.amapKey = nextApiKey;
    this.amapSecurityKey = nextSecurityKey;
    this.amapReady = null;
    try {
      localStorage.setItem(this.amapConfigStorageKey, JSON.stringify({
        apiUrl: nextApiUrl,
        apiKey: nextApiKey,
        securityKey: nextSecurityKey
      }));
    } catch (_error) { }
    return true;
  }

  private normalizeAmapApiUrl(apiUrl: string): string {
    const candidate = String(apiUrl || '').trim();
    if (!candidate) return '';
    return /^https?:\/\/\S+$/i.test(candidate) ? candidate : '';
  }

  private restoreAmapConfig() {
    try {
      const raw = localStorage.getItem(this.amapConfigStorageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (typeof parsed?.apiUrl === 'string') {
        this.amapApiUrl = this.normalizeAmapApiUrl(parsed.apiUrl);
      }
      if (typeof parsed?.apiKey === 'string') this.amapKey = parsed.apiKey.trim();
      if (typeof parsed?.securityKey === 'string') this.amapSecurityKey = parsed.securityKey.trim();
    } catch (_error) { }
  }

  /**
   * 动态加载高德 JSAPI 2.0（幂等，避免重复注入 script）
   */
  private loadAMap(): Promise<any> {
    if (this.amapReady) {
      return this.amapReady;
    }

    this.amapReady = new Promise((resolve, reject) => {
      const win = window as any;

      if (!this.amapApiUrl) {
        reject('高德 API 地址未配置');
        return;
      }

      if (!this.amapKey) {
        reject('高德 Key 未配置');
        return;
      }

      if (!this.amapSecurityKey) {
        reject('高德安全密钥未配置');
        return;
      }

      // JSAPI 2.0 要求先配置安全密钥
      win._AMapSecurityConfig = {
        securityJsCode: this.amapSecurityKey
      };

      const ensurePlugins = (AMap: any) => {
        if (AMap.Geolocation && AMap.Geocoder) {
          resolve(AMap);
        } else {
          AMap.plugin(['AMap.Geolocation', 'AMap.Geocoder'], () => {
            resolve(AMap);
          }, (err: any) => {
            reject(err);
          });
        }
      };

      const loadByLoader = () => {
        if (!win.AMapLoader) {
          reject('AMapLoader 加载失败');
          return;
        }
        win.AMapLoader.load({
          key: this.amapKey,
          version: '2.0',
          plugins: ['AMap.Geolocation', 'AMap.Geocoder']
        }).then(ensurePlugins).catch(reject);
      };

      // 如果 AMap 已经存在，直接补充插件即可
      if (win.AMap) {
        ensurePlugins(win.AMap);
        return;
      }

      // 如果 Loader 脚本已经加载，直接调用
      if (win.AMapLoader) {
        loadByLoader();
        return;
      }

      const script = document.createElement('script');
      script.type = 'text/javascript';
      script.src = this.amapApiUrl;
      script.onload = () => loadByLoader();
      script.onerror = () => reject('高德 Loader 脚本加载失败');
      document.head.appendChild(script);
    });

    return this.amapReady;
  }

  async getUserPosition(): Promise<boolean> {
    if (this.platform.is('cordova') && this.platform.is('android')) {
      if (await this.diagnostic.isNetworkLocationEnabled() && await this.diagnostic.isGpsLocationEnabled()) {
        return this.geolocation.getCurrentPosition({ enableHighAccuracy: true })
          .then(resp => {
            this.currentPosition = coordtransform.wgs84togcj02(resp.coords.longitude, resp.coords.latitude)
            console.log(this.currentPosition);
            return true
          })
          .catch((error) => {
            console.log('Error getting location', error);
            console.log(error.message);
            return false
          });
      }
    }

    // PWA / 浏览器环境：优先使用浏览器定位，失败后再尝试高德 JSAPI
    if ('geolocation' in navigator) {
      try {
        const browserPosition: GeolocationPosition = await new Promise((resolve, reject) => {
          navigator.geolocation.getCurrentPosition(resolve, reject, {
            enableHighAccuracy: true,
            timeout: 10000,
            maximumAge: 0
          });
        });
        this.currentPosition = coordtransform.wgs84togcj02(
          browserPosition.coords.longitude,
          browserPosition.coords.latitude
        );
        return true;
      } catch (error) {
        console.warn('浏览器定位失败，尝试高德定位', error);
      }
    }

    return this.loadAMap().then((AMap: any) => {
      return new Promise<boolean>((resolve) => {
        const geolocation = new AMap.Geolocation({
          enableHighAccuracy: true,
          timeout: 10000,
          needAddress: true,
          convert: true
        });
        geolocation.getCurrentPosition((status: string, result: any) => {
          console.log('AMap geolocation result', status, result);
          if (status === 'complete' && result && result.position) {
            this.longitude = result.position.lng;
            this.latitude = result.position.lat;
            if (result.formattedAddress) {
              this.address = result.formattedAddress;
            }
            resolve(true);
          } else {
            // 兜底：保持默认坐标，避免界面打不开
            console.warn('AMap 定位未返回精确结果，使用默认坐标', result);
            resolve(true);
          }
        });
      });
    }).catch((error) => {
      console.error('高德 JSAPI 加载失败', error);
      // 仍然返回 true，让地图用默认坐标初始化
      return true;
    });
  }

  getAddress(position): Promise<boolean> {
    return this.loadAMap().then((AMap: any) => {
      return new Promise<boolean>((resolve) => {
        const geocoder = new AMap.Geocoder({
          radius: 1000,
          extensions: 'all'
        });
        geocoder.getAddress(position, (status: string, result: any) => {
          console.log('AMap regeo result', status, result);
          if (status === 'complete' && result && result.regeocode) {
            this.address = result.regeocode.formattedAddress;
            resolve(true);
          } else {
            // 高德未返回地址时给出坐标兜底
            this.address = `${position[0].toFixed(4)}, ${position[1].toFixed(4)}`;
            resolve(false);
          }
        });
      });
    }).catch((error) => {
      console.error('高德逆地理编码失败', error);
      // 兜底：用坐标作为地址，避免界面空白
      this.address = `${position[0].toFixed(4)}, ${position[1].toFixed(4)}`;
      return false;
    });
  }

}
