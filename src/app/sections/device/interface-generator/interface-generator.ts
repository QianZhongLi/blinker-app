import { Component, Input, OnChanges, SimpleChanges } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { ModalController } from '@ionic/angular';
import { Subscription } from 'rxjs';
import { DataService } from 'src/app/core/services/data.service';
import {
  DeviceProtocolService,
  WidgetRecommendation
} from 'src/app/core/services/device-protocol.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { NoticeService } from 'src/app/core/services/notice.service';
import { WidgetEditor } from 'src/app/device/layouter2/widget-editor/widget-editor';
import { parseLayouterConfigText } from 'src/app/core/functions/layouter-config-codec';
import { HttpClient, HttpHeaders } from '@angular/common/http';

@Component({
  selector: 'page-interface-generator',
  templateUrl: 'interface-generator.html',
  styleUrls: ['interface-generator.scss']
})
export class InterfaceGeneratorPage implements OnChanges {
  @Input() embedded = false;
  @Input() deviceInput: any;
  @Input() deviceId = '';
  @Input() initialMode: 'recommended' | 'ai' = 'recommended';
  id = '';
  device: any;
  mode: 'recommended' | 'ai' = 'recommended';
  recommendations: WidgetRecommendation[] = [];
  selectedVariants: Record<string, number> = {};
  aiResultText = '';
  aiPrompt = '';
  aiEndpoint = '';
  aiRequesting = false;
  aiPreviewLayout: any = null;
  aiValidationErrors: string[] = [];
  aiChangeSummary = '';
  private aiPreviewSource = '';
  private loaderSub: Subscription;
  private deviceSub: Subscription;
  private holdTimer: any;
  private holdTriggered = false;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private dataService: DataService,
    public deviceService: DeviceService,
    private protocol: DeviceProtocolService,
    private modalController: ModalController,
    private noticeService: NoticeService,
    private http: HttpClient
  ) { }

  ngOnInit() {
    this.mode = this.initialMode;
    this.aiEndpoint = localStorage.getItem('blinker.localAiEndpoint') || '';
    if (this.embedded) {
      this.id = this.deviceId || this.resolveDeviceId(this.deviceInput);
      void this.bindProvidedDevice(this.deviceInput);
      return;
    }
    this.id = this.route.snapshot.params['id'];
    this.loaderSub = this.dataService.userDataLoader.subscribe(loaded => {
      if (loaded) void this.bindDevice();
    });
    void this.bindDevice();
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes.initialMode && this.initialMode) {
      this.mode = this.initialMode;
    }
    if (!this.embedded || !changes.deviceInput || !this.deviceInput) return;
    this.id = this.deviceId || this.resolveDeviceId(this.deviceInput);
    void this.bindProvidedDevice(this.deviceInput);
  }

  ngOnDestroy() {
    this.clearHold();
    this.loaderSub?.unsubscribe();
    this.deviceSub?.unsubscribe();
  }

  ionViewWillEnter() {
    this.holdTriggered = false;
    this.refreshRecommendations();
  }

  selectedWidget(item: WidgetRecommendation) {
    const index = this.selectedVariants[item.id] || 0;
    return item.widgets[index] || item.widgets[0];
  }

  previewWidth(item: WidgetRecommendation): string {
    const cols = Math.max(1, Math.min(8, Number(this.selectedWidget(item)?.cols) || 4));
    return `${cols * 12.5}%`;
  }

  previewMaxWidth(item: WidgetRecommendation): string {
    const cols = Math.max(1, Math.min(8, Number(this.selectedWidget(item)?.cols) || 4));
    return `${cols * 48.75}px`;
  }

  previewAspectRatio(item: WidgetRecommendation): string {
    const widget = this.selectedWidget(item) || {};
    const cols = Math.max(1, Math.min(8, Number(widget.cols) || 4));
    const rows = Math.max(1, Math.min(8, Number(widget.rows) || 2));
    return `${cols} / ${rows}`;
  }

  selectVariant(item: WidgetRecommendation, index: number) {
    this.selectedVariants[item.id] = index;
  }

  async editRecommendation(item: WidgetRecommendation) {
    const modal = await this.modalController.create({
      component: WidgetEditor,
      componentProps: {
        widget: this.selectedWidget(item),
        device: this.device
      }
    });
    await modal.present();
  }

  startHold(item: WidgetRecommendation, event: PointerEvent) {
    this.clearHold();
    this.holdTriggered = false;
    const pointer = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      offsetX: event.offsetX,
      offsetY: event.offsetY
    };
    this.holdTimer = setTimeout(() => {
      this.holdTriggered = true;
      this.addRecommendation(item, true, pointer);
    }, 450);
  }

  clearHold() {
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = null;
  }

  handlePreviewClick(item: WidgetRecommendation, event: MouseEvent) {
    if (this.holdTriggered) {
      event.preventDefault();
      event.stopPropagation();
      this.holdTriggered = false;
      return;
    }
    void this.editRecommendation(item);
  }

  addRecommendation(
    item: WidgetRecommendation,
    awaitRelease = false,
    pointer?: { pointerId: number; pointerType: string; offsetX: number; offsetY: number }
  ) {
    this.clearHold();
    const variant = this.selectedVariants[item.id] || 0;
    const queued = this.protocol.queueRecommendedWidget(
      this.device,
      item.id,
      variant,
      this.selectedWidget(item),
      {
        awaitRelease,
        pointerId: pointer?.pointerId,
        pointerType: pointer?.pointerType,
        pointerOffset: pointer ? { x: pointer.offsetX, y: pointer.offsetY } : undefined,
        returnUrl: this.placementReturnUrl()
      }
    );
    if (!queued) {
      this.noticeService.showToast('该组件已存在或设备 schema 已更新');
      this.refreshRecommendations();
      return;
    }
    if (awaitRelease) {
      this.forwardPointerRelease(pointer?.pointerId);
    }
    this.router.navigate(['/device', this.id], {
      queryParams: { generated: item.key, placement: awaitRelease ? 'drag' : 'command' }
    });
  }

  addAllRecommendations() {
    this.clearHold();
    const placements = this.recommendations.map(item => ({
      recommendationId: item.id,
      variantIndex: this.selectedVariants[item.id] || 0,
      widget: this.selectedWidget(item)
    }));
    const queued = this.protocol.queueRecommendedWidgets(this.device, placements, {
      returnUrl: this.placementReturnUrl()
    });
    if (!queued) {
      this.noticeService.showToast('没有可放置的推荐组件');
      this.refreshRecommendations();
      return;
    }
    this.router.navigate(['/device', this.id], {
      queryParams: { generated: 'all', placement: 'batch' }
    });
  }

  private forwardPointerRelease(pointerId?: number) {
    const finish = (event: PointerEvent) => {
      if (typeof pointerId === 'number' && event.pointerId !== pointerId) return;
      cleanup();
      this.protocol.releaseRecommendedWidgetPlacement(this.device);
    };
    const cleanup = () => {
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      window.clearTimeout(timeout);
    };
    const timeout = window.setTimeout(cleanup, 15000);
    window.addEventListener('pointerup', finish, true);
    // Route changes may surface as pointercancel on mobile; it still means the
    // user has stopped holding and should place the preview at the safe bottom.
    window.addEventListener('pointercancel', finish, true);
  }

  async copyAiPrompt() {
    try {
      await navigator.clipboard.writeText(this.aiPrompt);
      this.noticeService.showToast('规划请求已复制');
    } catch (error) {
      this.noticeService.showToast('复制失败，请手动选择文本');
    }
  }

  async requestAiLayout() {
    const endpoint = this.aiEndpoint.trim();
    if (!this.isPrivateAiEndpoint(endpoint)) {
      this.noticeService.showToast('仅支持本机或局域网 AI 地址');
      return;
    }
    localStorage.setItem('blinker.localAiEndpoint', endpoint);
    this.aiRequesting = true;
    this.clearAiPreview();
    try {
      const response: any = await this.http.post(endpoint, {
        input: JSON.parse(this.aiPrompt),
        responseFormat: 'layouter2-json'
      }, {
        headers: new HttpHeaders({ 'X-Blinker-No-Auth': '1' })
      }).toPromise();
      const output = response?.data?.layout
        ?? response?.layout
        ?? response?.output
        ?? response?.content
        ?? response?.data
        ?? response;
      this.aiResultText = typeof output === 'string'
        ? output
        : JSON.stringify(output, null, 2);
      this.prepareAiPreview();
    } catch (error) {
      console.warn('local AI layout request failed', error);
      this.noticeService.showToast('本地 AI 请求失败');
    } finally {
      this.aiRequesting = false;
    }
  }

  prepareAiPreview() {
    let layout: any;
    try {
      layout = parseLayouterConfigText(this.aiResultText).data;
      if (!layout || !Array.isArray(layout.dashboard)) throw new Error('dashboard missing');
    } catch (error) {
      this.noticeService.showToast('AI 返回内容不是有效的界面 JSON 或 Zipson');
      this.clearAiPreview();
      return;
    }

    this.aiValidationErrors = this.validateAiLayout(layout);
    if (this.aiValidationErrors.length > 0) {
      this.aiPreviewLayout = null;
      this.aiPreviewSource = '';
      this.noticeService.showToast(`界面校验发现 ${this.aiValidationErrors.length} 项问题`);
      return;
    }

    this.aiPreviewLayout = layout;
    this.aiPreviewSource = this.aiResultText;
    this.aiChangeSummary = this.describeAiChanges(layout);
  }

  clearAiPreview() {
    this.aiPreviewLayout = null;
    this.aiPreviewSource = '';
    this.aiValidationErrors = [];
    this.aiChangeSummary = '';
  }

  async applyAiLayout() {
    if (!this.aiPreviewLayout || this.aiPreviewSource !== this.aiResultText) {
      this.prepareAiPreview();
      if (!this.aiPreviewLayout) return;
    }
    const layout = this.aiPreviewLayout;

    const shouldApply = await this.noticeService.confirmAction('替换当前界面？', '确认', '取消');
    if (!shouldApply) return;

    this.device.data = this.device.data || {};
    this.device.data.layouterData = layout;
    this.device.config.layouter = JSON.stringify(layout);
    const saved = await this.deviceService.saveDeviceConfig(this.device, {
      layouter: JSON.stringify(layout)
    });
    if (!saved) {
      this.noticeService.showToast('界面保存失败');
      return;
    }
    this.router.navigate(['/device', this.id]);
  }

  private validateAiLayout(layout: any): string[] {
    const errors: string[] = [];
    const dashboard = layout.dashboard;
    const allowedTypes = new Set(['tex', 'btn', 'num', 'ran', 'col', 'joy', 'deb', 'cha', 'map', 'vid', 'inp', 'img', 'tim', 'tab']);
    const allowedKeys = this.getAllowedAiKeys();
    if (dashboard.length > 256) errors.push('组件数量超过 256');

    const occupied: Array<{ key: string; x: number; y: number; cols: number; rows: number }> = [];
    const seenKeys = new Set<string>();
    dashboard.forEach((widget: any, index: number) => {
      const label = `组件 ${index + 1}`;
      if (!widget || typeof widget !== 'object' || Array.isArray(widget)) {
        errors.push(`${label} 不是对象`);
        return;
      }
      if (!allowedTypes.has(widget.type)) errors.push(`${label} 类型无效`);
      const key = String(widget.key || '').trim();
      if (!key) errors.push(`${label} 缺少键名`);
      if (key && seenKeys.has(key)) errors.push(`${label} 重复使用键名 ${key}`);
      if (key) seenKeys.add(key);
      if (key && !allowedKeys.has(key)) errors.push(`${label} 使用设备 schema 中不存在的键名 ${key}`);
      const x = Number(widget.x);
      const y = Number(widget.y);
      const cols = Number(widget.cols);
      const rows = Number(widget.rows);
      if (![x, y, cols, rows].every(Number.isInteger)
        || x < 0 || y < 0 || cols < 1 || rows < 1
        || cols > 8 || rows > 8 || x + cols > 8 || y > 200) {
        errors.push(`${label} 超出 8 列布局边界`);
        return;
      }
      const overlap = occupied.find(rect => (
        x < rect.x + rect.cols
        && x + cols > rect.x
        && y < rect.y + rect.rows
        && y + rows > rect.y
      ));
      if (overlap) errors.push(`${label} 与 ${overlap.key} 重叠`);
      occupied.push({ key: key || label, x, y, cols, rows });
      if (this.containsDangerousUrl(widget)) errors.push(`${label} 包含不安全 URL`);
    });

    const actions = Array.isArray(layout.actions) ? layout.actions : [];
    actions.forEach((action: any, index: number) => {
      const command = action && action.cmd;
      if (!command || typeof command !== 'object' || Array.isArray(command)) {
        errors.push(`动作 ${index + 1} 缺少 cmd 对象`);
        return;
      }
      Object.keys(command).forEach(key => {
        if (!allowedKeys.has(key)) errors.push(`动作 ${index + 1} 使用未知键名 ${key}`);
      });
    });
    const triggers = Array.isArray(layout.triggers) ? layout.triggers : [];
    triggers.forEach((trigger: any, index: number) => {
      const source = String(trigger?.source || '').trim();
      if (source && !allowedKeys.has(source)) errors.push(`触发器 ${index + 1} 使用未知键名 ${source}`);
    });
    if (this.containsDangerousUrl(layout.config)) errors.push('全局配置包含不安全 URL');
    return Array.from(new Set(errors)).slice(0, 30);
  }

  private getAllowedAiKeys(): Set<string> {
    const keys = new Set<string>(['get', 'switch', 'debug']);
    const current = this.device?.data?.layouterData || this.safeParse(this.device?.config?.layouter);
    (current?.dashboard || []).forEach(widget => {
      if (widget?.key) keys.add(String(widget.key));
    });
    const schema = this.protocol.getCachedSchema(this.device);
    (schema?.properties || []).forEach(property => {
      const key = property.widgetKey || String(property.name || '').split('.')[0];
      if (key) keys.add(String(key));
    });
    return keys;
  }

  private containsDangerousUrl(value: any): boolean {
    if (typeof value === 'string') {
      return /^\s*(javascript:|file:|data:text\/html)/i.test(value);
    }
    if (Array.isArray(value)) return value.some(item => this.containsDangerousUrl(item));
    if (!value || typeof value !== 'object') return false;
    return Object.keys(value).some(key => this.containsDangerousUrl(value[key]));
  }

  private describeAiChanges(layout: any): string {
    const current = this.device?.data?.layouterData || this.safeParse(this.device?.config?.layouter) || { dashboard: [] };
    const currentByKey = new Map((current.dashboard || []).map(widget => [String(widget.key), widget]));
    const nextByKey = new Map((layout.dashboard || []).map(widget => [String(widget.key), widget]));
    const added = Array.from(nextByKey.keys()).filter(key => !currentByKey.has(key));
    const removed = Array.from(currentByKey.keys()).filter(key => !nextByKey.has(key));
    let moved = 0;
    nextByKey.forEach((widget: any, key: string) => {
      const before: any = currentByKey.get(key);
      if (before && ['x', 'y', 'cols', 'rows'].some(prop => before[prop] !== widget[prop])) moved += 1;
    });
    return `新增 ${added.length}，移除 ${removed.length}，移动或缩放 ${moved}，共 ${nextByKey.size} 个组件`;
  }

  private isPrivateAiEndpoint(value: string): boolean {
    try {
      const url = new URL(value);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
      const host = url.hostname.toLowerCase();
      if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local')) return true;
      if (/^10\./.test(host) || /^192\.168\./.test(host)) return true;
      const match = /^172\.(\d+)\./.exec(host);
      return !!match && Number(match[1]) >= 16 && Number(match[1]) <= 31;
    } catch (error) {
      return false;
    }
  }

  private async bindDevice() {
    const device = this.dataService.device?.dict?.[this.id];
    if (!device || device === this.device) return;
    this.device = device;
    this.deviceSub?.unsubscribe();
    this.deviceSub = this.device.subject?.subscribe(() => this.refreshRecommendations());

    const loadedConfig = await this.deviceService.loadDeviceConfig(device);
    if (this.device !== device) return;
    if (loadedConfig && typeof loadedConfig === 'object') {
      device.config = device.config || {} as any;
      Object.assign(device.config, loadedConfig);
    }
    await this.protocol.prepareDevice(device);
    if (this.device === device) this.refreshRecommendations();
  }

  private async bindProvidedDevice(device: any) {
    if (!device) return;
    if (device !== this.device) {
      this.deviceSub?.unsubscribe();
      this.device = device;
      this.deviceSub = this.device.subject?.subscribe(() => this.refreshRecommendations());
    }
    await this.protocol.prepareDevice(device);
    if (this.device === device) this.refreshRecommendations();
  }

  private resolveDeviceId(device: any): string {
    return String(device?.id || device?.deviceName || device?.config?.deviceName || '');
  }

  private placementReturnUrl(): string {
    return this.embedded
      ? `/device-manager/${this.id}/ieconfig?section=recommended`
      : `/device-manager/${this.id}/interface-generator`;
  }

  private refreshRecommendations() {
    if (!this.device) return;
    this.recommendations = this.protocol.getWidgetRecommendations(this.device);
    this.aiPrompt = this.buildAiPrompt();
  }

  private buildAiPrompt(): string {
    if (!this.device) return '';
    const schema = this.protocol.getCachedSchema(this.device);
    const current = this.device?.data?.layouterData
      || this.safeParse(this.device?.config?.layouter)
      || { version: '2.0.0', dashboard: [] };
    return JSON.stringify({
      task: '按《界面配置给本地AI的设计与提示协议》规划 Blinker Layouter2 界面',
      deviceName: this.device?.config?.customName || this.id,
      schema,
      candidateFields: this.recommendations.map(item => ({
        key: item.key,
        fieldName: item.fieldName,
        title: item.title,
        reason: item.reason,
        widgetTypes: item.widgets.map(widget => widget.type)
      })),
      currentLayout: current,
      viewport: {
        columns: 8,
        width: typeof window === 'undefined' ? 390 : window.innerWidth,
        height: typeof window === 'undefined' ? 844 : window.innerHeight
      },
      preferences: {
        style: 'quiet-operational',
        caseId: localStorage.getItem('blinker.localAiCaseId') || 'default'
      },
      output: '只返回完整、可解析的 Layouter2 JSON，不要 Markdown 代码围栏'
    }, null, 2);
  }

  private safeParse(value: any) {
    try {
      return typeof value === 'string' ? parseLayouterConfigText(value).data : value;
    } catch (error) {
      return null;
    }
  }
}
