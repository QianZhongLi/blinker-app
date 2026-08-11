import { Component } from '@angular/core';
import { ModalController, Platform } from '@ionic/angular';
import { NoticeService } from 'src/app/core/services/notice.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { UserService } from 'src/app/core/services/user.service';
import { ViewService } from 'src/app/core/services/view.service';
import { WebAdapterService } from 'src/app/core/services/web-adapter.service';
import { PasteConfigComponent } from '../adddevice/paste-config/paste-config.component';
import { HomeBackgroundPickerComponent } from './home-background-picker';

@Component({
  selector: 'page-settings',
  templateUrl: 'settings.html',
  styleUrls: ['settings.scss']
})
export class SettingsPage {
  isAndroid = false;
  allowNotice = false;
  mqttRefreshing = false;
  private readonly allowNoticeKey = 'blinker.allowNotice';
  private lastMqttRefreshAt = 0;
  private backgroundPickerOpening = false;

  constructor(
    public userService: UserService,
    public deviceService: DeviceService,
    public viewService: ViewService,
    public plt: Platform,
    private noticeService: NoticeService,
    private webAdapter: WebAdapterService,
    private modalCtrl: ModalController
  ) {
    if (plt.is('android')) this.isAndroid = true;
    this.allowNotice = localStorage.getItem(this.allowNoticeKey) === '1';
  }

  get statusDisplayMode() {
    return this.deviceService.getDeviceStatusDisplayMode();
  }

  get appMqttStatusText() {
    return this.deviceService.getAppMqttStatusText();
  }

  get deviceCardDisplayMode() {
    return this.deviceService.getDeviceCardDisplayMode();
  }

  setStatusDisplayMode(mode: string) {
    this.deviceService.setDeviceStatusDisplayMode(mode);
  }

  setDeviceCardDisplayMode(mode: string) {
    this.deviceService.setDeviceCardDisplayMode(mode);
  }

  async setViewMode(mode: 'home' | 'gis' | '2d' | '3d') {
    if (mode === '3d') {
      this.viewService.setViewMode('3d');
      return;
    }
    if (mode !== '2d') {
      this.viewService.setViewMode(mode);
      return;
    }

    await this.open2dBackgroundPicker();
  }

  private async open2dBackgroundPicker() {
    if (this.backgroundPickerOpening) return;
    this.backgroundPickerOpening = true;
    const modal = await this.modalCtrl.create({
      component: HomeBackgroundPickerComponent,
      componentProps: { current: this.viewService.getHome2dBackground() },
      cssClass: 'home-background-modal'
    });
    try {
      await modal.present();
      const result = await modal.onDidDismiss();
      if (!result.data?.background) return;
      if (!this.viewService.setHome2dBackground(result.data.background)) {
        this.noticeService.showToast('本地存储空间不足，背景未保存');
        return;
      }
      this.viewService.setViewMode('2d');
    } finally {
      this.backgroundPickerOpening = false;
    }
  }

  async reconnectMqtt() {
    const now = Date.now();
    if (this.mqttRefreshing || now - this.lastMqttRefreshAt < 1500) return;
    this.lastMqttRefreshAt = now;
    this.mqttRefreshing = true;
    const wasOnline = this.deviceService.isAppMqttConnected();
    try {
      if (!wasOnline) {
        this.deviceService.ensureMqttConnectedFromUserAction();
      }
      const online = wasOnline || await this.waitForMqttOnline(10000);
      if (!online) {
        this.noticeService.showToast('APP MQTT 重连超时，请检查网络后重试');
        return;
      }

      // A manual refresh may exercise the existing account connection, but it
      // must never create a second MQTT client just to update the status text.
      this.deviceService.queryAccountSnapshot();
      this.noticeService.showToast(wasOnline ? 'APP MQTT 状态已刷新' : 'APP MQTT 已重新连接');
    } finally {
      this.mqttRefreshing = false;
    }
  }

  private waitForMqttOnline(timeoutMs: number): Promise<boolean> {
    if (this.deviceService.isAppMqttConnected()) return Promise.resolve(true);
    return new Promise(resolve => {
      let settled = false;
      let subscription: any;
      let timer: any;
      const finish = (online: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        subscription?.unsubscribe?.();
        resolve(online);
      };
      timer = setTimeout(() => finish(this.deviceService.isAppMqttConnected()), timeoutMs);
      subscription = this.deviceService.appMqttState.subscribe(state => {
        if (state === 'online' && this.deviceService.isAppMqttConnected()) finish(true);
        if (state === 'error') finish(false);
      });
    });
  }

  async openPasteConfig() {
    const modal = await this.modalCtrl.create({ component: PasteConfigComponent });
    await modal.present();
  }

  async valueChange() {
    if (this.allowNotice) {
      const permission = await this.webAdapter.requestNotificationPermission();
      if (permission !== 'granted') {
        this.allowNotice = false;
        localStorage.setItem(this.allowNoticeKey, '0');
        this.noticeService.showToast('通知权限未开启');
        return;
      }
    }

    localStorage.setItem(this.allowNoticeKey, this.allowNotice ? '1' : '0');
  }
}
