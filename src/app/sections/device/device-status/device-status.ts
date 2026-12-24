import { Component } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { DataService } from 'src/app/core/services/data.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { BlinkerDevice } from 'src/app/core/model/device.model';
import { NoticeService } from 'src/app/core/services/notice.service';

@Component({
  selector: 'device-status-page',
  templateUrl: './device-status.html',
  styleUrls: ['./device-status.scss']
})
export class DeviceStatusPage {
  id = '';
  device: BlinkerDevice;
  loaded = false;
  saving = false;
  dirty = false;
  mode: 'normal' | 'lowPower' = 'normal';
  expectedIntervalMinutes = 10;
  cacheLatestState = false;
  probeIntervalSec = 30;
  replyTimeoutSec = 20;
  messageValidSec = 40;
  private subscription: any;
  private mqttSubscription: any;
  private clockTimer: any;
  private lastStatusQueryAt = 0;
  private active = false;
  private baselinePolicySignature = '';
  now = Date.now();

  constructor(
    private route: ActivatedRoute,
    private dataService: DataService,
    public deviceService: DeviceService,
    private noticeService: NoticeService
  ) { }

  ngOnInit() {
    this.subscription = this.dataService.userDataLoader.subscribe(loaded => {
      if (!loaded || this.loaded) return;
      this.id = this.route.snapshot.params['id'];
      this.device = this.dataService.device.dict[this.id]
        || Object.keys(this.dataService.device.dict || {})
          .map(key => this.dataService.device.dict[key])
          .find(item => item?.deviceName === this.id);
      if (!this.device) return;
      const policy = this.device?.config?.onlinePolicy || {};
      this.mode = policy.mode === 'lowPower' ? 'lowPower' : 'normal';
      this.expectedIntervalMinutes = Math.max(1, Math.min(1440, Number(policy.expectedIntervalMinutes) || 10));
      this.cacheLatestState = policy.cacheLatestState === true;
      this.probeIntervalSec = Number(policy.probeIntervalSec) || 30;
      this.replyTimeoutSec = Number(policy.replyTimeoutSec) || 20;
      this.messageValidSec = Number(policy.messageValidSec) || 40;
      this.normalizePolicyValues();
      this.resetDirtyState();
      this.loaded = true;
      if (this.active) this.refresh();
    });
    this.mqttSubscription = this.deviceService.appMqttState.subscribe(state => {
      if (!this.active || state !== 'online' || !this.loaded || Date.now() - this.lastStatusQueryAt < 1000) return;
      this.refresh();
    });
    this.clockTimer = setInterval(() => this.now = Date.now(), 30000);
  }

  ionViewWillEnter() {
    this.active = true;
    if (this.loaded) this.refresh();
  }

  ionViewWillLeave() {
    this.active = false;
  }

  ngOnDestroy() {
    this.active = false;
    this.subscription?.unsubscribe();
    this.mqttSubscription?.unsubscribe();
    clearInterval(this.clockTimer);
  }

  get details() {
    return this.deviceService.getDeviceStatusDetails(this.device);
  }

  setMode(mode: 'normal' | 'lowPower') {
    this.mode = mode;
    this.markDirty();
  }

  markDirty() {
    this.normalizePolicyValues();
    this.dirty = this.policySignature() !== this.baselinePolicySignature;
  }

  private normalizePolicyValues() {
    this.expectedIntervalMinutes = Math.max(1, Math.min(1440, Math.round(Number(this.expectedIntervalMinutes) || 10)));
    this.probeIntervalSec = this.snapSeconds(this.probeIntervalSec, 10, 300, 30);
    this.replyTimeoutSec = this.snapSeconds(this.replyTimeoutSec, 5, 60, 20);
    this.messageValidSec = Math.max(
      this.probeIntervalSec,
      this.replyTimeoutSec,
      this.snapSeconds(this.messageValidSec, 10, 600, 40)
    );
  }

  private snapSeconds(value: any, minimum: number, maximum: number, fallback: number): number {
    const normalized = Number(value);
    const seconds = Number.isFinite(normalized) && normalized > 0 ? normalized : fallback;
    return Math.max(minimum, Math.min(maximum, Math.round(seconds / 5) * 5));
  }

  refresh() {
    if (!this.active) return;
    let queried = this.deviceService.queryDeviceOnlineStatus(this.device);
    // 低功耗且已启用缓存时，手动刷新同时向 Broker 取一次单份最新状态
    if (this.mode === 'lowPower' && this.cacheLatestState) {
      queried = this.deviceService.queryDevice(this.device, 'control') || queried;
    }
    if (queried) {
      this.lastStatusQueryAt = Date.now();
    }
  }

  formatTime(value: any, includeRelative = false): string {
    const timestamp = this.parseTimestamp(value);
    if (timestamp == null) return '无记录';
    const absolute = new Date(timestamp).toLocaleString('zh-CN', { hour12: false });
    return includeRelative ? `${absolute}（${this.formatRelativeTime(timestamp)}）` : absolute;
  }

  private parseTimestamp(value: any): number | null {
    if (!value) return null;
    if (typeof value === 'number') {
      if (!Number.isFinite(value) || value <= 0) return null;
      return value < 100000000000 ? value * 1000 : value;
    }

    const raw = String(value).trim();
    if (!raw) return null;
    const numeric = Number(raw);
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric < 100000000000 ? numeric * 1000 : numeric;
    }

    const normalized = raw.replace(' ', 'T');
    const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized);
    const parsed = Date.parse(hasTimezone ? normalized : `${normalized}Z`);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private formatRelativeTime(timestamp: number): string {
    const elapsedMs = Math.max(0, this.now - timestamp);
    if (elapsedMs < 60000) return '刚刚';
    if (elapsedMs < 3600000) return `${Math.floor(elapsedMs / 60000)}分钟前`;
    if (elapsedMs < 86400000) return `${Math.floor(elapsedMs / 3600000)}小时前`;
    return `${Math.floor(elapsedMs / 86400000)}天前`;
  }

  formatDuration(milliseconds: number): string {
    const seconds = Math.max(0, Math.round(Number(milliseconds || 0) / 1000));
    if (seconds < 60) return `${seconds} 秒`;
    if (seconds < 3600) return `${Math.round(seconds / 60)} 分钟`;
    return `${Number(seconds / 3600).toFixed(seconds % 3600 === 0 ? 0 : 1)} 小时`;
  }

  canDeactivate(): Promise<boolean> | boolean {
    if (!this.dirty) return true;
    return this.noticeService.confirmUnsavedChanges(() => this.save());
  }

  async save(): Promise<boolean> {
    if (!this.device || this.saving) return false;
    this.saving = true;
    this.normalizePolicyValues();
    const onlinePolicy = {
      mode: this.mode,
      expectedIntervalMinutes: this.expectedIntervalMinutes,
      cacheLatestState: this.mode === 'lowPower' ? this.cacheLatestState : false,
      probeIntervalSec: this.probeIntervalSec,
      replyTimeoutSec: this.replyTimeoutSec,
      messageValidSec: this.messageValidSec
    };
    try {
      const saved = await this.deviceService.saveDeviceConfig(this.device, { onlinePolicy });
      if (saved) {
        this.device.config.onlinePolicy = onlinePolicy;
        this.resetDirtyState();
      }
      return !!saved;
    } finally {
      this.saving = false;
    }
  }

  private resetDirtyState() {
    this.baselinePolicySignature = this.policySignature();
    this.dirty = false;
  }

  private policySignature(): string {
    return JSON.stringify({
      mode: this.mode,
      expectedIntervalMinutes: this.expectedIntervalMinutes,
      cacheLatestState: this.mode === 'lowPower' ? this.cacheLatestState : false,
      probeIntervalSec: this.probeIntervalSec,
      replyTimeoutSec: this.replyTimeoutSec,
      messageValidSec: this.messageValidSec
    });
  }
}
