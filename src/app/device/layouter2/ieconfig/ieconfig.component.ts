import { Component, ElementRef, Input, ViewChild } from '@angular/core';
import { Clipboard } from '@ionic-native/clipboard/ngx';
import { Subject } from 'rxjs';
import { stringify as zipsonStringify } from 'zipson';
import {
  packLayouterConfig,
  parseLayouterConfigText,
  utf8ByteLength
} from 'src/app/core/functions/layouter-config-codec';
import {
  LayouterDiffSummary,
  LayouterValidationResult,
  summarizeLayouterDiff,
  validateLayouterConfig
} from 'src/app/core/functions/layouter-config-validation';
import { DeviceActionConfigService } from 'src/app/core/services/device-action-config.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { NoticeService } from 'src/app/core/services/notice.service';

type IeconfigViewMode = 'table' | 'json' | 'zipson';

@Component({
  selector: 'layouter-ieconfig',
  templateUrl: './ieconfig.component.html',
  styleUrls: ['./ieconfig.component.scss'],
  providers: [Clipboard]
})
export class IeconfigComponent {
  @Input() device;
  @ViewChild('configTextarea') configTextarea: ElementRef<HTMLTextAreaElement>;

  viewMode: IeconfigViewMode = 'table';
  configData = '';
  draftConfig: any = null;
  previewError = '';
  previewStage = false;
  acceptedDraft = false;
  previewValidation: LayouterValidationResult = { errors: [], warnings: [] };
  previewDiff: LayouterDiffSummary = { added: [], removed: [], changed: [] };
  previewDevice: any = null;
  previewLayouterData = 'null';
  sourceBytes = 0;
  sourceFormat = '';
  saveBusy = false;
  private baselineCanonical = 'null';
  private baselineConfig: any = null;

  constructor(
    private clipboard: Clipboard,
    private deviceService: DeviceService,
    private noticeService: NoticeService,
    private deviceActionConfigService: DeviceActionConfigService
  ) { }

  ngOnInit() {
    this.exportData();
  }

  async importData(silent = false): Promise<boolean> {
    try {
      const importedConfig = this.readDraftFromEditor();
      this.setDraft(importedConfig, false);
      if (this.previewValidation.errors.length > 0) {
        this.previewError = '配置仍有错误，不能保存。';
        return false;
      }
      if (this.isChanged && !this.acceptedDraft) {
        this.previewError = '请先预览并确认本次修改。';
        this.beginPreview();
        return false;
      }

      const localConfig = this.clone(importedConfig);
      const serverConfig = localConfig == null
        ? null
        : this.deviceActionConfigService.stripActions(localConfig);
      const result = await this.deviceService.saveDeviceConfig(this.device, {
        layouter: serverConfig == null ? 'null' : JSON.stringify(serverConfig)
      });
      if (result) {
        if (localConfig == null) {
          this.device.data = this.device.data || {};
          this.device.data.layouterData = null;
          this.device.config.layouter = 'null';
        } else {
          this.deviceActionConfigService.writeLocalLayouter(this.device, localConfig);
          await this.deviceActionConfigService.cacheLocalLayouter(this.device, localConfig);
        }
        this.baselineConfig = this.clone(localConfig);
        this.draftConfig = this.clone(localConfig);
        this.baselineCanonical = this.canonical(localConfig);
        this.previewStage = false;
        this.acceptedDraft = false;
        this.previewError = '';
        this.sourceBytes = 0;
        this.sourceFormat = '';
        this.refreshDerivedState();
        this.renderEditor();
        if (!silent) this.noticeService.showToast('importSuccess');
      }
      return !!result;
    } catch (error) {
      if (!silent) this.noticeService.showToast('不是 JSON 或 Zipson');
      return false;
    }
  }

  async requestSave() {
    if (this.saveBusy) return;
    this.saveBusy = true;
    try {
    if (!this.isChanged) {
      this.noticeService.showToast('界面配置没有变化');
      return;
    }
    if (!this.acceptedDraft) {
      this.beginPreview();
      return;
    }
    const save = await this.noticeService.confirmAction('是否保存？', '是', '否');
    if (!save) return;
    const confirmed = await this.noticeService.confirmAction('确认保存？');
    if (confirmed) await this.importData();
    } finally {
      this.saveBusy = false;
    }
  }

  exportData() {
    let layouter = this.device.config.layouter;
    if (typeof layouter === 'string') {
      try {
        layouter = JSON.parse(layouter);
      } catch (error) {
        console.warn('ieconfig parse error', error);
        layouter = null;
      }
    }
    if (typeof layouter === 'undefined') layouter = null;

    this.baselineConfig = this.clone(layouter);
    this.draftConfig = this.clone(layouter);
    this.baselineCanonical = this.canonical(this.draftConfig);
    this.previewError = '';
    this.previewStage = false;
    this.acceptedDraft = false;
    this.sourceBytes = 0;
    this.sourceFormat = '';
    this.refreshDerivedState();
    this.renderEditor();
  }

  changeMode(mode: IeconfigViewMode) {
    if (mode === this.viewMode) return;
    try {
      this.setDraft(this.readDraftFromEditor(), false);
      this.previewError = '';
    } catch (error) {
      this.previewError = '当前文本无法解析，请修正后再切换格式。';
      return;
    }
    this.viewMode = mode;
    this.renderEditor();
  }

  onTextInput() {
    this.previewStage = false;
    this.acceptedDraft = false;
    try {
      this.setDraft(parseLayouterConfigText(this.configData).data, false);
      this.previewError = '';
    } catch (error) {
      this.previewError = '当前内容不是有效的 JSON 或 Zipson。';
      this.previewValidation = { errors: [], warnings: [] };
    }
    this.resizeTextarea();
  }

  async copy() {
    const text = this.viewMode === 'table' ? this.buildTableText() : this.configData;
    if (this.viewMode !== 'table') {
      const textarea = this.configTextarea?.nativeElement;
      textarea?.focus();
      textarea?.select();
    }
    try {
      await this.writeClipboardText(text);
      this.noticeService.showToast('copySuccess');
    } catch (error) {
      this.noticeService.showToast('复制失败');
    }
  }

  private async writeClipboardText(text: string): Promise<void> {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return;
      }
    } catch (_browserClipboardError) {
      // Browser clipboard permission may be unavailable in PWA or HTTP mode.
    }

    try {
      await this.clipboard.copy(text);
      return;
    } catch (_nativeClipboardError) {
      // Fall through to the selected-text copy path used by older browsers.
    }

    if (typeof document === 'undefined' || typeof document.execCommand !== 'function') {
      throw new Error('clipboard unavailable');
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'readonly');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    if (!copied) throw new Error('copy command rejected');
  }

  async pasteAndPreview() {
    try {
      let text = '';
      if (navigator?.clipboard?.readText) text = await navigator.clipboard.readText();
      else text = await this.clipboard.paste();

      if (!String(text || '').trim()) {
        this.previewError = '剪贴板为空，请先复制 JSON 或 Zipson 配置。';
        return;
      }

      const parsed = parseLayouterConfigText(text);
      this.sourceBytes = utf8ByteLength(text);
      this.sourceFormat = parsed.format === 'json' ? 'JSON' : 'Zipson';
      this.setDraft(parsed.data, true);
      this.viewMode = 'table';
      this.previewError = this.previewValidation.errors.length > 0
        ? '配置校验未通过，请返回修改。'
        : '';
      this.previewStage = true;
      this.acceptedDraft = false;
      this.renderEditor();
    } catch (error) {
      this.viewMode = 'json';
      this.renderEditor();
      this.previewError = '无法自动读取剪贴板，或内容不是有效的 JSON/Zipson。请在下方文本框全选后手工粘贴，再点“预览修改”。';
      this.noticeService.showToast('请在文本框中手工粘贴 JSON 或 Zipson');
    }
  }

  beginPreview() {
    try {
      this.setDraft(this.readDraftFromEditor(), true);
      this.previewStage = true;
      this.acceptedDraft = false;
      this.previewError = this.previewValidation.errors.length > 0
        ? '配置校验未通过，请返回修改。'
        : '';
    } catch (error) {
      this.previewError = '当前内容不是有效的 JSON 或 Zipson。';
    }
  }

  confirmPreview() {
    if (this.previewValidation.errors.length > 0) return;
    this.previewStage = false;
    this.acceptedDraft = true;
    this.previewError = '';
  }

  returnToEdit() {
    this.previewStage = false;
    this.acceptedDraft = false;
    if (this.viewMode === 'table') this.viewMode = this.sourceFormat === 'Zipson' ? 'zipson' : 'json';
    this.renderEditor();
  }

  cancelPreview() {
    this.draftConfig = this.clone(this.baselineConfig);
    this.previewStage = false;
    this.acceptedDraft = false;
    this.previewError = '';
    this.sourceBytes = 0;
    this.sourceFormat = '';
    this.refreshDerivedState();
    this.renderEditor();
  }

  get isChanged() {
    try {
      return this.canonical(this.readDraftFromEditor()) !== this.baselineCanonical;
    } catch (error) {
      return true;
    }
  }

  get showVisualPreview() {
    return (this.previewStage || this.acceptedDraft)
      && this.previewValidation.errors.length === 0
      && this.draftConfig != null;
  }

  get tableRows() {
    const dashboard = Array.isArray(this.draftConfig?.dashboard) ? this.draftConfig.dashboard : [];
    return dashboard.map((widget, index) => ({
      index: index + 1,
      type: this.widgetTypeText(widget?.type),
      key: String(widget?.key || '-'),
      title: String(widget?.t0 || widget?.tex || widget?.text || '-'),
      layout: `${Number(widget?.cols || 1)}×${Number(widget?.rows || 1)} @ ${Number(widget?.x || 0)},${Number(widget?.y || 0)}`
    }));
  }

  get detailRows() {
    const rows: Array<{ group: string; path: string; label: string; value: string; type: string }> = [];
    this.appendDetailRows(rows, '全局配置', 'config', this.draftConfig?.config);

    const dashboard = Array.isArray(this.draftConfig?.dashboard) ? this.draftConfig.dashboard : [];
    dashboard.forEach((widget, index) => {
      const key = String(widget?.key || index + 1);
      this.appendDetailRows(rows, `组件 ${index + 1} · ${key}`, `dashboard[${index}]`, widget);
    });

    const actions = Array.isArray(this.draftConfig?.actions) ? this.draftConfig.actions : [];
    actions.forEach((action, index) => {
      this.appendDetailRows(rows, `动作 ${index + 1}`, `actions[${index}]`, action);
    });

    const triggers = Array.isArray(this.draftConfig?.triggers) ? this.draftConfig.triggers : [];
    triggers.forEach((trigger, index) => {
      this.appendDetailRows(rows, `触发器 ${index + 1}`, `triggers[${index}]`, trigger);
    });

    this.appendDetailRows(rows, '实时字段', 'rt', this.draftConfig?.rt);
    return rows;
  }

  get previewSummary() {
    const dashboard = Array.isArray(this.draftConfig?.dashboard) ? this.draftConfig.dashboard : [];
    const actions = Array.isArray(this.draftConfig?.actions) ? this.draftConfig.actions : [];
    const triggers = Array.isArray(this.draftConfig?.triggers) ? this.draftConfig.triggers : [];
    return {
      version: String(this.draftConfig?.version || '-'),
      widgets: dashboard.length,
      actions: actions.length,
      triggers: triggers.length
    };
  }

  get sizeSummary() {
    try {
      const json = JSON.stringify(this.draftConfig);
      const zipson = zipsonStringify(this.draftConfig);
      const wire = packLayouterConfig(this.draftConfig);
      return {
        json: this.formatBytes(utf8ByteLength(json)),
        zipson: this.formatBytes(utf8ByteLength(zipson)),
        wire: this.formatBytes(wire.layouterBytes),
        source: this.sourceBytes > 0 ? this.formatBytes(this.sourceBytes) : '-'
      };
    } catch (error) {
      return { json: '-', zipson: '-', wire: '-', source: '-' };
    }
  }

  private setDraft(value: any, updatePreviewDevice: boolean) {
    this.draftConfig = this.clone(value);
    this.refreshDerivedState();
    if (updatePreviewDevice) this.buildPreviewDevice();
  }

  private refreshDerivedState() {
    this.previewValidation = validateLayouterConfig(this.draftConfig);
    this.previewDiff = summarizeLayouterDiff(this.baselineConfig, this.draftConfig);
  }

  private buildPreviewDevice() {
    if (this.previewValidation.errors.length > 0 || this.draftConfig == null) {
      this.previewDevice = null;
      this.previewLayouterData = 'null';
      return;
    }
    const config = this.clone(this.device?.config || {});
    const data = this.safeClone(this.device?.data || {});
    const storage = this.safeClone(this.device?.storage || {});
    this.previewLayouterData = JSON.stringify(this.draftConfig);
    config.layouter = this.previewLayouterData;
    data.layouterData = this.clone(this.draftConfig);
    this.previewDevice = {
      ...this.device,
      config,
      data,
      storage,
      subject: new Subject<any>()
    };
  }

  private readDraftFromEditor() {
    if (this.viewMode === 'table') return this.clone(this.draftConfig);
    return parseLayouterConfigText(this.configData).data;
  }

  private renderEditor() {
    if (this.viewMode === 'json') this.configData = JSON.stringify(this.draftConfig, null, 2);
    else if (this.viewMode === 'zipson') this.configData = zipsonStringify(this.draftConfig);
    else this.configData = '';
    this.resizeTextarea();
  }

  private resizeTextarea() {
    setTimeout(() => {
      const textarea = this.configTextarea?.nativeElement;
      if (!textarea) return;
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.max(220, textarea.scrollHeight + 2)}px`;
    }, 0);
  }

  private buildTableText() {
    const lines = [
      `界面版本\t${this.previewSummary.version}`,
      `组件数量\t${this.previewSummary.widgets}`,
      `动作数量\t${this.previewSummary.actions}`,
      `触发器数量\t${this.previewSummary.triggers}`,
      `JSON 大小\t${this.sizeSummary.json}`,
      `Zipson 大小\t${this.sizeSummary.zipson}`,
      `线上压缩大小\t${this.sizeSummary.wire}`,
      '',
      '分组\t路径\t中文字段\t当前值\t类型'
    ];
    this.detailRows.forEach(row => {
      lines.push(`${row.group}\t${row.path}\t${row.label}\t${row.value}\t${row.type}`);
    });
    return lines.join('\n');
  }

  private appendDetailRows(
    rows: Array<{ group: string; path: string; label: string; value: string; type: string }>,
    group: string,
    path: string,
    value: any
  ) {
    if (typeof value === 'undefined') return;
    if (value == null || typeof value !== 'object') {
      rows.push({ group, path, label: this.fieldLabel(path.split('.').pop() || path), value: this.displayValue(value), type: this.valueType(value) });
      return;
    }
    if (Array.isArray(value)) {
      if (value.length === 0) {
        rows.push({ group, path, label: this.fieldLabel(path.split('.').pop() || path), value: '[]', type: '数组' });
        return;
      }
      value.forEach((item, index) => this.appendDetailRows(rows, group, `${path}[${index}]`, item));
      return;
    }
    const keys = Object.keys(value);
    if (keys.length === 0) {
      rows.push({ group, path, label: this.fieldLabel(path.split('.').pop() || path), value: '{}', type: '对象' });
      return;
    }
    keys.forEach(key => this.appendDetailRows(rows, group, `${path}.${key}`, value[key]));
  }

  private fieldLabel(key: string) {
    const normalized = key.replace(/\[\d+\]$/, '');
    const labels: Record<string, string> = {
      config: '全局配置', headerColor: '标题颜色', headerStyle: '标题样式', background: '背景',
      img: '图片/序号', isFull: '全屏背景', type: '组件类型', key: '组件键名', x: '横向位置',
      y: '纵向位置', cols: '宽度格数', rows: '高度格数', bg: '背景样式', lstyle: '组件样式',
      ico: '图标', clr: '颜色', t0: '主文字', t1: '副文字', t2: '第三行文字', mode: '模式',
      min: '最小值', max: '最大值', uni: '单位', size: '字号', speech: '语音命令', rt: '实时字段',
      sty: '样式', sty1: '样式一', sty2: '样式二', clr1: '颜色一', clr2: '颜色二', list: '列表',
      series: '图表数据', url: '资源地址', text: '显示文字', color: '数据颜色', cmd: '发送命令',
      kind: '动作类型', step: '步进', source: '触发来源', source_zh: '来源名称', state: '状态',
      state_zh: '状态名称', api: '地图服务', mapKey: '地图密钥', zoom: '地图级别', inputMode: '输入模式',
      value: '默认值', cus: '自定义键值'
    };
    return labels[normalized] || normalized;
  }

  private displayValue(value: any) {
    if (value === null) return 'null';
    if (typeof value === 'string') return value || '（空）';
    return JSON.stringify(value);
  }

  private valueType(value: any) {
    if (value === null) return '空值';
    if (Array.isArray(value)) return '数组';
    const labels: Record<string, string> = {
      string: '文本', number: '数值', boolean: '布尔', object: '对象'
    };
    return labels[typeof value] || typeof value;
  }

  private widgetTypeText(type: any) {
    const labels: Record<string, string> = {
      btn: '按钮', ran: '滑块', num: '数值', tex: '文本', inp: '输入框',
      joy: '摇杆', col: '调色盘', img: '网络图片', cha: '图表', map: '地图',
      deb: '调试', tim: '定时快捷键', vid: '视频', tab: '选项卡'
    };
    return labels[String(type || '')] || String(type || '未知组件');
  }

  private formatBytes(bytes: number) {
    if (!Number.isFinite(bytes)) return '-';
    if (bytes < 1024) return `${bytes} B`;
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  private canonical(value: any) {
    return JSON.stringify(value == null ? null : value);
  }

  private clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value == null ? null : value));
  }

  private safeClone<T>(value: T): T {
    try {
      return this.clone(value);
    } catch (error) {
      return {} as T;
    }
  }
}
