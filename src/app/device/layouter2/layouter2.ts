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
  GridsterItemComponentInterface,
  GridType,
} from 'angular-gridster2';

import { widgetList, configList, styleList } from './widgets/config'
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
import { WidgetEditor } from './widget-editor/widget-editor';
import {
  Ios261GlassControl,
  Ios261GlassTuningService
} from 'src/app/core/services/ios261-glass-tuning.service';
import {
  clampGroupDelta,
  clientPointToSelectionPoint,
  clientRectToSelectionRect,
  cloneWidgetForClipboard,
  createWidgetClipboard,
  findGroupPasteY,
  getCommonEditableWidgetKeys,
  LAYOUTER_WIDGET_CLIPBOARD_KEY,
  moveGroupToAnchor,
  normalizeSelectionRect,
  parseWidgetClipboard,
  resolveLayouterKeyboardCommand,
  selectionRectsOverlap,
  serializeWidgetClipboard,
  widgetsOverlap
} from './layouter2-selection';

interface SelectedDragSnapshot {
  widget: GridsterItem;
  component: GridsterItemComponentInterface | null;
  x: number;
  y: number;
  layerIndex: number | undefined;
  left: number;
  top: number;
  viewportLeft: number;
  viewportTop: number;
  scrollCorrectionX: number;
  scrollCorrectionY: number;
}

interface WidgetContextMenuState {
  visible: boolean;
  x: number;
  y: number;
}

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
  private readonly normalLayerIndex = 1;
  private readonly bottomLayerIndex = 0;
  private readonly topLayerIndex = 2;
  private readonly temporaryDragLayerIndex = 3;
  private readonly clipboardFixedKeys = new Set(['get', 'debug', 'video', 'timing']);

  id;
  @Input() device: BlinkerDevice;
  @Input() previewOnly = false;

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
    defaultLayerIndex: this.normalLayerIndex,
    baseLayerIndex: this.topLayerIndex,
    maxLayerIndex: this.temporaryDragLayerIndex,
    // 
    scrollSensitivity: 0,
    scrollSpeed: 0,
    ignoreMarginInRow: false,
    draggable: {
      enabled: false,
      start: (item, component, event) => this.onDragStart(item, component, event),
      stop: (item, component, event) => this.onDragStop(item, component, event)
    },
    resizable: {
      enabled: false,
      start: () => this.onResizeStart(),
      stop: () => this.onResizeStop()
    },
    swap: false,
    swapWhileDragging: false,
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
  gridResizeObserver: ResizeObserver | null = null;
  gridResizeFrame = 0;
  observedGridWidth = 0;
  observedGridHeight = 0;
  lastStableBgPosition = '156px';

  actionSubject;

  selectedWidgets = new Set<GridsterItem>();
  selectionModeActive = false;
  mobileSelectionMode = false;
  clipboardAvailable = false;
  contextMenu: WidgetContextMenuState = { visible: false, x: 0, y: 0 };
  glassTuningOpen = false;
  private activeDragSnapshots: SelectedDragSnapshot[] = [];
  private activeDragPrimary: GridsterItem | null = null;
  private dragMoveUnlisten: (() => void) | null = null;
  private dragScrollListener: ((event: Event) => void) | null = null;
  private groupFollowerSyncFrame = 0;
  private groupFollowerSyncTimers: number[] = [];
  private touchSelectionTimer = 0;
  private touchSelectionStart = { x: 0, y: 0 };
  private touchSelectionWidget: GridsterItem | null = null;
  private suppressTapUntil = 0;
  private mouseSelectionTimer = 0;
  private mouseSelectionStart = { x: 0, y: 0 };
  private mouseSelectionWidget: GridsterItem | null = null;
  private suppressWidgetClickUntil = 0;
  private lastTouchInteractionAt = 0;
  private dragPointerStart = { x: 0, y: 0 };
  private dragPointerDelta = { x: 0, y: 0 };
  private dragPointerDistance = 0;
  private cancelUnselectedTouchDrag = false;
  marqueeActive = false;
  marqueeMoved = false;
  marqueeStart = { x: 0, y: 0 };
  marqueeCurrent = { x: 0, y: 0 };
  private marqueeBaseSelection = new Set<GridsterItem>();
  private suppressGridClickUntil = 0;
  private readonly maxLayoutHistory = 50;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private dragHistorySnapshot: string | null = null;
  private resizeHistorySnapshot: string | null = null;

  get isSharedDevice() {
    return this.device.config.isShared
  }

  get isDiyDevice() {
    return this.device.config.isDiy
  }

  realtimeDataTimer;

  constructor(
    private hostElement: ElementRef<HTMLElement>,
    private activatedRoute: ActivatedRoute,
    private render: Renderer2,
    private modalCtrl: ModalController,
    private deviceService: DeviceService,
    private nativeService: NativeService,
    private LayouterService: LayouterService,
    private platform: Platform,
    private deviceListService: DeviceConfigService,
    private viewService: ViewService,
    private noticeService: NoticeService,
    public glassTuningService: Ios261GlassTuningService
  ) {
  }

  ngOnInit() {
    this.glassTuningService.init();
    this.id = this.activatedRoute.snapshot.params['id'];
    this.refreshClipboardAvailability();
    if (this.previewOnly) this.LayouterService.mode = Mode.Default;
    try {
      this.initLayouter2();
    } catch (error) {
      this.noticeService.showToast('界面配置数据错误，请清空界面后重新配置')
    }
    if (this.previewOnly) return;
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
    if (this.previewOnly) {
      this.observeGridSize();
      this.scheduleGridRefresh([80, 260, 640]);
      return;
    }
    this.nativeService.init();
    this.viewService.disableSwipeBack();
    this.activate();
    this.observeGridSize();
    this.scheduleGridRefresh([80, 260, 640, 1200, 2400]);
  }

  activate() {
    if (this.previewOnly) return;
    if (this.actionSubject && !this.actionSubject.closed) return;
    this.actionSubject = this.LayouterService.action.subscribe(async act => {
      if (!this.LayouterService.isForDevice(act, this.device)) {
        return;
      }
      if (act.name == 'cleanWidgets') this.cleanWidgets();
      else if (act.name == 'addWidget') this.addWidget(act.data)
      else if (act.name == 'delWidget') this.delWidget(act.data);
      else if (act.name == 'changeWidget') this.changedOptions();
      else if (act.name == 'changeMode') {
        this.mode = act.data;
        if (this.mode != Mode.Edit) this.closeGlassTuning();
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
  }

  ngOnDestroy() {
    this.closeGlassTuning();
    this.clearTouchSelectionTimer();
    this.clearMouseSelectionTimer();
    this.clearActiveDragListeners();
    if (!this.previewOnly) {
      this.LayouterService.mode = Mode.Default;
      this.viewService.enableSwipeBack();
    }
    clearInterval(this.realtimeDataTimer);
    this.clearGridRefreshTimers();
    this.disconnectGridSizeObserver();
    if (!this.previewOnly) this.destroy();
  }

  @HostListener('window:resize')
  onWindowResize() {
    this.scheduleGridRefresh([120]);
  }

  toggleGlassTuning() {
    this.glassTuningOpen = !this.glassTuningOpen;
    this.glassTuningService.setPreviewActive(this.glassTuningOpen);
  }

  openGlassTuning() {
    if (this.mode !== Mode.Edit || !this.glassTuningService.active) return;
    this.glassTuningOpen = true;
    this.glassTuningService.setPreviewActive(true);
  }

  closeGlassTuning() {
    this.glassTuningOpen = false;
    this.glassTuningService.setPreviewActive(false);
  }

  updateGlassTuning(control: Ios261GlassControl, event: Event) {
    const target = event.target as HTMLInputElement;
    this.glassTuningService.update(control, target && target.value);
  }

  resetGlassTuning() {
    this.glassTuningService.reset();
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

  private canPlaceWidget(
    x: number,
    y: number,
    cols: number,
    rows: number,
    layerIndex: number,
    occupied: Set<string>
  ) {
    if (x < 0 || y < 0) return false;
    if (x + cols > this.gridCols) return false;
    if (y + rows > this.maxGridRows) return false;

    for (let row = y; row < y + rows; row++) {
      for (let col = x; col < x + cols; col++) {
        if (occupied.has(`${layerIndex}:${col},${row}`)) {
          return false;
        }
      }
    }

    return true;
  }

  private occupyWidget(
    x: number,
    y: number,
    cols: number,
    rows: number,
    layerIndex: number,
    occupied: Set<string>
  ) {
    for (let row = y; row < y + rows; row++) {
      for (let col = x; col < x + cols; col++) {
        occupied.add(`${layerIndex}:${col},${row}`);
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
      const layerIndex = this.toBoundedInt(
        widget?.layerIndex,
        this.normalLayerIndex,
        this.bottomLayerIndex,
        this.topLayerIndex
      );

      while (!this.canPlaceWidget(x, y, cols, rows, layerIndex, occupied) && y < this.maxGridRows - rows) {
        y++;
      }

      this.occupyWidget(x, y, cols, rows, layerIndex, occupied);
      const sanitized = {
        ...widget,
        cols,
        rows,
        x,
        y,
        layerIndex
      };
      Object.keys(sanitized).forEach(key => {
        if (key.indexOf('__') === 0) delete sanitized[key];
      });
      if (layerIndex === this.normalLayerIndex) delete sanitized.layerIndex;
      return sanitized;
    });
  }

  private isDashboardValid(dashboard: any[]) {
    const occupied = new Set<string>();

    for (const widget of dashboard) {
      const cols = Number(widget?.cols);
      const rows = Number(widget?.rows);
      const x = Number(widget?.x);
      const y = Number(widget?.y);
      const layerIndex = Number(
        typeof widget?.layerIndex === 'undefined' ? this.normalLayerIndex : widget.layerIndex
      );

      if (!Number.isFinite(cols) || !Number.isFinite(rows) || !Number.isFinite(x)
        || !Number.isFinite(y) || !Number.isFinite(layerIndex)) {
        return false;
      }

      if (cols < 1 || cols > this.gridCols) return false;
      if (rows < 1 || rows > this.maxWidgetRows) return false;
      if (x < 0 || x + cols > this.gridCols) return false;
      if (y < 0 || y + rows > this.maxGridRows) return false;
      if (layerIndex < this.bottomLayerIndex || layerIndex > this.topLayerIndex) return false;
      if (!this.canPlaceWidget(x, y, cols, rows, layerIndex, occupied)) return false;

      this.occupyWidget(x, y, cols, rows, layerIndex, occupied);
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
    this.selectedWidgets.clear();
    this.selectionModeActive = false;
    this.mobileSelectionMode = false;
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
    this.resetLayoutHistory();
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
    this.selectedWidgets.clear();
    this.selectionModeActive = false;
    this.mobileSelectionMode = false;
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

    if (this.dashboard.length == 0 && !this.previewOnly)
      this.showGuide();
    else {
      this.loadRealtimeData()
    }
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

  private captureLayoutState(): string {
    return JSON.stringify(this.normalizeLayouterData(this.device?.data?.['layouterData']));
  }

  private resetLayoutHistory() {
    this.undoStack = [];
    this.redoStack = [];
    this.dragHistorySnapshot = null;
    this.resizeHistorySnapshot = null;
  }

  private commitUndoSnapshot(previous: string | null) {
    if (!previous || previous === this.captureLayoutState()) return;
    if (this.undoStack[this.undoStack.length - 1] !== previous) {
      this.undoStack.push(previous);
      if (this.undoStack.length > this.maxLayoutHistory) this.undoStack.shift();
    }
    this.redoStack = [];
  }

  private restoreLayoutHistoryState(serialized: string) {
    let parsed: any;
    try {
      parsed = JSON.parse(serialized);
    } catch (error) {
      console.warn('layout history restore failed', error);
      return false;
    }

    const restored = this.normalizeLayouterData(parsed);
    restored.dashboard = this.sanitizeDashboardLayout(restored.dashboard);
    this.device.data['layouterData'] = restored;
    this.ensureGridCapacity(restored.dashboard);
    this.syncWidgetFlags();
    this.clearSelection();
    this.LayouterService.updateConfig.next();
    this.changedOptions();
    this.scheduleGridRefresh([20, 140]);
    return true;
  }

  undoLayoutChange() {
    const previous = this.undoStack.pop();
    if (!previous) {
      this.noticeService.showToast('没有可撤销的修改');
      return;
    }
    const current = this.captureLayoutState();
    if (!this.restoreLayoutHistoryState(previous)) {
      this.undoStack.push(previous);
      return;
    }
    this.redoStack.push(current);
    this.noticeService.showToast('已撤销');
  }

  redoLayoutChange() {
    const next = this.redoStack.pop();
    if (!next) {
      this.noticeService.showToast('没有可重做的修改');
      return;
    }
    const current = this.captureLayoutState();
    if (!this.restoreLayoutHistoryState(next)) {
      this.redoStack.push(next);
      return;
    }
    this.undoStack.push(current);
    this.noticeService.showToast('已重做');
  }

  //清空组件
  async cleanWidgets() {
    const previous = this.captureLayoutState();
    this.dashboard = [];
    this.clearSelection();
    this.hasDebug = false;
    this.hasVideo = false;
    this.hasTiming = false;
    this.commitUndoSnapshot(previous);
  }

  //删除组件
  delWidget(item) {
    const previous = this.captureLayoutState();
    this.selectedWidgets.delete(item);
    if (!this.selectedWidgets.size) {
      this.selectionModeActive = false;
      this.mobileSelectionMode = false;
    }
    this.dashboard.splice(this.dashboard.indexOf(item), 1);
    if (item.type == 'deb') {
      this.hasDebug = false;
    }
    if (item.type == 'tim') {
      this.hasTiming = false;
    }
    this.commitUndoSnapshot(previous);
  }

  //添加组件
  addWidget(type) {
    const previous = this.captureLayoutState();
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
    this.commitUndoSnapshot(previous);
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
      col: `调色盘${index}`,
      cha: `图表${index}`,
      map: `地图${index}`,
      img: `网络图片${index}`,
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

  // 检测组件是否成功放置；失败时只删除对应组件并提示用户。
  iteminitCallback(GridsterItem, GridsterItemComponent) {
    if (this.mode == Mode.Edit) {
      if (typeof GridsterItemComponent.notPlaced != "undefined") {
        if (GridsterItemComponent.notPlaced) {
          // Gridster init callbacks are not guaranteed to match insertion order.
          const rejectedIndex = this.dashboard.indexOf(GridsterItem);
          if (rejectedIndex >= 0) this.dashboard.splice(rejectedIndex, 1);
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

  get selectionCount() {
    return this.selectedWidgets.size;
  }

  get hasSelection() {
    return this.selectionCount > 0;
  }

  get hasActiveSelection() {
    return this.selectionModeActive && this.hasSelection;
  }

  get marqueeStyle() {
    const rect = normalizeSelectionRect(this.marqueeStart, this.marqueeCurrent);
    return {
      'left.px': rect.left,
      'top.px': rect.top,
      'width.px': Math.max(0, rect.right - rect.left),
      'height.px': Math.max(0, rect.bottom - rect.top)
    };
  }

  isSelected(widget: GridsterItem) {
    return this.selectedWidgets.has(widget);
  }

  isSelectionDimmed(widget: GridsterItem) {
    return this.hasActiveSelection && !this.isSelected(widget);
  }

  onWidgetMouseDown(event: MouseEvent, widget: GridsterItem) {
    if (this.mode !== Mode.Edit || event.button !== 0) return;
    if (Date.now() - this.lastTouchInteractionAt < 800) return;
    this.closeContextMenu();

    if (event.ctrlKey || event.metaKey || event.shiftKey) {
      this.selectionModeActive = true;
      this.mobileSelectionMode = this.prefersMobileSelectionUI();
      this.toggleWidgetSelection(widget);
      this.suppressWidgetClickUntil = Date.now() + 350;
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (this.selectionModeActive) return;
    this.clearMouseSelectionTimer();
    this.mouseSelectionStart = this.getPointerPosition(event);
    this.mouseSelectionWidget = widget;
    this.mouseSelectionTimer = window.setTimeout(() => {
      if (this.mouseSelectionWidget !== widget) return;
      this.selectionModeActive = true;
      this.mobileSelectionMode = this.prefersMobileSelectionUI();
      this.selectOnlyWidget(widget);
      this.suppressWidgetClickUntil = Date.now() + 900;
      this.mouseSelectionTimer = 0;
      this.mouseSelectionWidget = null;
    }, 520);
  }

  onWidgetClick(event: MouseEvent, widget: GridsterItem) {
    if (this.mode !== Mode.Edit) return;
    event.preventDefault();
    event.stopPropagation();
    if (Date.now() < this.suppressTapUntil || Date.now() < this.suppressWidgetClickUntil) {
      return;
    }

    if (this.selectionModeActive) {
      this.toggleWidgetSelection(widget);
      return;
    }
    this.openWidgetEditor(widget);
  }

  onWidgetTouchStart(event: TouchEvent, widget: GridsterItem) {
    if (this.mode !== Mode.Edit) return;
    this.lastTouchInteractionAt = Date.now();
    this.clearTouchSelectionTimer();
    if (this.selectionModeActive) return;
    const point = this.getPointerPosition(event);
    this.touchSelectionStart = point;
    this.touchSelectionWidget = widget;
    this.touchSelectionTimer = window.setTimeout(() => {
      if (this.touchSelectionWidget !== widget) return;
      this.selectionModeActive = true;
      this.mobileSelectionMode = true;
      this.selectOnlyWidget(widget);
      this.suppressTapUntil = Date.now() + 900;
      this.touchSelectionTimer = 0;
      this.touchSelectionWidget = null;
    }, 520);
  }

  onWidgetTouchMove(event: TouchEvent) {
    if (!this.touchSelectionTimer) return;
    const point = this.getPointerPosition(event);
    if (Math.hypot(point.x - this.touchSelectionStart.x, point.y - this.touchSelectionStart.y) > 9) {
      this.clearTouchSelectionTimer();
    }
  }

  onWidgetTouchEnd() {
    this.clearTouchSelectionTimer();
  }

  onWidgetContextMenu(event: MouseEvent, widget: GridsterItem) {
    if (this.mode !== Mode.Edit) return;
    event.preventDefault();
    event.stopPropagation();
    this.selectionModeActive = true;
    if (!this.isSelected(widget)) this.selectOnlyWidget(widget);
    const menuWidth = 156;
    const menuHeight = 170;
    this.contextMenu = {
      visible: true,
      x: Math.max(8, Math.min(window.innerWidth - menuWidth - 8, event.clientX)),
      y: Math.max(8, Math.min(window.innerHeight - menuHeight - 8, event.clientY))
    };
  }

  onGridMouseDown(event: MouseEvent) {
    if (this.mode !== Mode.Edit || event.button !== 0) return;
    if (Date.now() - this.lastTouchInteractionAt < 800) return;
    const target = event.target as HTMLElement;
    const bounds = this.getSelectionHostBounds();
    if (!bounds || event.clientX < bounds.left || event.clientX > bounds.left + bounds.width
      || event.clientY < bounds.top || event.clientY > bounds.top + bounds.height) return;
    if (target?.closest([
      'gridster-item',
      '.layout-selection-toolbar',
      '.layout-context-menu',
      '.layouter-bar',
      '.glass-tuning-panel',
      '.generated-placement-bar',
      'ion-modal',
      'ion-alert',
      'ion-popover',
      'ion-action-sheet',
      'button',
      'a',
      'input',
      'textarea',
      'select',
      '[contenteditable="true"]',
      '[role="button"]'
    ].join(', '))) {
      return;
    }

    event.preventDefault();
    this.closeContextMenu();
    this.marqueeActive = true;
    this.marqueeMoved = false;
    this.marqueeStart = this.getSelectionPointerPosition(event, false);
    this.marqueeCurrent = { ...this.marqueeStart };
    const additive = event.ctrlKey || event.metaKey || event.shiftKey;
    this.marqueeBaseSelection = additive
      ? new Set(this.selectedWidgets)
      : new Set<GridsterItem>();
    if (!additive) {
      this.selectedWidgets.clear();
      this.selectionModeActive = false;
    }
    this.mobileSelectionMode = false;
  }

  @HostListener('document:mousemove', ['$event'])
  onDocumentMouseMove(event: MouseEvent) {
    if (this.mouseSelectionTimer) {
      const point = this.getPointerPosition(event);
      if (Math.hypot(point.x - this.mouseSelectionStart.x, point.y - this.mouseSelectionStart.y) > 9) {
        this.clearMouseSelectionTimer();
      }
    }
    if (!this.marqueeActive) return;
    event.preventDefault();
    this.marqueeCurrent = this.getSelectionPointerPosition(event, true);
    const distance = Math.hypot(
      this.marqueeCurrent.x - this.marqueeStart.x,
      this.marqueeCurrent.y - this.marqueeStart.y
    );
    if (distance < 4) return;

    this.marqueeMoved = true;
    this.selectionModeActive = true;
    const selectionRect = normalizeSelectionRect(this.marqueeStart, this.marqueeCurrent);
    const nextSelection = new Set(this.marqueeBaseSelection);
    this.dashboard.forEach(widget => {
      const component = this.options.api?.getItemComponent?.(widget);
      const element = component?.el as HTMLElement;
      if (!element?.getBoundingClientRect) return;
      const rect = clientRectToSelectionRect(
        element.getBoundingClientRect(),
        this.getSelectionHostBounds()
      );
      if (selectionRectsOverlap(selectionRect, rect)) nextSelection.add(widget);
    });
    this.selectedWidgets = nextSelection;
  }

  @HostListener('document:mouseup', ['$event'])
  onDocumentMouseUp(_event: MouseEvent) {
    this.clearMouseSelectionTimer();
    if (!this.marqueeActive) return;
    if (this.marqueeMoved) this.suppressGridClickUntil = Date.now() + 250;
    this.finishMarqueeSelection(false);
  }

  onGridClick(event: MouseEvent) {
    if (this.mode !== Mode.Edit) return;
    if (Date.now() < this.suppressGridClickUntil) return;
    const target = event.target as HTMLElement;
    if (target?.closest('gridster-item, .layout-selection-toolbar, .layout-context-menu')) return;
    if (this.selectionModeActive) this.clearSelection();
  }

  @HostListener('document:mousedown', ['$event'])
  onDocumentMouseDown(event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (this.contextMenu.visible && !target?.closest('.layout-context-menu')) this.closeContextMenu();
    this.onGridMouseDown(event);
  }

  @HostListener('document:keydown', ['$event'])
  onDocumentKeyDown(event: KeyboardEvent) {
    if (this.mode !== Mode.Edit || this.isEditableTarget(event.target as HTMLElement)) return;
    const command = resolveLayouterKeyboardCommand(event);
    if (command) {
      event.preventDefault();
      if (command === 'undo') this.undoLayoutChange();
      else if (command === 'redo') this.redoLayoutChange();
      else if (command === 'cut') this.cutSelectedWidgets();
      else if (command === 'copy') this.copySelectedWidgets();
      else if (command === 'paste') this.pasteWidgets();
      else if (command === 'select-all') this.selectAllWidgets();
      else if (command === 'save') this.LayouterService.requestSave();
    } else if (event.key === 'Escape' && this.marqueeActive) {
      this.finishMarqueeSelection(true);
    } else if (event.key === 'Escape') {
      this.clearSelection();
    }
  }

  selectOnlyWidget(widget: GridsterItem) {
    this.selectedWidgets.clear();
    this.selectedWidgets.add(widget);
  }

  selectAllWidgets() {
    this.closeContextMenu();
    this.selectedWidgets = new Set(this.dashboard);
    this.selectionModeActive = this.selectedWidgets.size > 0;
    this.mobileSelectionMode = false;
  }

  toggleWidgetSelection(widget: GridsterItem) {
    if (this.selectedWidgets.has(widget)) this.selectedWidgets.delete(widget);
    else this.selectedWidgets.add(widget);
    if (!this.selectedWidgets.size) {
      this.selectionModeActive = false;
      this.mobileSelectionMode = false;
    }
  }

  clearSelection() {
    if (this.activeDragSnapshots.length) return;
    this.finishMarqueeSelection(false);
    this.selectedWidgets.clear();
    this.selectionModeActive = false;
    this.mobileSelectionMode = false;
    this.closeContextMenu();
  }

  closeContextMenu() {
    if (!this.contextMenu.visible) return;
    this.contextMenu = { visible: false, x: 0, y: 0 };
  }

  async editSelectedWidget() {
    this.closeContextMenu();
    const widgets = this.dashboard.filter(widget => this.selectedWidgets.has(widget));
    if (!widgets.length) return;
    if (widgets.length === 1) {
      await this.openWidgetEditor(widgets[0]);
      return;
    }

    const type = widgets[0]?.type;
    if (!type || widgets.some(widget => widget?.type !== type)) {
      this.noticeService.showToast('批量编辑只支持同一类型的组件');
      return;
    }
    await this.openBatchWidgetEditor(widgets);
  }

  async openWidgetEditor(widget: GridsterItem) {
    const previous = this.captureLayoutState();
    const modal = await this.modalCtrl.create({
      component: WidgetEditor,
      componentProps: {
        widget,
        device: this.device
      }
    });
    modal.onDidDismiss().then(() => {
      this.resizeEvent.emit(widget);
      this.changedOptions();
      this.commitUndoSnapshot(previous);
    });
    await modal.present();
  }

  private async openBatchWidgetEditor(widgets: GridsterItem[]) {
    const previous = this.captureLayoutState();
    const draft = cloneWidgetForClipboard(widgets[0]);
    const commonKeys = getCommonEditableWidgetKeys(widgets);
    const modal = await this.modalCtrl.create({
      component: WidgetEditor,
      componentProps: {
        widget: draft,
        device: this.device,
        batchWidgets: widgets,
        batchCommonKeys: commonKeys
      }
    });
    modal.onDidDismiss().then(() => {
      widgets.forEach(widget => this.resizeEvent.emit(widget));
      this.changedOptions();
      this.commitUndoSnapshot(previous);
    });
    await modal.present();
  }

  async copySelectedWidgets(silent = false) {
    this.closeContextMenu();
    const widgets = this.dashboard.filter(widget => this.selectedWidgets.has(widget));
    if (!widgets.length) {
      this.noticeService.showToast('请先选择需要复制的组件');
      return;
    }

    const clipboard = createWidgetClipboard(widgets);
    const serialized = serializeWidgetClipboard(clipboard);
    try {
      window.localStorage.setItem(LAYOUTER_WIDGET_CLIPBOARD_KEY, serialized);
      this.clipboardAvailable = true;
    } catch (error) {
      console.warn('layout clipboard local write failed', error);
    }

    try {
      await navigator.clipboard?.writeText(serialized);
    } catch (error) {
      console.info('system clipboard unavailable; retained local layout clipboard');
    }
    if (!silent) {
      this.noticeService.showToast(`已复制 ${widgets.length} 个组件，可切换设备后粘贴`);
    }
  }

  async cutSelectedWidgets() {
    this.closeContextMenu();
    const widgets = this.dashboard.filter(widget => this.selectedWidgets.has(widget));
    if (!widgets.length) {
      this.noticeService.showToast('请先选择需要剪切的组件');
      return;
    }

    const previous = this.captureLayoutState();
    await this.copySelectedWidgets(true);
    const selected = new Set(widgets);
    this.dashboard = this.dashboard.filter(widget => !selected.has(widget));
    this.clearSelection();
    this.syncWidgetFlags();
    this.changedOptions();
    this.commitUndoSnapshot(previous);
    this.noticeService.showToast(`已剪切 ${widgets.length} 个组件`);
  }

  async pasteWidgets(replaceSelection = false) {
    this.closeContextMenu();
    const clipboard = await this.readWidgetClipboard();
    if (!clipboard) {
      this.noticeService.showToast('组件剪贴板为空');
      return;
    }

    const sourceWidgets = clipboard.widgets.map(source => {
      const widget = cloneWidgetForClipboard(source);
      widget.cols = this.toBoundedInt(widget.cols, 1, 1, this.gridCols);
      widget.rows = this.toBoundedInt(widget.rows, 1, 1, this.maxWidgetRows);
      widget.x = this.toBoundedInt(widget.x, 0, 0, this.gridCols - widget.cols);
      widget.y = this.toBoundedInt(widget.y, 0, 0, this.maxGridRows - widget.rows);
      delete widget.layerIndex;
      return widget;
    });
    const replaceTargets = replaceSelection
      ? this.dashboard.filter(widget => this.selectedWidgets.has(widget))
      : [];
    const replacing = replaceTargets.length > 0;
    const replacedSet = new Set(replaceTargets);
    const remainingDashboard = replacing
      ? this.dashboard.filter(widget => !replacedSet.has(widget))
      : this.dashboard;
    let placementWidgets: GridsterItem[];

    if (replacing) {
      placementWidgets = moveGroupToAnchor(
        sourceWidgets,
        {
          x: Math.min(...replaceTargets.map(widget => Number(widget.x) || 0)),
          y: Math.min(...replaceTargets.map(widget => Number(widget.y) || 0))
        },
        this.gridCols,
        this.maxGridRows
      );
    } else {
      const minY = Math.min(...sourceWidgets.map(widget => Number(widget.y) || 0));
      const preferredY = this.getDashboardUsedRows(this.dashboard) + (this.dashboard.length ? 1 : 0);
      const pasteY = findGroupPasteY(sourceWidgets, this.dashboard, preferredY, this.maxGridRows);
      if (pasteY == null) {
        this.noticeService.showToast('当前页面空间不足，无法粘贴这些组件');
        return;
      }
      placementWidgets = sourceWidgets.map(widget => ({
        ...widget,
        y: pasteY + ((Number(widget.y) || 0) - minY)
      }));
    }

    const usedKeys = new Set(
      remainingDashboard.map(widget => String(widget?.key || '')).filter(Boolean)
    );
    const pasted: GridsterItem[] = [];
    let skipped = 0;
    placementWidgets.forEach(source => {
      const widget = cloneWidgetForClipboard(source);
      if (replacing) widget.layerIndex = this.bottomLayerIndex;

      const nextKey = this.resolvePastedWidgetKey(widget, usedKeys);
      if (nextKey == null) {
        skipped++;
        return;
      }
      widget.key = nextKey;
      usedKeys.add(nextKey);
      pasted.push(widget);
    });

    if (!pasted.length) {
      this.noticeService.showToast('固定功能组件已存在，本次没有可粘贴内容');
      return;
    }

    const previous = this.captureLayoutState();

    if (replacing) {
      remainingDashboard.forEach(widget => {
        if (pasted.some(pastedWidget => widgetsOverlap(pastedWidget, widget))) {
          this.setWidgetLayer(widget, this.topLayerIndex);
        }
      });
      this.dashboard = [...remainingDashboard, ...pasted];
    } else {
      this.dashboard.push(...pasted);
    }
    this.selectedWidgets.clear();
    pasted.forEach(widget => this.selectedWidgets.add(widget));
    this.selectionModeActive = pasted.length > 0;
    this.mobileSelectionMode = false;
    this.syncWidgetFlags();
    this.ensureGridCapacity(this.dashboard, this.gridRowBuffer);
    this.changedOptions();
    this.scheduleGridRefresh([30, 160]);
    if (!replacing) window.setTimeout(() => this.scrollToBottom(), 40);
    const suffix = skipped ? `，跳过 ${skipped} 个重复固定组件` : '';
    const action = replacing ? '已原地替换' : '已粘贴';
    this.noticeService.showToast(`${action} ${pasted.length} 个组件${suffix}`);
    this.commitUndoSnapshot(previous);
  }

  async deleteSelectedWidgets() {
    this.closeContextMenu();
    const widgets = this.dashboard.filter(widget => this.selectedWidgets.has(widget));
    if (!widgets.length) {
      this.noticeService.showToast('请先选择需要删除的组件');
      return;
    }
    const confirmed = await this.noticeService.confirmAction(
      `确认删除已选的 ${widgets.length} 个组件？`,
      '确认',
      '取消'
    );
    if (!confirmed) return;

    const previous = this.captureLayoutState();
    const selected = new Set(widgets);
    this.dashboard = this.dashboard.filter(widget => !selected.has(widget));
    this.clearSelection();
    this.syncWidgetFlags();
    this.changedOptions();
    this.commitUndoSnapshot(previous);
    this.noticeService.showToast(`已删除 ${widgets.length} 个组件`);
  }

  private refreshClipboardAvailability() {
    try {
      this.clipboardAvailable = !!parseWidgetClipboard(
        window.localStorage.getItem(LAYOUTER_WIDGET_CLIPBOARD_KEY) || ''
      );
    } catch (error) {
      this.clipboardAvailable = false;
    }
  }

  private async readWidgetClipboard() {
    let systemText = '';
    try {
      systemText = await navigator.clipboard?.readText() || '';
    } catch (error) {
      systemText = '';
    }
    const systemClipboard = parseWidgetClipboard(systemText);
    if (systemClipboard) return systemClipboard;

    try {
      return parseWidgetClipboard(window.localStorage.getItem(LAYOUTER_WIDGET_CLIPBOARD_KEY) || '');
    } catch (error) {
      return null;
    }
  }

  private resolvePastedWidgetKey(widget: GridsterItem, usedKeys: Set<string>): string | null {
    const originalKey = String(widget?.key || '').trim();
    if (originalKey && !usedKeys.has(originalKey)) return originalKey;
    if (originalKey && this.clipboardFixedKeys.has(originalKey)) return null;

    const prefix = this.getWidgetKeyPrefix(String(widget?.type || 'w'));
    let index = 1;
    let candidate = `${prefix}${index}`;
    while (usedKeys.has(candidate)) {
      index++;
      candidate = `${prefix}${index}`;
    }
    return candidate;
  }

  private isEditableTarget(target: HTMLElement) {
    if (!target) return false;
    const tagName = String(target.tagName || '').toLowerCase();
    return tagName === 'input' || tagName === 'textarea' || tagName === 'select' || target.isContentEditable;
  }

  private clearTouchSelectionTimer() {
    if (this.touchSelectionTimer) window.clearTimeout(this.touchSelectionTimer);
    this.touchSelectionTimer = 0;
    this.touchSelectionWidget = null;
  }

  private clearMouseSelectionTimer() {
    if (this.mouseSelectionTimer) window.clearTimeout(this.mouseSelectionTimer);
    this.mouseSelectionTimer = 0;
    this.mouseSelectionWidget = null;
  }

  private finishMarqueeSelection(restoreBase: boolean) {
    if (!this.marqueeActive) return;
    if (restoreBase) this.selectedWidgets = new Set(this.marqueeBaseSelection);
    if (!this.selectedWidgets.size) this.selectionModeActive = false;
    this.marqueeActive = false;
    this.marqueeMoved = false;
    this.marqueeBaseSelection.clear();
  }

  private getPointerPosition(event: any) {
    const point = event?.touches?.[0] || event?.changedTouches?.[0] || event;
    return {
      x: Number(point?.clientX) || 0,
      y: Number(point?.clientY) || 0
    };
  }

  private getSelectionHostBounds() {
    const rect = this.hostElement.nativeElement.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height
    };
  }

  private getSelectionPointerPosition(event: MouseEvent, clamp: boolean) {
    return clientPointToSelectionPoint(
      { x: event.clientX, y: event.clientY },
      this.getSelectionHostBounds(),
      clamp
    );
  }

  private prefersMobileSelectionUI() {
    return window.innerWidth <= 600 || !!window.matchMedia?.('(pointer: coarse)').matches;
  }

  private onDragStart(
    item: GridsterItem,
    itemComponent: GridsterItemComponentInterface,
    event: MouseEvent
  ) {
    if (this.mode !== Mode.Edit) return;
    if (this.selectionModeActive && !this.isSelected(item)) {
      this.cancelUnselectedTouchDrag = true;
      this.activeDragSnapshots = [];
      this.activeDragPrimary = null;
      this.dragHistorySnapshot = null;
      return;
    }
    this.cancelUnselectedTouchDrag = false;
    this.dragHistorySnapshot = this.captureLayoutState();
    this.closeContextMenu();
    this.dragPointerStart = this.getPointerPosition(event);
    this.dragPointerDelta = { x: 0, y: 0 };
    this.dragPointerDistance = 0;
    this.activeDragPrimary = item;
    const dragWidgets = this.selectionModeActive
      ? this.dashboard.filter(widget => this.selectedWidgets.has(widget))
      : [item];
    this.activeDragSnapshots = dragWidgets
      .map(widget => {
        const component = widget === item
          ? itemComponent
          : this.options.api?.getItemComponent?.(widget) || null;
        const viewportRect = (component?.el as HTMLElement)?.getBoundingClientRect?.();
        const snapshot: SelectedDragSnapshot = {
          widget,
          component,
          x: Number(widget.x) || 0,
          y: Number(widget.y) || 0,
          layerIndex: typeof widget.layerIndex === 'number' ? widget.layerIndex : undefined,
          left: Number(component?.left) || 0,
          top: Number(component?.top) || 0,
          viewportLeft: Number(viewportRect?.left) || 0,
          viewportTop: Number(viewportRect?.top) || 0,
          scrollCorrectionX: 0,
          scrollCorrectionY: 0
        };
        widget.layerIndex = this.temporaryDragLayerIndex;
        if (component) {
          component.item.layerIndex = this.temporaryDragLayerIndex;
          component.$item.layerIndex = this.temporaryDragLayerIndex;
          component.renderer.addClass(component.el, 'layout-group-moving');
        }
        return snapshot;
      });

    this.clearActiveDragListeners();
    this.dragMoveUnlisten = this.render.listen('document', 'mousemove', moveEvent => this.onGroupDragMove(moveEvent));
    const touchMoveUnlisten = this.render.listen('document', 'touchmove', moveEvent => this.onGroupDragMove(moveEvent));
    const mouseUnlisten = this.dragMoveUnlisten;
    this.dragMoveUnlisten = () => {
      mouseUnlisten?.();
      touchMoveUnlisten?.();
    };
    this.dragScrollListener = () => this.scheduleGroupFollowerSync();
    document.addEventListener('scroll', this.dragScrollListener, true);
  }

  private onGroupDragMove(event: any) {
    if (!this.activeDragSnapshots.length) return;
    const point = this.getPointerPosition(event);
    const deltaX = point.x - this.dragPointerStart.x;
    const deltaY = point.y - this.dragPointerStart.y;
    this.dragPointerDelta = { x: deltaX, y: deltaY };
    this.dragPointerDistance = Math.max(this.dragPointerDistance, Math.hypot(deltaX, deltaY));
    this.activeDragSnapshots.forEach(snapshot => {
      if (!snapshot.component || snapshot.widget === this.activeDragPrimary) return;
      snapshot.component.renderer.setStyle(
        snapshot.component.el,
        'transform',
        `translate3d(${Math.round(snapshot.left + deltaX + snapshot.scrollCorrectionX)}px, ${Math.round(snapshot.top + deltaY + snapshot.scrollCorrectionY)}px, 0)`
      );
    });
  }

  @HostListener('document:wheel')
  onDocumentWheelDuringDrag() {
    if (this.activeDragSnapshots.length < 2) return;
    this.groupFollowerSyncTimers.forEach(timer => window.clearTimeout(timer));
    this.groupFollowerSyncTimers = [];
    this.scheduleGroupFollowerSync();
    [30, 80, 160].forEach(delay => {
      const timer = window.setTimeout(() => this.scheduleGroupFollowerSync(), delay);
      this.groupFollowerSyncTimers.push(timer);
    });
  }

  private scheduleGroupFollowerSync() {
    if (this.activeDragSnapshots.length < 2 || this.groupFollowerSyncFrame) return;
    this.groupFollowerSyncFrame = window.requestAnimationFrame(() => {
      this.groupFollowerSyncFrame = 0;
      this.syncGroupFollowersToPrimary();
    });
  }

  private syncGroupFollowersToPrimary() {
    const primary = this.activeDragSnapshots.find(snapshot => snapshot.widget === this.activeDragPrimary);
    const primaryElement = primary?.component?.el as HTMLElement;
    if (!primary || !primaryElement?.getBoundingClientRect) return;
    const primaryRect = primaryElement.getBoundingClientRect();

    this.activeDragSnapshots.forEach(snapshot => {
      if (!snapshot.component || snapshot === primary) return;
      const element = snapshot.component.el as HTMLElement;
      const currentRect = element.getBoundingClientRect();
      const desiredLeft = primaryRect.left + (snapshot.viewportLeft - primary.viewportLeft);
      const desiredTop = primaryRect.top + (snapshot.viewportTop - primary.viewportTop);
      snapshot.scrollCorrectionX += desiredLeft - currentRect.left;
      snapshot.scrollCorrectionY += desiredTop - currentRect.top;
      snapshot.component.renderer.setStyle(
        snapshot.component.el,
        'transform',
        `translate3d(${Math.round(snapshot.left + this.dragPointerDelta.x + snapshot.scrollCorrectionX)}px, ${Math.round(snapshot.top + this.dragPointerDelta.y + snapshot.scrollCorrectionY)}px, 0)`
      );
    });
  }

  private onDragStop(
    item: GridsterItem,
    itemComponent: GridsterItemComponentInterface,
    _event: MouseEvent
  ): void | Promise<never> {
    if (this.cancelUnselectedTouchDrag) {
      this.cancelUnselectedTouchDrag = false;
      this.dragHistorySnapshot = null;
      this.clearActiveDragListeners();
      return Promise.reject();
    }
    const primarySnapshot = this.activeDragSnapshots.find(snapshot => snapshot.widget === item);
    if (!primarySnapshot) {
      this.dragHistorySnapshot = null;
      this.clearActiveDragListeners();
      return;
    }

    const requestedDelta = {
      x: Number(itemComponent.$item.x) - primarySnapshot.x,
      y: Number(itemComponent.$item.y) - primarySnapshot.y
    };
    const delta = clampGroupDelta(
      this.activeDragSnapshots.map(snapshot => ({
        ...snapshot.widget,
        x: snapshot.x,
        y: snapshot.y
      })),
      requestedDelta,
      this.gridCols,
      this.maxGridRows
    );
    const moved = (delta.x !== 0 || delta.y !== 0) && this.dragPointerDistance >= 4;

    if (!moved) {
      this.activeDragSnapshots.forEach(snapshot => {
        if (typeof snapshot.layerIndex === 'undefined') delete snapshot.widget.layerIndex;
        else snapshot.widget.layerIndex = snapshot.layerIndex;
        if (snapshot.component) {
          if (typeof snapshot.layerIndex === 'undefined') {
            delete snapshot.component.item.layerIndex;
            delete snapshot.component.$item.layerIndex;
          } else {
            snapshot.component.item.layerIndex = snapshot.layerIndex;
            snapshot.component.$item.layerIndex = snapshot.layerIndex;
          }
          snapshot.component.setSize();
        }
      });
      this.dragHistorySnapshot = null;
      this.finishGroupDrag();
      return;
    }

    this.suppressWidgetClickUntil = Date.now() + 300;

    const movedWidgets = this.activeDragSnapshots.map(snapshot => ({
      ...snapshot.widget,
      x: snapshot.x + delta.x,
      y: snapshot.y + delta.y,
      layerIndex: this.bottomLayerIndex
    }));
    const selected = new Set(this.activeDragSnapshots.map(snapshot => snapshot.widget));
    this.dashboard.forEach(widget => {
      if (selected.has(widget)) return;
      if (movedWidgets.some(movedWidget => widgetsOverlap(movedWidget, widget))) {
        this.setWidgetLayer(widget, this.topLayerIndex);
      }
    });

    this.activeDragSnapshots.forEach(snapshot => {
      const finalX = snapshot.x + delta.x;
      const finalY = snapshot.y + delta.y;
      snapshot.widget.layerIndex = this.bottomLayerIndex;
      if (snapshot.widget === item) {
        snapshot.widget.x = finalX;
        snapshot.widget.y = finalY;
        itemComponent.$item.x = finalX;
        itemComponent.$item.y = finalY;
        itemComponent.$item.layerIndex = this.bottomLayerIndex;
        itemComponent.item.layerIndex = this.bottomLayerIndex;
        return;
      }

      snapshot.widget.x = finalX;
      snapshot.widget.y = finalY;
      if (snapshot.component) {
        snapshot.component.item.x = finalX;
        snapshot.component.item.y = finalY;
        snapshot.component.item.layerIndex = this.bottomLayerIndex;
        snapshot.component.$item.x = finalX;
        snapshot.component.$item.y = finalY;
        snapshot.component.$item.layerIndex = this.bottomLayerIndex;
        snapshot.component.setSize();
        snapshot.component.itemChanged();
      }
    });

    this.commitUndoSnapshot(this.dragHistorySnapshot);
    this.dragHistorySnapshot = null;
    this.finishGroupDrag();
    window.setTimeout(() => {
      this.ensureGridCapacity(this.dashboard);
      this.changedOptions();
      this.resizeEvent.emit(item);
    });
  }

  private finishGroupDrag() {
    this.activeDragSnapshots.forEach(snapshot => {
      if (!snapshot.component) return;
      snapshot.component.renderer.removeClass(snapshot.component.el, 'layout-group-moving');
      snapshot.component.setSize();
    });
    this.clearActiveDragListeners();
    this.activeDragSnapshots = [];
    this.activeDragPrimary = null;
    this.dragPointerDistance = 0;
    this.dragPointerDelta = { x: 0, y: 0 };
  }

  private onResizeStart() {
    if (this.mode !== Mode.Edit) return;
    this.resizeHistorySnapshot = this.captureLayoutState();
  }

  private onResizeStop() {
    this.commitUndoSnapshot(this.resizeHistorySnapshot);
    this.resizeHistorySnapshot = null;
  }

  private clearActiveDragListeners() {
    this.dragMoveUnlisten?.();
    this.dragMoveUnlisten = null;
    if (this.dragScrollListener) {
      document.removeEventListener('scroll', this.dragScrollListener, true);
      this.dragScrollListener = null;
    }
    if (this.groupFollowerSyncFrame) {
      window.cancelAnimationFrame(this.groupFollowerSyncFrame);
      this.groupFollowerSyncFrame = 0;
    }
    this.groupFollowerSyncTimers.forEach(timer => window.clearTimeout(timer));
    this.groupFollowerSyncTimers = [];
  }

  private setWidgetLayer(widget: GridsterItem, layerIndex: number) {
    widget.layerIndex = layerIndex;
    const component = this.options.api?.getItemComponent?.(widget);
    if (!component) return;
    component.item.layerIndex = layerIndex;
    component.$item.layerIndex = layerIndex;
    component.setSize();
  }

  DefaultMode() {
    this.clearSelection();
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
    const previous = this.captureLayoutState();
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
    this.commitUndoSnapshot(previous);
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

  private observeGridSize() {
    if (typeof ResizeObserver === 'undefined'
      || !this.gridsterBox
      || !this.gridsterBox.nativeElement) {
      return;
    }

    this.gridResizeObserver = new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect;
      const width = Math.round(rect?.width || 0);
      const height = Math.round(rect?.height || 0);
      if (width <= 0 || height <= 0) return;
      if (width === this.observedGridWidth && height === this.observedGridHeight) return;

      this.observedGridWidth = width;
      this.observedGridHeight = height;
      if (this.gridResizeFrame) {
        window.cancelAnimationFrame(this.gridResizeFrame);
      }
      this.gridResizeFrame = window.requestAnimationFrame(() => {
        this.gridResizeFrame = 0;
        this.refreshGridLayout();
      });
    });
    this.gridResizeObserver.observe(this.gridsterBox.nativeElement);
  }

  private disconnectGridSizeObserver() {
    this.gridResizeObserver?.disconnect();
    this.gridResizeObserver = null;
    if (this.gridResizeFrame) {
      window.cancelAnimationFrame(this.gridResizeFrame);
      this.gridResizeFrame = 0;
    }
  }

  private refreshGridLayout() {
    if (!this.gridsterBox || !this.gridsterBox.nativeElement) return;
    if (this.gridsterBox.nativeElement.clientWidth <= 0
      || this.gridsterBox.nativeElement.clientHeight <= 0) {
      return;
    }

    this.checkBackground();
    this.ensureGridCapacity(this.dashboard);
    if (this.options.api) {
      this.options.api.resize();
      this.options.api.optionsChanged();
    }

    if (this.mode == Mode.Edit) {
      this.scale();
    } else {
      this.rescale();
    }

    this.getBgPosition();
  }

  scrollToBottom() {
    window.requestAnimationFrame(() => {
      const host = this.gridsterBox?.nativeElement as HTMLElement;
      if (!host) return;
      const grid = host.querySelector('gridster') as HTMLElement;
      if (grid) {
        grid.scrollTop = grid.scrollHeight;
      }
      const items = host.querySelectorAll('gridster-item');
      const last = items.length > 0 ? items[items.length - 1] as HTMLElement : null;
      last?.scrollIntoView({ block: 'end', inline: 'nearest', behavior: 'smooth' });
    });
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
