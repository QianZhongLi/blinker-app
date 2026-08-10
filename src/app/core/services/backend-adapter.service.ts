import { Injectable } from '@angular/core';
import { environment } from 'src/environments/environment';

@Injectable({
  providedIn: 'root'
})
export class BackendAdapterService {

  constructor() { }

  private normalizeStatusDetail(input: any) {
    const detail = input?.status_detail || input || {};
    const mqttOnline = detail.mqttOnline === true
      || detail.mqtt_online === 1;
    const httpAuthed = detail.httpAuthed === true
      || detail.http_authed === 1
      || mqttOnline;
    const httpAuthFresh = detail.httpAuthFresh === true
      || detail.http_auth_fresh === 1;

    return {
      status: detail.status === 1 ? 1 : 0,
      mode: detail.mode || null,
      lastActiveAt: detail.lastActiveAt || detail.last_active_at || null,
      updatedAt: detail.updatedAt || detail.updated_at || null,
      httpAuthed,
      httpAuthFresh,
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
    const payload = resp && resp.data ? resp.data : resp;
    const detail = payload?.detail || resp?.detail || payload || {};
    let rawDevices = Array.isArray(payload && payload.devices)
      ? payload.devices
      : (resp.detail && resp.detail.devices ? resp.detail.devices : []);

    if (detail?.format === 'compact-v1' && Array.isArray(detail.devices)) {
      const statusFields = Array.isArray(detail.statusFields) ? detail.statusFields : [];
      rawDevices = detail.devices.map(row => {
        if (!Array.isArray(row)) return row;
        const statusValues = Array.isArray(row[4]) ? row[4] : [];
        const statusDetail = {};
        statusFields.forEach((key, index) => {
          statusDetail[String(key)] = statusValues[index];
        });
        return {
          uuid: row[0],
          auth_key: row[1],
          device_type: row[2],
          config: row[3] || {},
          status_detail: statusDetail
        };
      });
    }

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
      const deviceType = d.device_type || serverConfig.deviceType || d.deviceType || 'DiyArduino';
      const isShared = serverConfig.isShared === true || d.isShared === true || d.is_shared === 1;
      const isDev = serverConfig.isDev === true || d.isDev === true || d.is_dev === 1;
      const isDiy = typeof serverConfig.isDiy === 'boolean'
        ? serverConfig.isDiy
        : String(deviceType).startsWith('Diy');
      const clientId = d.client_id || d.clientId || deviceName;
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
        deviceType,
        config: {
          broker: 'blinker',
          customName: serverConfig.customName || serverConfig.name || deviceName,
          mode: serverConfig.mode || 'mqtt',
          disabled: !!serverConfig.disabled,
          image: serverConfig.image || '',
          isDiy,
          isDev,
          isShared,
          showSwitch: serverConfig.showSwitch,
          onlinePolicy: serverConfig.onlinePolicy,
          authKey,
          layouter: layouterStr,
          layouterCodec: serverConfig.layouterCodec,
          layouterRevision: serverConfig.layouterRevision,
          layouterBytes: serverConfig.layouterBytes,
          layouterUpdatedAt: serverConfig.layouterUpdatedAt,
          position: serverConfig.position || { location: [], address: '' },
          public: serverConfig.public || 0,
          username: d.username || undefined,
          password: d.password || undefined,
          clientId,
          appClientId: undefined,
          alias: undefined
        },
        data: {
          switch: '',
          state: statusDetail.mqttOnline ? 'online' : 'offline',
          enable: statusDetail.mqttOnline,
          onlineStatus: statusDetail
        },
        storage: {}
      });

    }

    brokers.push({
      vender: 'blinker',
      type: 'local',
      deviceName: 'blinker',
      clientId: '',
      iotId: '',
      iotToken: ''
    });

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
    const payload = resp && resp.data ? resp.data : resp;
    const d = payload.device || resp.detail || payload || {};
    return {
      message: resp.message || (d.deviceId || d.uuid ? 1000 : -1),
      detail: {
        deviceName: d.deviceId || d.uuid,
        authKey: payload.authKey || d.authKey,
        deviceType: d.deviceType || 'DiyArduino'
      }
    };
  }

  adaptConnection(resp: any, deviceName: string): any {
    const payload = resp && resp.data ? resp.data : resp;
    const d = payload.mqtt || resp.detail || payload || {};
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
