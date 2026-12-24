import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { sha256 } from '../functions/func';
import { NoticeService } from './notice.service';
import { BlinkerResponse } from '../model/response.model';
import { API, API_BASE } from 'src/app/configs/api.config';
import { DataService } from './data.service';
import { BackendAdapterService } from './backend-adapter.service';
import { environment } from 'src/environments/environment';
import { Storage } from '@ionic/storage';
import { clearDeviceConfigCacheEntries } from './revisioned-device-config';
import { BLINKER_DEMO_ENABLED, createDemoAccount } from './demo-mode';
import { timeout } from 'rxjs/operators';

export interface DeviceAuthorizationRecoveryDetail {
  uuid: string;
  action: 'rotate' | 'rebind';
  authKey?: string;
  disconnected: number;
  status: string;
}

@Injectable({
  providedIn: 'root'
})
export class UserService {
  private demoInfoLoaded = false;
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
    private adapter: BackendAdapterService,
    private storage: Storage
  ) { }

  async getAllInfo(): Promise<boolean> {
    if (BLINKER_DEMO_ENABLED) return this.loadDemoInfo();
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
        const data = JSON.parse(JSON.stringify(response));
        return data.message == 1000;
      })
      .catch(this.handleError);
  }

  getDeviceInfo(): Promise<boolean> {
    return this.http.get(API.USER.DEVICE)
      .toPromise()
      .then(response => {
        const data = JSON.parse(JSON.stringify(response));
        return data.message == 1000;
      })
      .catch(this.handleError);
  }

  saveUserConfig(userConfig): Promise<boolean> {
    if (BLINKER_DEMO_ENABLED) return Promise.resolve(true);
    if (!Array.isArray(userConfig?.deviceList)) {
      return Promise.resolve(true);
    }

    return this.storage
      .set(this.getDeviceOrderStorageKey(), userConfig.deviceList.slice())
      .then(() => true)
      .catch(this.handleError);
  }

  delDevice(device) {
    return this.http
      .post(API.USER.DEL_DEVICE, { deviceName: device.deviceName })
      .toPromise()
      .then(async response => {
        const data = JSON.parse(JSON.stringify(response));
        const deleted = data.message == 1000;
        if (deleted) await this.clearDeviceConfigCache(device);
        return deleted;
      })
      .catch(this.handleError);
  }

  rotateDeviceAuthKey(device): Promise<DeviceAuthorizationRecoveryDetail | null> {
    const deviceId = encodeURIComponent(String(device?.deviceName || ''));
    return this.http
      .post(`${API.USER.ROTATE_DEVICE_AUTHKEY}/${deviceId}/auth-key/rotate`, {})
      .toPromise()
      .then(response => {
        const data = JSON.parse(JSON.stringify(response));
        return data.message == 1000 ? data.detail as DeviceAuthorizationRecoveryDetail : null;
      })
      .catch(error => {
        this.handleError(error);
        return null;
      });
  }

  resetDeviceAuthIdentity(device): Promise<DeviceAuthorizationRecoveryDetail | null> {
    const deviceId = encodeURIComponent(String(device?.deviceName || ''));
    return this.http
      .post(`${API.USER.RESET_DEVICE_IDENTITY}/${deviceId}/auth-identity/reset`, {})
      .toPromise()
      .then(response => {
        const data = JSON.parse(JSON.stringify(response));
        return data.message == 1000 ? data.detail as DeviceAuthorizationRecoveryDetail : null;
      })
      .catch(error => {
        this.handleError(error);
        return null;
      });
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
        const data = JSON.parse(JSON.stringify(response));
        return data.message == 1000;
      })
      .catch(this.handleError);
  }

  uploadAvatar(newAvatar): Promise<boolean> {
    return Promise.resolve(false);
  }

  cancelAccount(password) {
    if (environment.devAuthBypass) return Promise.resolve(true);
    return this.http
      .get(API.USER.CANCEL_ACCOUNT, {
        params: {
          password: sha256(password)
        }
      })
      .toPromise()
      .then(response => {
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
      const resp: any = await this.http.get(API.USER.ALL, {
        params: { view: 'compact-v1' }
      }).toPromise();

      const adapted = this.adapter.adaptDeviceList(resp);
      if (adapted.message != 1000) {
        this.lastAllInfoResult = false;
        return false;
      }

      const devices = adapted.detail.devices || [];
      const brokers = adapted.detail.brokers || [];
      const pendingDevices = devices;

      await this.loadDeviceConnections(pendingDevices, brokers);

      this.dataService.load(adapted.detail);
      await this.restoreDeviceOrder();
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

  private getDeviceOrderStorageKey(): string {
    return `homeDeviceOrderV2:${this.uuid || 'local-user'}`;
  }

  private async loadDemoInfo(): Promise<boolean> {
    if (this.demoInfoLoaded) return true;
    this.demoInfoLoaded = true;
    if (!this.dataService.device?.list?.length) this.dataService.load(createDemoAccount());
    try {
      // Read the existing list without obtaining MQTT credentials. An
      // unavailable server leaves the bundled boards ready for local use.
      const response = await this.http.get(API.USER.ALL, {
        headers: { 'X-Silent-Error': '1' }, params: { view: 'compact-v1' }
      }).pipe(timeout(2000)).toPromise();
      const adapted = this.adapter.adaptDeviceList(response);
      if (adapted.message === 1000 && adapted.detail?.devices?.length) {
        adapted.detail.brokers = [];
        this.dataService.load(adapted.detail);
      }
    } catch (_) {
      // The demo is intentionally usable without a server or login.
    }
    return true;
  }

  private async restoreDeviceOrder(): Promise<void> {
    const currentOrder = this.dataService.device?.list;
    if (!Array.isArray(currentOrder)) return;

    try {
      const savedOrder = await this.storage.get(this.getDeviceOrderStorageKey());
      if (!Array.isArray(savedOrder)) return;

      const availableIds = new Set(currentOrder);
      const restoredOrder = savedOrder.filter(deviceId => availableIds.has(deviceId));
      const restoredIds = new Set(restoredOrder);
      currentOrder.forEach(deviceId => {
        if (!restoredIds.has(deviceId)) restoredOrder.push(deviceId);
      });

      this.dataService.device.list = restoredOrder;
    } catch (error) {
      console.warn('restore home device order failed', error);
    }
  }

  private async loadDeviceConnections(devices: any[], brokers: any[]) {
    if (!devices || devices.length === 0) return;

    const resolvedDevices = await this.loadDeviceConnectionsBatch(devices, brokers);
    const pendingDevices = devices.filter(device => !resolvedDevices.has(device.deviceName));
    if (pendingDevices.length === 0) return;

    const concurrency = this.getConnectionConcurrency();
    for (let i = 0; i < pendingDevices.length; i += concurrency) {
      const batch = pendingDevices.slice(i, i + concurrency);
      await Promise.all(batch.map(device => this.loadDeviceConnection(device, brokers)));

      if (i + concurrency < pendingDevices.length) {
        await this.sleep(this.getConnectionBatchPauseMs());
      }
    }
  }

  private async loadDeviceConnectionsBatch(devices: any[], brokers: any[]): Promise<Set<string>> {
    const resolved = new Set<string>();
    try {
      const url = `${API_BASE}/user/device/connections`;
      const preferredClientId = this.getAccountMqttClientId();
      const response = await this.http.get<BlinkerResponse>(url, {
        headers: { 'X-Silent-Error': '1' },
        params: preferredClientId
          ? { clientId: preferredClientId, mode: 'account-v1' }
          : { mode: 'account-v1' }
      }).toPromise();
      const detail: any = response?.detail || {};
      const accountConnection = detail.connection;
      const aliases = Array.isArray(detail.aliases) ? detail.aliases : [];
      if (response?.message === 1000 && accountConnection?.clientId) {
        this.setAccountMqttClientId(String(accountConnection.clientId));
        const aliasByUuid = new Map<string, number>(
          aliases
            .filter(item => item?.uuid && Number(item?.alias) > 0)
            .map(item => [String(item.uuid), Number(item.alias)] as [string, number])
        );
        this.applyAccountConnection(devices, brokers, accountConnection, aliasByUuid);
        devices.forEach(device => resolved.add(device.deviceName));
        return resolved;
      }

      const connections = Array.isArray(detail.connections) ? detail.connections : [];
      const connectionByUuid = new Map(
        connections
          .filter(connection => connection?.uuid)
          .map(connection => [String(connection.uuid), connection])
      );

      if (response?.message !== 1000 || connectionByUuid.size === 0) {
        return resolved;
      }

      devices.forEach(device => {
        const connection = connectionByUuid.get(String(device.deviceName));
        if (!connection) return;
        this.applyDeviceConnection(device, brokers, connection);
        resolved.add(device.deviceName);
      });
    } catch (error) {
      console.warn('batch device connection unavailable, using compatibility fallback', error);
    }
    return resolved;
  }

  private getAccountMqttClientId(): string {
    try {
      return sessionStorage.getItem('blinkerAccountMqttClientId') || '';
    } catch (_error) {
      return '';
    }
  }

  private setAccountMqttClientId(clientId: string): void {
    if (!/^appu-.+-[0-9a-fA-F]{8}$/.test(clientId)) return;
    try {
      sessionStorage.setItem('blinkerAccountMqttClientId', clientId);
    } catch (_error) {
      // Native WebViews may disable sessionStorage; one runtime still keeps
      // the server-issued client id in broker.options.
    }
  }

  private applyAccountConnection(
    devices: any[],
    brokers: any[],
    connection: any,
    aliasByUuid: Map<string, number>
  ) {
    let broker = brokers.find(item => item?.vender === 'blinker');
    if (!broker) {
      broker = { vender: 'blinker', type: 'local', deviceName: 'blinker' };
      brokers.push(broker);
    }
    broker.deviceName = 'blinker';
    broker.clientId = connection.clientId;
    broker.accountId = connection.accountId || this.uuid;
    broker.iotId = connection.username;
    broker.iotToken = connection.password;

    devices.forEach(device => {
      device.config = device.config || {};
      device.config.broker = 'blinker';
      device.config.appClientId = connection.clientId;
      device.config.alias = aliasByUuid.get(String(device.deviceName));
    });
  }

  private async loadDeviceConnection(device: any, brokers: any[]) {
    const url = `${API_BASE}/user/device/${device.deviceName}/connection`;
    const retryDelays = this.getConnectionRetryDelays();
    let lastError: any = null;

    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        const connResp = await this.http.get<BlinkerResponse>(url, {
          headers: { 'X-Silent-Error': '1' }
        }).toPromise();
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
    } else {
      brokers.push({
        vender: 'blinker',
        type: 'local',
        deviceName: brokerKey,
        iotId: conn.username,
        iotToken: conn.password
      });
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

  private async clearDeviceConfigCache(device: any) {
    const deviceId = device?.deviceName || device?.id || '';
    if (!deviceId) return;
    try {
      await clearDeviceConfigCacheEntries(this.storage, this.uuid || 'anonymous', deviceId);
    } catch (error) {
      console.warn('clear deleted device config cache failed', deviceId, error);
    }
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
