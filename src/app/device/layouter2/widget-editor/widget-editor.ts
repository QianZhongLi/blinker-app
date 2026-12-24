import { Component, ChangeDetectorRef, ViewChildren, QueryList, ElementRef, Renderer2, Input } from '@angular/core';
import { ModalController, Platform, NavController } from '@ionic/angular';
import { styleList } from '../widgets/config';
import { LayouterService } from '../../layouter.service';
import { IconListPage } from 'src/app/core/pages/icon-list/icon-list';
import { BlinkerDevice } from 'src/app/core/model/device.model';
import { arrayRemove } from 'src/app/core/functions/func';
import { DeviceService } from 'src/app/core/services/device.service';
import { NoticeService } from 'src/app/core/services/notice.service';
import { DeviceProtocolService } from 'src/app/core/services/device-protocol.service';
import { environment } from 'src/environments/environment';
import { widgetValuesEqual } from '../layouter2-selection';

@Component({
  selector: 'widget-editor',
  templateUrl: 'widget-editor.html',
  styleUrls: ['widget-editor.scss']
})
export class WidgetEditor {

  @Input() widget;
  @Input() device: BlinkerDevice;
  @Input() batchWidgets: any[] = [];
  @Input() batchCommonKeys: string[] = [];
  applyTransparentToAll = false;
  chartStorageDialogOpen = false;
  chartStorageDialogTarget: 'local' | 'cloud' | 'both' = 'local';
  chartStorageApplyLocalForSession = false;
  private preferLocalChartStorageForThisEdit = false;
  private pendingChartStorageSeries: any = null;
  private pendingChartStorageValue = '';
  private batchBaseline: any = null;
  private styleDragging = false;
  private styleDragStartX = 0;
  private styleDragScrollLeft = 0;
  readonly chartColors = [
    { name: '蓝色', value: '#389BEE' },
    { name: '绿色', value: '#00A90C' },
    { name: '黄色', value: '#F4C430' },
    { name: '橙色', value: '#FF9F1C' },
    { name: '红色', value: '#F31C24' },
    { name: '紫色', value: '#641AE6' },
    { name: '黑色', value: '#333333' },
    { name: '白色', value: '#FFFFFF' }
  ];

  get widgets() {
    return styleList[this.widget.type]
  }

  get isBatchMode() {
    return Array.isArray(this.batchWidgets) && this.batchWidgets.length > 1;
  }

  get editorTitle() {
    return this.isBatchMode ? `批量编辑 ${this.batchWidgets.length} 个组件` : '组件编辑';
  }

  batchPropertyLocked(...keys: string[]) {
    if (!this.isBatchMode) return false;
    return keys.some(key => key === 'key');
  }

  batchPropertyMixed(...keys: string[]) {
    if (!this.isBatchMode) return false;
    return keys.some(key => this.batchWidgets.some(
      target => !widgetValuesEqual(this.batchWidgets[0]?.[key], target?.[key])
    ));
  }

  get layouterData() {
    return this.device.data.layouterData
  }

  @ViewChildren('widgetItem') widgetItems: QueryList<ElementRef>;

  constructor(
    public changeDetectorRef: ChangeDetectorRef,
    public modalCtrl: ModalController,
    public renderer: Renderer2,
    public platform: Platform,
    private LayouterService: LayouterService,
    private deviceService: DeviceService,
    private noticeService: NoticeService,
    private deviceProtocolService: DeviceProtocolService,
    private navCtrl: NavController
  ) { }

  ngOnInit() {
    this.normalizeChartSeries();
    this.normalizeImageList();
    if (this.widget.type === 'btn' && typeof this.widget.mode === 'undefined') {
      this.widget.mode = 1;
    }
    if (this.widget.type === 'map') {
      this.widget.api = this.widget.api || 'amap';
      this.widget.mapKey = this.widget.mapKey || environment.amapKey || '';
    }
    if (this.widget.type === 'inp') {
      if (/^输入\d+$/.test(String(this.widget.t0 || '').trim())) {
        this.widget.t0 = '';
      }
      this.widget.inputMode = this.widget.inputMode || 'text';
      this.widget.min = Number.isFinite(Number(this.widget.min)) ? Number(this.widget.min) : 0;
      this.widget.max = Number.isFinite(Number(this.widget.max)) ? Number(this.widget.max) : 100;
      this.widget.step = Number.isFinite(Number(this.widget.step)) && Number(this.widget.step) > 0
        ? Number(this.widget.step)
        : 1;
    }
    if (this.isBatchMode) this.batchBaseline = this.cloneValue(this.widget);
  }

  ngAfterViewInit() {
    if (this.platform.is('android')) {
      this.listenKeyboard();
    }
    setTimeout(() => {
      this.resize();
    }, 100);
  }

  //动态调整demo组件的尺寸
  resize() {
    let i = 0;
    for (let item of this.widgetItems.toArray()) {
      let cols = styleList[this.widget.type][i].cols;
      let rows = styleList[this.widget.type][i].rows;
      let width = cols * this.LayouterService.gridLength + ((cols - 1) * this.LayouterService.gridMargin);
      let height = (rows * this.LayouterService.gridLength) + ((rows - 1) * this.LayouterService.gridMargin);
      this.renderer.setStyle(item.nativeElement, 'width', `${width}px`);
      this.renderer.setStyle(item.nativeElement, 'height', `${height}px`);
      i++;
      this.changeDetectorRef.detectChanges();
    }
  }

  inputChange() {
    this.changeDetectorRef.detectChanges();
  }

  async save() {
    // this.saveRealtime()
    this.syncLegacyChartFields();
    if (this.applyTransparentToAll && this.widget.bg === 2) {
      this.applyBackgroundToAll(2);
    }
    if (this.isBatchMode && !await this.applyBatchChanges()) return;
    this.LayouterService.changeWidget();
    (await this.modalCtrl.getTop()).dismiss()
  }

  async delete() {
    if (this.isBatchMode) return;
    this.LayouterService.delWidget(this.widget);
    (await this.modalCtrl.getTop()).dismiss()
  }

  private async applyBatchChanges(): Promise<boolean> {
    if (!this.batchBaseline) return true;
    const immutableKeys = new Set([
      'key',
      'type',
      'x',
      'y',
      'layerIndex',
      'dragEnabled',
      'resizeEnabled'
    ]);
    const changedKeys = Object.keys(this.widget)
      .filter(key => (
        !immutableKeys.has(key)
        && !widgetValuesEqual(this.batchBaseline[key], this.widget[key])
      ));
    const mixedChangedKeys = changedKeys.filter(key => this.batchPropertyMixed(key));
    if (mixedChangedKeys.length > 0) {
      const confirmed = await this.noticeService.confirmAction(
        `这些属性原值不一致：${mixedChangedKeys.join('、')}。是否将新值应用到全部 ${this.batchWidgets.length} 个组件？`,
        '应用到全部',
        '继续编辑'
      );
      if (!confirmed) return false;
    }
    this.batchWidgets.forEach(target => {
      changedKeys.forEach(key => {
        target[key] = this.cloneValue(this.widget[key]);
      });
    });
    return true;
  }

  private cloneValue<T>(value: T): T {
    if (typeof value === 'undefined') return value;
    return JSON.parse(JSON.stringify(value));
  }

  async close() {
    (await this.modalCtrl.getTop()).dismiss()
  }

  changeStyle(lstyle) {
    this.widget["lstyle"] = lstyle;
    this.widget.cols = styleList[this.widget.type][lstyle].cols;
    this.widget.rows = styleList[this.widget.type][lstyle].rows;
  }

  changeColor(color) {
    this.widget["clr"] = color;
    if (this.widget.type == 'num' && this.widget.lstyle != 0)
      this.LayouterService.refreshWidget(this.widget)
  }

  choseBtnMode(mode) {
    this.widget["mode"] = mode;
  }

  choseBgMode(bgmode) {
    this.widget["bg"] = bgmode;
    if (bgmode !== 2) {
      this.applyTransparentToAll = false;
    }
  }

  toggleApplyTransparentToAll() {
    this.applyTransparentToAll = !this.applyTransparentToAll;
  }

  private applyBackgroundToAll(bgmode: number) {
    const dashboard = this.layouterData?.dashboard;
    if (!Array.isArray(dashboard)) return;
    dashboard.forEach(widget => {
      if (widget && widget.type !== 'deb') {
        widget.bg = bgmode;
      }
    });
  }

  chosePlayMode(mode) {
    this.widget["mode"] = mode;
  }

  changeChartStyle(id, style) {

  }

  async changeIcon() {
    let modal = await this.modalCtrl.create({
      component: IconListPage,
      componentProps: {
        'item': this.widget
      }
    });
    modal.present();
  }

  async selectIcon(iconId) {
    let modal = await this.modalCtrl.create({
      component: IconListPage,
      componentProps: {
        'item': this.widget,
        'iconId': iconId
      }
    });
    modal.present();
  }

  showKeyboard = false;
  listenKeyboardShow;
  listenKeyboardHide;
  listenKeyboard() {
    this.listenKeyboardShow = this.renderer.listen('window', 'native.keyboardshow', e => {
      this.showKeyboard = true;
    });
    this.listenKeyboardHide = this.renderer.listen('window', 'native.keyboardhide', e => {
      this.showKeyboard = false;
    });
  }

  unlistenKeyboard() {
    if (typeof (this.listenKeyboardShow) === 'function') this.listenKeyboardShow();
    if (typeof (this.listenKeyboardHide) === 'function') this.listenKeyboardHide();
  }

  choseStream(stream) {
    this.widget["str"] = stream;
  }

  turnRealtime() {
    this.widget['rt'] = !this.widget['rt']
  }

  get chartSeries() {
    return Array.isArray(this.widget?.series) ? this.widget.series : [];
  }

  get chartFieldOptions() {
    if (!this.device) return [];
    return this.deviceProtocolService.buildDataConfigRows(this.device)
      .filter(row => {
        const type = String(row.type || '').toLowerCase();
        return !type.includes('string') && !type.includes('bytes');
      })
      .map(row => ({
        value: row.name,
        label: this.chartFieldLabel(row.name)
      }));
  }

  addChartSeries() {
    this.widget.series = this.chartSeries;
    this.widget.series.push({
      key: '',
      label: '',
      color: this.chartColors[this.widget.series.length % this.chartColors.length].value
    });
    this.syncLegacyChartFields();
  }

  removeChartSeries(index: number) {
    if (!Array.isArray(this.widget.series)) return;
    this.widget.series.splice(index, 1);
    this.syncLegacyChartFields();
  }

  changeChartColor() {
    this.syncLegacyChartFields();
  }

  chartColorText(color: string) {
    return ['#333333', '#641AE6', '#389BEE', '#00A90C', '#F31C24']
      .includes(String(color || '').toUpperCase()) ? '#ffffff' : '#222222';
  }

  changeChartLabel() {
    this.syncLegacyChartFields();
  }

  async selectChartField(series: any, value: string) {
    series.key = value || '';
    if (value && !String(series.label || '').trim()) {
      series.label = this.chartFieldLabel(value);
    }
    this.syncLegacyChartFields();
    if (!value || this.isChartFieldStored(value)) return;

    if (this.preferLocalChartStorageForThisEdit) {
      await this.enableChartStorage(series, value, 'local');
      return;
    }
    this.pendingChartStorageSeries = series;
    this.pendingChartStorageValue = value;
    this.chartStorageDialogTarget = 'local';
    this.chartStorageApplyLocalForSession = false;
    this.chartStorageDialogOpen = true;
  }

  get pendingChartStorageLabel() {
    return this.chartFieldLabel(this.pendingChartStorageValue);
  }

  closeChartStorageDialog(resetField = true) {
    if (resetField && this.pendingChartStorageSeries) {
      this.pendingChartStorageSeries.key = '';
      this.pendingChartStorageSeries.label = '';
      this.syncLegacyChartFields();
    }
    this.chartStorageDialogOpen = false;
    this.chartStorageApplyLocalForSession = false;
    this.pendingChartStorageSeries = null;
    this.pendingChartStorageValue = '';
  }

  onChartStorageLocalForSessionChange() {
    if (this.chartStorageApplyLocalForSession) {
      this.chartStorageDialogTarget = 'local';
    }
  }

  async confirmChartStorageDialog() {
    const series = this.pendingChartStorageSeries;
    const value = this.pendingChartStorageValue;
    if (!series || !value) {
      this.closeChartStorageDialog(false);
      return;
    }
    const target = this.chartStorageApplyLocalForSession
      ? 'local'
      : this.chartStorageDialogTarget;
    const saved = await this.enableChartStorage(series, value, target);
    if (saved && this.chartStorageApplyLocalForSession) {
      this.preferLocalChartStorageForThisEdit = true;
    }
    this.closeChartStorageDialog(!saved);
  }

  addImageUrl() {
    if (!Array.isArray(this.widget.list)) this.widget.list = [];
    this.widget.list.push({ url: '' });
  }

  removeImageUrl(index: number) {
    if (!Array.isArray(this.widget.list)) return;
    this.widget.list.splice(index, 1);
    if (this.widget.list.length === 0) this.widget.img = 0;
    else this.widget.img = Math.min(Number(this.widget.img) || 0, this.widget.list.length - 1);
  }

  chooseInputMode(mode: 'text' | 'number') {
    this.widget.inputMode = mode;
  }

  toggleButtonSpecial(kind: 'normal' | 'refresh' | 'transparent' | 'timer' | 'custom') {
    if (kind === 'normal') {
      if (this.widget.transparentKey) this.restoreTransparentButton();
      this.widget.special = '';
      this.widget.mode = 1;
      return;
    }
    if (kind === 'transparent') {
      this.widget.transparentKey = !this.widget.transparentKey;
      if (this.widget.transparentKey) {
        this.widget.transparentBackup = {
          bg: this.widget.bg,
          ico: this.widget.ico,
          t0: this.widget.t0,
          t1: this.widget.t1
        };
        this.widget.bg = 2;
        this.widget.ico = '';
        this.widget.t0 = '';
        this.widget.t1 = '';
      } else this.restoreTransparentButton();
      return;
    }

    this.widget.special = this.widget.special === kind ? '' : kind;
    if (!this.widget.special) {
      this.widget.mode = 1;
      return;
    }
    if (kind === 'refresh') {
      this.widget.key = 'get';
      this.widget.mode = 2;
      this.widget.cus = 'state';
      this.widget.ico = 'fal fa-sync';
      this.widget.t0 = '刷新';
      this.widget.t1 = '';
    } else if (kind === 'timer') {
      this.widget.mode = 0;
      this.widget.ico = 'fal fa-alarm-clock';
      this.widget.t0 = '定时任务';
      this.widget.t1 = '';
    } else if (kind === 'custom') {
      this.widget.mode = 2;
      this.widget.cus = this.widget.cus || '';
    }
  }

  isButtonSpecial(kind: string) {
    if (kind === 'normal') {
      return !this.widget.special && this.widget.transparentKey !== true;
    }
    return kind === 'transparent'
      ? this.widget.transparentKey === true
      : this.widget.special === kind;
  }

  private restoreTransparentButton() {
    const backup = this.widget.transparentBackup || {};
    this.widget.transparentKey = false;
    this.widget.bg = typeof backup.bg === 'number' ? backup.bg : 0;
    this.widget.ico = backup.ico || '';
    this.widget.t0 = backup.t0 || '';
    this.widget.t1 = backup.t1 || '';
    delete this.widget.transparentBackup;
  }

  scrollStyles(event: WheelEvent, element: HTMLElement) {
    if (!element || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    element.scrollLeft += event.deltaY;
    event.preventDefault();
  }

  startStyleDrag(event: MouseEvent, element: HTMLElement) {
    if (event.button !== 0 || !element) return;
    this.styleDragging = true;
    this.styleDragStartX = event.pageX;
    this.styleDragScrollLeft = element.scrollLeft;
  }

  moveStyleDrag(event: MouseEvent, element: HTMLElement) {
    if (!this.styleDragging || !element) return;
    element.scrollLeft = this.styleDragScrollLeft - (event.pageX - this.styleDragStartX);
    event.preventDefault();
  }

  endStyleDrag() {
    this.styleDragging = false;
  }

  async openDataConfig() {
    const id = this.device?.deviceName || this.device?.id;
    if (!id) return;
    (await this.modalCtrl.getTop())?.dismiss();
    this.navCtrl.navigateForward(`/device-manager/${id}/data-config`);
  }

  private normalizeChartSeries() {
    if (this.widget.type !== 'cha') return;
    if (Array.isArray(this.widget.series)) {
      this.widget.series = this.widget.series.map(item => ({
        ...item,
        key: String(item?.key || '').trim(),
        label: String(item?.label || '').trim() || this.chartFieldLabel(item?.key)
      }));
      return;
    }
    const legacy = [0, 1, 2]
      .map(index => ({
        key: String(this.widget[`key${index}`] || '').trim(),
        label: String(this.widget[`t${index}`] || '').trim()
          || this.chartFieldLabel(this.widget[`key${index}`]),
        color: this.widget[index === 0 ? 'clr' : `clr${index}`]
          || this.chartColors[index].value
      }))
      .filter(item => !!item.key);
    this.widget.series = legacy;
  }

  private normalizeImageList() {
    if (this.widget.type !== 'img') return;
    if (!Array.isArray(this.widget.list)) this.widget.list = [];
    this.widget.list = this.widget.list.map(item => ({ url: String(item?.url || '') }));
  }

  private syncLegacyChartFields() {
    if (this.widget.type !== 'cha' || !Array.isArray(this.widget.series)) return;
    [0, 1, 2].forEach(index => {
      const series = this.widget.series[index];
      const colorKey = index === 0 ? 'clr' : `clr${index}`;
      this.widget[`key${index}`] = series?.key || '';
      this.widget[`t${index}`] = series?.key
        ? (String(series?.label || '').trim() || this.chartFieldLabel(series.key))
        : '';
      this.widget[colorKey] = series?.color || this.chartColors[index].value;
      this.widget[index === 0 ? 'sty' : `sty${index}`] = 'line';
    });
  }

  private chartFieldLabel(value: string) {
    return String(value || '').replace(/\.(val|\$value)$/i, '');
  }

  private isChartFieldStored(value: string) {
    const fieldName = this.deviceProtocolService.resolveHistoryFieldName(this.device, value);
    const config = this.deviceProtocolService.getDataSchemaConfig(this.device);
    const field = config?.fields?.[fieldName];
    return field?.mode === 'storage' && !!field?.storageTarget;
  }

  private async enableChartStorage(
    series: any,
    value: string,
    storageTarget: 'local' | 'cloud' | 'both'
  ) {
    const saved = await this.deviceService.setChartStorageTarget(this.device, value, storageTarget);
    if (!saved) {
      series.key = '';
      this.syncLegacyChartFields();
      this.noticeService.showToast('数据存储配置保存失败');
      return false;
    }
    this.syncLegacyChartFields();
    return true;
  }

}
