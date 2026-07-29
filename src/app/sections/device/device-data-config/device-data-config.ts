import { Component, HostListener, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Observable, of, Subscription } from 'rxjs';
import { DataService } from 'src/app/core/services/data.service';
import {
  DeviceProtocolService,
  DeviceDataConfigRow,
  DeviceDataIntervalConfig,
  DeviceDataViewMode,
  DeviceSchemaDebugRow,
  DeviceControlDebugRow,
  DeviceSchemaDiffRow
} from 'src/app/core/services/device-protocol.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { NoticeService } from 'src/app/core/services/notice.service';

@Component({
  selector: 'page-device-data-config',
  templateUrl: 'device-data-config.html',
  styleUrls: ['device-data-config.scss']
})
export class DeviceDataConfigPage implements OnInit, OnDestroy {
  id;
  device;
  viewMode: DeviceDataViewMode = 'visual';
  deviceSchemaText = '正在读取设备数据配置...';
  appConfigText = '正在读取 APP 数据配置...';
  diffText = '正在比较配置差异...';
  fieldConfigText = '';
  deviceSchemaRows: DeviceSchemaDebugRow[] = [];
  appSchemaRows: DeviceSchemaDebugRow[] = [];
  appControlRows: DeviceControlDebugRow[] = [];
  diffRows: DeviceSchemaDiffRow[] = [];
  localHistoryText = '本地 TLV 历史尚未拉取。';
  intervalConfig: DeviceDataIntervalConfig = {
    storageSec: 60,
    normalSec: 1,
    realtimeSec: 0.05,
    fullSnapshotSec: 120,
    policy: 'change-only'
  };
  rows: DeviceDataConfigRow[] = [];
  saving = false;
  pullingLocalHistory = false;
  isChanged = false;
  storageDialogOpen = false;
  storageDialogTarget: 'local' | 'cloud' | 'both' = 'local';
  storageDialogApplyLocalForSession = false;
  storageDialogRow: DeviceDataConfigRow | null = null;

  private deviceSub: Subscription;
  private loaderSub: Subscription;
  private baselineSignature = '';
  private preferLocalStorageForThisEdit = false;

  constructor(
    private activatedRoute: ActivatedRoute,
    private dataService: DataService,
    private deviceProtocolService: DeviceProtocolService,
    public deviceService: DeviceService,
    private noticeService: NoticeService
  ) { }

  ngOnInit(): void {
    this.id = this.activatedRoute.snapshot.params['id'];
    this.loaderSub = this.dataService.userDataLoader.subscribe(loaded => {
      if (loaded) {
        this.bindDevice();
      }
    });

    this.bindDevice();
  }

  ngOnDestroy(): void {
    if (this.deviceSub) {
      this.deviceSub.unsubscribe();
    }
    if (this.loaderSub) {
      this.loaderSub.unsubscribe();
    }
  }

  @HostListener('window:beforeunload', ['$event'])
  beforeUnload(event: BeforeUnloadEvent) {
    if (!this.isChanged) return;
    event.preventDefault();
    event.returnValue = '';
  }

  toggleRealtime(row: DeviceDataConfigRow) {
    this.setRowMode(row, row.mode === 'realtime' ? 'normal' : 'realtime');
  }

  toggleStorage(row: DeviceDataConfigRow) {
    if (row.mode === 'storage') {
      this.setRowMode(row, 'normal');
    } else {
      this.openStorageConfig(row);
    }
  }

  setViewMode(mode: DeviceDataViewMode) {
    this.viewMode = mode;
    this.refreshView(false);
  }

  setRowMode(row: DeviceDataConfigRow, mode: 'realtime' | 'normal' | 'storage') {
    if (mode === 'storage') {
      this.openStorageConfig(row);
      return;
    }

    this.applyRowMode(row, mode);
    this.updateFieldConfigText();
    this.syncChangedState();
  }

  openStorageConfig(row: DeviceDataConfigRow) {
    if (this.preferLocalStorageForThisEdit) {
      row.storageTarget = 'local';
      this.applyRowMode(row, 'storage');
      this.updateFieldConfigText();
      this.syncChangedState();
      return;
    }

    this.storageDialogRow = row;
    this.storageDialogTarget = row.storageTarget || 'local';
    this.storageDialogApplyLocalForSession = false;
    this.storageDialogOpen = true;
  }

  closeStorageDialog() {
    this.storageDialogOpen = false;
    this.storageDialogRow = null;
    this.storageDialogApplyLocalForSession = false;
  }

  onStorageLocalForSessionChange() {
    if (this.storageDialogApplyLocalForSession) {
      this.storageDialogTarget = 'local';
    }
  }

  confirmStorageDialog() {
    if (!this.storageDialogRow) {
      this.closeStorageDialog();
      return;
    }

    this.storageDialogRow.storageTarget = this.storageDialogApplyLocalForSession
      ? 'local'
      : this.storageDialogTarget;
    this.applyRowMode(this.storageDialogRow, 'storage');

    if (this.storageDialogApplyLocalForSession) {
      this.preferLocalStorageForThisEdit = true;
    }

    this.updateFieldConfigText();
    this.syncChangedState();
    this.closeStorageDialog();
  }

  onIntervalChange() {
    this.intervalConfig.fullSnapshotSec = this.intervalConfig.normalSec;
    this.syncChangedState();
  }

  canDeactivate(): Observable<boolean> | Promise<boolean> | boolean {
    if (!this.isChanged) return true;
    return this.confirmSaveBeforeLeave();
  }

  confirmSaveBeforeLeave(): Observable<boolean> | Promise<boolean> {
    const shouldSave = window.confirm('数据配置尚未保存，是否保存？\n确定保存并退出，取消放弃保存并退出。');
    if (!shouldSave) {
      return of(true);
    }
    return this.save(true);
  }

  async save(silent = false): Promise<boolean> {
    if (!this.device || this.saving) return false;
    this.saving = true;
    this.intervalConfig.fullSnapshotSec = this.intervalConfig.normalSec;

    try {
      const dataSchemaConfig = this.deviceProtocolService.buildDataSchemaConfig(
        this.device,
        this.rows,
        this.intervalConfig
      );
      const tlvControl = this.deviceProtocolService.buildTlvControlOverride(dataSchemaConfig);
      const success = await this.deviceService.saveDeviceConfigLocal(this.device, {
        dataSchemaConfig,
        tlvControl
      });

      if (success) {
        this.device.config.dataSchemaConfig = dataSchemaConfig;
        this.device.config.tlvControl = tlvControl;
        this.device.data = this.device.data || {};
        this.device.data.tlvControl = {
          ...(this.device.data.tlvControl || {}),
          ...tlvControl
        };
        const mqttTlvControl = this.deviceProtocolService.buildCompactTlvControlOverride(tlvControl);
        this.deviceService.sendTlvControl(this.device, mqttTlvControl);
        this.refreshView(true);
        if (!silent) {
          this.noticeService.showToast('保存成功');
        }
        return true;
      } else {
        if (!silent) {
          this.noticeService.showToast('保存失败');
        }
        return false;
      }
    } catch (error) {
      console.error('save data schema config failed', error);
      if (!silent) {
        this.noticeService.showToast('保存失败');
      }
      return false;
    } finally {
      this.saving = false;
    }
  }

  trackByName(index: number, row: DeviceDataConfigRow) {
    return row.name;
  }

  async copyText(text: string) {
    const copyValue = text || '';
    if (!copyValue.trim()) {
      this.noticeService.showToast('暂无可复制内容');
      return;
    }

    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(copyValue);
      } else {
        this.copyByTextarea(copyValue);
      }
      this.noticeService.showToast('已复制到剪切板');
    } catch (error) {
      console.warn('copy failed', error);
      this.noticeService.showToast('复制失败');
    }
  }

  copyDeviceConfig() {
    this.copyText(this.deviceSchemaText);
  }

  copyAppConfig() {
    this.copyText(this.appConfigText);
  }

  copyDiff() {
    this.copyText(this.diffText);
  }

  copyFields() {
    this.copyText(this.fieldConfigText);
  }

  copyLocalHistory() {
    this.copyText(this.localHistoryText);
  }

  async pullLocalHistory() {
    if (!this.device || this.pullingLocalHistory) return;
    this.pullingLocalHistory = true;
    try {
      const success = await this.deviceService.requestLocalTlvHistory(this.device, 256);
      this.refreshView(false);
      this.noticeService.showToast(success ? '本地存储已拉取' : '本地存储暂未返回');
    } catch (error) {
      console.warn('pull local history failed', error);
      this.noticeService.showToast('本地存储暂未返回');
    } finally {
      this.pullingLocalHistory = false;
    }
  }

  getRowModeLabel(row: DeviceDataConfigRow) {
    if (row.mode === 'realtime') return '实时';
    if (row.mode === 'storage') return '存储';
    return '普速';
  }

  getStorageTargetLabel(row: DeviceDataConfigRow) {
    if (row.mode !== 'storage') return '';
    if (row.storageTarget === 'cloud') return '云端';
    if (row.storageTarget === 'both') return '双存';
    return '本地';
  }

  isNumericRow(row: DeviceDataConfigRow) {
    const type = String(row?.type || '').toLowerCase();
    return ['int8', 'byte', 'char', 'int16', 'int32', 'integer', 'float', 'double', 'number'].indexOf(type) !== -1;
  }

  textAreaRows(text: string) {
    const value = text || '';
    const lines = value.split('\n');
    const visualRows = lines.reduce((total, line) => total + Math.max(1, Math.ceil(line.length / 46)), 0);
    return Math.max(4, visualRows + 1);
  }

  private refreshView(resetBaseline = false) {
    if (!this.device) return;
    const stateMap = new Map(this.rows.map(row => [row.name, {
      mode: row.mode,
      storageTarget: row.storageTarget
    }]));
    const snapshot = this.deviceProtocolService.buildDataConfigSnapshot(this.device, this.viewMode);
    const nextRows = this.deviceProtocolService.buildDataConfigRows(this.device);

    if (this.isChanged) {
      nextRows.forEach(row => {
        const previousState = stateMap.get(row.name);
        if (previousState) {
          row.storageTarget = previousState.storageTarget || row.storageTarget;
          this.applyRowMode(row, previousState.mode);
        }
      });
    } else {
      this.intervalConfig = this.deviceProtocolService.buildDataIntervalConfig(this.device);
    }

    this.deviceSchemaText = snapshot.deviceSchemaText;
    this.appConfigText = snapshot.appConfigText;
    this.diffText = snapshot.diffText;
    this.deviceSchemaRows = snapshot.deviceSchemaRows;
    this.appSchemaRows = snapshot.appSchemaRows;
    this.appControlRows = snapshot.appControlRows;
    this.diffRows = snapshot.diffRows;
    this.localHistoryText = this.deviceProtocolService.buildLocalHistorySummary(this.device);
    this.rows = nextRows;
    this.updateFieldConfigText();

    if (resetBaseline || !this.baselineSignature) {
      this.resetChangedState();
    }
  }

  private bindDevice() {
    const nextDevice = this.dataService.device?.dict?.[this.id];
    if (!nextDevice) return;

    if (this.device === nextDevice) {
      this.refreshView();
      return;
    }

    if (this.deviceSub) {
      this.deviceSub.unsubscribe();
    }
    this.device = nextDevice;
    this.refreshView();
    this.deviceSub = this.device.subject?.subscribe(() => {
      this.refreshView();
    });

    this.deviceProtocolService.prepareDevice(this.device, true).then(() => {
      this.refreshView(true);
    });
  }

  private applyRowMode(row: DeviceDataConfigRow, mode: 'realtime' | 'normal' | 'storage') {
    row.mode = mode;
    row.realtime = mode === 'realtime';
    row.storage = mode === 'storage';
    if (row.storage && !row.storageTarget) {
      row.storageTarget = 'local';
    }
  }

  private updateFieldConfigText() {
    if (this.rows.length === 0) {
      this.fieldConfigText = '暂无可配置字段，等待设备上报数据。';
      return;
    }

    if (this.viewMode === 'compact') {
      this.fieldConfigText = JSON.stringify(this.rows.map(row => this.rowToDebugObject(row)));
      return;
    }

    if (this.viewMode === 'pretty') {
      this.fieldConfigText = JSON.stringify(this.rows.map(row => this.rowToDebugObject(row)), null, 2);
      return;
    }

    this.fieldConfigText = [
      '键名\t当前值\t单位\t值类型\t组件\t刷新档位',
      ...this.rows.map(row => [
        row.name,
        row.value,
        row.unit || '-',
        row.type,
        row.widgetType || '-',
        `${this.getRowModeLabel(row)}${row.mode === 'storage' ? `(${this.getStorageTargetLabel(row)})` : ''}`
      ].join('\t'))
    ].join('\n');
  }

  private rowToDebugObject(row: DeviceDataConfigRow) {
    return {
      键名: row.name,
      显示名: row.label,
      当前值: row.value,
      单位: row.unit || '-',
      值类型: row.type,
      组件: row.widgetType || '-',
      组件键名: row.widgetKey || '-',
      组件属性: row.propKey || '-',
      刷新档位: this.getRowModeLabel(row),
      存储位置: row.mode === 'storage' ? this.getStorageTargetLabel(row) : '-',
      mode: row.mode
    };
  }

  private currentSignature() {
    return JSON.stringify({
      intervalConfig: this.intervalConfig,
      rows: this.rows.map(row => ({
        name: row.name,
        mode: row.mode,
        storageTarget: row.storageTarget || null
      }))
    });
  }

  private resetChangedState() {
    this.baselineSignature = this.currentSignature();
    this.isChanged = false;
  }

  private syncChangedState() {
    this.intervalConfig.fullSnapshotSec = this.intervalConfig.normalSec;
    this.isChanged = this.currentSignature() !== this.baselineSignature;
  }

  private copyByTextarea(text: string) {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
  }
}
