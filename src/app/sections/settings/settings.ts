import { Component, ElementRef, OnInit, ViewChild } from '@angular/core';
import { ModalController, Platform } from '@ionic/angular';
import { NoticeService } from 'src/app/core/services/notice.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { UserService } from 'src/app/core/services/user.service';
import { ViewService } from 'src/app/core/services/view.service';
import { WebAdapterService } from 'src/app/core/services/web-adapter.service';
import { PasteConfigComponent } from '../adddevice/paste-config/paste-config.component';
import { HomeBackgroundPickerComponent } from './home-background-picker';
import { GeolocationService } from 'src/app/core/services/geolocation.service';
import { SpatialHomeService } from 'src/app/core/services/spatial-home.service';
import { SpatialAssetStoreService } from 'src/app/core/services/spatial-asset-store.service';
import {
  AppearanceService,
  AppAppearanceTheme,
  AppFontSize
} from 'src/app/core/services/appearance.service';
import {
  VoiceAssistantId,
  VoiceAssistantService
} from 'src/app/core/services/voice-assistant.service';
import { XiaozhiBridgeService } from 'src/app/core/services/xiaozhi-bridge.service';

@Component({
  selector: 'page-settings',
  templateUrl: 'settings.html',
  styleUrls: ['settings.scss']
})
export class SettingsPage implements OnInit {
  @ViewChild('homeGlbInput') homeGlbInput: ElementRef<HTMLInputElement>;

  isAndroid = false;
  allowNotice = false;
  mqttRefreshing = false;
  spatialConfigExpanded = false;
  amapApiUrl = '';
  amapKey = '';
  amapSecurityKey = '';
  amapKeyVisible = false;
  amapSecurityKeyVisible = false;
  home3dModelName = '';
  home3dModelReadError = false;
  home3dModelImporting = false;
  xiaozhiBridgeUrl = '';
  xiaozhiBridgeChecking = false;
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
    private modalCtrl: ModalController,
    private geolocationService: GeolocationService,
    private spatialHomeService: SpatialHomeService,
    private spatialAssetStore: SpatialAssetStoreService,
    public appearanceService: AppearanceService,
    public voiceAssistant: VoiceAssistantService,
    private xiaozhiBridge: XiaozhiBridgeService
  ) {
    if (plt.is('android')) this.isAndroid = true;
    this.allowNotice = localStorage.getItem(this.allowNoticeKey) === '1';
    const mapConfig = this.geolocationService.getAmapConfig();
    this.amapApiUrl = mapConfig.apiUrl;
    this.amapKey = mapConfig.apiKey;
    this.amapSecurityKey = mapConfig.securityKey;
    this.xiaozhiBridgeUrl = this.voiceAssistant.bridgeUrl;
  }

  ngOnInit() {
    void this.refreshHome3dModel();
  }

  ionViewWillEnter() {
    void this.refreshHome3dModel();
  }

  get spatialStorageOrigin() {
    return window.location.origin;
  }

  get spatialStorageRoom() {
    return this.spatialHomeService.roomLabel(this.spatialHomeService.active);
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

  setAppearanceTheme(theme: AppAppearanceTheme) {
    this.appearanceService.setTheme(theme);
  }

  setFontSize(size: AppFontSize) {
    this.appearanceService.setFontSize(size);
  }

  setVoiceAssistant(assistant: VoiceAssistantId) {
    this.voiceAssistant.setAssistant(assistant);
    if (assistant !== 'xiaozhi') this.xiaozhiBridge.disconnect();
  }

  saveXiaozhiBridgeUrl() {
    if (!this.voiceAssistant.setBridgeUrl(this.xiaozhiBridgeUrl)) {
      this.noticeService.showToast('请输入完整的小智桥接地址');
      return false;
    }
    this.xiaozhiBridgeUrl = this.voiceAssistant.bridgeUrl;
    this.xiaozhiBridge.disconnect();
    this.noticeService.showToast('小智桥接地址已保存');
    return true;
  }

  async testXiaozhiBridge() {
    if (this.xiaozhiBridgeChecking) return;
    if (!this.saveXiaozhiBridgeUrl()) return;
    this.xiaozhiBridgeChecking = true;
    try {
      const result = await this.xiaozhiBridge.probe();
      if (result.ok) this.xiaozhiBridgeUrl = this.voiceAssistant.bridgeUrl;
      this.noticeService.showToast(result.message);
    } finally {
      this.xiaozhiBridgeChecking = false;
    }
  }

  async setViewMode(mode: 'home' | 'gis' | '2d' | '3d') {
    if (mode === 'home') {
      this.viewService.setViewMode('home', false);
      this.spatialConfigExpanded = false;
      return;
    }

    const selectedAgain = this.viewService.viewMode === mode;
    this.viewService.setViewMode(mode, false);
    this.spatialConfigExpanded = selectedAgain ? !this.spatialConfigExpanded : true;
    if (mode === '3d') await this.refreshHome3dModel();
  }

  toggleSpatialConfig() {
    this.spatialConfigExpanded = !this.spatialConfigExpanded;
  }

  get spatialConfigTitle() {
    if (this.viewService.viewMode === '2d') return '平面图片';
    if (this.viewService.viewMode === '3d') return '立体模型';
    return '地图服务';
  }

  get spatialConfigIcon() {
    if (this.viewService.viewMode === '2d') return 'fa-image';
    if (this.viewService.viewMode === '3d') return 'fa-cube';
    return 'fa-map-marked-alt';
  }

  get home2dSourceLabel() {
    const background = this.viewService.getHome2dBackground();
    const source = background.img;
    if (!source) return '空白';
    if (background.name) return background.name;
    if (/^https?:\/\//i.test(source)) {
      try {
        return decodeURIComponent(new URL(source).pathname.split('/').pop() || source);
      } catch (_error) {
        return '网络图片';
      }
    }
    return source.split('/').pop() || '内置图片';
  }

  async open2dBackgroundPicker() {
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
      if (!await this.viewService.setHome2dBackground(result.data.background)) {
        this.noticeService.showToast('本地存储空间不足，背景未保存');
        return;
      }
      this.viewService.setViewMode('2d', false);
    } finally {
      this.backgroundPickerOpening = false;
    }
  }

  openHome3dModelPicker() {
    if (!this.home3dModelImporting) this.homeGlbInput?.nativeElement?.click();
  }

  async importHome3dModel(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input?.files?.[0];
    if (!file) return;
    this.home3dModelImporting = true;
    const storageId = this.spatialHomeService.getStorageIds().glb;
    try {
      const stored = await this.spatialAssetStore.importGlb(storageId, file);
      this.home3dModelName = stored.name;
      this.home3dModelReadError = false;
      this.viewService.clearHome3dPreview(storageId);
      this.viewService.setViewMode('3d', false);
      this.noticeService.showToast('3D 模型已保存到本机');
    } catch (error) {
      this.noticeService.showToast(error instanceof Error ? error.message : 'GLB 导入失败');
    } finally {
      this.home3dModelImporting = false;
      input.value = '';
    }
  }

  toggleAmapKey() {
    this.amapKeyVisible = !this.amapKeyVisible;
  }

  toggleAmapSecurityKey() {
    this.amapSecurityKeyVisible = !this.amapSecurityKeyVisible;
  }

  saveMapConfig() {
    const apiUrl = String(this.amapApiUrl || '').trim();
    if (apiUrl && !/^https?:\/\/\S+$/i.test(apiUrl)) {
      this.noticeService.showToast('请输入完整的 http/https API 地址');
      return;
    }
    if (this.geolocationService.setAmapConfig(apiUrl, this.amapKey, this.amapSecurityKey)) {
      this.amapApiUrl = apiUrl;
      this.noticeService.showToast('地图配置已保存到本机');
    }
  }

  private async refreshHome3dModel() {
    try {
      const stored = await this.spatialAssetStore.readGlb(this.spatialHomeService.getStorageIds().glb);
      this.home3dModelName = stored?.name || '';
      this.home3dModelReadError = false;
    } catch (_error) {
      this.home3dModelReadError = true;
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
