import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { sha256 } from '../functions/func';
import { NoticeService } from './notice.service';
import { BlinkerResponse } from '../model/response.model';
import { API } from 'src/app/configs/api.config';
import { DataService } from './data.service';
import { BackendAdapterService } from './backend-adapter.service';
import { environment } from 'src/environments/environment';

@Injectable({
  providedIn: 'root'
})
export class UserService {
  private allInfoInFlight: Promise<boolean> | null = null;
  private lastAllInfoAt = 0;
  private lastAllInfoResult = false;
  private readonly allInfoCooldownMs = 1200;

  get uuid() {
    return this.dataService.auth.uuid;
  }

  get token() {
    return this.dataService.auth.token;
  }

  constructor(
    private http: HttpClient,
    private dataService: DataService,
    private noticeService: NoticeService,
    private adapter: BackendAdapterService
  ) { }

  async getAllInfo(): Promise<boolean> {
    if (this.allInfoInFlight) {
      return this.allInfoInFlight;
    }

    const now = Date.now();
    if (now - this.lastAllInfoAt < this.allInfoCooldownMs) {
      return this.lastAllInfoResult;
    }

    this.allInfoInFlight = this.fetchAllInfo()
      .finally(() => {
        this.allInfoInFlight = null;
        this.lastAllInfoAt = Date.now();
      });

    return this.allInfoInFlight;
  }

  getUserInfo(): Promise<boolean> {
    return this.http
      .get(API.USER.INFO)
      .toPromise()
      .then(response => {
        console.log(response);
        const data = JSON.parse(JSON.stringify(response));
        return data.message == 1000;
      })
      .catch(this.handleError);
  }

  getDeviceInfo(): Promise<boolean> {
    return this.http.get(API.USER.DEVICE)
      .toPromise()
      .then(response => {
        console.log(response);
        const data = JSON.parse(JSON.stringify(response));
        return data.message == 1000;
      })
      .catch(this.handleError);
  }

  saveUserConfig(userConfig): Promise<boolean> {
    console.log('save user config (noop on local backend)', userConfig);
    return Promise.resolve(true);
  }

  delDevice(device) {
    return this.http
      .post(API.USER.DEL_DEVICE, { deviceName: device.deviceName })
      .toPromise()
      .then(response => {
        console.log(response);
        const data = JSON.parse(JSON.stringify(response));
        return data.message == 1000;
      })
      .catch(this.handleError);
  }

  unbindDevice(device) {
    this.delDevice(device);
  }

  bindDevice(device) {
    return new Promise<boolean>(
      async (resolve, reject) => {
        this.getDeviceInfo();
      }
    );
  }

  changePassword(oldPassword, newPassword): Promise<boolean> {
    if (environment.devAuthBypass) return Promise.resolve(true);
    return this.http
      .get(API.USER.CHANGE_PASSWORD, {
        params: {
          oldPassword: sha256(oldPassword),
          newPassword: sha256(newPassword)
        }
      })
      .toPromise()
      .then(response => {
        console.log(response);
        const data = JSON.parse(JSON.stringify(response));
        return data.message == 1000;
      })
      .catch(this.handleError);
  }

  changeProfile(Newusername): Promise<any> {
    if (environment.devAuthBypass) return Promise.resolve(true);
    return this.http
      .get(API.USER.CHANGE_PROFILE, {
        params: {
          username: Newusername
        }
      })
      .toPromise()
      .then(response => {
        console.log(response);
        const data = JSON.parse(JSON.stringify(response));
        return data.message == 1000;
      })
      .catch(this.handleError);
  }

  uploadAvatar(newAvatar): Promise<boolean> {
    console.log('upload avatar (noop on local backend)');
    return Promise.resolve(false);
  }

  cancelAccount(password) {
    console.log(password);
    if (environment.devAuthBypass) return Promise.resolve(true);
    return this.http
      .get(API.USER.CANCEL_ACCOUNT, {
        params: {
          password: sha256(password)
        }
      })
      .toPromise()
      .then(response => {
        console.log(response);
        const data = JSON.parse(JSON.stringify(response));
        return data.message == 1000;
      })
      .catch(this.handleError);
  }

  handleError(error: any): boolean {
    console.error('An error occurred', error);
    return false;
  }

  private async fetchAllInfo(): Promise<boolean> {
    try {
      const offlineSharedState = this.snapshotOfflineSharedState();
      const resp = await this.http.get<BlinkerResponse>(API.USER.ALL).toPromise();
      console.log(JSON.parse(JSON.stringify(resp)));

      if (resp.message != 1000) {
        this.lastAllInfoResult = false;
        return false;
      }

      const adapted = this.adapter.adaptDeviceList(resp);
      const devices = adapted.detail.devices || [];
      const brokers = adapted.detail.brokers || [];
      const pendingDevices = devices;

      await this.loadDeviceConnections(pendingDevices, brokers);

      this.dataService.load(adapted.detail);
      this.restoreOfflineSharedState(offlineSharedState);
      this.lastAllInfoResult = true;
      return true;
    } catch (error) {
      this.lastAllInfoResult = this.handleError(error);
      return false;
    } finally {
      await this.noticeService.hideLoading();
    }
  }

  private async loadDeviceConnections(devices: any[], brokers: any[]) {
    if (!devices || devices.length === 0) return;

    const concurrency = this.getConnectionConcurrency();
    for (let i = 0; i < devices.length; i += concurrency) {
      const batch = devices.slice(i, i + concurrency);
      await Promise.all(batch.map(device => this.loadDeviceConnection(device, brokers)));

      if (i + concurrency < devices.length) {
        await this.sleep(this.getConnectionBatchPauseMs());
      }
    }
  }

  private async loadDeviceConnection(device: any, brokers: any[]) {
    const url = `${environment.apiBase}/user/device/${device.deviceName}/connection`;
    const retryDelays = this.getConnectionRetryDelays();
    let lastError: any = null;

    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        const connResp = await this.http.get<BlinkerResponse>(url).toPromise();
        if (connResp.message == 1000) {
          this.applyDeviceConnection(device, brokers, connResp.detail || {});
          return true;
        }

        lastError = connResp;
      } catch (error) {
        lastError = error;
      }

      if (attempt < retryDelays.length) {
        await this.sleep(this.withJitter(retryDelays[attempt]));
      }
    }

    console.warn('get device connection failed', device.deviceName, lastError);
    return false;
  }

  private applyDeviceConnection(device: any, brokers: any[], conn: any) {
    if (!device.config) {
      device.config = {};
    }

    const previousBrokerKey = device.config.broker || device.deviceName;
    const brokerKey = conn.clientId || previousBrokerKey;

    device.config.username = conn.username;
    device.config.password = conn.password;
    device.config.clientId = brokerKey;
    device.config.broker = brokerKey;

    const broker = brokers.find(brokerItem =>
      brokerItem.deviceName === previousBrokerKey
      || brokerItem.deviceName === device.deviceName
      || brokerItem.deviceName === brokerKey
    );

    if (broker) {
      broker.deviceName = brokerKey;
      broker.iotId = conn.username;
      broker.iotToken = conn.password;
    }
  }

  private getConnectionConcurrency() {
    return this.isLocalApiBase() ? 4 : 2;
  }

  private getConnectionBatchPauseMs() {
    return this.isLocalApiBase() ? 80 : 180;
  }

  private getConnectionRetryDelays() {
    return this.isLocalApiBase()
      ? [120, 240, 480, 960]
      : [300, 600, 1200, 2400];
  }

  private isLocalApiBase() {
    return /^https?:\/\/(localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/i.test(environment.apiBase);
  }

  private withJitter(delayMs: number) {
    const factor = 0.85 + Math.random() * 0.3;
    return Math.round(delayMs * factor);
  }

  private sleep(delayMs: number) {
    return new Promise(resolve => window.setTimeout(resolve, delayMs));
  }

  private snapshotOfflineSharedState() {
    const currentShare = this.dataService.share;
    const currentDevices = this.dataService.device && this.dataService.device.dict
      ? Object.keys(this.dataService.device.dict)
        .map(id => this.dataService.device.dict[id])
        .filter(device => device && device.config && device.config.isShared)
        .map(device => JSON.parse(JSON.stringify(device)))
      : [];

    return {
      shared: currentShare && Array.isArray(currentShare.shared)
        ? currentShare.shared.map(item => ({ ...item }))
        : [],
      devices: currentDevices
    };
  }

  private restoreOfflineSharedState(state) {
    if (!state) return;

    if (!this.dataService.share) {
      this.dataService.share = {
        share: {},
        share0: {},
        shared: [],
        shared0: []
      };
    }

    if (!Array.isArray(this.dataService.share.shared)) {
      this.dataService.share.shared = [];
    }

    state.shared.forEach(sharedItem => {
      const exists = this.dataService.share.shared.some(item => item.deviceName === sharedItem.deviceName);
      if (!exists) {
        this.dataService.share.shared.push(sharedItem);
      }
    });

    state.devices.forEach(device => {
      const deviceId = device.deviceName ? device.deviceName.substr(0, 12) : '';
      if (!deviceId || this.dataService.device.dict[deviceId]) return;
      this.dataService.addOrUpdateLocalDevice(device);
    });
  }
}
