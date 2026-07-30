import { Component } from '@angular/core';
import { ModalController } from '@ionic/angular';
import { DeviceService } from 'src/app/core/services/device.service';
import { DataService } from 'src/app/core/services/data.service';
import { NoticeService } from 'src/app/core/services/notice.service';
import { AdddeviceService } from '../adddevice.service';
import { UserService } from 'src/app/core/services/user.service';
import { parseLayouterConfigText } from 'src/app/core/functions/layouter-config-codec';

const IDLE_STATUS = '留空会自动读取剪贴板；回主页测试需要同步，时间较长。';

function generateDeviceName(length = 16): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

@Component({
  selector: 'page-paste-config',
  templateUrl: './paste-config.component.html',
  styleUrls: ['./paste-config.component.scss']
})
export class PasteConfigComponent {
  configData = '';
  isSaving = false;
  statusText = IDLE_STATUS;

  constructor(
    private modalCtrl: ModalController,
    private deviceService: DeviceService,
    private adddeviceService: AdddeviceService,
    private userService: UserService,
    private dataService: DataService,
    private noticeService: NoticeService,
  ) { }

  close() {
    if (this.isSaving) return;
    this.modalCtrl.dismiss();
  }

  async save(returnHome: boolean = false) {
    if (this.isSaving) return;

    this.isSaving = true;
    let keepSuccessStatus = false;

    try {
      const hasConfigData = await this.ensureConfigData();
      if (!hasConfigData) {
        return;
      }

      this.statusText = '正在读取界面配置...';
      const imported = parseLayouterConfigText(this.configData);
      const importedConfig = imported.data;
      this.configData = imported.text;
      const layouterStr = importedConfig == null ? 'null' : JSON.stringify(importedConfig);
      const deviceName = generateDeviceName(16);
      const deviceConfig: any = {
        mode: 'mqtt',
        broker: deviceName,
        image: 'diyarduino.png',
        customName: '新的设备',
        showSwitch: true,
        layouter: layouterStr,
        position: {
          location: [],
          address: ''
        },
        public: 0
      };
      const device = {
        deviceName: deviceName,
        deviceType: 'DiyArduino',
        config: deviceConfig
      };

      this.statusText = '正在创建设备...';
      const createdDevice = await this.adddeviceService.addDevice(device);
      if (!createdDevice) {
        this.noticeService.showToast('新建设备失败');
        return;
      }

      this.statusText = '正在获取连接信息...';
      const mqttKey = createdDevice.mqttKey || await this.adddeviceService.getMqttKey(device);
      if (mqttKey && mqttKey.broker) {
        deviceConfig.broker = mqttKey.broker;
      }

      this.statusText = '正在保存界面配置...';
      const saveResult = await this.deviceService.saveDeviceConfig(device, deviceConfig);
      if (!saveResult) {
        this.noticeService.showToast('保存失败');
        return;
      }

      let localBroker = null;
      if (mqttKey && mqttKey.iotId && mqttKey.iotToken) {
        localBroker = this.dataService.addOrUpdateLocalBroker({
          vender: 'blinker',
          deviceName: mqttKey.broker || deviceName,
          iotId: mqttKey.iotId,
          iotToken: mqttKey.iotToken
        });
      }

      this.statusText = '正在连接设备...';
      const localDevice = this.dataService.addOrUpdateLocalDevice({
        deviceName: deviceName,
        deviceType: 'DiyArduino',
        config: {
          ...deviceConfig,
          authKey: createdDevice.authKey
        },
        data: {
          switch: '',
          state: 'offline',
          layouterData: importedConfig
        },
        storage: {}
      });

      if (localBroker && !localBroker.client) {
        this.deviceService.connectMqttBroker(localBroker);
      }
      if (localDevice) {
        this.deviceService.queryDevice(localDevice);
      }

      if (!returnHome) {
        this.noticeService.showToast('导入成功');
        this.configData = '';
        this.statusText = '导入成功，后续刷新界面即可。';
        keepSuccessStatus = true;
        return;
      }

      this.statusText = '正在同步主界面，请耐心等待...';
      await this.userService.getAllInfo();

      const refreshedDevice = localDevice ? this.dataService.getDevice(localDevice.id) : null;
      const refreshedBrokerKey = refreshedDevice && refreshedDevice.config
        ? refreshedDevice.config.broker
        : undefined;
      const refreshedBroker = refreshedBrokerKey && this.dataService.brokers && this.dataService.brokers.dict
        ? this.dataService.brokers.dict[refreshedBrokerKey]
        : null;

      if (refreshedBroker) {
        const isConnected = refreshedBroker.connected
          && typeof refreshedBroker.connected.getValue === 'function'
          && refreshedBroker.connected.getValue();

        if (!refreshedBroker.client) {
          this.deviceService.connectMqttBroker(refreshedBroker);
        } else if (!isConnected) {
          this.deviceService.reconnectMqttBroker(refreshedBroker);
        }
      }

      if (refreshedDevice) {
        this.deviceService.queryDevice(refreshedDevice);
      }

      this.noticeService.showToast('导入成功');
      await this.wait(240);
      this.modalCtrl.dismiss({
        created: true,
        returnHome: true,
        deviceId: localDevice ? localDevice.id : undefined
      });
    } catch (error) {
      console.error(error);
      this.noticeService.showToast('不是 JSON 或 Zipson');
    } finally {
      this.isSaving = false;
      if (!keepSuccessStatus) {
        this.statusText = IDLE_STATUS;
      }
    }
  }

  private async ensureConfigData() {
    if (this.configData && this.configData.trim().length > 0) {
      return true;
    }

    this.statusText = '未检测到输入内容，正在读取剪贴板...';
    const clipboardText = await this.readClipboardText();
    if (clipboardText && clipboardText.trim().length > 0) {
      this.configData = clipboardText;
      return true;
    }

    this.noticeService.showToast('输入框为空，剪贴板里也没有可导入的配置');
    return false;
  }

  private async readClipboardText(): Promise<string> {
    try {
      if (
        typeof navigator !== 'undefined'
        && navigator.clipboard
        && typeof navigator.clipboard.readText === 'function'
      ) {
        return await navigator.clipboard.readText();
      }
    } catch (error) {
      console.warn('read clipboard failed', error);
    }

    return '';
  }

  private wait(ms: number) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
