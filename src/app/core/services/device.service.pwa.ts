import { Injectable } from '@angular/core';
import { Platform } from '@ionic/angular';
import { Zeroconf } from '@awesome-cordova-plugins/zeroconf/ngx';
import { BLE } from '@awesome-cordova-plugins/ble/ngx';
import { deviceName2id, isJson } from '../functions/func';
import { DataService } from './data.service';
import { HttpClient } from '@angular/common/http';
import { API } from 'src/app/configs/api.config';
import { BlinkerBroker } from '../model/broker.model';
import { PermissionService } from './permission.service';
import { Subject, BehaviorSubject } from 'rxjs';
import { DebugService } from 'src/app/debug/debug.service';
import { BlinkerDevice } from '../model/device.model';
import { NativeService } from './native.service';
import { NoticeService } from './notice.service';
import { ToastService } from './toast.service';
import { WebAdapterService } from './web-adapter.service';
import { DeviceProtocolService, DecodedIncomingPayload } from './device-protocol.service';
import { Storage } from '@ionic/storage';
import { LeadingTrailingMergeWindow } from './leading-trailing-merge-window';
import {
  parseLayouterConfigText,
  prepareDeviceConfigForWire,
  restoreDeviceConfigFromWire
} from '../functions/layouter-config-codec';
import {
  KeyedSerialTaskQueue,
  LatestRequestGuard
} from './keyed-request-coordinator';
import {
  getDeviceConfigCacheKey,
  getLegacyDeviceConfigCacheKey,
  resolveRevisionedDeviceConfig
} from './revisioned-device-config';

declare var mqtt;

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

  private findBrokerKey(value: any): string | null {
    const requested = String(value || '').trim();
    if (!requested) return null;

    const brokers = this.brokerDataDict || {};
    if (brokers[requested]) return requested;

    return this.brokerDataList.find(key => {
      const broker: BlinkerBroker = brokers[key];
      if (!broker) return false;
      return [
        key,
        broker.vender,
        broker.options?.clientId,
        broker.options?.username,
        broker.dataTemplate?.fromDevice
      ].some(candidate => String(candidate || '') === requested);
    }) || null;
  }

  private normalizeDeviceConfigBrokerValue(config: any, fallbackBroker?: any): any {
    const normalized = { ...(config || {}) };
    const brokerKey = this.findBrokerKey(normalized.broker)
      || this.findBrokerKey(fallbackBroker);
    if (brokerKey) normalized.broker = brokerKey;
    return normalized;
  }

  private mergeDeviceConfigFromServer(device: any, incoming: any): any {
    if (!device) return this.normalizeDeviceConfigBrokerValue(incoming);
    device.config = device.config || {};
    const normalized = this.normalizeDeviceConfigBrokerValue(incoming, device.config.broker);
    Object.assign(device.config, normalized);
    return device.config;
  }

  private resolveDeviceBroker(device: any): BlinkerBroker | null {
    if (!device) return null;

    let brokerKey = this.findBrokerKey(device?.config?.broker);
    if (!brokerKey) {
      const connectedKeys = this.brokerDataList.filter(key => {
        const broker: BlinkerBroker = this.brokerDataDict[key];
        return !!broker?.connected?.value && !!broker?.client?.connected;
      });
      if (connectedKeys.length === 1) {
        brokerKey = connectedKeys[0];
      } else if (this.brokerDataList.length === 1) {
        brokerKey = this.brokerDataList[0];
      }
    }

    const broker = brokerKey ? this.brokerDataDict[brokerKey] : null;
    if (broker && device.config && device.config.broker !== brokerKey) {
      device.config.broker = brokerKey;
    }
    return broker || null;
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
  mqttCloseCnt = 0;

  wsClient;
  timer = [];
  userUrl: string;

  newDeviceSubject = new Subject;
  private readonly deviceConfigLoads = new Map<string, Promise<any>>();
  private readonly deviceConfigSaveQueue = new KeyedSerialTaskQueue();
  private readonly deviceConfigLoadGuard = new LatestRequestGuard();
  private readonly deviceConfigWriteGuard = new LatestRequestGuard();
  private readonly cloudMqttSendIntervalMs = 1000;
  private readonly cloudMqttSendWindow = new LeadingTrailingMergeWindow<Record<string, any>>(
    this.cloudMqttSendIntervalMs,
    (current, incoming) => Object.assign({}, current, incoming)
  );
  private readonly feedbackTimeoutMs = 5000;
  private readonly feedbackOrderTtlMs = 3000;
  private readonly feedbackReplayStepMs = 333;
  private feedbackOrderSeq = 0;
  private queuedMqttDataList = {};
  private queuedMqttTimerList = {};
  private lastCloudMqttSentAt = {};
  private pendingFeedbackTimers = {};
  private pendingFeedbackOrder = {};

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
    private webAdapter: WebAdapterService,
    private deviceProtocolService: DeviceProtocolService,
    private storage: Storage
  ) { }

  private scheduleQueuedMqttSend(device: any) {
    const key = device?.deviceName;
    if (!key || typeof this.queuedMqttTimerList[key] != 'undefined') return;

    this.queuedMqttTimerList[key] = setTimeout(() => {
      this.flushQueuedMqttSend(device);
    }, this.cloudMqttSendIntervalMs);
  }

  private flushQueuedMqttSend(device: any) {
    const key = device?.deviceName;
    if (!key) return;

    const data = this.queuedMqttDataList[key];
    this.queuedMqttDataList[key] = '';
    delete this.queuedMqttTimerList[key];
    if (!data) return;

    this.publishMessageNow(device, data);
  }

  private markCloudMqttPublished(device: any) {
    const key = device?.deviceName;
    if (!key) return;
    this.lastCloudMqttSentAt[key] = Date.now();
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

    const orderedKeys = this.extractOrderedButtonFeedbackKeys(message);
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

  private extractOrderedButtonFeedbackKeys(message: any): string[] {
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
      .filter(key => this.isButtonControlValue(payload[key]));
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
    Object.keys(data || {}).forEach(key => {
      if (key === 'config' || key === 'deviceName' || key === 'deviceType') return;
      if (key === 'notice' || key === 'notify') {
        if (localStorage.getItem('blinker.allowNotice') === '1') {
          this.webAdapter.showNotification(device?.config?.customName || device?.deviceName || '点灯通知', {
            body: String(data[key])
          });
        }
        this.toastService.show({
          device,
          message: String(data[key])
        });
      }
      device.data[key] = this.deviceProtocolService.mergeIncomingValue(device.data[key], data[key]);
      applied = true;
    });

    return applied;
  }

  private scheduleOrderedFeedbackReplay(device: BlinkerDevice, data: any, orderedKeys: string[]) {
    orderedKeys.forEach((key, index) => {
      window.setTimeout(() => {
        if (!device || !device.data) return;
        this.applyIncomingDataFields(device, { [key]: data[key] });
        device.subject?.next({ key: 'loaded' });
      }, Math.round(index * this.feedbackReplayStepMs));
    });
  }

  init() {
    this.dataService.initCompleted.subscribe(loaded => {
      if (loaded) {
        this.connectMqttBrokers();
        if (!this.webAdapter.isBrowser()) {
          this.searchLocalDevice();
        }
      }
    })
  }

  connectMqttBrokers() {
    for (let brokerKey of this.brokerDataList) {
      const broker: BlinkerBroker = this.brokerDataDict[brokerKey];
      if (!broker) continue;

      try {
        let mqttClient = mqtt.connect(broker.host, broker.options);
        broker.client = mqttClient;

        mqttClient.on('connect', () => {
          console.log('mqtt connect:' + broker.vender);
          if (broker.connected instanceof BehaviorSubject) {
            broker.connected.next(true);
          }
        });

        mqttClient.on('message', async (topic, message: any) => {
          try {
            const device = this.findDeviceByBrokerKey(brokerKey);
            if (!device) return;

            const payload = await this.deviceProtocolService.decodeIncomingMessage(device, message);
            if (!payload) return;
            const targetDevice = this.resolvePayloadDevice(device, payload);
            if (!targetDevice) return;

            this.traceProtocolPayload(targetDevice, 'receive', payload);
            this.applyIncomingPayload(targetDevice, payload);
          } catch (error) {
            console.log(error);
          }
        });

        mqttClient.on('reconnect', () => {
          console.log('mqtt reconnect:' + broker.vender);
        });

        mqttClient.on('error', err => {
          console.error('mqtt error:' + err);
        });

        mqttClient.on('close', () => {
          console.log('mqtt close');
          if (broker.connected instanceof BehaviorSubject) {
            broker.connected.next(false);
          }
        });

        mqttClient.on('offline', () => {
          console.log('mqtt offline');
          if (broker.connected instanceof BehaviorSubject) {
            broker.connected.next(false);
          }
        });

        if (broker.topic && broker.topic.receive) {
          mqttClient.subscribe(broker.topic.receive, { qos: 0 });
        }
      } catch (error) {
        console.error('MQTT connect error:', error);
      }
    }
  }

  sendData(device, message) {
    if (device?.config?.mode == 'mqtt' && isJson(message)) {
      const key = device.deviceName;
      const next = JSON.parse(message);
      this.cloudMqttSendWindow.push(
        key,
        next,
        payload => this.publishMessageNow(device, JSON.stringify(payload))
      );
      return;
    }

    this.publishMessageNow(device, message);
  }

  private publishMessageNow(device, message) {
    const broker = this.resolveDeviceBroker(device);
    if (!broker?.client) return;

    this.deviceProtocolService.buildOutgoingPayload(device, message)
      .then(tlvPayload => {
        if (tlvPayload && broker.topic && broker.topic.send) {
          broker.client.publish(broker.topic.send, tlvPayload, { qos: 0 });
          this.markCloudMqttPublished(device);
          this.send2debug(device, 'send', `[手机发送] ${this.formatMonitorCommand(message)}`);
          this.markCommandAwaitingFeedback(device, message);
          return;
        }

        const mqttJson = JSON.parse(JSON.stringify(broker.dataTemplate));
        mqttJson.toDevice = device.deviceName;
        mqttJson.deviceType = ((device.deviceType == 'DiyArduino' || device.deviceType == 'DiyLinux') ? device.deviceType : 'ProDevice');

        if (typeof message == 'object') {
          mqttJson.data = message;
        } else if (typeof message == 'string') {
          try {
            mqttJson.data = JSON.parse(message);
          } catch (e) {
            mqttJson.data = message;
          }
        }

        if (broker.topic && broker.topic.send) {
          broker.client.publish(broker.topic.send, JSON.stringify(mqttJson), { qos: 0 });
          this.markCloudMqttPublished(device);
          this.send2debug(device, 'send', `[手机发送] ${this.formatMonitorCommand(message)}`);
          this.markCommandAwaitingFeedback(device, message);
        }
      })
      .catch(error => {
        console.error('mqtt payload encode error', error);
      });
  }

  private findDeviceByBrokerKey(brokerKey: string): BlinkerDevice | null {
    if (!brokerKey) return null;

    for (const deviceId of this.deviceDataList) {
      const device = this.deviceDataDict[deviceId];
      if (!device || !device.config) continue;
      if (this.findBrokerKey(device.config.broker) === this.findBrokerKey(brokerKey)
        || device.config.clientId === brokerKey
        || device.deviceName === brokerKey) {
        return device;
      }
    }

    return null;
  }

  private applyIncomingPayload(device: any, payload: DecodedIncomingPayload) {
    if (!device || !payload) return;

    const nextData = payload.data;
    const countsAsActivity = this.isDeviceActivityPayload(nextData);
    if (countsAsActivity) {
      this.clearCommandFeedback(device, nextData);
    }
    if (JSON.stringify(nextData) == '{"message":"Registration successful"}') {
      this.newDeviceSubject.next(device.id || deviceName2id(device.deviceName));
      return;
    }

    if (payload.protocol === 'tlv' && payload.schema) {
      device.data = device.data || {};
      device.data['tlvSchema'] = payload.schema;
    }

    if (payload.control) {
      device.data = device.data || {};
      if (payload.schema) {
        device.data['tlvSchema'] = payload.schema;
      }
      device.subject?.next({ key: 'loaded' });
      return;
    }

    this.mergeMessageToDevice(device, nextData, countsAsActivity);
    if (countsAsActivity) {
      device.lastUpdateTime = new Date().getTime();
    }
  }

  private resolvePayloadDevice(fallbackDevice: BlinkerDevice | null, payload: DecodedIncomingPayload) {
    const sourceDeviceName = payload?.sourceDeviceName || payload?.schema?.deviceId || null;
    if (sourceDeviceName) {
      const resolved = this.resolveDevice(sourceDeviceName);
      if (resolved) {
        return resolved;
      }
    }

    return fallbackDevice;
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

  private mergeMessageToDevice(device: any, data: any, countsAsActivity: boolean = true) {
    if (!device || typeof data === 'undefined') return;

    if (typeof device.data == 'undefined' || device.data == null) {
      device.data = {};
    }

    if (this.isProtocolErrorPayload(data)) {
      if (data.error?.code !== 'TARGET_OFFLINE') {
        device.data.lastProtocolError = {
          code: data.error?.code || 'UNKNOWN',
          message: data.error?.message || '',
          timestamp: data.error?.timestamp || Date.now()
        };
        device.subject?.next({ key: 'loaded' });
      }
      return;
    }

    if (countsAsActivity) {
      device.state = 'online';
      if (device.data.state == 'disconnected' || device.data.state == 'offline') {
        device.data.state = 'online';
      }
      device.data.enable = true;
    }

    if (typeof data == 'string' || typeof data == 'number' || typeof data == 'boolean') {
      device.data.value = data;
      device.subject?.next({ key: 'loaded' });
      return;
    }

    const orderedReplay = this.splitOrderedFeedbackData(device, data);
    let appliedNow = false;
    if (orderedReplay) {
      if (orderedReplay.immediateData) {
        appliedNow = this.applyIncomingDataFields(device, orderedReplay.immediateData);
      }
      this.scheduleOrderedFeedbackReplay(device, data, orderedReplay.orderedKeys);
    } else {
      appliedNow = this.applyIncomingDataFields(device, data);
    }

    if (typeof device.data.state != 'undefined' && device.data.state == 'offline') {
      device.state = 'offline';
    }

    if (appliedNow || !orderedReplay) {
      device.subject?.next({ key: 'loaded' });
    }
  }

  private traceProtocolPayload(device: BlinkerDevice, direction: 'send' | 'receive', payload: DecodedIncomingPayload) {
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

  private send2debug(device, type, data) {
    if (this.debugService.enable)
      this.debugService.update({ deviceName: device.deviceName, type: type, data: data });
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

  private bytesToHex(bytes: Uint8Array) {
    return Array.from(bytes).map(byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
  }

  searchLocalDevice() {
    if (this.webAdapter.isBrowser()) return;

    if (!this.plt.is('cordova')) return;
    this.zeroconf.watch('_blinker._tcp.', 'local.').subscribe(result => {
      if (result.action == 'added') {
        if (typeof result.service.name != 'undefined') {
          let deviceName = result.service.name;
          if (typeof this.lanDeviceList[deviceName] == 'undefined') {
            this.lanDeviceList[deviceName] = {
              deviceName: deviceName,
              address: result.service.ipv4Addresses[0],
              port: result.service.port,
              txt: result.service.txtRecord
            }
            this.newDeviceSubject.next(deviceName);
          }
        }
      }
    })
  }

  searchBleDevice() {
    if (this.webAdapter.isBrowser()) {
      console.log('Web environment does not support BLE scan');
      return new Promise((resolve) => {
        resolve(false);
      });
    }
  }

  getDeviceState(deviceName) {
    const device = this.resolveDevice(deviceName);
    if (device && device.config.mode == 'mqtt') {
      this.sendData(device, '{"get":"state"}');
    }
  }

  connectDevice(deviceName) {
    const device = this.resolveDevice(deviceName);
    if (device && device.config.mode == 'mqtt' && this.resolveDeviceBroker(device)) {
      this.sendData(device, '{"get":"state"}');
    }
  }

  disconnectDevice(deviceName) {
    const device = this.resolveDevice(deviceName);
    if (device && device.config.mode == 'mqtt') {
      return;
    }
  }

  private resolveDevice(deviceOrName) {
    if (!deviceOrName) return null;
    if (typeof deviceOrName === 'object') return deviceOrName;
    return this.deviceDataDict[deviceOrName] || this.deviceDataDict[deviceName2id(deviceOrName)] || null;
  }

  async loadDeviceConfig(device) {
    const operationKey = this.getDeviceConfigOperationKey(device);
    await this.deviceConfigSaveQueue.wait(operationKey);
    const loadKey = [
      String(this.uuid || 'anonymous'),
      String(device?.deviceName || 'unknown'),
      String(device?.config?.layouterRevision || 'unversioned')
    ].join(':');
    const activeLoad = this.deviceConfigLoads.get(loadKey);
    if (activeLoad) return activeLoad;

    const loadGeneration = this.deviceConfigLoadGuard.begin(operationKey);
    const writeGeneration = this.deviceConfigWriteGuard.current(operationKey);
    const load = this.loadDeviceConfigOnce(device, operationKey, loadGeneration, writeGeneration);
    this.deviceConfigLoads.set(loadKey, load);
    try {
      return await load;
    } finally {
      if (this.deviceConfigLoads.get(loadKey) === load) {
        this.deviceConfigLoads.delete(loadKey);
      }
    }
  }

  private async loadDeviceConfigOnce(
    device,
    operationKey: string,
    loadGeneration: number,
    writeGeneration: number
  ) {
    const cached = await this.readCachedDeviceConfig(device);
    const expectedRevision = String(device?.config?.layouterRevision || '');
    const result = await resolveRevisionedDeviceConfig({
      expectedRevision,
      cached,
      fetchRemote: async () => {
        const url = `${API.DEVICE.LOAD_CONFIG}/${device.deviceName}`;
        const response: any = await this.http.get(url).toPromise();
        const data = JSON.parse(JSON.stringify(response));
        if (data.message != 1000) throw new Error(`load device config failed: ${data.message}`);
        return restoreDeviceConfigFromWire(data.detail.config || {});
      },
      isCurrent: () => this.canApplyDeviceConfigLoad(operationKey, loadGeneration, writeGeneration)
    });

    if (result.source === 'cache') {
      const merged = this.normalizeDeviceConfigBrokerValue(
        { ...(cached || {}), ...(device?.config || {}), layouter: cached.layouter },
        device?.config?.broker
      );
      if (this.canApplyDeviceConfigLoad(operationKey, loadGeneration, writeGeneration)
        && device?.config) {
        this.mergeDeviceConfigFromServer(device, merged);
      }
      return merged;
    }

    if (result.source === 'remote') {
      const normalized = this.normalizeDeviceConfigBrokerValue(
        result.config,
        device?.config?.broker
      );
      if (device?.config) this.mergeDeviceConfigFromServer(device, normalized);
      await this.cacheDeviceConfig(device, normalized);
      return normalized;
    }
    if (result.source === 'superseded') return device?.config || cached || {};
    if (result.error) this.handleError(result.error);
    return result.config || {};
  }

  saveDeviceConfig(device, deviceConfig) {
    if (!device) return Promise.resolve(false);
    device.config = device.config || {};
    device.data = device.data || {};
    const operationKey = this.getDeviceConfigOperationKey(device);
    this.deviceConfigWriteGuard.begin(operationKey);
    this.deviceConfigLoadGuard.invalidate(operationKey);
    const url = `${API.DEVICE.SAVE_CONFIG}/${device.deviceName}`;
    let wireConfig;
    try {
      wireConfig = prepareDeviceConfigForWire(deviceConfig);
    } catch (error) {
      console.error('prepare layouter wire config failed', error);
      return Promise.resolve(false);
    }
    const requestedLayouter = this.parseLayouterValue(deviceConfig?.layouter);
    return this.deviceConfigSaveQueue.run(operationKey, () => this.http.put(url, { config: wireConfig })
      .toPromise()
      .then(async (response: any) => {
        let data = JSON.parse(JSON.stringify(response));
        if (data.message == 1000) {
          if (device && device.config && data.detail && data.detail.config) {
            const restored = restoreDeviceConfigFromWire(data.detail.config);
            if (typeof requestedLayouter !== 'undefined') {
              restored.layouter = requestedLayouter == null ? 'null' : JSON.stringify(requestedLayouter);
              device.data['layouterData'] = requestedLayouter;
            }
            this.mergeDeviceConfigFromServer(device, restored);
            await this.cacheDeviceConfig(device, device.config);
          }
          return true;
        } else {
          return false;
        }
      })
      .catch(error => {
        this.handleError(error);
        return false;
      }));
  }

  async saveDeviceConfigLocal(device, deviceConfig) {
    if (!device) return false;
    const operationKey = this.getDeviceConfigOperationKey(device);
    this.deviceConfigWriteGuard.begin(operationKey);
    this.deviceConfigLoadGuard.invalidate(operationKey);
    device.config = device.config || {};
    device.data = device.data || {};

    const nextConfig = this.normalizeDeviceConfigBrokerValue({
      ...(device.config || {}),
      ...(deviceConfig || {})
    }, device.config?.broker);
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

  loadDeviceLayouter(device) {
    this.loadDeviceConfig(device).then(config => {
      device.config.layouter = config?.layouter;
      if (typeof config?.layouter === 'string' && config.layouter.length > 0) {
        try {
          device.data['layouterData'] = JSON.parse(config.layouter);
        } catch (e) {
          console.warn('parse layouter failed', e);
        }
      }
    });
  }

  handleError(error: any) {
    console.error('DeviceService PWA error', error);
    return {};
  }

  private getDeviceConfigCacheKey(device) {
    return getDeviceConfigCacheKey(
      this.uuid || 'anonymous',
      device?.deviceName || device?.id || ''
    );
  }

  private getDeviceConfigOperationKey(device) {
    return `${this.uuid || 'anonymous'}:${device?.deviceName || device?.id || 'unknown'}`;
  }

  private getLegacyDeviceConfigCacheKey(device) {
    return getLegacyDeviceConfigCacheKey(device?.deviceName || device?.id || '');
  }

  private canApplyDeviceConfigLoad(
    operationKey: string,
    loadGeneration: number,
    writeGeneration: number
  ): boolean {
    return this.deviceConfigLoadGuard.isCurrent(operationKey, loadGeneration)
      && this.deviceConfigWriteGuard.current(operationKey) === writeGeneration;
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
      let cached = await this.storage.get(this.getDeviceConfigCacheKey(device));
      if (!cached) {
        cached = await this.storage.get(this.getLegacyDeviceConfigCacheKey(device));
        if (cached) {
          await this.storage.set(this.getDeviceConfigCacheKey(device), cached);
          await this.storage.remove(this.getLegacyDeviceConfigCacheKey(device));
        }
      }
      return restoreDeviceConfigFromWire(cached || {});
    } catch (error) {
      console.warn('read cached device config failed', device?.deviceName, error);
      return {};
    }
  }

  private buildCachedConfig(config) {
    try {
      const packed = prepareDeviceConfigForWire(config || {});
      // The cache may use a newer local codec than the server. Keep the
      // server revision so the next lightweight device list can validate it.
      if (config?.layouterRevision) {
        packed.layouterRevision = config.layouterRevision;
      }
      return packed;
    } catch (error) {
      console.warn('pack cached layouter failed', error);
      return { ...(config || {}) };
    }
  }

  private restoreCachedConfig(config) {
    return restoreDeviceConfigFromWire(config || {});
  }

  private parseLayouterValue(layouter) {
    if (typeof layouter === 'undefined') return undefined;
    if (layouter == null || layouter === '' || layouter === 'null') return null;
    if (typeof layouter === 'string') {
      try {
        return parseLayouterConfigText(layouter).data;
      } catch (error) {
        return undefined;
      }
    }
    if (typeof layouter === 'object') {
      return layouter;
    }
    return undefined;
  }
}
