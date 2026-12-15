import { Component, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';

import {
  IonBackButton,
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonSpinner,
  IonTitle,
  IonToolbar,
  NavController,
} from '@ionic/angular/standalone';
import { Subscription } from 'rxjs';
import { BlinkerDevice } from 'src/app/core/model/device.model';
import { DataService } from 'src/app/core/services/data.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { NoticeService } from 'src/app/core/services/notice.service';

type UpdateState = -2 | -1 | 0 | 1 | 99 | 100;
type UpdateTone = 'ready' | 'current' | 'working' | 'success' | 'error' | 'offline';

interface UpdateStateMeta {
  title: string;
  description: string;
  icon: string;
  tone: UpdateTone;
}

interface UpdateOwner {
  device: BlinkerDevice;
  version: unknown;
  preview: boolean;
  epoch: number;
}

@Component({
  selector: 'app-device-update',
  templateUrl: 'device-update.html',
  styleUrls: ['device-update.scss'],
  imports: [
    IonBackButton,
    IonButton,
    IonButtons,
    IonContent,
    IonHeader,
    IonSpinner,
    IonTitle,
    IonToolbar,
  ],
})
export class DeviceUpdatePage implements OnInit, OnDestroy {
  readonly debugStates: readonly { state: UpdateState; label: string }[] = [
    { state: 0, label: '可更新' },
    { state: 1, label: '下载中' },
    { state: 99, label: '安装中' },
    { state: 100, label: '已完成' },
    { state: -1, label: '更新失败' },
  ];

  id = '';
  device?: BlinkerDevice;
  loaded = false;
  checking = false;
  updateState: UpdateState = 0;
  progress = 0;

  private subscription?: Subscription;
  private pollTimer?: ReturnType<typeof setInterval>;
  private simulationTimer?: ReturnType<typeof setInterval>;
  private deviceSubscription?: Subscription;
  private owner?: UpdateOwner;
  private destroyed = false;
  private statusConfirmed = false;

  get usingTestData(): boolean {
    return this.isCurrent(this.owner) && this.owner.preview;
  }

  get metadataAvailable(): boolean {
    return this.isCurrent(this.owner) && (this.owner.preview || Boolean(this.versionText(this.owner.version)));
  }

  get statusAvailable(): boolean {
    return this.metadataAvailable && (this.usingTestData || this.statusConfirmed);
  }

  get defaultBackHref(): string {
    return `/device-manager/${this.id}`;
  }

  get currentVersion(): string {
    if (!this.metadataAvailable) return '未获取';
    return this.versionText(this.device?.data?.version) || (this.usingTestData ? '1.4.2' : '未获取');
  }

  get latestVersion(): string {
    if (!this.statusAvailable) return '未获取';
    return this.versionText(this.device?.data?.newVersion) ||
      (this.usingTestData ? '1.6.0' : '暂无可用版本');
  }

  get releaseDescription(): string {
    if (!this.statusAvailable) return '暂未获取更新说明。';
    const description = this.device?.data?.newVersionDescription;
    return typeof description === 'string' && description.trim() ? description :
      this.usingTestData ? '优化设备连接稳定性，降低待机功耗，并修复少量已知问题。' : '暂无更新说明。';
  }

  get deviceEnable(): boolean {
    return Boolean(this.device?.data?.enable);
  }

  get hasNewVersion(): boolean {
    if (!this.statusAvailable) return false;
    if (this.updateState === 100) return false;
    if (!this.usingTestData && !this.versionText(this.device?.data?.newVersion)) return false;
    const value = this.device?.data?.hasNewVersion;
    return typeof value === 'boolean' ? value : this.usingTestData;
  }

  get isWorking(): boolean {
    return this.statusAvailable && (this.updateState === 1 || this.updateState === 99);
  }

  get canUpdate(): boolean {
    return (
      this.updateState === 0 &&
      !this.checking &&
      this.hasNewVersion &&
      (this.deviceEnable || this.usingTestData)
    );
  }

  get canRetry(): boolean {
    return this.statusAvailable && !this.checking && this.updateState < 0 &&
      (this.usingTestData || (this.deviceEnable && Boolean(this.versionText(this.device?.data?.newVersion))));
  }

  get stateMeta(): UpdateStateMeta {
    if (!this.metadataAvailable) {
      return { title: this.device ? '固件版本未获取' : '设备已不可用',
        description: '尚未取得当前设备的有效固件版本，暂不能更新。',
        icon: 'fa-circle-info', tone: 'offline' };
    }
    if (!this.statusAvailable) {
      return { title: this.checking ? '正在检查更新' : '更新状态未确认',
        description: '尚未取得有效的更新信息，请稍后重新检查。',
        icon: 'fa-circle-info', tone: 'offline' };
    }
    if (!this.deviceEnable && !this.usingTestData && this.updateState === 0) {
      return {
        title: '设备当前离线',
        description: '请先让设备上线，再检查或安装固件更新。',
        icon: 'fa-cloud-slash',
        tone: 'offline',
      };
    }

    if (this.updateState === 1) {
      return {
        title: '正在下载固件',
        description: '请保持设备联网，下载期间不要关闭设备电源。',
        icon: 'fa-cloud-arrow-down',
        tone: 'working',
      };
    }
    if (this.updateState === 99) {
      return {
        title: '正在安装更新',
        description: '设备可能自动重启，请勿断电或进行其他操作。',
        icon: 'fa-gears',
        tone: 'working',
      };
    }
    if (this.updateState === 100) {
      return {
        title: '固件更新完成',
        description: this.versionText(this.device?.data?.newVersion) || this.usingTestData
          ? `设备已升级到 ${this.latestVersion}，现在可以正常使用。` : '设备已完成固件更新。',
        icon: 'fa-circle-check',
        tone: 'success',
      };
    }
    if (this.updateState === -2) {
      return {
        title: '固件下载失败',
        description: '请检查设备网络连接，然后重新尝试更新。',
        icon: 'fa-circle-xmark',
        tone: 'error',
      };
    }
    if (this.updateState === -1) {
      return {
        title: '固件安装失败',
        description: '设备未能完成升级，请稍后重新尝试。',
        icon: 'fa-circle-xmark',
        tone: 'error',
      };
    }
    if (this.hasNewVersion) {
      return {
        title: '发现新版本',
        description: `${this.latestVersion} 已准备好，可以立即更新。`,
        icon: 'fa-cloud-arrow-up',
        tone: 'ready',
      };
    }
    return {
      title: '已是最新版本',
      description: '当前没有可用更新，设备固件处于最新状态。',
      icon: 'fa-shield-check',
      tone: 'current',
    };
  }

  constructor(
    private readonly activatedRoute: ActivatedRoute,
    private readonly deviceService: DeviceService,
    private readonly dataService: DataService,
    private readonly noticeService: NoticeService,
    private readonly navController: NavController,
  ) {}

  ngOnInit(): void {
    this.id = this.activatedRoute.snapshot.paramMap.get('id') || '';
    this.bindDevice();
    this.subscription = new Subscription();
    this.subscription.add(this.dataService.userDataLoader.subscribe(() => this.bindDevice()));
    this.subscription.add(this.dataService.deviceDataLoader.subscribe(() => this.bindDevice()));
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.owner = undefined;
    this.subscription?.unsubscribe();
    this.deviceSubscription?.unsubscribe();
    this.stopTimers();
  }

  async refreshStatus(): Promise<void> {
    this.bindDevice();
    const owner = this.owner;
    if (!this.isCurrent(owner) || this.checking || owner.preview) return;

    this.checking = true;
    this.statusConfirmed = false;
    try {
      this.deviceService.queryDevice(owner.device);
      if (!this.isCurrent(owner) || !this.metadataAvailable) return;
      // This legacy method mutates its argument before resolving. Isolate those
      // writes until the original device/version owner has been checked again.
      const versionDevice = { ...owner.device, data: { ...owner.device.data } };
      delete versionDevice.data.newVersion;
      delete versionDevice.data.newVersionDescription;
      delete versionDevice.data.hasNewVersion;
      const [state, newer] = await Promise.all([
        this.deviceService.checkDeviceUpdate(owner.device),
        this.deviceService.checkDeviceNewVersion(versionDevice),
      ]);
      if (!this.isCurrent(owner)) return;
      // The legacy service uses false for both failure and "not newer". Require
      // its acknowledged metadata as well as a valid status; undefined is not current.
      const latest = versionDevice.data.newVersion;
      if (!this.isUpdateState(state) || !(this.versionText(latest) || latest === null)) return;
      owner.device.data.newVersion = latest;
      owner.device.data.newVersionDescription = versionDevice.data.newVersionDescription;
      owner.device.data.hasNewVersion = typeof newer === 'boolean' ? newer : versionDevice.data.hasNewVersion;
      this.statusConfirmed = true;
      this.applyState(state);
    } catch {
      // Click, lifecycle and timer callers must not leak a rejected promise.
    } finally {
      if (this.isCurrent(owner)) this.checking = false;
      else this.bindDevice();
    }
  }

  updateDevice(): void {
    this.bindDevice();
    if (!this.device || (!this.canUpdate && !this.canRetry)) return;

    if (this.usingTestData) {
      this.startSimulation();
      return;
    }

    this.deviceService.sendData(this.device, '{"set":{"upgrade":true}}');
    this.applyState(1);
    this.startPolling();
  }

  setDebugState(state: UpdateState): void {
    this.bindDevice();
    if (!this.usingTestData) return;
    this.stopTimers();
    if (this.device) this.device.data.hasNewVersion = state !== 100;
    this.applyState(state);
    this.progress = state === 1 ? 38 : state === 99 ? 76 : state === 100 ? 100 : 0;
  }

  finish(): void {
    void this.navController.navigateBack(this.defaultBackHref);
  }

  private bindDevice(): void {
    if (this.destroyed || this.isCurrent(this.owner)) return;
    this.stopTimers();
    this.deviceSubscription?.unsubscribe();
    this.device = this.dataService.device?.dict?.[this.id];
    this.loaded = Boolean(this.device);
    this.owner = undefined;
    this.checking = false;
    this.statusConfirmed = false;
    this.updateState = 0;
    this.progress = 0;
    if (!this.device) return;

    this.device.data ||= {};
    this.owner = { device: this.device, version: this.device.data.version,
      preview: this.device.config?.isPreview === true, epoch: this.dataService.sessionEpoch };
    this.deviceSubscription = this.device.subject?.subscribe(() => this.bindDevice());
    const storedState = Number(this.device.data.upgradeData?.step);
    if (this.usingTestData && this.isUpdateState(storedState)) {
      this.updateState = storedState;
      this.progress = storedState === 100 ? 100 : 0;
    }
    if (!this.usingTestData && this.metadataAvailable) void this.refreshStatus();
  }

  private startSimulation(): void {
    const owner = this.owner;
    if (!this.isCurrent(owner) || !owner.preview) return;
    this.stopTimers();
    this.progress = 5;
    this.applyState(1);
    const timer = this.simulationTimer = setInterval(() => {
      if (this.simulationTimer !== timer) return;
      if (!this.isCurrent(owner)) { this.bindDevice(); return; }
      this.progress = Math.min(100, this.progress + 5);
      if (this.progress >= 60 && this.progress < 100) this.applyState(99);
      if (this.progress >= 100) {
        owner.device.data.version = this.latestVersion;
        owner.version = owner.device.data.version;
        this.applyState(100);
        clearInterval(timer);
        this.simulationTimer = undefined;
      }
    }, 350);
  }

  private startPolling(): void {
    const owner = this.owner;
    if (!this.isCurrent(owner)) return;
    if (this.pollTimer) clearInterval(this.pollTimer);

    let attempts = 0;
    let pending = false;
    const timer = this.pollTimer = setInterval(async () => {
      if (this.pollTimer !== timer || pending) return;
      if (!this.isCurrent(owner)) { this.bindDevice(); return; }
      pending = true;
      let state: unknown;
      try { state = await this.deviceService.checkDeviceUpdate(owner.device); }
      catch { state = undefined; }
      finally { pending = false; }
      if (this.pollTimer !== timer) return;
      if (!this.isCurrent(owner)) { this.bindDevice(); return; }
      attempts += 1;
      this.statusConfirmed = this.isUpdateState(state);
      if (this.isUpdateState(state)) {
        this.applyState(state);
        if (state === 100 || state < 0) {
          clearInterval(timer);
          this.pollTimer = undefined;
        }
      } else if (attempts >= 12) {
        clearInterval(timer);
        this.pollTimer = undefined;
        void this.noticeService.showToast('更新状态查询超时，请稍后重试').catch(() => {});
      }
    }, 9000);
  }

  private applyState(state: number): void {
    if (!this.metadataAvailable || !this.isUpdateState(state)) return;
    this.updateState = state;
    if (this.device) {
      this.device.data.upgradeData ||= {};
      this.device.data.upgradeData.step = state;
      if (state === 100) this.device.data.hasNewVersion = false;
    }
  }

  private isUpdateState(state: unknown): state is UpdateState {
    return typeof state === 'number' && [-2, -1, 0, 1, 99, 100].includes(state);
  }

  private versionText(value: unknown): string {
    return typeof value === 'string' && value.trim() !== '0.0.0' ? value.trim() : '';
  }

  private isCurrent(owner: UpdateOwner | undefined): owner is UpdateOwner {
    return !!owner && !this.destroyed && this.owner === owner && this.device === owner.device &&
      this.dataService.device?.dict?.[this.id] === owner.device &&
      owner.device.data?.version === owner.version &&
      (owner.device.config?.isPreview === true) === owner.preview &&
      this.dataService.sessionEpoch === owner.epoch;
  }

  private stopTimers(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.simulationTimer) clearInterval(this.simulationTimer);
    this.pollTimer = undefined;
    this.simulationTimer = undefined;
  }
}
