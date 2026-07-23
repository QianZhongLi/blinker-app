import { Injectable } from '@angular/core';
import { Platform } from '@ionic/angular';
import { Zeroconf } from '@awesome-cordova-plugins/zeroconf/ngx';
import { BLE } from '@awesome-cordova-plugins/ble/ngx';
import { deviceName2id } from '../functions/func';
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
import { parse as zipsonParse, stringify as zipsonStringify } from 'zipson';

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

            if (typeof payload.raw === 'string') {
              console.log('mqtt receive:\n' + payload.raw);
            } else {
              console.log('mqtt receive:', payload.protocol, payload);
            }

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
    if (typeof device?.config?.broker == 'undefined') return;
    const broker: BlinkerBroker = this.brokerDataDict[device.config.broker];
    if (typeof broker == 'undefined' || !broker.client) return;

    this.deviceProtocolService.buildOutgoingPayload(device, message)
      .then(tlvPayload => {
        if (tlvPayload && broker.topic && broker.topic.send) {
          console.log('mqtt send tlv:', tlvPayload);
          this.send2debug(device, 'send', `[TLV HEX] ${this.bytesToHex(tlvPayload)}`);
          broker.client.publish(broker.topic.send, tlvPayload, { qos: 0 });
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

        if (JSON.stringify(mqttJson.data) != '{"get":"state"}')
          console.log(`mqtt send:\n${JSON.stringify(mqttJson)}`);

        this.send2debug(device, 'send', JSON.stringify(mqttJson));

        if (broker.topic && broker.topic.send) {
          broker.client.publish(broker.topic.send, JSON.stringify(mqttJson), { qos: 0 });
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
      if (device.config.broker === brokerKey || device.config.clientId === brokerKey || device.deviceName === brokerKey) {
        return device;
      }
    }

    return null;
  }

  private applyIncomingPayload(device: any, payload: DecodedIncomingPayload) {
    if (!device || !payload) return;

    const nextData = payload.data;
    const countsAsActivity = this.isDeviceActivityPayload(nextData);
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

    Object.keys(data || {}).forEach(key => {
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
    });

    if (typeof device.data.state != 'undefined' && device.data.state == 'offline') {
      device.state = 'offline';
    }

    device.subject?.next({ key: 'loaded' });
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
      this.send2debug(device, direction, JSON.stringify(payload.data));
      return;
    }

    if (typeof payload.raw === 'string') {
      this.send2debug(device, direction, payload.raw);
      return;
    }

    this.send2debug(device, direction, JSON.stringify(payload.data, null, 2));
  }

  private send2debug(device, type, data) {
    if (this.debugService.enable)
      this.debugService.update({ deviceName: device.deviceName, type: type, data: data });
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
    if (device && device.config.mode == 'mqtt' && this.brokerDataList.indexOf(device.config.broker) > -1) {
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

  loadDeviceConfig(device) {
    const url = `${API.DEVICE.LOAD_CONFIG}/${device.deviceName}`;
    return this.http.get(url)
      .toPromise()
      .then(async (response: any) => {
        console.log(response);
        let data = JSON.parse(JSON.stringify(response));
        if (data.message == 1000) {
          const restored = this.restoreCachedConfig(data.detail.config || {});
          await this.cacheDeviceConfig(device, restored);
          return restored;
        } else {
          return await this.readCachedDeviceConfig(device);
        }
      })
      .catch(async (error) => {
        this.handleError(error);
        return await this.readCachedDeviceConfig(device);
      });
  }

  saveDeviceConfig(device, deviceConfig) {
    const url = `${API.DEVICE.SAVE_CONFIG}/${device.deviceName}`;
    return this.http.put(url, { config: deviceConfig })
      .toPromise()
      .then(async (response: any) => {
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
}
