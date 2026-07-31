import { Injectable } from '@angular/core';
import { Platform } from '@ionic/angular';
import { Zeroconf } from '@awesome-cordova-plugins/zeroconf/ngx';
import { BLE } from '@awesome-cordova-plugins/ble/ngx';
import {
  transcoding,
  str2ab,
  Uint8Array2hex,
  isJson,
  isNumber,
  mac2name,
  isNewerVersion,
  deviceName2id
} from '../functions/func';
import { DataService } from './data.service';
import { HttpClient } from '@angular/common/http';
import { API } from 'src/app/configs/api.config';
import { BlinkerBroker } from '../model/broker.model';
import { PermissionService } from './permission.service';
import { Subject } from 'rxjs';
import { DebugService } from 'src/app/debug/debug.service';
import { BlinkerDevice } from '../model/device.model';
import { NativeService } from './native.service';
import { NoticeService } from './notice.service';
import { ToastService } from './toast.service';
import { DeviceProtocolService, DecodedIncomingPayload } from './device-protocol.service';
import { Storage } from '@ionic/storage';
import { parse as zipsonParse, stringify as zipsonStringify } from 'zipson';
import { connect as mqttConnect } from 'mqtt';

const DEBUG_MODE = false
type DeviceQueryScope = 'home' | 'control';
type DeviceMessageTransport = 'auto' | 'mqtt';
interface DeviceSendOptions {
  realtime?: boolean;
}
export interface LocalTlvHistoryRange {
  fromSec?: number;
  toSec?: number;
  dataKey?: string;
}
type TlvHistorySource = 'local' | 'cloud';
interface TlvHistoryRequest {
  limit: number;
  fromSec: number;
  toSec: number;
  dataKey: string;
  promise: Promise<boolean>;
}
interface MqttReconnectState {
  attempt: number;
  timer: any;
}

@Injectable({
  providedIn: 'root'
})
export class DeviceService {

  get uuid() {
    return this.dataService.auth.uuid
  }

  get token() {
    return this.dataService.auth.token
  }

  get brokerDataDict() {
    return this.dataService.brokers.dict
  }

  get brokerDataList() {
    if (typeof this.dataService.brokers != 'undefined')
      return this.dataService.brokers.list
    return []
  }

  get deviceDataDict() {
    return this.dataService.device.dict
  }

  get deviceDataList() {
    return this.dataService.device.list
  }

  oneDeviceName: string;
  _device;
  get device() {
    if (typeof this.deviceDataDict[this.oneDeviceName] == 'undefined')
      return 'undefined'
    else
      return this.deviceDataDict[this.oneDeviceName]
  }

  lanDeviceList = {};
  bleDeviceList = {};

  wsClient;
  timer = [];
  userUrl: string;

  newDeviceSubject = new Subject;

  constructor(
    private http: HttpClient,
    private zeroconf: Zeroconf,
    private plt: Platform,
    private ble: BLE,
    private dataService: DataService,
    private permissionService: PermissionService,
    private debugService: DebugService,
    private nativeService: NativeService,
    private noticeService: NoticeService,
    private toastService: ToastService,
    private deviceProtocolService: DeviceProtocolService,
    private storage: Storage,
  ) { }

  private pushAppDebug(level: string, source: string, message: string, data?: any) {
    try {
      const push = (window as any).__blinkerDebugPush;
      if (typeof push === 'function') {
        push({ level, source, message, data });
      }
    } catch (error) {
      // The external debug console must never affect device control.
    }
  }

  private readonly recentDataWindowMs = 30000;
  private readonly dataRequestTimeoutMs = 5000;
  private readonly statusDisplayKey = 'deviceStatusDisplayMode';
  private localHistoryRequests: { [deviceName: string]: TlvHistoryRequest } = {};
  private cloudHistoryRequests: { [deviceName: string]: TlvHistoryRequest } = {};
  private chartStorageSyncInFlight: {
    [deviceName: string]: Promise<boolean>;
  } = {};
  private chartStoragePendingKeys: {
    [deviceName: string]: Set<string>;
  } = {};
  private dataRequestTimers = {};
  private readonly cloudMqttSendIntervalMs = 1000;
  private readonly feedbackTimeoutMs = 5000;
  private readonly feedbackOrderTtlMs = 3000;
  private readonly feedbackReplayStepMs = 333;
  private feedbackOrderSeq = 0;
  private pendingFeedbackTimers = {};
  private pendingFeedbackOrder = {};
  private lastControlQueryAt = {};
  private lastHomeQueryAt = {};
  private realtimeMqttDataList = {};
  private realtimeSendTimerList = {};
  private mqttReconnectStates: { [brokerKey: string]: MqttReconnectState } = {};
  private intentionalMqttDisconnects = new Set<string>();
  private readonly mqttReconnectBaseMs = 1000;
  private readonly mqttReconnectMaxMs = 30000;
  private readonly mqttAuthRefreshCooldownMs = 60000;
  private lastMqttAuthRefreshAt = 0;

  private ensureOnlineStatus(device: any) {
    if (!device) {
      return {
        status: 0,
        mode: null,
        lastActiveAt: null,
        updatedAt: null,
        httpAuthed: false,
        httpAuthAt: null,
        mqttOnline: false,
        mqttConnectedAt: null,
        mqttLastSeenAt: null,
        lastDataAt: null,
        lastRequestAt: null,
        lastRequestResult: 'idle'
      };
    }

    device.data = device.data || {};
    const current = device.data['onlineStatus'] || {};
    device.data['onlineStatus'] = {
      status: current.status === 1 ? 1 : 0,
      mode: current.mode || null,
      lastActiveAt: current.lastActiveAt || current.last_active_at || null,
      updatedAt: current.updatedAt || current.updated_at || null,
      httpAuthed: current.httpAuthed === true || current.http_authed === 1 || false,
      httpAuthAt: current.httpAuthAt || current.http_auth_at || null,
      mqttOnline: current.mqttOnline === true || current.mqtt_online === 1 || false,
      mqttConnectedAt: current.mqttConnectedAt || current.mqtt_connected_at || null,
      mqttLastSeenAt: current.mqttLastSeenAt || current.mqtt_last_seen_at || null,
      lastDataAt: typeof current.lastDataAt === 'number' ? current.lastDataAt : null,
      lastRequestAt: typeof current.lastRequestAt === 'number' ? current.lastRequestAt : null,
      lastRequestResult: current.lastRequestResult || 'idle'
    };

    return device.data['onlineStatus'];
  }

  private hasRecentData(device: any) {
    const status = this.ensureOnlineStatus(device);
    return typeof status.lastDataAt === 'number' && Date.now() - status.lastDataAt < this.recentDataWindowMs;
  }

  private isLocalTransportConnected(device: any) {
    if (!device) return false;
    const lan = this.lanDeviceList[device.deviceName];
    return !!lan && lan.state === 'connected';
  }

  private syncDeviceAvailability(device: any, emit: boolean = false) {
    if (!device || device.config?.mode === 'ble') return;

    device.data = device.data || {};
    const status = this.ensureOnlineStatus(device);
    const online = this.isLocalTransportConnected(device) || status.mqttOnline || this.hasRecentData(device);

    device.data.enable = online;
    device.state = online ? 'online' : 'offline';
    device.data.state = online ? 'online' : 'offline';

    if (emit && device.subject) {
      device.subject.next({ key: 'loaded' });
    }
  }

  private trackDeviceDataReceived(device: any) {
    const status = this.ensureOnlineStatus(device);
    status.lastDataAt = Date.now();
    status.lastRequestResult = 'success';

    if (this.dataRequestTimers[device.deviceName]) {
      clearTimeout(this.dataRequestTimers[device.deviceName]);
      delete this.dataRequestTimers[device.deviceName];
    }

    this.syncDeviceAvailability(device);
  }

  private beginDeviceDataRequest(device: any) {
    if (!device) return 0;

    const status = this.ensureOnlineStatus(device);
    const requestAt = Date.now();
    status.lastRequestAt = requestAt;
    status.lastRequestResult = 'pending';

    if (this.dataRequestTimers[device.deviceName]) {
      clearTimeout(this.dataRequestTimers[device.deviceName]);
    }

    this.dataRequestTimers[device.deviceName] = setTimeout(() => {
      delete this.dataRequestTimers[device.deviceName];
      const liveStatus = this.ensureOnlineStatus(device);
      if (liveStatus.lastRequestAt === requestAt && liveStatus.lastRequestResult === 'pending') {
        liveStatus.lastRequestResult = 'timeout';
        this.syncDeviceAvailability(device, true);
      }
    }, this.dataRequestTimeoutMs);

    this.syncDeviceAvailability(device, true);
    return requestAt;
  }

  private buildDeviceStateRequest(scope: DeviceQueryScope = 'control') {
    return scope === 'home' ? `{"get":"snapshot"}` : `{"get":"state"}`;
  }

  private scheduleQueuedMqttSend(device: any, deviceInLocal: boolean) {
    const key = device?.deviceName;
    if (!key) return;

    if (deviceInLocal) {
      if (typeof this.sendTimerList[key] != 'undefined') window.clearTimeout(this.sendTimerList[key]);
      this.sendTimerList[key] = setTimeout(() => {
        this.flushQueuedMqttSend(device);
      }, 100);
      return;
    }

    if (typeof this.sendTimerList[key] != 'undefined') return;

    this.sendTimerList[key] = setTimeout(() => {
      this.flushQueuedMqttSend(device);
    }, this.cloudMqttSendIntervalMs);
  }

  private flushQueuedMqttSend(device: any) {
    const key = device?.deviceName;
    if (!key) return;

    const data = this.fullMqttDateList[key];
    this.fullMqttDateList[key] = '';
    delete this.sendTimerList[key];
    if (!data) return;

    this.pubMessage(device, data);
  }

  private scheduleRealtimeMqttSend(device: any) {
    const key = device?.deviceName;
    if (!key || typeof this.realtimeSendTimerList[key] != 'undefined') return;
    const intervalMs = this.getRealtimeSendIntervalMs(device);
    this.realtimeSendTimerList[key] = setTimeout(() => {
      const data = this.realtimeMqttDataList[key];
      this.realtimeMqttDataList[key] = '';
      delete this.realtimeSendTimerList[key];
      if (data) {
        this.pubMessage(device, data);
      }
    }, intervalMs);
  }

  private getRealtimeSendIntervalMs(device: BlinkerDevice): number {
    const seconds = Number(
      this.deviceProtocolService.buildDataIntervalConfig(device)?.realtimeSec
    );
    return Math.max(100, Math.min(1000, Math.round((seconds || 0.1) * 1000)));
  }

  getDevicePollingIntervalMs(device: BlinkerDevice): number {
    const config = this.deviceProtocolService.buildDataIntervalConfig(device);
    const normalMs = Math.max(5000, Math.round(Number(config.normalSec || 5) * 1000));
    const pollMs = Math.round(Number(config.pollSec || 30) * 1000);
    return Math.max(normalMs + 5000, pollMs);
  }

  getHomeStateProbeIntervalMs(device: BlinkerDevice): number {
    const freshnessGuardMs = Math.max(
      5000,
      this.recentDataWindowMs - this.dataRequestTimeoutMs
    );
    return Math.min(this.getDevicePollingIntervalMs(device), freshnessGuardMs);
  }

  queryDeviceIfDue(device: BlinkerDevice): boolean {
    if (!device) return false;
    const lastAt = Number(this.lastControlQueryAt[device.deviceName] || 0);
    if (lastAt > 0 && Date.now() - lastAt < this.getDevicePollingIntervalMs(device)) {
      return false;
    }
    return this.queryDevice(device, 'control');
  }

  queryHomeDevicesIfDue(): number {
    let pending = 0;
    const now = Date.now();

    try {
      for (const deviceName in this.deviceDataDict) {
        const device = this.deviceDataDict[deviceName];
        if (!this.shouldQueryHomeDevice(device)) continue;

        const queryKey = device?.deviceName || deviceName;
        const lastAt = Number(this.lastHomeQueryAt[queryKey] || 0);
        if (lastAt > 0 && now - lastAt < this.getHomeStateProbeIntervalMs(device)) {
          continue;
        }

        if (!this.queryDevice(device, 'home')) {
          pending++;
        }
      }
    } catch (error) {
      console.warn(error);
    }

    return pending;
  }

  private markCommandAwaitingFeedback(device: any, message: any) {
    if (!device || !this.shouldTrackFeedback(message)) return;
    const key = device.deviceName;
    if (!key) return;

    const feedbackKeys = this.extractFeedbackKeys(message);
    if (feedbackKeys.length === 0) return;

    const existing = this.pendingFeedbackTimers[key];
    if (existing?.timer) {
      clearTimeout(existing.timer);
    }

    const pendingKeys = Array.from(new Set([...(existing?.keys || []), ...feedbackKeys]));
    const display = this.formatMonitorCommand(message);
    this.recordFeedbackOrder(device, message);
    const entry: any = {
      keys: pendingKeys,
      display
    };
    entry.timer = setTimeout(() => {
      delete this.pendingFeedbackTimers[key];
      const keyText = entry.keys?.length ? `(${entry.keys.join(',')}) ` : '';
      this.send2debug(device, 'unknown', `[未反馈] ${keyText}${entry.display}`);
    }, this.feedbackTimeoutMs);
    this.pendingFeedbackTimers[key] = entry;
  }

  private clearCommandFeedback(device: any, data?: any) {
    const key = device?.deviceName;
    if (!key || !this.pendingFeedbackTimers[key]) return;

    const entry = this.pendingFeedbackTimers[key];
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      clearTimeout(entry.timer);
      delete this.pendingFeedbackTimers[key];
      return;
    }

    const receivedKeys = Object.keys(data);
    entry.keys = (entry.keys || []).filter((item: string) => receivedKeys.indexOf(item) < 0);
    if (entry.keys.length === 0) {
      clearTimeout(entry.timer);
      delete this.pendingFeedbackTimers[key];
    }
  }

  private shouldTrackFeedback(message: any) {
    return this.extractFeedbackKeys(message).length > 0;
  }

  private extractFeedbackKeys(message: any): string[] {
    let payload = message;
    if (typeof message === 'string') {
      try {
        payload = JSON.parse(message);
      } catch (error) {
        return ['message'];
      }
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return ['message'];
    const keys = Object.keys(payload);
    if (keys.length === 0) return [];
    return keys.filter(key => key !== 'get' && key !== 'rt' && key !== 'tlv' && key !== 'c');
  }

  private recordFeedbackOrder(device: any, message: any) {
    const deviceName = device?.deviceName;
    if (!deviceName) return;

    const orderedKeys = this.extractOrderedButtonFeedbackKeys(device, message);
    if (orderedKeys.length < 2) return;

    const now = Date.now();
    const book = this.pendingFeedbackOrder[deviceName] || {};
    orderedKeys.forEach(key => {
      book[key] = {
        order: this.feedbackOrderSeq++,
        expiresAt: now + this.feedbackOrderTtlMs
      };
    });
    this.pendingFeedbackOrder[deviceName] = book;
  }

  private extractOrderedButtonFeedbackKeys(device: BlinkerDevice, message: any): string[] {
    let payload = message;
    if (typeof message === 'string') {
      try {
        payload = JSON.parse(message);
      } catch (error) {
        return [];
      }
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
    return Object.keys(payload)
      .filter(key => key !== 'get' && key !== 'rt' && key !== 'tlv' && key !== 'c')
      .filter(key => this.isRegisteredButtonControl(device, key, payload[key]));
  }

  private isRegisteredButtonControl(device: BlinkerDevice, key: string, value: any): boolean {
    const schema = this.deviceProtocolService.getCachedSchema(device);
    const properties = Array.isArray(schema?.properties)
      ? schema.properties.filter((property: any) => {
        const widgetKey = String(property?.widgetKey || property?.name || '').split('.')[0];
        return widgetKey === key;
      })
      : [];

    if (properties.length > 0) {
      return properties.some((property: any) => {
        const widgetType = String(property?.widgetType || '').toLowerCase();
        const propKey = String(property?.propKey || '').toLowerCase();
        return widgetType === 'b'
          || widgetType === 'btn'
          || widgetType === 'button'
          || widgetType === 'switch'
          || widgetType === 'swi'
          || propKey === 'swi'
          || propKey === 'switch';
      }) && this.isButtonControlValue(value);
    }

    // Legacy JSON devices have no schema, so retain the original value-based
    // button detection instead of withholding visual feedback ordering.
    return !schema?.properties?.length && this.isButtonControlValue(value);
  }

  private isButtonControlValue(value: any): boolean {
    if (typeof value === 'string') {
      return this.isButtonControlState(value);
    }

    if (typeof value === 'number') {
      return value >= 0 && value <= 4 && Math.round(value) === value;
    }

    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (typeof value.swi !== 'undefined') return this.isButtonControlState(value.swi);
      if (typeof value.switch !== 'undefined') return this.isButtonControlState(value.switch);
    }

    return false;
  }

  private isButtonControlState(value: any): boolean {
    const state = String(value).trim().toLowerCase();
    return state === 'off'
      || state === 'on'
      || state === 'tap'
      || state === 'press'
      || state === 'pressup';
  }

  private splitOrderedFeedbackData(device: any, data: any): any {
    const deviceName = device?.deviceName;
    if (!deviceName || !data || typeof data !== 'object' || Array.isArray(data)) return null;

    const book = this.pendingFeedbackOrder[deviceName];
    if (!book) return null;

    const now = Date.now();
    Object.keys(book).forEach(key => {
      if (!book[key] || book[key].expiresAt <= now) {
        delete book[key];
      }
    });

    const orderedKeys = Object.keys(data)
      .filter(key => !!book[key])
      .sort((a, b) => book[a].order - book[b].order);

    orderedKeys.forEach(key => delete book[key]);
    if (Object.keys(book).length === 0) {
      delete this.pendingFeedbackOrder[deviceName];
    }

    if (orderedKeys.length < 2) return null;

    const orderedSet = new Set(orderedKeys);
    const immediateData = {};
    Object.keys(data).forEach(key => {
      if (!orderedSet.has(key)) {
        immediateData[key] = data[key];
      }
    });

    return {
      orderedKeys,
      immediateData: Object.keys(immediateData).length > 0 ? immediateData : null
    };
  }

  private applyIncomingDataFields(device: BlinkerDevice, data: any): boolean {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;

    let applied = false;
    for (let key in data) {
      if (key == "config" || key == "deviceName" || key == "deviceType") continue;
      if (key == "notice" || key == "notify") {
        this.toastService.show({
          device: device,
          message: data[key]
        });
      }
      device.data[key] = this.deviceProtocolService.mergeIncomingValue(device.data[key], data[key]);
      if (key == "vibrate")
        this.nativeService.vibrate(data[key])
      applied = true;
    }

    return applied;
  }

  private scheduleOrderedFeedbackReplay(device: BlinkerDevice, data: any, orderedKeys: string[]) {
    orderedKeys.forEach((key, index) => {
      window.setTimeout(() => {
        if (!device || !device.data) return;
        this.applyIncomingDataFields(device, { [key]: data[key] });
        device.subject?.next({ key: 'loaded', dataKeys: [key] });
      }, Math.round(index * this.feedbackReplayStepMs));
    });
  }

  private getBrokerConnected(device: any) {
    const broker = device?.config?.broker ? this.brokerDataDict[device.config.broker] : null;
    return !!broker?.connected?.value;
  }

  isDeviceAvailable(device: any) {
    if (!device) return false;
    if (device.config?.mode === 'ble') {
      return this.islocalDevice(device);
    }

    this.syncDeviceAvailability(device);
    return !!device.data?.enable;
  }

  getDeviceStatusTone(device: any) {
    if (!device) return 'red';
    if (device.config?.mode === 'ble') {
      return this.islocalDevice(device) || device.data?.state === 'connected' || device.data?.state === 'waiting'
        ? 'blue'
        : 'red';
    }

    if (this.isLocalTransportConnected(device)) {
      return 'blue';
    }

    const status = this.ensureOnlineStatus(device);
    if (status.lastRequestResult === 'timeout') {
      if (status.mqttOnline || this.hasRecentData(device)) return 'yellow';
      if (status.httpAuthed) return 'orange';
      return 'red';
    }

    if (this.hasRecentData(device)) {
      return 'green';
    }

    if (status.mqttOnline) {
      return 'yellow';
    }

    if (status.httpAuthed) {
      return 'orange';
    }

    return 'red';
  }

  getDeviceStatusShortText(device: any) {
    const tone = this.getDeviceStatusTone(device);
    if (tone === 'blue') return '本地';
    if (tone === 'green') return '在线';
    if (tone === 'yellow') return '未响应';
    if (tone === 'orange') return 'MQTT断开';
    return '离网';
  }

  getDeviceStatusDisplayMode() {
    try {
      const mode = localStorage.getItem(this.statusDisplayKey);
      if (mode === 'text' || mode === 'off') return mode;
    } catch (_error) {
      return 'dot';
    }
    return 'dot';
  }

  setDeviceStatusDisplayMode(mode: string) {
    if (mode === 'text' || mode === 'off' || mode === 'dot') {
      try {
        localStorage.setItem(this.statusDisplayKey, mode);
      } catch (_error) {
        return;
      }
    }
  }

  shouldShowDeviceStatusDot() {
    return this.getDeviceStatusDisplayMode() === 'dot';
  }

  shouldShowDeviceStatusText() {
    return this.getDeviceStatusDisplayMode() === 'text';
  }

  getDeviceStatusIcon(device: any) {
    if (device?.config?.mode === 'ble' || this.isLocalTransportConnected(device)) {
      return 'fal fa-exchange';
    }
    return 'fal fa-cloud';
  }

  getDeviceStatusText(device: any) {
    if (!device) return '';
    if (device.config?.mode === 'ble') {
      if (device.data?.state === 'connected') return '\u672c\u5730\u84dd\u7259\u5728\u7ebf';
      if (device.data?.state === 'waiting') return '\u6b63\u5728\u8fde\u63a5\u84dd\u7259';
      return '\u84dd\u7259\u672a\u8fde\u63a5';
    }

    const status = this.ensureOnlineStatus(device);
    const recentData = this.hasRecentData(device);
    const localOnline = this.isLocalTransportConnected(device);

    if (localOnline) {
      if (status.lastRequestResult === 'pending') return '\u672c\u5730\u76f4\u8fde\u5728\u7ebf\uff0c\u6b63\u5728\u8bf7\u6c42\u6570\u636e';
      if (status.lastRequestResult === 'timeout') return '\u672c\u5730\u76f4\u8fde\u5728\u7ebf\uff0c\u6570\u636e\u8bf7\u6c42\u5931\u8d25';
      if (status.lastRequestResult === 'success' || recentData) return '\u672c\u5730\u76f4\u8fde\u5728\u7ebf\uff0c\u6570\u636e\u8bf7\u6c42\u6210\u529f';
      return '\u672c\u5730\u76f4\u8fde\u5728\u7ebf';
    }

    if (!status.httpAuthed && !recentData) {
      return '\u8bbe\u5907\u79bb\u7f51';
    }

    if (!status.mqttOnline && !recentData) {
      return '\u9274\u6743\u6210\u529f\uff0cMQTT\u65ad\u5f00';
    }

    const prefix = recentData ? '\u6700\u8fd130\u79d2\u6536\u5230\u6570\u636e' : 'MQTT\u5728\u7ebf';
    if (status.lastRequestResult === 'pending') return `${prefix}\uff0c\u6b63\u5728\u8bf7\u6c42\u6570\u636e`;
    if (status.lastRequestResult === 'timeout') return `${prefix}\uff0c\u6570\u636e\u8bf7\u6c42\u5931\u8d25`;
    if (status.lastRequestResult === 'success') return `${prefix}\uff0c\u6570\u636e\u8bf7\u6c42\u6210\u529f`;
    return status.mqttOnline ? `${prefix}\uff0c\u7b49\u5f85\u6570\u636e\u56de\u590d` : prefix;
  }

  getDeviceCacheText(device: any) {
    const tone = this.getDeviceStatusTone(device);
    if (tone !== 'orange' && tone !== 'yellow') return '';

    const meta = device?.data?.tlvMeta || {};
    const status = this.ensureOnlineStatus(device);
    const timestamp = this.readTimestamp(meta.serverTime)
      || this.readTimestamp(meta.updatedAt)
      || this.readTimestamp(status.lastDataAt);

    if (!timestamp) return '';
    return `当前页面由服务器缓存，发布时间：${this.formatStatusTime(timestamp)}`;
  }

  private readTimestamp(value: any): number | null {
    if (typeof value === 'number' && isFinite(value) && value > 0) {
      return value < 100000000000 ? value * 1000 : value;
    }
    if (typeof value === 'string') {
      const parsed = Number(value);
      if (isFinite(parsed) && parsed > 0) {
        return parsed < 100000000000 ? parsed * 1000 : parsed;
      }
    }
    return null;
  }

  private formatStatusTime(timestamp: number) {
    const date = new Date(timestamp);
    if (isNaN(date.getTime())) return String(timestamp);
    return date.toLocaleString('zh-CN', { hour12: false });
  }

  private findDeviceByBrokerKey(brokerKey: string): BlinkerDevice | null {
    if (!brokerKey) return null;

    for (const deviceId of this.deviceDataList) {
      const device = this.deviceDataDict[deviceId];
      if (!device || !device.config) continue;
      if (device.config.broker === brokerKey || device.config.clientId === brokerKey || device.deviceName === brokerKey) {
        return device;
      }
    }

    return null;
  }

  private resolveDevice(deviceOrName: any): BlinkerDevice | null {
    if (!deviceOrName) return null;
    if (typeof deviceOrName === 'object') return deviceOrName as BlinkerDevice;
    return this.deviceDataDict[deviceOrName] || this.deviceDataDict[deviceName2id(deviceOrName)] || null;
  }

  private applyProtocolPayload(device: BlinkerDevice, payload: DecodedIncomingPayload) {
    if (!device || !payload) return;

    if (payload.protocol === 'tlv' && payload.schema) {
      device.data = device.data || {};
      device.data['tlvSchema'] = payload.schema;
      this.ensureChartLocalStorage(device).catch(error => {
        console.warn('chart local storage sync failed', error);
      });
    }

    if (payload.control) {
      device.data = device.data || {};
      if (payload.schema) {
        device.data['tlvSchema'] = payload.schema;
        this.ensureChartLocalStorage(device).catch(error => {
          console.warn('chart local storage sync failed', error);
        });
      }
      if (payload.data?.c?.t === 'o' || payload.data?.c?.type === 'onlineStatus') {
        this.syncDeviceAvailability(device);
      }
      if (payload.data?.c?.t === 'lh' || payload.data?.c?.type === 'localHistory') {
        this.trackDeviceDataReceived(device);
      }
      device.subject?.next({ key: 'loaded' });
      return;
    }

    if (payload.cached) {
      this.applyCachedProtocolPayload(device, payload);
      return;
    }

    const message = {
      fromDevice: device.deviceName,
      data: payload.data
    };
    this.processMessage(message, false);
  }

  private applyCachedProtocolPayload(device: BlinkerDevice, payload: DecodedIncomingPayload) {
    if (!device) return;

    device.data = device.data || {};
    const status = this.ensureOnlineStatus(device);
    status.lastRequestResult = 'timeout';

    if (this.dataRequestTimers[device.deviceName]) {
      clearTimeout(this.dataRequestTimers[device.deviceName]);
      delete this.dataRequestTimers[device.deviceName];
    }

    const publishedAt = payload.publishedAt || Date.now();
    device.data['tlvMeta'] = {
      ...(device.data['tlvMeta'] || {}),
      alias: payload.alias,
      mode: payload.mode,
      schemaId: payload.schemaId,
      serverTime: publishedAt,
      updatedAt: publishedAt,
      cached: true
    };

    const data = payload.data;
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      Object.keys(data).forEach(key => {
        if (key == 'config' || key == 'deviceName' || key == 'deviceType') return;
        device.data[key] = this.deviceProtocolService.mergeIncomingValue(device.data[key], data[key]);
      });
    }

    device.data.state = 'offline';
    this.syncDeviceAvailability(device, true);
    this.send2debug(device, 'receive', JSON.stringify({
      ...(data && typeof data === 'object' && !Array.isArray(data) ? data : { value: data }),
      cached: true,
      publishedAt
    }));
  }

  private resolvePayloadDevice(fallbackDevice: BlinkerDevice | null, payload: DecodedIncomingPayload) {
    const sourceDeviceName = payload?.sourceDeviceName || payload?.schema?.deviceId || null;
    if (sourceDeviceName) {
      const resolved = this.deviceDataDict[deviceName2id(sourceDeviceName)] || this.deviceDataDict[sourceDeviceName];
      if (resolved) {
        return resolved;
      }
    }

    return fallbackDevice;
  }

  init() {
    this.dataService.initCompleted.subscribe(loaded => {
      if (loaded) {
        // console.log('鍚姩鍔犺浇');
        this.connectMqttBrokers();
        this.searchLocalDevice();
      }
    })
    this.dataService.authDataExpire.subscribe(state => {
      if (state) {
        this.disconnectMqttBrokers()
      }
    })
  }

  connectMqttBrokers() {
    for (let verder of this.brokerDataList) {
      // console.log(verder);
      // console.log(this.brokerDataDict[verder]);

      if (typeof this.brokerDataDict[verder].client == 'undefined') {
        // console.log("绗竴娆″垱寤?);
        this.connectMqttBroker(this.brokerDataDict[verder])
      } else {
        // console.log("绗簩娆¤繛鎺?);
        this.reconnectMqttBroker(this.brokerDataDict[verder])
      }
    }
  }

  connectMqttBroker(broker: BlinkerBroker) {
    try {
      const reconnectKey = this.getMqttReconnectKey(broker);
      this.intentionalMqttDisconnects.delete(reconnectKey);
      console.log('connectMqttBroker:' + broker.vender);
      let mqttClient = mqttConnect(broker.host, broker.options)
      broker.client = mqttClient;
      // console.log(broker);
      mqttClient.on('connect', () => {
        console.log('mqtt connect:' + broker.vender);
        this.pushAppDebug('info', 'mqtt-connect', broker.vender, {
          host: broker.host,
          receiveTopic: broker.topic?.receive,
          sendTopic: broker.topic?.send,
          clientId: broker.options?.clientId
        });
        this.resetMqttReconnect(broker);
        broker.connected.next(true)
      });
      mqttClient.on('message', async (topic, message: any, packet) => {
        // console.log('from:\n' + topic);
        if (DEBUG_MODE) {
          console.log('mqtt receive:\n' + message);
        }
        const device = this.findDeviceByBrokerKey(broker.options?.clientId || broker.topic?.receive?.split('/')[2] || '');
        this.pushAppDebug('info', 'mqtt-rx-raw', topic, {
          topic,
          deviceName: device?.deviceName || null,
          bytes: message instanceof Uint8Array ? message.length : undefined,
          text: typeof message === 'string'
            ? message
            : (message instanceof Uint8Array
              ? `${Uint8Array2hex(message.subarray(0, 256))}${message.length > 256 ? '...<truncated>' : ''}`
              : String(message))
        });
        // 2019.1.2 鏆傛椂淇闃块噷MQTT鏀跺埌涓ゆ潯鏁版嵁鐨勯棶棰?        // console.log('r:', data);
        if (!device) return;
        try {
          const payload = await this.deviceProtocolService.decodeIncomingMessage(device, message);
          if (!payload) return;
          const targetDevice = this.resolvePayloadDevice(device, payload);
          if (!targetDevice) return;
          this.pushAppDebug('info', `mqtt-rx-${payload.protocol}`, targetDevice.deviceName, {
            deviceName: targetDevice.deviceName,
            protocol: payload.protocol,
            schemaId: payload.schemaId,
            mode: payload.mode,
            alias: payload.alias,
            data: payload.data
          });
          this.traceProtocolPayload(targetDevice, 'receive', payload);
          this.applyProtocolPayload(targetDevice, payload);
        } catch (error) {
          console.error('mqtt payload parse error', error);
          this.pushAppDebug('error', 'mqtt-rx-error', 'mqtt payload parse error', error);
        }
      });
      mqttClient.on('reconnect', () => {
        console.log('mqtt reconnect:' + broker.vender);
        this.pushAppDebug('warn', 'mqtt-reconnect', broker.vender);
        // if(broker.vender=='blinker'){
        // console.log(broker);
        // }
      });
      mqttClient.on('error', err => {
        console.error('mqtt error:' + err);
        this.pushAppDebug('error', 'mqtt-error', broker.vender, err);
      });
      mqttClient.on('close', () => {
        console.log('mqtt close');
        this.pushAppDebug('warn', 'mqtt-close', broker.vender);
        broker.connected.next(false);
        this.scheduleMqttReconnect(broker);
      });
      mqttClient.on('offline', () => {
        console.log('mqtt offline');
        this.pushAppDebug('warn', 'mqtt-offline', broker.vender);
        broker.connected.next(false);
      });
      //璁㈤槄topic
      mqttClient.subscribe(broker.topic.receive, { qos: 0 })

    } catch (error) {
      console.log(error);

    }
  }

  reconnectMqttBroker(broker: BlinkerBroker) {
    const reconnectKey = this.getMqttReconnectKey(broker);
    this.intentionalMqttDisconnects.delete(reconnectKey);
    this.clearMqttReconnectTimer(reconnectKey);
    broker.client.reconnect();
  }

  async disconnectMqttBrokers() {
    if (typeof this.brokerDataList != 'undefined')
      for (const verder of this.brokerDataList)
        await this.disconnectMqttBroker(this.brokerDataDict[verder])
  }

  disconnectMqttBroker(broker: BlinkerBroker): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      const reconnectKey = this.getMqttReconnectKey(broker);
      this.intentionalMqttDisconnects.add(reconnectKey);
      this.clearMqttReconnectTimer(reconnectKey);
      if (!broker?.client) {
        broker.connected?.next(false);
        resolve(false);
        return;
      }
      broker.client.end(false, {}, () => {
        // broker.client = null;
        broker.connected.next(false);
        resolve(false)
      });
    })
  }

  private getMqttReconnectKey(broker: BlinkerBroker): string {
    return String(
      broker?.options?.clientId
      || (broker as any)?.deviceName
      || broker?.vender
      || 'mqtt'
    );
  }

  private clearMqttReconnectTimer(reconnectKey: string) {
    const state = this.mqttReconnectStates[reconnectKey];
    if (state?.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
  }

  private resetMqttReconnect(broker: BlinkerBroker) {
    const reconnectKey = this.getMqttReconnectKey(broker);
    this.clearMqttReconnectTimer(reconnectKey);
    delete this.mqttReconnectStates[reconnectKey];
    this.intentionalMqttDisconnects.delete(reconnectKey);
  }

  private scheduleMqttReconnect(broker: BlinkerBroker) {
    const reconnectKey = this.getMqttReconnectKey(broker);
    if (this.intentionalMqttDisconnects.has(reconnectKey)
      || broker?.client?.connected) {
      return;
    }

    const state = this.mqttReconnectStates[reconnectKey] || {
      attempt: 0,
      timer: null
    };
    if (state.timer) return;

    state.attempt++;
    const exponentialDelay = Math.min(
      this.mqttReconnectMaxMs,
      this.mqttReconnectBaseMs * Math.pow(2, Math.min(10, state.attempt - 1))
    );
    const delayMs = Math.min(
      this.mqttReconnectMaxMs,
      Math.max(
        this.mqttReconnectBaseMs,
        Math.round(exponentialDelay * (0.85 + Math.random() * 0.3))
      )
    );
    state.timer = setTimeout(() => {
      state.timer = null;
      if (this.intentionalMqttDisconnects.has(reconnectKey)
        || broker?.client?.connected) {
        return;
      }

      this.pushAppDebug('info', 'mqtt-reconnect-attempt', broker.vender, {
        clientId: broker?.options?.clientId,
        attempt: state.attempt,
        delayMs
      });
      try {
        broker.client.reconnect();
      } catch (error) {
        this.pushAppDebug('warn', 'mqtt-reconnect-error', broker.vender, error);
        this.scheduleMqttReconnect(broker);
      }
    }, delayMs);
    this.mqttReconnectStates[reconnectKey] = state;

    if (state.attempt >= 6
      && Date.now() - this.lastMqttAuthRefreshAt >= this.mqttAuthRefreshCooldownMs) {
      this.lastMqttAuthRefreshAt = Date.now();
      this.dataService.authCheck.next(true);
    }
  }

  pubMessage(device, message: string, transport: DeviceMessageTransport = 'auto') {
    if (transport !== 'mqtt' && this.islocalDevice(device)) {
      if (this.lanDeviceList[device.deviceName].state == 'disconnected') {
        this.connectLocalDevice(device)
      } else {
        this.deviceProtocolService.buildOutgoingPayload(device, message)
          .then(tlvPayload => {
            const client = this.lanDeviceList[device.deviceName]?.client;
            if (!client || client.readyState !== WebSocket.OPEN) return;
            const outgoing: any = tlvPayload || (
              typeof message === 'object' ? JSON.stringify(message) : message
            );
            client.send(outgoing);
            this.pushAppDebug('info', tlvPayload ? 'local-ws-tx-tlv' : 'local-ws-tx-json', device.deviceName, {
              deviceName: device.deviceName,
              bytes: tlvPayload?.length,
              sourceMessage: message
            });
            this.send2debug(device, 'send', `[手机发送] ${this.formatMonitorCommand(message)}`)
            this.markCommandAwaitingFeedback(device, message);
          })
          .catch(error => {
            console.error('local websocket payload encode error', error);
          });
        return;
      }
    }
    let broker: BlinkerBroker = this.brokerDataDict[device.config.broker]

    if (typeof broker == 'undefined') return;
    this.deviceProtocolService.buildOutgoingPayload(device, message)
      .then(tlvPayload => {
        if (tlvPayload) {
          this.pushAppDebug('info', 'mqtt-tx-tlv', device.deviceName, {
            deviceName: device.deviceName,
            topic: broker.topic?.send,
            bytes: tlvPayload.length,
            hex: Uint8Array2hex(tlvPayload),
            sourceMessage: message
          });
          broker.client.publish(broker.topic.send, tlvPayload, { qos: 0 })
          this.send2debug(device, 'send', `[手机发送] ${this.formatMonitorCommand(message)}`);
          this.markCommandAwaitingFeedback(device, message);
          return;
        }

        let mqttJson = JSON.parse(JSON.stringify(broker.dataTemplate));
        mqttJson.toDevice = device.deviceName;
        mqttJson.deviceType = ((device.deviceType == 'DiyArduino' || device.deviceType == 'DiyLinux') ? device.deviceType : 'ProDevice');
        try {
          mqttJson.data = JSON.parse(message);
        } catch (error) {
          mqttJson.data = message;
        }
        if (DEBUG_MODE && JSON.stringify(mqttJson.data) != '{"get":"state"}')
          console.log(`mqtt send:\n${JSON.stringify(mqttJson)}`);

        this.pushAppDebug('info', 'mqtt-tx-json', device.deviceName, {
          deviceName: device.deviceName,
          topic: broker.topic?.send,
          payload: mqttJson
        });
        broker.client.publish(broker.topic.send, JSON.stringify(mqttJson), { qos: 0 })
        this.send2debug(device, 'send', `[手机发送] ${this.formatMonitorCommand(message)}`);
        this.markCommandAwaitingFeedback(device, message);
      })
      .catch(error => {
        console.error('mqtt payload encode error', error);
      });
  }

  sendTlvControl(device: BlinkerDevice, control: any) {
    const message = JSON.stringify({ tlv: control });
    this.pushAppDebug('info', 'tlv-control-save', device?.deviceName, {
      deviceName: device?.deviceName,
      bytes: message.length,
      control
    });
    this.pubMessage(device, message, 'mqtt');
  }

  async ensureChartLocalStorage(device: BlinkerDevice, dataKeys?: string[]): Promise<boolean> {
    if (!device) return false;
    const deviceName = device.deviceName || device.id || '';
    if (!deviceName) return false;
    const requestedKeys = Array.isArray(dataKeys) && dataKeys.length > 0
      ? dataKeys
      : this.getChartDataKeys(device);
    if (requestedKeys.length === 0) return false;

    const pending = this.chartStoragePendingKeys[deviceName] || new Set<string>();
    requestedKeys.forEach(key => {
      const normalized = String(key || '').trim();
      if (normalized) pending.add(normalized);
    });
    this.chartStoragePendingKeys[deviceName] = pending;

    if (this.chartStorageSyncInFlight[deviceName]) {
      return this.chartStorageSyncInFlight[deviceName];
    }

    const promise = this.drainChartLocalStorageSync(device, deviceName)
      .finally(() => {
        delete this.chartStorageSyncInFlight[deviceName];
        delete this.chartStoragePendingKeys[deviceName];
      });
    this.chartStorageSyncInFlight[deviceName] = promise;
    return promise;
  }

  private async drainChartLocalStorageSync(
    device: BlinkerDevice,
    deviceName: string
  ): Promise<boolean> {
    let synchronized = false;
    while (true) {
      const pending = this.chartStoragePendingKeys[deviceName];
      const batch = pending ? Array.from(pending) : [];
      pending?.clear();
      if (batch.length === 0) {
        await Promise.resolve();
        if (!this.chartStoragePendingKeys[deviceName]?.size) break;
        continue;
      }
      synchronized = (await this.performChartLocalStorageSync(device, batch)) || synchronized;
    }
    return synchronized;
  }

  private async performChartLocalStorageSync(
    device: BlinkerDevice,
    dataKeys?: string[]
  ): Promise<boolean> {
    const deviceName = device.deviceName || device.id || '';
    const chartKeys = Array.isArray(dataKeys) && dataKeys.length > 0
      ? dataKeys
      : this.getChartDataKeys(device);
    if (chartKeys.length === 0) return false;

    const rows = this.deviceProtocolService.buildDataConfigRows(device);
    if (rows.length === 0) return false;
    const availableFields = new Set(rows.map(row => row.name));
    const requestedFields = Array.from(new Set(
      chartKeys
        .map(key => this.deviceProtocolService.resolveHistoryFieldName(device, key))
        .filter(key => !!key && availableFields.has(key))
    ));
    if (requestedFields.length === 0) return false;

    const config = this.deviceProtocolService.getDataSchemaConfig(device);
    const fields = { ...(config?.fields || {}) };
    let changed = false;

    requestedFields.forEach(name => {
      const current = fields[name] || {};
      const currentTarget = String(current.storageTarget || '').toLowerCase();
      if (current.mode === 'storage'
        && (currentTarget === 'local' || currentTarget === 'both' || currentTarget === 'local+cloud')) {
        return;
      }

      fields[name] = {
        ...current,
        mode: 'storage',
        realtime: false,
        storage: true,
        storageTarget: currentTarget === 'cloud' ? 'both' : 'local'
      };
      changed = true;
    });

    if (!changed) return true;

    const nextConfig: any = {
      ...config,
      updatedAt: Date.now(),
      fields
    };
    const tlvControl = this.deviceProtocolService.buildTlvControlOverride(nextConfig);
    const saved = await this.saveDeviceConfigLocal(device, {
      dataSchemaConfig: nextConfig,
      tlvControl
    });
    if (!saved) return false;

    device.config.dataSchemaConfig = nextConfig;
    device.config.tlvControl = tlvControl;
    device.data = device.data || {};
    device.data.tlvControl = {
      ...(device.data.tlvControl || {}),
      ...tlvControl
    };
    this.sendTlvControl(
      device,
      this.deviceProtocolService.buildCompactTlvControlOverride(tlvControl)
    );
    this.pushAppDebug('info', 'chart-local-storage-enabled', deviceName, {
      deviceName,
      fields: requestedFields
    });
    device.subject?.next({ key: 'dataSchemaConfig' });
    return true;
  }

  private getChartDataKeys(device: BlinkerDevice): string[] {
    let dashboard = device?.data?.layouterData?.dashboard;
    if (!Array.isArray(dashboard)) {
      const rawLayouter = device?.config?.layouter;
      if (typeof rawLayouter === 'string' && rawLayouter.length > 0) {
        try {
          dashboard = JSON.parse(rawLayouter)?.dashboard;
        } catch (error) {
          dashboard = null;
        }
      } else if (rawLayouter && typeof rawLayouter === 'object') {
        dashboard = (rawLayouter as any).dashboard;
      }
    }
    if (!Array.isArray(dashboard)) return [];

    const keys: string[] = [];
    dashboard.forEach(widget => {
      if (!widget || widget.type !== 'cha') return;
      [widget.key0, widget.key1, widget.key2].forEach(key => {
        const value = String(key || '').trim();
        if (value) keys.push(value);
      });
    });
    return Array.from(new Set(keys));
  }

  private getUnregisteredLayouterKeys(device: BlinkerDevice, data: any): string[] {
    const schema = this.deviceProtocolService.getCachedSchema(device);
    if (!schema?.properties?.length) return [];

    let payload = data;
    if (typeof data === 'string') {
      try {
        payload = JSON.parse(data);
      } catch (error) {
        return [];
      }
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];

    let dashboard = device?.data?.layouterData?.dashboard;
    if (!Array.isArray(dashboard)) {
      const rawLayouter = device?.config?.layouter;
      if (typeof rawLayouter === 'string' && rawLayouter.length > 0) {
        try {
          dashboard = JSON.parse(rawLayouter)?.dashboard;
        } catch (error) {
          dashboard = null;
        }
      } else if (rawLayouter && typeof rawLayouter === 'object') {
        dashboard = (rawLayouter as any).dashboard;
      }
    }
    if (!Array.isArray(dashboard)) return [];

    const layouterKeys = new Set<string>();
    dashboard.forEach(widget => {
      const key = String(widget?.key || '').trim();
      if (key) layouterKeys.add(key);
    });

    const outgoingWidgetKeys = Object.keys(payload).filter(key => layouterKeys.has(key));
    return this.deviceProtocolService.getUnregisteredWidgetKeys(device, outgoingWidgetKeys);
  }

  islocalDevice(device) {
    if (typeof this.lanDeviceList[device.deviceName] != 'undefined') {
      return true
    }
    if (typeof this.bleDeviceList[deviceName2id(device.deviceName)] != 'undefined') {
      return true
    }
    return false;
  }


  connectLocalDevice(device) {
    return new Promise<boolean>((resolve, reject) => {
      let settled = false;
      const finish = (connected: boolean) => {
        if (settled) return;
        settled = true;
        resolve(connected);
      };
      // if (this.lanDeviceList[device.deviceName].state == 'connected') resolve(true);
      try {
        this.lanDeviceList[device.deviceName].client = new WebSocket("ws://" + this.lanDeviceList[device.deviceName].ip + ":81");
        this.lanDeviceList[device.deviceName].client.binaryType = 'arraybuffer';
      } catch (error) {
        console.log(error);
        finish(false);
        return;
      }
      // this.lanDeviceList[device.deviceName].client = new WebSocket("ws://" + this.lanDeviceList[device.deviceName].ip + ":81");
      this.lanDeviceList[device.deviceName].client.onmessage = async (event) => {
        let data: any = event.data;
        if (typeof data === 'string' && data.indexOf(`{"state":"connected"}`) > -1) {
          this.lanDeviceList[device.deviceName].state = 'connected';
          this.syncDeviceAvailability(device, true);
          return;
        }

        try {
          if (typeof Blob !== 'undefined' && data instanceof Blob) {
            data = await data.arrayBuffer();
          }
          const payload = await this.deviceProtocolService.decodeIncomingMessage(device, data);
          if (!payload) return;
          const targetDevice = this.resolvePayloadDevice(device, payload);
          if (!targetDevice) return;
          this.pushAppDebug('info', `local-ws-rx-${payload.protocol}`, targetDevice.deviceName, {
            deviceName: targetDevice.deviceName,
            protocol: payload.protocol,
            schemaId: payload.schemaId,
            mode: payload.mode,
            alias: payload.alias,
            data: payload.data
          });
          this.traceProtocolPayload(targetDevice, 'receive', payload);
          this.applyProtocolPayload(targetDevice, payload);
        } catch (error) {
          console.error('local websocket payload parse error', error);
        }
      }
      this.lanDeviceList[device.deviceName].client.onopen = (event) => {
        // console.log(`mqtt device ${device.deviceName} ws open`);
        finish(true);
      };
      this.lanDeviceList[device.deviceName].client.onerror = (event) => {
        // console.log(`mqtt device ${device.deviceName} ws error`);
        this.removeLocalDevice(device)
        finish(false);
      }
      this.lanDeviceList[device.deviceName].client.onclose = (event) => {
        // console.log(`mqtt device ${device.deviceName} ws close`);
        this.removeLocalDevice(device)
        finish(false);
      }
    })
  }

  removeLocalDevice(device) {
    delete this.lanDeviceList[device.deviceName];
    this.queryDevice(device);
  }

  // 灏嗘秷鎭垎鍙戝埌璁惧瀵瑰簲鐨勬湰鍦板瓨鍌ㄤ笂
  processMessage(message, writeDebug: boolean = true) {
    // window.clearTimeout(this.timer[message.fromDevice]);
    // console.log('灏嗘秷鎭垎鍙戝埌缁勪欢:' + message.fromDevice)
    // 濡傛灉璇romDevice锛屼笉鍦ㄧ幇鏈夎澶囧垪琛ㄤ腑锛屽垯鍙兘鏄垰娣诲姞鐨勬柊璁惧
    // if (this.deviceList.indexOf(message.fromDevice) > -1) {

    if (JSON.stringify(message.data) == '{"message":"Registration successful"}') {
      this.newDeviceSubject.next(deviceName2id(message.fromDevice))
      return
    }
    const targetDevice = this.deviceDataDict[deviceName2id(message.fromDevice)];
    if (!targetDevice) return;
    this.message2Device(targetDevice, message.data, writeDebug);
  }

  private isDeviceActivityPayload(data: any) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return true;
    const keys = Object.keys(data);
    if (keys.length === 0) return false;
    if (keys.length !== 1) return true;
    return keys[0] !== 'error' && keys[0] !== 'tlv';
  }

  private isProtocolErrorPayload(data: any) {
    return !!(data && typeof data === 'object' && !Array.isArray(data) && data.error && typeof data.error === 'object');
  }

  private handleProtocolErrorPayload(device: BlinkerDevice, error: any) {
    const status = this.ensureOnlineStatus(device);
    if (error?.code === 'TARGET_OFFLINE') {
      status.lastRequestResult = 'timeout';
      if (this.dataRequestTimers[device.deviceName]) {
        clearTimeout(this.dataRequestTimers[device.deviceName]);
        delete this.dataRequestTimers[device.deviceName];
      }
      this.syncDeviceAvailability(device, true);
      return;
    }

    device.data = device.data || {};
    device.data['lastProtocolError'] = {
      code: error?.code || 'UNKNOWN',
      message: error?.message || '',
      timestamp: error?.timestamp || Date.now()
    };
    device.subject?.next({ key: 'loaded' });
  }

  message2Device(device: BlinkerDevice, data, writeDebug: boolean = true) {
    if (!device) return;
    if (this.isProtocolErrorPayload(data)) {
      this.handleProtocolErrorPayload(device, data.error);
      return;
    }

    const countsAsActivity = this.isDeviceActivityPayload(data);
    if (countsAsActivity) {
      this.clearCommandFeedback(device, data);
      this.trackDeviceDataReceived(device);
    }
    // 杩欐槸瀵规病鏈夋帴鏀跺埌蹇冭烦鍖呯殑琛ユ晳鏂瑰紡锛屽鏋滄帴鏀跺埌鏁版嵁锛屽垯灏嗚澶囪缃负鍦ㄧ嚎鎴栧凡杩炴帴
    if (countsAsActivity && (device.data.state == 'disconnected' || device.data.state == 'offline')) {
      if (device.config.mode == 'mqtt') {
        device.data['state'] = 'online'
      } else {
        device.data['state'] = 'connected'
      }
    }
    if (countsAsActivity) {
      device.data['enable'] = true
    }
    if (typeof (data) == 'string' || typeof (data) == "number" || typeof (data) == "boolean") {
      if (writeDebug) this.send2debug(device, 'unknown', `[设备反馈] ${data.toString()}`)
      if (countsAsActivity) {
        this.syncDeviceAvailability(device, true);
      }
      return
    }
    if (data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length === 0) {
      device.subject.next({ key: 'loaded' });
      return;
    }
    const orderedReplay = this.splitOrderedFeedbackData(device, data);
    let appliedNow = false;
    let appliedDataKeys: string[] = [];
    if (orderedReplay) {
      if (orderedReplay.immediateData) {
        appliedNow = this.applyIncomingDataFields(device, orderedReplay.immediateData);
        appliedDataKeys = Object.keys(orderedReplay.immediateData);
      }
      this.scheduleOrderedFeedbackReplay(device, data, orderedReplay.orderedKeys);
    } else {
      appliedNow = this.applyIncomingDataFields(device, data);
      appliedDataKeys = Object.keys(data);
    }

    // 鏀跺埌鍦ㄧ嚎鐘舵€佸悗閲嶇疆 30 绉掔绾垮畾鏃跺櫒
    if (countsAsActivity) {
      this.syncDeviceAvailability(device);
    }

    // 鏄剧ず鍒癲egbug绐楀彛
    if (writeDebug) this.send2debug(device, 'receive', `[设备反馈] ${this.formatMonitorPayload(data)}`)
    if (appliedNow || !orderedReplay) {
      device.subject.next({ key: 'loaded', dataKeys: appliedDataKeys });
    }
  }

  searchLocalDevice() {
    if (!this.plt.is('cordova')) return;
    this.scanMdnsDevice();
    this.scanBleDevice();
  }

  protocol = '_blinker._tcp.';
  async scanMdnsDevice() {
    for (let deviceName in this.lanDeviceList) {
      let deviceWsClient = this.lanDeviceList[deviceName].client
      try {
        if (typeof deviceWsClient.close == 'function')
          deviceWsClient.close();
      } catch (error) {
        console.log(error);
      }
    }
    this.lanDeviceList = {};

    if (this.plt.is('android')) {
      this.zeroconf.watchAddressFamily = 'ipv4';
      await this.zeroconf.reInit();
    }
    this.zeroconf.watch(this.protocol, 'local.').subscribe(result => {
      // console.log(result);
      if (typeof result.service.txtRecord.mac == 'string')
        if ((!(result.service.name in this.lanDeviceList)) && (result.service.ipv4Addresses.length > 0)) {
          let device = {
            client: new Object,
            state: 'disconnected',
            ip: result.service.ipv4Addresses[0],
          }
          this.lanDeviceList[result.service.name] = device
          this.lanDeviceList[result.service.txtRecord.mac] = device
        }
    });
    setTimeout(() => {
      console.log("mdns devices:");
      console.log(this.lanDeviceList);
      this.zeroconf.close();
    }, 30000);
  }

  closeScanMdnsDevice() {
    this.zeroconf.close();
  }

  async scanBleDevice() {
    if (!this.plt.is('cordova')) return;
    // 妫€鏌ヨ摑鐗欐槸鍚︽墦寮€
    if (!await this.permissionService.CheckBleAvailability({ showNotice: false })) return
    this.bleDeviceList = {};
    this.ble.scan([], 5).subscribe(result => {
      if (this.plt.is('android')) {
        let UUID = Uint8Array2hex(result.advertising).toUpperCase();
        //console.log(UUID);
        if ((UUID.indexOf("02E0FF") != -1) || (UUID.indexOf("02F0FF") != -1) || (UUID.indexOf("03E0FF") != -1) || (UUID.indexOf("03F0FF") != -1))
          this.bleDeviceList[mac2name(result)] = "ble";
      }
      else if (typeof (result.advertising.kCBAdvDataServiceUUIDs) != 'undefined') {
        let UUIDs = result.advertising.kCBAdvDataServiceUUIDs;
        for (let i = 0; i < UUIDs.length; i++) {
          if ((UUIDs[i].indexOf("FFE0") != -1) || ((UUIDs[i].indexOf("FFF0") != -1))) {
            console.log(UUIDs[i]);
            if (typeof (result.advertising.kCBAdvDataManufacturerData) != 'undefined') {
              let data = new Uint8Array(result.advertising.kCBAdvDataManufacturerData);
              if (data.length <= 12) {
                this.bleDeviceList[mac2name(result)] = "ble";
              }
            }
          }
        }
      }
    });
    setTimeout(() => {
      console.log("ble devices:");
      console.log(this.bleDeviceList);
      this.ble.stopScan().then(() => { console.log('ble scan stopped'); });
    }, 3900);
  }


  // 查询设备是否在线
  queryDevice(
    device: BlinkerDevice,
    scope: DeviceQueryScope = 'control',
    homeBatchStartedAt = 0
  ): boolean {
    if (!device) return false;
    if (scope === 'home' && homeBatchStartedAt > 0
      && Number(this.lastHomeQueryAt[device.deviceName] || 0) >= homeBatchStartedAt) {
      return true;
    }

    if (device.config.mode == "mqtt" && this.brokerDataList.indexOf(device.config.broker) > -1) {
      if (!this.getBrokerConnected(device)) {
        this.syncDeviceAvailability(device, true);
        return false;
      }

      const request = this.buildDeviceStateRequest(scope);
      this.beginDeviceDataRequest(device);
      this.pubMessage(device, request);
      if (scope === 'control') {
        this.lastControlQueryAt[device.deviceName] = Date.now();
      } else {
        this.lastHomeQueryAt[device.deviceName] = Date.now();
      }
      return true;
    }

    if (device.data.state == "connected") {
      this.sendData(device, this.buildDeviceStateRequest(scope));
      if (scope === 'control') {
        this.lastControlQueryAt[device.deviceName] = Date.now();
      } else {
        this.lastHomeQueryAt[device.deviceName] = Date.now();
      }
      return true;
    }
    return false;
  }

  // 查询实时数据
  queryRealtimeData(device) {
    let realtimeKeys = device.data['layouterData'].rt;
    if (typeof realtimeKeys == 'undefined') return
    if (realtimeKeys.length > 0)
      this.sendData(device, JSON.stringify({ "rt": realtimeKeys }));
  }

  requestLocalTlvHistory(
    device: BlinkerDevice,
    limit: number = 256,
    range: LocalTlvHistoryRange = {}
  ): Promise<boolean> {
    return this.requestTlvHistory('local', device, limit, range);
  }

  requestCloudTlvHistory(
    device: BlinkerDevice,
    limit: number = 256,
    range: LocalTlvHistoryRange = {}
  ): Promise<boolean> {
    return this.requestTlvHistory('cloud', device, limit, range);
  }

  private requestTlvHistory(
    source: TlvHistorySource,
    device: BlinkerDevice,
    limit: number = 256,
    range: LocalTlvHistoryRange = {}
  ): Promise<boolean> {
    if (!device) return Promise.resolve(false);

    const requestedLimit = Math.max(1, Math.min(50000, Math.round(Number(limit) || 256)));
    const fromSec = Math.max(0, Math.round(Number(range?.fromSec) || 0));
    const toSec = Math.max(fromSec, Math.round(Number(range?.toSec) || 0));
    const dataKey = String(range?.dataKey || '').trim();
    const deviceName = device.deviceName;
    const requestBook = source === 'cloud'
      ? this.cloudHistoryRequests
      : this.localHistoryRequests;
    const activeRequest = requestBook[deviceName];
    if (activeRequest
      && activeRequest.limit >= requestedLimit
      && activeRequest.fromSec === fromSec
      && activeRequest.toSec === toSec
      && activeRequest.dataKey === dataKey) {
      this.pushAppDebug('info', `${source}-history-request-coalesced`, deviceName, {
        deviceName,
        requestedLimit,
        activeLimit: activeRequest.limit
      });
      return activeRequest.promise;
    }

    const promise = activeRequest
      ? activeRequest.promise
        .catch(() => false)
        .then(() => this.performTlvHistoryRequest(source, device, requestedLimit, fromSec, toSec, dataKey))
      : this.performTlvHistoryRequest(source, device, requestedLimit, fromSec, toSec, dataKey);
    const request = { limit: requestedLimit, fromSec, toSec, dataKey, promise };
    requestBook[deviceName] = request;
    promise.finally(() => {
      if (requestBook[deviceName] === request) {
        delete requestBook[deviceName];
      }
    });
    return promise;
  }

  private async performTlvHistoryRequest(
    source: TlvHistorySource,
    device: BlinkerDevice,
    requestedLimit: number,
    fromSec: number,
    toSec: number,
    dataKey: string
  ): Promise<boolean> {
    const requestAt = Date.now();
    const requestId = `${requestAt.toString(36)}${Math.floor(Math.random() * 1000).toString(36)}`;
    const requestedSchemaId = Number(
      this.deviceProtocolService.getCachedSchema(device)?.schemaId || 0
    );
    const historyKey = source === 'cloud' ? 'cloudTlvHistory' : 'localTlvHistory';
    const controlType = source === 'cloud' ? 'ch' : 'lh';
    device.data = device.data || {};
    device.data[historyKey] = {
      ...(device.data[historyKey] || {}),
      records: [],
      loading: true,
      requestId,
      requestToken: this.deviceProtocolService.getLocalHistoryRequestToken(requestId),
      requestedSchemaId,
      requestedLimit,
      requestedFromSec: fromSec,
      requestedToSec: toSec,
      requestedDataKey: dataKey,
      requestedAt: requestAt,
      updatedAt: requestAt,
      timeoutAt: 0,
      failureReason: '',
      pageIndex: 0,
      pagesCompleted: 0,
      nextCursor: 0,
      remaining: 0,
      more: false
    };
    device.subject?.next({ key: 'loaded' });

    let cursor = 0;
    let remaining = 0;
    let pageIndex = 0;
    while ((device.data?.[historyKey]?.records?.length || 0) < requestedLimit) {
      const history = device.data[historyKey];
      pageIndex++;
      const recordsNeeded = requestedLimit - (history.records?.length || 0);
      const pageLimit = Math.max(
        1,
        Math.min(512, recordsNeeded, remaining > 0 ? remaining : recordsNeeded)
      );
      const pageStartedAt = Date.now();

      history.loading = true;
      history.pageIndex = pageIndex;
      history.pageRequestedAt = pageStartedAt;
      history.doneAt = 0;
      history.timeoutAt = 0;
      history.failureReason = '';
      history.updatedAt = pageStartedAt;
      device.subject?.next({ key: 'loaded' });

      const control: any = {
        t: controlType,
        cmd: 'dump',
        rid: requestId,
        limit: pageLimit,
        maxFrameBytes: 256
      };
      if (requestedSchemaId > 0) control.sid = requestedSchemaId;
      if (fromSec > 0) control.from = fromSec;
      if (toSec > 0) control.to = toSec;
      if (dataKey) control.key = dataKey;
      if (cursor > 0) {
        control.cur = cursor;
        control.rem = remaining;
      }

      this.pushAppDebug('info', `${source}-history-page-request`, device.deviceName, {
        deviceName: device.deviceName,
        requestId,
        page: pageIndex,
        limit: pageLimit,
        cursor,
        remaining,
        fromSec,
        toSec,
        dataKey
      });
      // Local history is an MQTT control flow even when LAN discovery is active.
      this.pubMessage(device, JSON.stringify({ c: control }), 'mqtt');

      const pageDone = await this.waitForTlvHistoryPage(
        source,
        device,
        requestId,
        pageStartedAt,
        pageLimit,
        pageIndex
      );
      if (!pageDone) {
        return false;
      }

      const completedHistory = device.data?.[historyKey];
      const nextCursor = Number(completedHistory?.nextCursor || 0);
      remaining = Math.max(0, Number(completedHistory?.remaining || 0));
      const hasMore = completedHistory?.more === true && remaining > 0;
      if (!hasMore || nextCursor <= 0) {
        break;
      }
      if (cursor > 0 && nextCursor === cursor) {
        completedHistory.failureReason = 'cursor-stalled';
        this.pushAppDebug('warn', `${source}-history-cursor-stalled`, device.deviceName, {
          deviceName: device.deviceName,
          requestId,
          page: pageIndex,
          cursor
        });
        return false;
      }
      cursor = nextCursor;
    }

    const completedHistory = device.data?.[historyKey];
    this.pushAppDebug('info', `${source}-history-complete`, device.deviceName, {
      deviceName: device.deviceName,
      requestId,
      pages: completedHistory?.pagesCompleted || pageIndex,
      records: completedHistory?.records?.length || 0,
      requestedLimit,
      fromSec,
      toSec,
      dataKey
    });
    return true;
  }

  private waitForTlvHistoryPage(
    source: TlvHistorySource,
    device: BlinkerDevice,
    requestId: string,
    pageStartedAt: number,
    requestedPageLimit: number,
    pageIndex: number
  ): Promise<boolean> {
    return new Promise(resolve => {
      const startedAt = Date.now();
      const timeoutMs = Math.max(8000, Math.min(60000, 5000 + requestedPageLimit * 35));
      const historyKey = source === 'cloud' ? 'cloudTlvHistory' : 'localTlvHistory';
      const timer = setInterval(() => {
        const history = device.data?.[historyKey];
        const cancelled = history && history.requestId !== requestId;
        const done = history
          && history.requestId === requestId
          && history.loading === false
          && Number(history.doneAt || 0) >= pageStartedAt;
        const failed = !!history?.failureReason;
        const timeout = Date.now() - startedAt > timeoutMs;

        if (!cancelled && !done && !failed && !timeout) return;

        clearInterval(timer);
        if (cancelled) {
          resolve(false);
          return;
        }
        if (failed) {
          if (history && history.requestId === requestId) {
            history.loading = false;
            history.updatedAt = Date.now();
            device.subject?.next({ key: 'loaded' });
          }
          this.pushAppDebug('warn', `${source}-history-page-failed`, device.deviceName, {
            deviceName: device.deviceName,
            requestId,
            page: pageIndex,
            reason: history?.failureReason
          });
        } else if (!done && timeout) {
          if (history && history.requestId === requestId) {
            history.loading = false;
            history.timeoutAt = Date.now();
            history.failureReason = 'timeout';
            history.updatedAt = history.timeoutAt;
            device.subject?.next({ key: 'loaded' });
          }
          this.pushAppDebug('warn', `${source}-history-timeout`, device.deviceName, {
            deviceName: device.deviceName,
            requestId,
            page: pageIndex,
            timeoutMs
          });
        } else {
          this.pushAppDebug('info', `${source}-history-page-complete`, device.deviceName, {
            deviceName: device.deviceName,
            requestId,
            page: pageIndex,
            records: history?.records?.length || 0,
            remaining: history?.remaining || 0
          });
        }
        resolve(!!done && !failed);
      }, 200);
    });
  }

  queryDevices(
    scope: DeviceQueryScope = 'home',
    homeBatchStartedAt = 0
  ): number {
    let pending = 0;
    try {
      for (let deviceName in this.deviceDataDict) {
        const device = this.deviceDataDict[deviceName];
        if (scope === 'home' && !this.shouldQueryHomeDevice(device)) {
          continue;
        }
        if (!this.queryDevice(
          device,
          scope,
          homeBatchStartedAt
        )) {
          pending++;
        }
      }
    } catch (error) {
      console.warn(error);
    }
    return pending;
  }

  private shouldQueryHomeDevice(device: BlinkerDevice): boolean {
    if (!device) return false;
    if (device.config?.mode === 'ble') {
      return this.islocalDevice(device);
    }
    if (this.islocalDevice(device)) return true;

    const status = this.ensureOnlineStatus(device);
    return status.mqttOnline === true || this.hasRecentData(device);
  }

  connectDeviceTimer;
  connectDevice(device: any, mode: string = "show"): Promise<boolean> {
    return new Promise<boolean>(async (resolve, reject) => {
      if (!this.plt.is('cordova')) return resolve(false);
      this.connectDeviceTimer = setTimeout(() => {
        if (mode == "show")
          this.noticeService.showToast('timeoutConnect')
        this.disconnectDevice(device);
        return resolve(false);
      }, 6000);
      if (device.data.state != "disconnected") device.data.state = "disconnected";
      if (device.config.mode == "ble") {
        if (! await this.permissionService.CheckBleAvailability()) return resolve(false);
        if (mode == "show")
          await this.noticeService.showLoading('connect')
        let result = await this.connectBleDevice(device)
        return resolve(result);
      }
    })
  }

  disconnectDevice(device) {
    if (!this.plt.is('cordova')) return;
    window.clearTimeout(this.connectDeviceTimer);
    this.noticeService.hideLoading();
    if (device.config.mode == "ble") {
      this.disconnectBleDevice(device);
    }
  }

  sendTimerList = {};
  fullMqttDateList = {};

  sendData(device, data, options: DeviceSendOptions = {}) {
    const unregisteredKeys = this.getUnregisteredLayouterKeys(device, data);
    if (unregisteredKeys.length > 0) {
      const names = unregisteredKeys.map(key => `“${key}”`).join('、');
      const message = unregisteredKeys.length === 1
        ? `设备端未注册此组件键名${names}`
        : `设备端未注册这些组件键名：${names}`;
      this.send2debug(device, 'unknown', `[未发送] ${message}`);
      this.pushAppDebug('warn', 'unregistered-widget-blocked', message, {
        deviceName: device?.deviceName,
        keys: unregisteredKeys
      });
      return;
    }

    // MQTT鍙戦€侊紝甯﹀悎骞舵暟鎹姛鑳斤紝濡傛灉涓嶉渶瑕佸悎骞舵暟鎹紝鐩存帴浣跨敤pubMessage
    if (device.config.mode == "mqtt") {
      if (isJson(data)) {
        if (options.realtime) {
          if (typeof this.realtimeMqttDataList[device.deviceName] == 'undefined') {
            this.realtimeMqttDataList[device.deviceName] = '';
          }
          const queued = this.realtimeMqttDataList[device.deviceName] == ''
            ? {}
            : JSON.parse(this.realtimeMqttDataList[device.deviceName]);
          const next = JSON.parse(data);
          this.realtimeMqttDataList[device.deviceName] = JSON.stringify(
            Object.assign(queued, next)
          );
          this.scheduleRealtimeMqttSend(device);
          return;
        }
        if (typeof this.fullMqttDateList[device.deviceName] == 'undefined') this.fullMqttDateList[device.deviceName] = '';
        let ob = this.fullMqttDateList[device.deviceName] == '' ? {} : JSON.parse(this.fullMqttDateList[device.deviceName]);
        let ob2 = JSON.parse(data)
        this.fullMqttDateList[device.deviceName] = JSON.stringify(Object.assign(ob, ob2))
        let deviceInLocal = false;
        if (this.islocalDevice(device)) {
          if (this.lanDeviceList[device.deviceName].state == 'connected')
            deviceInLocal = true
        }
        this.scheduleQueuedMqttSend(device, deviceInLocal);
      } else {
        this.pubMessage(device, data);
      }
    }
    if (!this.plt.is('cordova')) return
    if (typeof data == 'string') {
      if (data[data.length - 1] != '\n') data = data + '\n';
    }
    if (device.data.state != 'disconnected') {
      if (device.config.mode == "ble") {
        this.send2ble(device, data);
      }
    }
  }

  //鎼滅储骞惰繛鎺ュ埌鎸囧畾ble璁惧
  lastbuf = new Uint8Array(10240);
  lastbufcnt = 0;
  bleUUID = null;

  connectBleDevice(device): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      // this.noticeService.showLoading('connect');
      if (this.bleUUID != null)
        this.ble.disconnect(this.bleUUID);
      console.log("scanBle");
      this.ble.startScan([]).subscribe(result => {
        console.log(result);
        if (this.plt.is('android') || (typeof (result.advertising.kCBAdvDataManufacturerData) != 'undefined')) {
          if (deviceName2id(device.deviceName) == mac2name(result)) {
            this.ble.stopScan();
            console.log('connect ble device:' + result.id)
            window.clearTimeout(this.connectDeviceTimer);
            this.ble.connect(result.id).subscribe(async data => {
              this.bleUUID = result.id;
              console.log(data);
              await this.noticeService.hideLoading();
              if (device.data.state != "connected") device.data.state = "connected";
              this.lastbuf.fill(0);
              this.lastbufcnt = 0;
              this.ble.startNotification(result.id, 'FFE0', 'FFE1').subscribe(buffer => {
                let buftmp = new Uint8Array(buffer[0]);
                this.lastbuf.set(buftmp, this.lastbufcnt);
                this.lastbufcnt += buftmp.length;
                while (this.lastbuf.indexOf(10) > -1) {//鎵惧埌/n锛岃浆瀛楃涓插悗娴嬭瘯鏄惁鑳借浆json
                  let index = this.lastbuf.indexOf(10);
                  let fullMessage = transcoding(this.lastbuf);
                  console.log(fullMessage);
                  let message = {};
                  message["fromDevice"] = device.deviceName;
                  if (fullMessage.indexOf('{') > -1) {
                    try {
                      message["data"] = JSON.parse(fullMessage);
                    }
                    catch (e) {
                      message["data"] = fullMessage;
                    }
                  }
                  else message["data"] = fullMessage;
                  // console.log(message)
                  this.processMessage(message);
                  let slicetmp = this.lastbuf.slice(index + 1, this.lastbufcnt);
                  this.lastbuf.fill(0);
                  this.lastbuf.set(slicetmp);
                  this.lastbufcnt -= index + 1;
                }
              });
              return resolve(true);
            },
              error => {
                this.bleUUID = null;
                if (device.data.state != "disconnected") device.data.state = "disconnected";
                console.log(error);
                return resolve(false);
              }
            );
          }
        }
      },
        error => {
          console.log(error);
          if (error == 'Location Services are disabled') {
            this.noticeService.showAlert('bleNeedLocation');
          }
        }
      );
    })
  }

  async disconnectBleDevice(device) {
    this.ble.stopScan();
    this.ble.stopStateNotifications();
    this.ble.disconnect(this.bleUUID);
    if (device.data.state != "disconnected") device.data.state = "disconnected";
    this.bleUUID = null;
    //娓呯┖缂撳瓨
    this.lastbuf.fill(0);
  }

  //鍙戦€乥le鏁版嵁
  lastSendTime = 0;
  send2ble(device, message: string) {
    console.log('send2ble');
    if (this.plt.is('android')) {
      // console.log("ble message");
      console.log(message);
      let t = this.lastSendTime - new Date().getTime();
      this.lastSendTime = new Date().getTime();
      if (t < 0) t = 0;
      let i = 0;
      for (i = 0; i < message.length; i += 20) {
        let tmp = message.slice(i, i + 20);
        let delay = i + t;
        setTimeout(() => {
          this.ble.writeWithoutResponse(this.bleUUID, 'ffe0', 'ffe1', str2ab(tmp))
        }, delay);
      }
      this.lastSendTime = this.lastSendTime + i + t;
    }
    else {
      this.ble.writeWithoutResponse(this.bleUUID, 'ffe0', 'ffe1', str2ab(message))
    }
    this.send2debug(device, 'send', message)
  }

  async isWifiAvailable() {
    if (await this.permissionService.CheckWifiAvailability()) {
      return true;
    } else {
      this.noticeService.showAlert('openWifi');
      return false;
    }
  }

  // 鎶婂彂閫佺殑鏁版嵁鏄剧ず鍒癲ebug缁勪欢
  send2debug(device, type, data) {
    this.pushAppDebug('info', `monitor-${type}`, device?.deviceName || '', {
      deviceName: device?.deviceName,
      type,
      data
    });
    if (this.debugService.enable)
      this.debugService.update({ deviceName: device.deviceName, type: type, data: data });
  }

  traceProtocolPayload(device, direction, payload: DecodedIncomingPayload) {
    if (!device || !payload) return;

    if (this.isProtocolErrorPayload(payload.data) && payload.data?.error?.code === 'TARGET_OFFLINE') {
      return;
    }

    if (payload.control) {
      return;
    }

    if (payload.protocol === 'tlv') {
      const label = direction === 'send' ? '[手机发送]' : '[设备反馈]';
      this.send2debug(device, direction, `${label} ${this.formatMonitorPayload(payload.data)}`);
      return;
    }

    if (typeof payload.raw === 'string') {
      const label = direction === 'send' ? '[手机发送]' : '[设备反馈]';
      this.send2debug(device, direction, `${label} ${payload.raw}`);
      return;
    }

    const label = direction === 'send' ? '[手机发送]' : '[设备反馈]';
    this.send2debug(device, direction, `${label} ${this.formatMonitorPayload(payload.data)}`);
  }

  private formatMonitorCommand(message: any) {
    if (typeof message === 'string') return message.trim();
    try {
      return JSON.stringify(message);
    } catch (error) {
      return String(message);
    }
  }

  private formatMonitorPayload(data: any) {
    try {
      return JSON.stringify(this.compactMonitorPayload(data, 0));
    } catch (error) {
      return String(data);
    }
  }

  private compactMonitorPayload(value: any, depth: number): any {
    if (Array.isArray(value)) {
      return value.map(item => this.compactMonitorPayload(item, depth + 1));
    }

    if (!value || typeof value !== 'object' || value instanceof Uint8Array) {
      return value;
    }

    const keys = Object.keys(value);
    if (depth > 0 && keys.length === 1 && this.isPrimaryMonitorProp(keys[0])) {
      return value[keys[0]];
    }

    const compacted = {};
    keys.forEach(key => {
      compacted[key] = this.compactMonitorPayload(value[key], depth + 1);
    });
    return compacted;
  }

  private isPrimaryMonitorProp(key: string) {
    return key === 'swi'
      || key === 'switch'
      || key === 'val'
      || key === 'value'
      || key === 'tex';
  }

  //saveDeviceConfig鍚庨渶瑕佽皟鐢╨oadConifg鏇存柊鏈湴鐨刢onfig
  saveDeviceConfig(device, deviceConfig) {
    const url = `${API.DEVICE.SAVE_CONFIG}/${device.deviceName}`;
    return this.http
      .put(url, { config: deviceConfig })
      .toPromise()
      .then(async response => {
        console.log(response);
        let data = JSON.parse(JSON.stringify(response));
        if (data.message == 1000) {
          if (device && device.config && data.detail && data.detail.config) {
            Object.assign(device.config, data.detail.config);
            if (typeof deviceConfig.layouter === 'string' && deviceConfig.layouter.length > 0) {
              try {
                device.data['layouterData'] = JSON.parse(deviceConfig.layouter);
              } catch (e) {
                console.error('layouter parse error', e);
              }
            }
            await this.cacheDeviceConfig(device, data.detail.config);
          }
          return true;
        } else {
          return false;
        }
      })
      .catch(this.handleError);
  }

  async saveDeviceConfigLocal(device, deviceConfig) {
    if (!device) return false;
    device.config = device.config || {};
    device.data = device.data || {};

    const nextConfig = {
      ...(device.config || {}),
      ...(deviceConfig || {})
    };
    device.config = nextConfig;

    if (typeof deviceConfig?.layouter === 'string' && deviceConfig.layouter.length > 0) {
      try {
        device.data['layouterData'] = JSON.parse(deviceConfig.layouter);
      } catch (e) {
        console.error('layouter parse error', e);
      }
    }

    await this.cacheDeviceConfig(device, nextConfig);
    return true;
  }

  loadDeviceConfig(device) {
    const url = `${API.DEVICE.LOAD_CONFIG}/${device.deviceName}`;
    return this.http.get(url)
      .toPromise()
      .then(async response => {
        console.log(response);
        let data = JSON.parse(JSON.stringify(response));
        if (data.message == 1000) {
          const restored = this.restoreCachedConfig(data.detail.config || {});
          await this.cacheDeviceConfig(device, restored);
          return restored;
        }
        return await this.readCachedDeviceConfig(device);
      })
      .catch(async error => {
        this.handleError(error);
        return await this.readCachedDeviceConfig(device);
      });
  }

  //璇诲彇璁惧Layouter閰嶇疆
  loadDeviceLayouter(device) {
    this.loadDeviceConfig(device).then(config => {
      if (config && typeof config.layouter === 'string' && config.layouter.length > 0) {
        device.config.layouter = config.layouter;
        try {
          device.data['layouterData'] = JSON.parse(config.layouter);
        } catch (e) {
          console.error('layouter parse error', e);
        }
      }
    })
  }

  async checkDeviceVersion(device): Promise<boolean> {
    if (!device?.data) return false;

    if (typeof device.data.version == 'undefined') {
      this.pubMessage(device, `{"get":"version"}`);
      await new Promise(resolve => setTimeout(resolve, 2500));
    }

    if (typeof device.data.version == 'undefined') {
      return false;
    }

    return this.checkDeviceNewVersion(device);
  }

  // 鏌ヨ璁惧鏈€鏂扮増鏈彿
  checkDeviceNewVersion(device): Promise<boolean> {
    if (typeof device.data.version == 'undefined') {
      console.log('no found version info');
      return Promise.resolve(false);
    }
    if (device.data.version != '0.0.0' && typeof device.data.newVersion == 'undefined')
      return this.http.get(API.DEVICE.NEW_VERSION, {
        params: {
          deviceName: device.deviceName,
          uuid: this.uuid,
          token: this.token
        }
      })
        .toPromise()
        .then(response => {
          console.log(response);
          let data = JSON.parse(JSON.stringify(response));
          if (data.message == 1000) {
            device.data['newVersion'] = data.detail.version
            if (device.data.newVersion == null) return false
            device.data['newVersionDescription'] = data.detail.description
            if (isNewerVersion(device.data.version, device.data.newVersion)) {
              device.data['hasNewVersion'] = true;
              return true;
            }
            return false
          } else
            return false;
        })
        .catch(error => {
          this.handleError(error);
          return false;
        });
    return Promise.resolve(false);
  }

  checkDeviceUpdate(device) {
    return this.http
      .get(API.DEVICE.OTA_STATE, {
        params: {
          deviceName: device.deviceName,
          uuid: this.uuid,
          token: this.token
        }
      })
      .toPromise()
      .then(response => {
        // console.log('checkDeviceUpdate:');
        console.log(response);
        let data = JSON.parse(JSON.stringify(response));
        if (data.message == 1000)
          if (typeof data.detail.upgradeData.step != 'undefined')
            return data.detail.upgradeData.step;
      })
      .catch(this.handleError);
  }

  private getDeviceConfigCacheKey(device) {
    return `device-config-cache:${device?.deviceName || device?.id || ''}`;
  }

  private async cacheDeviceConfig(device, config) {
    if (!device) return;
    try {
      await this.storage.set(this.getDeviceConfigCacheKey(device), this.buildCachedConfig(config || {}));
    } catch (error) {
      console.warn('cache device config failed', device?.deviceName, error);
    }
  }

  private async readCachedDeviceConfig(device) {
    if (!device) return {};
    try {
      const cached = await this.storage.get(this.getDeviceConfigCacheKey(device));
      return this.restoreCachedConfig(cached || {});
    } catch (error) {
      console.warn('read cached device config failed', device?.deviceName, error);
      return {};
    }
  }

  private buildCachedConfig(config) {
    const nextConfig = { ...(config || {}) };
    const layouter = this.parseLayouterValue(nextConfig.layouter);
    if (typeof layouter !== 'undefined') {
      nextConfig.layouterZipson = zipsonStringify(layouter == null ? null : layouter);
      delete nextConfig.layouter;
    }
    return nextConfig;
  }

  private restoreCachedConfig(config) {
    const nextConfig = { ...(config || {}) };
    if (typeof nextConfig.layouter !== 'string' && typeof nextConfig.layouterZipson === 'string') {
      try {
        const parsed = zipsonParse(nextConfig.layouterZipson);
        nextConfig.layouter = parsed == null ? 'null' : JSON.stringify(parsed);
      } catch (error) {
        console.warn('restore layouter zipson failed', error);
      }
    }
    return nextConfig;
  }

  private parseLayouterValue(layouter) {
    if (typeof layouter === 'undefined') return undefined;
    if (layouter == null || layouter === '' || layouter === 'null') return null;
    if (typeof layouter === 'string') {
      try {
        return JSON.parse(layouter);
      } catch (error) {
        return undefined;
      }
    }
    if (typeof layouter === 'object') {
      return layouter;
    }
    return undefined;
  }

  handleError(error: any): boolean {
    console.error('An error occurred', error);
    return false;
  }
}
