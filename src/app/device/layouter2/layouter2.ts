import {
  ModalController,
  Platform
} from '@ionic/angular';
import {
  Component,
  ViewChild,
  Renderer2,
  ElementRef,
  Input,
  EventEmitter,
  HostListener,
} from '@angular/core';
import {
  DisplayGrid,
  GridsterConfig,
  GridsterItem,
  GridType,
} from 'angular-gridster2';

import { widgetList, configList, styleList } from './widgets/config'
import { arrayRemove } from 'src/app/core/functions/func';
import { DeviceService } from 'src/app/core/services/device.service';
import { NativeService } from 'src/app/core/services/native.service';
import { LayouterService } from '../layouter.service';
import { Layouter2GuidePage } from './guide/layouter2-guide';
import { Mode } from './layouter2-mode';
import { ActivatedRoute } from '@angular/router';
import { BackgroundComponent } from './background/background.component'
import { BlinkerDevice, DeviceComponent } from 'src/app/core/model/device.model';
import { DeviceConfigService } from 'src/app/core/services/device-config.service';
import { ViewService } from 'src/app/core/services/view.service';
import { NoticeService } from 'src/app/core/services/notice.service';

@Component({
  selector: 'layouter2',
  templateUrl: 'layouter2.html',
  styleUrls: ['layouter2.scss'],
})
export class Layouter2 implements DeviceComponent {

  static deviceType = 'Layouter2';
  private readonly gridCols = 8;
  private readonly defaultMaxRows = 40;
  private readonly maxGridRows = 200;
  private readonly maxWidgetRows = 8;
  private readonly gridRowBuffer = 6;
  private readonly headerRows = 2;
  private readonly minHeaderBgHeight = 120;

  id;
  @Input() device: BlinkerDevice;

  loaded = false;
  get widgetList() {
    return widgetList
  }

  resizeEvent: EventEmitter<any> = new EventEmitter<any>();

  @Input() layouterData: string;

  defaultData = {
    version: '2.0.0',
    config: {
      headerColor: 'transparent',
      headerStyle: 'dark',
      background: {
        img: 'assets/img/headerbg.jpg',
        isFull: false
      }
    },
    dashboard: [],
    actions: [],
    triggers: [],
    rt: []
  }

  demoDashboard = [
    { "type": "btn", "ico": "fad fa-siren-on", "mode": 0, "t0": "点我开关灯", "clr": "#389BEE", "t1": "文本2", "bg": 0, "cols": 2, "rows": 2, "key": "btn-abc", "x": 6, "y": 1, "speech": [], "lstyle": 0 },
    { "type": "tex", "t0": "blinker入门示例", "t1": "文本2", "bg": 2, "ico": "", "cols": 4, "rows": 1, "key": "tex-272", "x": 0, "y": 0, "speech": [], "lstyle": 1, "clr": "#FFF" },
    { "type": "num", "t0": "点击按键", "ico": "fad fa-american-sign-language-interpreting", "clr": "#389BEE", "min": 0, "max": 100, "uni": "次", "bg": 0, "cols": 4, "rows": 2, "key": "num-abc", "x": 0, "y": 1, "speech": [], "lstyle": 1 },
    { "type": "btn", "ico": "fad fa-hand-point-down", "mode": 0, "t0": "点我计数", "t1": "文本2", "bg": 0, "cols": 2, "rows": 2, "key": "btn-123", "x": 4, "y": 1, "speech": [], "lstyle": 0, "clr": "#389BEE" },
    { "type": "deb", "mode": 0, "bg": 0, "cols": 8, "rows": 3, "key": "debug", "x": 0, "y": 3 }
  ]

  demoActions = [
    {
      "cmd": { "switch": "on" },
      "text": "打开?name"
    },
    {
      "cmd": { "switch": "off" },
      "text": "关闭?name"
    }
  ]

  demoTriggers = [
    {
      "source": "switch",
      "source_zh": "开关状态",
      "state": ["on", "off"],
      "state_zh": ["打开", "关闭"]
    }
  ]

  get dashboard(): Array<GridsterItem> {
    if (typeof this.device.data['layouterData'] == 'undefined')
      return []
    return this.device.data['layouterData']['dashboard']
  }

  set dashboard(dashboard: Array<GridsterItem>) {
    this.device.data['layouterData']['dashboard'] = dashboard
  }

  get config() {
    if (typeof this.device.data['layouterData'] == 'undefined')
      return {
        "headerColor": 'transparent',
        "headerStyle": 'dark',
        "background": {
          img: 'assets/img/headerbg.jpg',
          isFull: false
        },
      }
    return this.device.data['layouterData']['config']
  }

  set config(config) {
    this.device.data['layouterData']['config'] = config
  }

  margin = 5;

  options: GridsterConfig = {
    margin: this.margin,
    outerMargin: true,
    // gridType: GridType.Fixed,
    gridType: GridType.ScrollVertical,
    displayGrid: DisplayGrid.None,
    mobileBreakpoint: 0,
    outerMarginLeft: 13,
    outerMarginRight: 13,
    minCols: this.gridCols,
    maxCols: this.gridCols,
    minRows: 14,
    maxRows: this.defaultMaxRows,
    maxItemCols: this.gridCols,
    minItemCols: 1,
    maxItemRows: this.maxWidgetRows,
    minItemRows: 1,
    maxItemArea: this.gridCols * this.maxWidgetRows,
    minItemArea: 1,
    defaultItemCols: 1,
    defaultItemRows: 1,
    // 多层配置
    allowMultiLayer: true,
    defaultLayerIndex: 1,
    baseLayerIndex: 2,
    maxLayerIndex: 2,
    // 
    scrollSensitivity: 0,
    scrollSpeed: 0,
    ignoreMarginInRow: false,
    draggable: {
      enabled: false
    },
    resizable: {
      enabled: false
    },
    swap: true,
    swapWhileDragging: true,
    pushItems: false,
    disableWindowResize: false,
    disableWarnings: false,
    scrollToNewItems: true,
    itemInitCallback: (GridsterItem, GridsterItemComponent) => this.iteminitCallback(GridsterItem, GridsterItemComponent),
    itemResizeCallback: (item) => this.resizeEvent.emit(item)
  };

  @Input()
  public set mode(mode: Mode) {
    this.LayouterService.mode = mode
  }

  public get mode() {
    return this.LayouterService.mode
  }

  public hasDebug = false;
  public hasTiming = false;
  public hasVideo = false;

  oldState;

  @ViewChild('gridsterBox', { read: ElementRef, static: true }) gridsterBox: ElementRef;
  @ViewChild('backgroundimg', { read: ElementRef, static: true }) backgroundimg: ElementRef;

  // detectChangesTimer;
  heartbeatTimer;
  heartbeatTimer2;
  clientHeight;
  clientWidth;
  gridRefreshTimers: number[] = [];
  lastStableBgPosition = '156px';

  actionSubject;

  get isSharedDevice() {
    return this.device.config.isShared
  }

  get isDiyDevice() {
    return this.device.config.isDiy
  }

  realtimeDataTimer;

  constructor(
    private activatedRoute: ActivatedRoute,
    private render: Renderer2,
    private modalCtrl: ModalController,
    private deviceService: DeviceService,
    private nativeService: NativeService,
    private LayouterService: LayouterService,
    private platform: Platform,
    private deviceListService: DeviceConfigService,
    private viewService: ViewService,
    private noticeService: NoticeService
  ) {
  }

  ngOnInit() {
    this.id = this.activatedRoute.snapshot.params['id'];
    try {
      this.initLayouter2();
    } catch (error) {
      this.noticeService.showToast('界面配置数据错误，请清空界面后重新配置')
    }
    // 实时数据连接;
    this.deviceService.queryRealtimeData(this.device);
    if (typeof this.device.data['layouterData'].rt != 'undefined') {
      if (this.device.data['layouterData'].rt.length > 0) {
        this.realtimeDataTimer = window.setInterval(() => {
          this.deviceService.queryRealtimeData(this.device);
        }, 9000)
      }
    }
  }

  ngAfterViewInit() {
    this.nativeService.init();
    this.viewService.disableSwipeBack();
    this.actionSubject = this.LayouterService.action.subscribe(async act => {
      if (act.name == 'cleanWidgets') this.cleanWidgets();
      else if (act.name == 'addWidget') this.addWidget(act.data)
      else if (act.name == 'delWidget') this.delWidget(act.data);
      else if (act.name == 'changeWidget') this.changedOptions();
      else if (act.name == 'changeMode') {
        this.mode = act.data;
        switch (this.mode) {
          case Mode.Edit:
            this.EditMode()
            break;
          case Mode.EditBackground:
            this.EditBackgroundMode()
            break;
          default:
            this.DefaultMode()
            break;
        }
      } else if (act.name == 'changeBackground') {
        this.backgroundChanged(act.data)
      } else if (act.name == 'send') {
        this.deviceService.sendData(this.device, act.data, act.options);
      }

    })
    this.scheduleGridRefresh([80, 260, 640]);
  }

  ngOnDestroy() {
    this.LayouterService.mode = Mode.Default;
    this.viewService.enableSwipeBack();
    clearInterval(this.realtimeDataTimer);
    this.clearGridRefreshTimers();
    this.destroy();
  }

  @HostListener('window:resize')
  onWindowResize() {
    this.scheduleGridRefresh([120]);
  }

  bgPosition;

  private cloneDefaultLayouter() {
    return JSON.parse(JSON.stringify(this.defaultData));
  }

  private toBoundedInt(value: any, fallback: number, min: number, max: number) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, Math.round(parsed)));
  }

  private normalizeLayouterData(raw: any) {
    const defaults = this.cloneDefaultLayouter();
    const source = (raw && typeof raw === 'object') ? raw : {};
    const config = (source.config && typeof source.config === 'object') ? source.config : {};
    const background = (config.background && typeof config.background === 'object') ? config.background : {};

    return {
      ...defaults,
      ...source,
      config: {
        ...defaults.config,
        ...config,
        background: {
          ...defaults.config.background,
          ...background
        }
      },
      dashboard: Array.isArray(source.dashboard) ? source.dashboard.map(widget => ({ ...widget })) : [],
      actions: Array.isArray(source.actions) ? source.actions : [],
      triggers: Array.isArray(source.triggers) ? source.triggers : [],
      rt: Array.isArray(source.rt) ? source.rt : []
    };
  }

  private canPlaceWidget(x: number, y: number, cols: number, rows: number, occupied: Set<string>) {
    if (x < 0 || y < 0) return false;
    if (x + cols > this.gridCols) return false;
    if (y + rows > this.maxGridRows) return false;

    for (let row = y; row < y + rows; row++) {
      for (let col = x; col < x + cols; col++) {
        if (occupied.has(`${col},${row}`)) {
          return false;
        }
      }
    }

    return true;
  }

  private occupyWidget(x: number, y: number, cols: number, rows: number, occupied: Set<string>) {
    for (let row = y; row < y + rows; row++) {
      for (let col = x; col < x + cols; col++) {
        occupied.add(`${col},${row}`);
      }
    }
  }

  private sanitizeDashboardLayout(dashboard: any[]) {
    const occupied = new Set<string>();

    return dashboard.map(widget => {
      const cols = this.toBoundedInt(widget?.cols, 1, 1, this.gridCols);
      const rows = this.toBoundedInt(widget?.rows, 1, 1, this.maxWidgetRows);
      const maxX = this.gridCols - cols;
      let x = this.toBoundedInt(widget?.x, 0, 0, maxX);
      let y = this.toBoundedInt(widget?.y, 0, 0, this.maxGridRows - rows);

      while (!this.canPlaceWidget(x, y, cols, rows, occupied) && y < this.maxGridRows - rows) {
        y++;
      }

      this.occupyWidget(x, y, cols, rows, occupied);
      return {
        ...widget,
        cols,
        rows,
        x,
        y
      };
    });
  }

  private isDashboardValid(dashboard: any[]) {
    const occupied = new Set<string>();

    for (const widget of dashboard) {
      const cols = Number(widget?.cols);
      const rows = Number(widget?.rows);
      const x = Number(widget?.x);
      const y = Number(widget?.y);

      if (!Number.isFinite(cols) || !Number.isFinite(rows) || !Number.isFinite(x) || !Number.isFinite(y)) {
        return false;
      }

      if (cols < 1 || cols > this.gridCols) return false;
      if (rows < 1 || rows > this.maxWidgetRows) return false;
      if (x < 0 || x + cols > this.gridCols) return false;
      if (y < 0 || y + rows > this.maxGridRows) return false;
      if (!this.canPlaceWidget(x, y, cols, rows, occupied)) return false;

      this.occupyWidget(x, y, cols, rows, occupied);
    }

    return true;
  }

  private getDashboardUsedRows(dashboard: any[]) {
    return dashboard.reduce((maxRows, widget) => {
      const y = this.toBoundedInt(widget?.y, 0, 0, this.maxGridRows);
      const rows = this.toBoundedInt(widget?.rows, 1, 1, this.maxWidgetRows);
      return Math.max(maxRows, y + rows);
    }, 0);
  }

  private ensureGridCapacity(dashboard = this.dashboard, extraRows = 0) {
    const usedRows = this.getDashboardUsedRows(Array.isArray(dashboard) ? dashboard : []);
    const targetRows = Math.min(
      this.maxGridRows,
      Math.max(this.defaultMaxRows, usedRows + extraRows + this.gridRowBuffer)
    );

    if (targetRows !== this.options.maxRows) {
      this.options.maxRows = targetRows;
      this.changedOptions();
    }
  }

  private restoreLayouterData(previousLayouter?: string) {
    let parsed = null;
    if (typeof previousLayouter === 'string' && previousLayouter.length > 0) {
      try {
        parsed = JSON.parse(previousLayouter);
      } catch (error) {
        console.warn('restore layouter parse error', error);
      }
    }

    this.device.data['layouterData'] = this.normalizeLayouterData(parsed);
    this.device.data['layouterData'].dashboard = this.sanitizeDashboardLayout(this.device.data['layouterData'].dashboard);
    this.ensureGridCapacity(this.device.data['layouterData'].dashboard);
    this.syncWidgetFlags();
    this.loadRealtimeData();
    this.LayouterService.updateConfig.next();
    this.changedOptions();
  }

  private syncWidgetFlags() {
    this.hasDebug = false;
    this.hasTiming = false;
    this.hasVideo = false;

    for (const component of this.dashboard) {
      if (component.type == 'deb') {
        this.hasDebug = true;
      }
      if (component.type == 'tim') {
        this.hasTiming = true;
      }
      if (component.type == 'vid') {
        this.hasVideo = true;
      }
    }
  }

  getBgPosition() {
    if (this.config.background.isFull) {
      this.bgPosition = '100vh';
      this.lastStableBgPosition = this.bgPosition;
      return;
    }

    const rowHeight = this.getGridRowHeight();
    const rawHeight = rowHeight > 0
      ? this.getHeaderOffset() + (rowHeight * this.headerRows) + this.margin * 2
      : this.getDefaultBgHeight();
    const maxHeight = Math.max(180, Math.round(window.innerHeight * 0.28));
    const safeHeight = Math.round(Math.min(maxHeight, Math.max(this.minHeaderBgHeight, rawHeight)));

    if (Number.isFinite(safeHeight) && safeHeight > 0) {
      this.bgPosition = `${safeHeight}px`;
      this.lastStableBgPosition = this.bgPosition;
    } else {
      this.bgPosition = this.lastStableBgPosition || `${this.getDefaultBgHeight()}px`;
    }

    this.LayouterService.gridLength = rowHeight;
    this.LayouterService.gridMargin = this.margin;
  }

  initLayouter2() {
    this.loadLayouterData();
    this.initGrid();
  }

  destroy() {
    this.nativeService.allStop(this.device);
    this.actionSubject?.unsubscribe();
  }

  initGrid() {
    this.changedOptions();
  }

  public scaling;
  scale() {
    this.scaling = (this.gridsterBox.nativeElement.clientHeight - 75) / this.gridsterBox.nativeElement.clientHeight;
    this.render.setStyle(this.gridsterBox.nativeElement, 'transform', `scale(${this.scaling},${this.scaling})`);
  }

  rescale() {
    this.render.setStyle(this.gridsterBox.nativeElement, 'transform', `none`);
  }

  //显示使用向导
  async showGuide() {
    if (this.isSharedDevice || !this.isDiyDevice) return
    let modal = await this.modalCtrl.create({
      component: Layouter2GuidePage,
      cssClass: 'modal'
    });
    modal.onDidDismiss().then(result => {
      if (result.data == 'loadExample1') {
        const demoData = this.cloneDefaultLayouter();
        demoData.dashboard = JSON.parse(JSON.stringify(this.demoDashboard));
        demoData.actions = JSON.parse(JSON.stringify(this.demoActions));
        demoData.triggers = JSON.parse(JSON.stringify(this.demoTriggers));
        this.layouterData = JSON.stringify(demoData);
        this.loadLayouterData();
        let layouterDataConfig = {
          "layouter": JSON.stringify(this.device.data['layouterData'])
        }
        this.deviceService.saveDeviceConfig(this.device, layouterDataConfig).then(result => {
          this.device.config['layouter'] = this.layouterData;
          if (result)
            this.noticeService.showToast('importSuccess');
        });
      }
    });
    modal.present();
  }

  loadLayouterData() {
    let parsed = null;
    if (this.layouterData != 'null' && this.layouterData != null && this.layouterData != '') {
      try {
        parsed = typeof this.layouterData === 'string'
          ? JSON.parse(this.layouterData)
          : this.layouterData;
      } catch (error) {
        console.warn('layouter parse failed; using an empty safe layout', error);
        parsed = null;
        this.noticeService.showToast('界面配置数据错误，已载入空白安全布局');
      }
    }

    this.device.data['layouterData'] = this.normalizeLayouterData(parsed);
    this.device.data['layouterData'].dashboard = this.sanitizeDashboardLayout(this.device.data['layouterData'].dashboard);
    this.ensureGridCapacity(this.device.data['layouterData'].dashboard);
    this.syncWidgetFlags();

    if (this.dashboard.length == 0)
      this.showGuide();
    else {
      this.loadRealtimeData()
    }
    console.log(this.device.data['layouterData']);

    this.loaded = true;
    this.LayouterService.updateConfig.next();
    this.scheduleGridRefresh([60, 220, 520]);
  }

  // 加载实时数据
  loadRealtimeData() {
    const realtimeKeys = this.dashboard.filter(widget => {
      return widget['rt']
    }).map(widget => widget['key'])
    this.device.data['layouterData']['rt'] = realtimeKeys;
    return realtimeKeys;
  }

  loadProDevice() {
    this.deviceListService.deviceConfigs[this.device.deviceType]
  }

  //清空组件
  async cleanWidgets() {
    this.dashboard = [];
    this.hasDebug = false;
    this.hasVideo = false;
    this.hasTiming = false;
  }

  //删除组件
  delWidget(item) {
    this.dashboard.splice(this.dashboard.indexOf(item), 1);
    if (item.type == 'deb') {
      this.hasDebug = false;
    }
    if (item.type == 'tim') {
      this.hasTiming = false;
    }
  }

  //添加组件
  addWidget(type) {
    // 蓝牙模式，禁用定时
    // if (type == 'tim' && this.device.config.mode == "ble") {
    //   this.noticeService.showToast('canNotBeUsed');
    //   return;
    // }
    const componentType = this.getComponentTypeForAdd(type);
    let component = Object.assign({}, configList[componentType], styleList[componentType][0])
    const nextIndex = this.getNextWidgetIndex(componentType);
    component['key'] = this.buildDefaultWidgetKey(componentType, nextIndex);
    this.applyDefaultWidgetText(component, componentType, nextIndex);
    this.applyShortcutWidgetDefaults(component, type, nextIndex);
    this.dashboard.push(component);
    if (componentType == 'deb') {
      this.hasDebug = true;
      component['key'] = 'debug';
    } else if (componentType == 'vid') {
      this.hasVideo = true;
      component['key'] = 'video';
    } else if (componentType == 'tim') {
      this.hasTiming = true;
      component['key'] = 'timing';
    }
    this.ensureGridCapacity(this.dashboard, this.maxWidgetRows);
  }

  private getComponentTypeForAdd(type: string) {
    if (type === 'refreshBtn' || type === 'transparentBtn') return 'btn';
    return type;
  }

  private getNextWidgetIndex(type: string) {
    const prefix = this.getWidgetKeyPrefix(type);
    const used = new Set<number>();
    this.dashboard.forEach(widget => {
      const key = typeof widget?.key === 'string' ? widget.key : '';
      const match = key.match(new RegExp(`^${prefix}(\\d+)$`));
      if (match) {
        used.add(Number(match[1]));
      }
    });

    let index = 1;
    while (used.has(index)) {
      index++;
    }
    return index;
  }

  private buildDefaultWidgetKey(type: string, index: number) {
    if (type === 'deb') return 'debug';
    if (type === 'vid') return 'video';
    if (type === 'tim') return 'timing';
    return `${this.getWidgetKeyPrefix(type)}${index}`;
  }

  private getWidgetKeyPrefix(type: string) {
    const prefixMap: Record<string, string> = {
      btn: 'b',
      ran: 's',
      num: 'n',
      tex: 't',
      joy: 'joy',
      col: 'rgb',
      cha: 'ch',
      map: 'm',
      inp: 'i',
      img: 'img',
      tab: 'tab'
    };

    return prefixMap[type] || type;
  }

  private applyDefaultWidgetText(component: any, type: string, index: number) {
    const titleMap: Record<string, string> = {
      btn: `按钮${index}`,
      ran: `滑块${index}`,
      num: `数值${index}`,
      tex: `文本${index}`,
      joy: `摇杆${index}`,
      col: `颜色${index}`,
      cha: `图表${index}`,
      map: `地图${index}`,
      inp: `输入${index}`,
      img: `图片${index}`,
      tab: `选项${index}`
    };

    if (titleMap[type]) {
      component.t0 = titleMap[type];
    }
    if (type === 'btn' && component.t1 === '文本2') {
      component.t1 = '';
    }
  }

  private applyShortcutWidgetDefaults(component: any, type: string, index: number) {
    if (type === 'refreshBtn') {
      component.key = 'get';
      component.mode = 2;
      component.cus = 'state';
      component.ico = 'fal fa-sync';
      component.t0 = '刷新';
      component.t1 = '';
      return;
    }

    if (type === 'transparentBtn') {
      component.key = this.buildDefaultWidgetKey('btn', index);
      component.mode = 0;
      component.ico = '';
      component.t0 = '';
      component.t1 = '';
      component.bg = 2;
      component.clr = '#389BEE';
    }
  }

  //检测组件是否成功放置，如未放置，删除数据并提示用户
  //此处有bug，但暂时不管
  iteminitCallback(GridsterItem, GridsterItemComponent) {
    if (this.mode == Mode.Edit) {
      if (typeof GridsterItemComponent.notPlaced != "undefined") {
        if (GridsterItemComponent.notPlaced) {
          arrayRemove(this.dashboard, this.dashboard.length - 1);
          this.noticeService.showToast('notPlaced');
          if (GridsterItem.type == 'deb') {
            this.hasDebug = false;
          }
          if (GridsterItem.type == 'tim') {
            this.hasTiming = false;
          }
          if (GridsterItem.type == 'vid') {
            this.hasVideo = false;
          }
        }
      }
    }
  }

  DefaultMode() {
    this.rescale();
    this.disableDrag();
    // 重新加载实时数据
    this.loadRealtimeData()
  }

  EditMode() {
    this.scale();
    this.enableDrag()
  }

  async EditBackgroundMode() {
    this.rescale();
    let modal = await this.modalCtrl.create({
      component: BackgroundComponent
    })
    modal.present();
  }

  enableDrag() {
    this.options.draggable.enabled = true;
    this.changedOptions();
  }

  disableDrag() {
    this.options.draggable.enabled = false;
    this.changedOptions();
  }

  changedOptions() {
    if (this.options.api) {
      this.options.api.optionsChanged();
    }
  }

  public prepareSaveState(previousLayouter?: string) {
    const currentLayouter = this.normalizeLayouterData(this.device.data['layouterData']);
    currentLayouter.dashboard = Array.isArray(currentLayouter.dashboard)
      ? currentLayouter.dashboard.map(widget => ({ ...widget }))
      : [];

    if (!this.isDashboardValid(currentLayouter.dashboard)) {
      this.restoreLayouterData(previousLayouter);
      this.noticeService.showToast('当前布局超出可用区域，已恢复到上一次保存的版本');
      return null;
    }

    currentLayouter.dashboard = this.sanitizeDashboardLayout(currentLayouter.dashboard);
    this.device.data['layouterData'] = currentLayouter;
    this.ensureGridCapacity(currentLayouter.dashboard);
    this.loadRealtimeData();
    this.LayouterService.updateConfig.next();
    this.changedOptions();
    return JSON.stringify(currentLayouter);
  }

  get isChanged() {
    const savedLayouter = this.device.config && typeof this.device.config.layouter === 'string'
      ? this.device.config.layouter
      : 'null';
    const currentLayouter = JSON.stringify(this.device.data['layouterData'] == null ? null : this.device.data['layouterData']);
    return savedLayouter !== currentLayouter;
  }

  checkBackground() {
    if (this.config['headerStyle'] == 'light') {
      this.viewService.setDarkStatusBar();
    }
  }

  backgroundChanged(background) {
    if (background.img == '' || background.headerStyle == 'light') {
      this.config['headerStyle'] = 'light';
      this.viewService.setDarkStatusBar();
    }
    else {
      this.config['headerStyle'] = 'dark';
      this.viewService.setLightStatusBar();
    }

    this.config['background']['img'] = background.img;
    this.config['background']['isFull'] = background.isFull;
    this.LayouterService.updateConfig.next();
    this.scheduleGridRefresh([80, 220, 480]);
  }

  private scheduleGridRefresh(delays: number[] = [0, 120, 360]) {
    this.clearGridRefreshTimers();
    delays.forEach(delay => {
      const timer = window.setTimeout(() => {
        this.refreshGridLayout();
      }, delay);
      this.gridRefreshTimers.push(timer);
    });
  }

  private clearGridRefreshTimers() {
    this.gridRefreshTimers.forEach(timer => window.clearTimeout(timer));
    this.gridRefreshTimers = [];
  }

  private refreshGridLayout() {
    if (!this.gridsterBox || !this.gridsterBox.nativeElement) return;

    this.checkBackground();
    this.ensureGridCapacity(this.dashboard);
    if (this.options.api) {
      this.options.api.optionsChanged();
    }

    if (this.mode == Mode.Edit) {
      this.scale();
    } else {
      this.rescale();
    }

    this.getBgPosition();
  }

  private getHeaderOffset() {
    return this.platform.is('cordova') ? 72 : 52;
  }

  private getDefaultBgHeight() {
    const boxWidth = this.gridsterBox && this.gridsterBox.nativeElement
      ? this.gridsterBox.nativeElement.clientWidth
      : window.innerWidth;
    const estimatedRowHeight = Math.max(36, Math.floor(boxWidth / 8));
    return this.getHeaderOffset() + (estimatedRowHeight * this.headerRows) + this.margin * 2;
  }

  private getGridRowHeight() {
    const rows = Array.from(document.querySelectorAll('.gridster-row')) as HTMLElement[];
    for (const row of rows) {
      const computed = window.getComputedStyle(row);
      const height = parseFloat(computed.height || row.style.height || '0');
      if (Number.isFinite(height) && height > 0) {
        return height;
      }
    }
    return 0;
  }

}
