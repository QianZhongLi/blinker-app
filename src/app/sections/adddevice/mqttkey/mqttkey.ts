import { Component } from '@angular/core';
import { NavController } from '@ionic/angular';
import { UserService } from 'src/app/core/services/user.service';
import { Clipboard } from '@ionic-native/clipboard/ngx';
import { ActivatedRoute } from '@angular/router';
import { GeolocationService } from 'src/app/core/services/geolocation.service';
import { AdddeviceService } from '../adddevice.service';
import { NoticeService } from 'src/app/core/services/notice.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { DataService } from 'src/app/core/services/data.service';

function generateDeviceName(length = 16): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

@Component({
  selector: 'page-mqttkey',
  templateUrl: 'mqttkey.html',
  styleUrls: ['mqttkey.scss'],
  providers: [Clipboard]
})
export class MqttkeyPage {
  showKey = false;
  showExit = false;

  step = 0;
  secretKey: string;
  showBroker: string;
  deviceType;
  cloneFromId = '';
  cloneSourceName = '';
  createdDeviceId = '';
  createdDeviceName = '';
  private registering = false;

  get latitude() {
    return this.geolocationService.latitude
  }
  get longitude() {
    return this.geolocationService.longitude
  }
  get address() {
    return this.geolocationService.address
  }

  constructor(
    private adddeviceService: AdddeviceService,
    private userService: UserService,
    private noticeService: NoticeService,
    private activatedRoute: ActivatedRoute,
    private navCtrl: NavController,
    private clipboard: Clipboard,
    private geolocationService: GeolocationService,
    private deviceService: DeviceService,
    private dataService: DataService,
  ) {
  }

  ngOnInit() {
    this.deviceType = this.activatedRoute.snapshot.params['deviceType'];
    this.cloneFromId = String(this.activatedRoute.snapshot.queryParamMap.get('cloneFrom') || '');
  }

  ngAfterViewInit() {
    this.registerDevice('blinker')
  }

  async registerDevice(broker = 'blinker') {
    if (this.registering) return;
    this.registering = true;
    this.showBroker = broker;
    this.step = 1;
    let createdDevice: any = null;
    try {
      const sourceDevice = this.cloneFromId
        ? await this.waitForSourceDevice(this.cloneFromId)
        : null;
      if (this.cloneFromId && !sourceDevice) {
        throw new Error('找不到需要克隆的源设备');
      }
      const sourceConfig = sourceDevice
        ? await this.deviceService.loadDeviceConfig(sourceDevice)
        : null;
      let image = this.deviceType == 'DiyLinux' ? 'diylinux.png' : 'diyarduino.png';
      let customName = '新的设备';
      let layouter = 'null';
      let showSwitch = true;
      if (sourceDevice) {
        image = sourceDevice.config?.image || image;
        customName = this.buildCloneName(sourceDevice.config?.customName || '新的设备');
        showSwitch = sourceDevice.config?.showSwitch !== false;
        layouter = this.resolveSourceLayouter(sourceDevice, sourceConfig);
        this.cloneSourceName = sourceDevice.config?.customName || sourceDevice.deviceName;
      }

      const requestedDeviceName = generateDeviceName(16);
      const device: any = {
        deviceName: requestedDeviceName,
        deviceType: this.deviceType,
        config: {
          mode: 'mqtt',
          broker,
          image,
          customName,
          showSwitch,
          layouter,
          position: { location: [], address: '' },
          public: 0
        }
      };

      createdDevice = await this.adddeviceService.addDevice(device);
      if (!createdDevice?.authKey) throw new Error('设备创建失败，未取得授权码');
      device.deviceName = createdDevice.uuid || createdDevice.deviceName || requestedDeviceName;
      const mqttKey = createdDevice.mqttKey || await this.adddeviceService.getMqttKey(device);
      if (mqttKey?.broker) device.config.broker = mqttKey.broker;

      if (sourceDevice) {
        const saved = await this.deviceService.saveDeviceConfig(device, device.config);
        if (!saved) {
          await this.rollbackCreatedDevice(device);
          createdDevice = null;
          throw new Error('克隆界面配置失败，已撤销新设备');
        }
      }

      if (mqttKey?.iotId && mqttKey?.iotToken) {
        this.dataService.addOrUpdateLocalBroker({
          vender: 'blinker',
          deviceName: mqttKey.broker || device.deviceName,
          iotId: mqttKey.iotId,
          iotToken: mqttKey.iotToken
        });
      }
      const layouterData = sourceDevice?.data?.layouterData
        ? JSON.parse(JSON.stringify(sourceDevice.data.layouterData))
        : this.parseLayouter(layouter);
      this.dataService.addOrUpdateLocalDevice({
        deviceName: device.deviceName,
        deviceType: this.deviceType,
        config: { ...device.config, authKey: createdDevice.authKey },
        data: { switch: '', state: 'offline', layouterData },
        storage: {}
      });

      this.secretKey = createdDevice.authKey;
      this.createdDeviceId = device.deviceName;
      this.createdDeviceName = customName;
      this.step = 2;
    } catch (error) {
      console.error('register or clone device failed', error);
      this.showExit = true;
      this.step = 0;
      this.noticeService.showToast(error instanceof Error ? error.message : '注册失败');
    } finally {
      this.registering = false;
    }
  }

  async copyKey() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(this.secretKey);
      } else {
        await this.clipboard.copy(this.secretKey);
      }
      this.noticeService.showToast('copySuccess')
    } catch (_error) {
      this.noticeService.showToast('复制失败');
    }
  }

  gotoHome() {
    this.navCtrl.navigateRoot('/');
    this.userService.getAllInfo();
  }

  showToast() {
    this.noticeService.showToast('您的账号暂不支持该功能');
  }

  private async waitForSourceDevice(deviceId: string): Promise<any> {
    const find = () => this.dataService.device?.dict?.[deviceId] || null;
    const current = find();
    if (current) return current;
    return new Promise(resolve => {
      let settled = false;
      let subscription: any;
      const finish = (device: any) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        subscription?.unsubscribe?.();
        resolve(device);
      };
      const timeout = setTimeout(() => {
        finish(find());
      }, 3000);
      subscription = this.dataService.userDataLoader.subscribe(loaded => {
        if (!loaded) return;
        const device = find();
        if (!device) return;
        finish(device);
      });
      if (settled) subscription?.unsubscribe?.();
    });
  }

  private buildCloneName(sourceName: string): string {
    const base = String(sourceName || '新的设备').replace(/-\d+$/, '');
    const existing = new Set(
      (this.dataService.device?.list || [])
        .map(id => this.dataService.device?.dict?.[id]?.config?.customName)
        .filter(Boolean)
        .map(value => String(value))
    );
    let index = 1;
    while (existing.has(`${base}-${index}`)) index++;
    return `${base}-${index}`;
  }

  private resolveSourceLayouter(sourceDevice: any, sourceConfig: any): string {
    const value = sourceConfig?.layouter ?? sourceDevice?.config?.layouter;
    if (typeof value === 'string' && value.trim()) return value;
    if (value && typeof value === 'object') return JSON.stringify(value);
    if (sourceDevice?.data?.layouterData) return JSON.stringify(sourceDevice.data.layouterData);
    return 'null';
  }

  private parseLayouter(value: string): any {
    if (!value || value === 'null') return null;
    try { return JSON.parse(value); } catch (_error) { return null; }
  }

  private async rollbackCreatedDevice(device: any) {
    try {
      await this.userService.delDevice(device);
      this.dataService.removeLocalDevice(device.deviceName);
    } catch (_error) { }
  }

}
