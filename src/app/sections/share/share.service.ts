import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { API } from 'src/app/configs/api.config';
import { DataService } from 'src/app/core/services/data.service';
import { BlinkerResponse } from 'src/app/core/model/response.model';
import { deviceName12 } from 'src/app/core/functions/func';

@Injectable({
  providedIn: 'root'
})
export class ShareService {

  get uuid() {
    return this.dataService.auth.uuid;
  }

  get token() {
    return this.dataService.auth.token;
  }

  get shareData() {
    return this.dataService.share;
  }

  set shareData(data) {
    this.dataService.share = data;
  }

  get sharedDeviceList() {
    const list = [];
    this.ensureShareCollections();
    for (const deviceItem of this.shareData.shared) {
      list.push(deviceItem.deviceName);
    }
    return list;
  }

  loaded = new BehaviorSubject(false);

  constructor(
    private http: HttpClient,
    private dataService: DataService
  ) {
  }

  init() {
  }

  shareDevice2User(device, phone): Promise<boolean> {
    this.ensureShareCollections();
    const deviceId = deviceName12(device.deviceName);
    if (!Array.isArray(this.shareData.share[deviceId])) {
      this.shareData.share[deviceId] = [];
    }

    this.shareData.share[deviceId].unshift({
      userId: `offline-${Date.now()}`,
      username: phone || '本地离线',
      uuid: `offline-${Date.now()}`,
      date: Date.now()
    });

    return Promise.resolve(true);
  }

  deleteShareDevice2User(deviceName, uuid): Promise<boolean> {
    this.ensureShareCollections();
    if (Array.isArray(this.shareData.share[deviceName])) {
      this.shareData.share[deviceName] = this.shareData.share[deviceName].filter(item => item.uuid != uuid);
    }
    if (Array.isArray(this.shareData.share0[deviceName])) {
      this.shareData.share0[deviceName] = this.shareData.share0[deviceName].filter(item => item.uuid != uuid);
    }
    return Promise.resolve(true);
  }

  getShareList(): Promise<boolean> {
    const localShareState = this.cloneShareState(this.dataService.share);
    return this.http.get<BlinkerResponse>(API.SHARE.SHARE_LIST, {
      params: {
        uuid: this.uuid,
        token: this.token
      }
    })
      .toPromise()
      .then(resp => {
        console.log(resp);
        if (resp.message == 1000) {
          this.shareData = this.mergeShareState(resp.detail, localShareState);
        }
        this.ensureShareCollections();
        return true;
      })
      .catch(error => {
        console.warn('get share list failed, fallback to local share state', error);
        if (localShareState) {
          this.shareData = this.mergeShareState(this.shareData, localShareState);
        }
        this.ensureShareCollections();
        return true;
      });
  }

  acceptSharedDevice(taskOrItem): Promise<boolean> {
    this.ensureShareCollections();

    const item = this.findPendingShare(taskOrItem);
    if (!item) {
      return Promise.resolve(false);
    }

    const normalizedItem = this.normalizeShareItem(item);
    this.shareData.shared0 = this.shareData.shared0.filter(sharedItem =>
      !this.isSameShareItem(sharedItem, normalizedItem)
    );

    if (!this.shareData.shared.some(sharedItem => this.isSameShareItem(sharedItem, normalizedItem))) {
      this.shareData.shared.unshift(normalizedItem);
    }

    this.dataService.addOrUpdateLocalDevice(this.buildOfflineSharedDevice(normalizedItem));
    return Promise.resolve(true);
  }

  refuseSharedDevice(taskOrItem): Promise<boolean> {
    this.ensureShareCollections();
    const item = this.findPendingShare(taskOrItem);
    if (!item) {
      return Promise.resolve(false);
    }

    this.shareData.shared0 = this.shareData.shared0.filter(sharedItem =>
      !this.isSameShareItem(sharedItem, item)
    );
    return Promise.resolve(true);
  }

  deleteSharedDevice(deviceName): Promise<boolean> {
    this.ensureShareCollections();
    this.shareData.shared = this.shareData.shared.filter(item => item.deviceName != deviceName);
    this.dataService.removeLocalDevice(deviceName);
    return Promise.resolve(true);
  }

  private ensureShareCollections() {
    if (typeof this.dataService.share == 'undefined' || this.dataService.share == null) {
      this.dataService.share = {
        share: {},
        share0: {},
        shared: [],
        shared0: []
      };
    }

    if (typeof this.dataService.share.share == 'undefined' || this.dataService.share.share == null) {
      this.dataService.share.share = {};
    }
    if (typeof this.dataService.share.share0 == 'undefined' || this.dataService.share.share0 == null) {
      this.dataService.share.share0 = {};
    }
    if (!Array.isArray(this.dataService.share.shared)) {
      this.dataService.share.shared = [];
    }
    if (!Array.isArray(this.dataService.share.shared0)) {
      this.dataService.share.shared0 = [];
    }
  }

  private findPendingShare(taskOrItem) {
    if (taskOrItem && typeof taskOrItem === 'object') {
      return taskOrItem;
    }

    return this.shareData.shared0.find(item =>
      item.taskId === taskOrItem || item.deviceName === taskOrItem
    );
  }

  private normalizeShareItem(item) {
    return {
      ...item,
      customName: item.customName || item.deviceName || '共享设备',
      image: item.image || 'diyarduino.png',
      master: item.master || 'offline',
      deviceName: item.deviceName || item.taskId || `shared-${Date.now()}`
    };
  }

  private isSameShareItem(a, b) {
    if (!a || !b) return false;
    return (a.taskId && b.taskId && a.taskId === b.taskId)
      || (a.deviceName && b.deviceName && a.deviceName === b.deviceName);
  }

  private buildOfflineSharedDevice(item) {
    return {
      deviceName: item.deviceName,
      deviceType: item.deviceType || 'DiyArduino',
      config: {
        broker: item.broker || 'blinker',
        customName: item.customName || item.deviceName,
        customurl: item.customurl || null,
        dashboard: [],
        disabled: false,
        elements: null,
        image: item.image || 'diyarduino.png',
        isDev: false,
        isShared: true,
        layouter: item.layouter || 'null',
        mode: item.mode || 'mqtt',
        position: item.position || { location: [], address: null },
        public: 0,
        showSwitch: true
      }
    };
  }

  private cloneShareState(source) {
    if (!source) return null;
    return {
      share: this.cloneShareMap(source.share),
      share0: this.cloneShareMap(source.share0),
      shared: Array.isArray(source.shared) ? source.shared.map(item => ({ ...item })) : [],
      shared0: Array.isArray(source.shared0) ? source.shared0.map(item => ({ ...item })) : []
    };
  }

  private cloneShareMap(source) {
    const result = {};
    if (!source || typeof source !== 'object') return result;

    Object.keys(source).forEach(key => {
      result[key] = Array.isArray(source[key]) ? source[key].map(item => ({ ...item })) : [];
    });
    return result;
  }

  private mergeShareState(remote, local) {
    const merged = {
      share: {},
      share0: {},
      shared: [],
      shared0: []
    };

    const remoteState = this.cloneShareState(remote) || merged;
    const localState = this.cloneShareState(local) || merged;

    merged.share = this.mergeShareMap(remoteState.share, localState.share);
    merged.share0 = this.mergeShareMap(remoteState.share0, localState.share0);
    merged.shared = this.mergeShareList(remoteState.shared, localState.shared);
    merged.shared0 = this.mergeShareList(remoteState.shared0, localState.shared0);
    return merged;
  }

  private mergeShareMap(remoteMap, localMap) {
    const result = this.cloneShareMap(remoteMap);
    Object.keys(localMap || {}).forEach(key => {
      result[key] = this.mergeShareList(result[key], localMap[key]);
    });
    return result;
  }

  private mergeShareList(remoteList, localList) {
    const result = Array.isArray(remoteList) ? remoteList.map(item => ({ ...item })) : [];
    const existingKeys = new Set(result.map(item => item.uuid || item.taskId || item.deviceName || JSON.stringify(item)));

    (Array.isArray(localList) ? localList : []).forEach(item => {
      const key = item.uuid || item.taskId || item.deviceName || JSON.stringify(item);
      if (!existingKeys.has(key)) {
        existingKeys.add(key);
        result.push({ ...item });
      }
    });

    return result;
  }

  private handleError(error: any): boolean {
    console.error('An error occurred', error);
    return false;
  }
}
