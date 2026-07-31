import { Injectable } from '@angular/core';
import { environment } from 'src/environments/environment';

@Injectable({
  providedIn: 'root'
})
export class BackendAdapterService {

  constructor() { }

  private buildAppShadowClientId(deviceName: string) {
    const suffix = Math.random().toString(16).slice(2, 10).padEnd(8, '0');
    return `app-${deviceName}-${suffix}`;
  }

  private normalizeStatusDetail(input: any) {
    const detail = input?.status_detail || input || {};
    const mqttOnline = detail.mqttOnline === true
      || detail.mqtt_online === 1;
    const httpAuthed = detail.httpAuthed === true
      || detail.http_authed === 1
      || mqttOnline;

    return {
      status: detail.status === 1 ? 1 : 0,
      mode: detail.mode || null,
      lastActiveAt: detail.lastActiveAt || detail.last_active_at || null,
      updatedAt: detail.updatedAt || detail.updated_at || null,
      httpAuthed,
      httpAuthAt: detail.httpAuthAt || detail.http_auth_at || null,
      mqttOnline,
      mqttConnectedAt: detail.mqttConnectedAt || detail.mqtt_connected_at || null,
      mqttLastSeenAt: detail.mqttLastSeenAt || detail.mqtt_last_seen_at || null,
      lastDataAt: null,
      lastRequestAt: null,
      lastRequestResult: 'idle'
    };
  }

  adaptDeviceList(resp: any): any {
    let rawDevices = Array.isArray(resp && resp.devices)
      ? resp.devices
      : (resp.detail && resp.detail.devices ? resp.detail.devices : []);

    if (!environment.showLoadTestDevices) {
      rawDevices = rawDevices.filter(d => {
        const uuid = d.deviceId || d.uuid || d.deviceName || '';
        return !uuid.toString().toLowerCase().startsWith('load-');
      });
    }

    const deviceList: string[] = [];
    const devices: any[] = [];
    const brokers: any[] = [];

    for (const d of rawDevices) {
      const deviceName = d.deviceId || d.uuid || d.deviceName || String(d.id);
      const serverConfig = (typeof d.config === 'object' && d.config !== null) ? d.config : {};
      const clientId = d.client_id || d.clientId || deviceName;
      const appClientId = this.buildAppShadowClientId(clientId);
      const authKey = d.auth_key || d.authKey;
      const statusDetail = this.normalizeStatusDetail(d);
      deviceList.push(deviceName);

      let layouterStr: string | undefined = undefined;
      if (typeof serverConfig.layouter === 'string' && serverConfig.layouter.length > 0) {
        layouterStr = serverConfig.layouter;
      } else if (typeof serverConfig.layouter === 'object' && serverConfig.layouter !== null) {
        layouterStr = JSON.stringify(serverConfig.layouter);
      }

      devices.push({
        deviceName: deviceName,
        deviceType: d.device_type || serverConfig.deviceType || d.deviceType || 'DiyArduino',
        config: {
          broker: appClientId,
          customName: serverConfig.customName || serverConfig.name || d.name || deviceName,
          mode: serverConfig.mode || 'mqtt',
          disabled: !!serverConfig.disabled,
          image: serverConfig.image || '',
          isDiy: true,
          authKey,
          layouter: layouterStr,
          position: serverConfig.position || { location: [], address: '' },
          public: serverConfig.public || 0,
          username: d.username || undefined,
          password: d.password || undefined,
          clientId,
          appClientId
        },
        data: {
          switch: '',
          state: statusDetail.mqttOnline ? 'online' : 'offline',
          enable: statusDetail.mqttOnline,
          onlineStatus: statusDetail
        },
        storage: {}
      });

      brokers.push({
        vender: 'blinker',
        type: 'local',
        deviceName: appClientId,
        iotId: `app_${clientId.slice(0, 8)}`,
        iotToken: authKey || environment.userToken
      });
    }

    return {
      message: 1000,
      detail: {
        profiles: {
          username: 'local-user',
          phone: '',
          avatar: '',
          userLevel: 0,
          userConf: {
            deviceList: deviceList,
            sceneList: { data: {}, order: [] },
            roomList: { data: {}, order: [] },
            blockList: { data: {}, order: [] },
            shareList: { share: {}, share0: {}, shared: [], shared0: [] }
          }
        },
        devices: devices,
        brokers: brokers,
        userConf: {
          deviceList: deviceList
        }
      }
    };
  }

  adaptCreateDevice(resp: any): any {
    const d = resp.device || resp.detail || {};
    return {
      message: resp.message || (d.deviceId || d.uuid ? 1000 : -1),
      detail: {
        deviceName: d.deviceId || d.uuid,
        authKey: resp.authKey || d.authKey,
        deviceType: d.deviceType || 'DiyArduino'
      }
    };
  }

  adaptConnection(resp: any, deviceName: string): any {
    const d = resp.mqtt || resp.detail || {};
    const brokerKey = d.clientId || deviceName;
    return {
      message: resp.message || (d.clientId ? 1000 : -1),
      detail: {
        deviceName: deviceName,
        broker: brokerKey,
        iotId: d.username,
        iotToken: d.password,
        clientId: brokerKey,
        host: environment.mqttHost,
        mode: 'mqtt'
      }
    };
  }
}
