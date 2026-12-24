import {
  Component,
  ElementRef,
  HostBinding,
  HostListener,
  NgZone,
  OnDestroy,
  OnInit,
  ViewChild
} from '@angular/core';
import { NavController } from '@ionic/angular';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader';
import { NoticeService } from 'src/app/core/services/notice.service';
import { HttpClient } from '@angular/common/http';
import { environment } from 'src/environments/environment';
import { ActivatedRoute, Router } from '@angular/router';
import { DataService } from 'src/app/core/services/data.service';
import { ImageService } from 'src/app/core/services/image.service';
import { ImageList } from 'src/app/configs/app.config';
import { DeviceService } from 'src/app/core/services/device.service';
import { ViewService } from 'src/app/core/services/view.service';
import {
  SpatialHome,
  SpatialHomeService,
  SpatialRoom,
  SpatialSelection
} from 'src/app/core/services/spatial-home.service';
import {
  computeSpatialRobustBox,
  configureSpatialRenderer,
  configureSpatialScene,
  createSpatialSampleCorners,
  convertSpatialGlbMaterials
} from 'src/app/core/functions/spatial-3d-rendering';

interface PlanPoint {
  x: number;
  y: number;
}

interface WallSegmentView {
  a: PlanPoint;
  b: PlanPoint;
  pathIndex: number;
  segmentIndex: number;
  closing: boolean;
}

interface FloorPlanDocument {
  v: number;
  unit: 'm';
  height: number;
  wallThickness: number;
  scaleMetersPerPixel: number;
  corners: Array<[number, number]>;
  paths?: Array<Array<[number, number]>>;
  closed: boolean;
  floor?: Array<[number, number]>;
  floorClosed?: boolean;
  showTracedModel?: boolean;
  updatedAt: number;
}

interface StoredFloorPlan {
  id: string;
  plan: FloorPlanDocument;
  imageDataUrl: string;
}

interface StoredGlbModel {
  id: string;
  name: string;
  buffer: ArrayBuffer;
  scale?: number;
  updatedAt: number;
}

interface ModelSpan {
  width: number;
  depth: number;
  height: number;
  centerX: number;
  centerY: number;
  centerZ: number;
}

type DevicePlacementStyle = 'icon' | 'card' | 'switch' | 'model';

interface DevicePlacement {
  deviceId: string;
  x: number;
  y: number;
  z: number;
  rotation?: number;
  rotationX: number;
  rotationY: number;
  rotationZ: number;
  scale: number;
  style: DevicePlacementStyle;
  jump?: boolean;
  updatedAt: number;
}

interface CameraWaypoint {
  id: string;
  px: number;
  py: number;
  pz: number;
  tx: number;
  ty: number;
  tz: number;
  fov?: number;
  durationMs?: number;
  litDeviceIds?: string[];
}

interface CameraPathDeleteUndo {
  kind: 'point' | 'all';
  points: CameraWaypoint[];
  index: number;
  selectedIndex: number;
}

interface CameraViewState {
  px: number;
  py: number;
  pz: number;
  tx: number;
  ty: number;
  tz: number;
  fov: number;
}

interface CameraWaypointTransition {
  startedAt: number;
  durationMs: number;
  fromPosition: THREE.Vector3;
  toPosition: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  fromFov: number;
  toFov: number;
}

interface StoredDeviceLayout {
  id: string;
  v: 1 | 2 | 3 | 4 | 5 | 6;
  placements: DevicePlacement[];
  cameraPath?: CameraWaypoint[];
  cameraView?: CameraViewState;
  viewMode?: 'perspective' | 'top';
  updatedAt: number;
}

@Component({
  selector: 'page-floorplan-3d',
  templateUrl: './floorplan-3d.html',
  styleUrls: ['./floorplan-3d.scss']
})
export class Floorplan3dPage implements OnInit, OnDestroy {
  @HostBinding('class.compact-layout') compactLayout = true;
  @HostBinding('class.narrow-layout') narrowLayout = true;
  @ViewChild('editorSvg') editorSvg: ElementRef<SVGSVGElement>;
  @ViewChild('previewWorkspace') previewWorkspace: ElementRef<HTMLElement>;
  @ViewChild('threeHost') threeHost: ElementRef<HTMLDivElement>;
  @ViewChild('glbInput') glbInput: ElementRef<HTMLInputElement>;
  @ViewChild('deviceGlbInput') deviceGlbInput: ElementRef<HTMLInputElement>;

  readonly editorWidth = 1000;
  readonly editorHeight = 700;
  storageId = 'home-main';
  glbStorageId = 'home-main-glb';
  deviceLayoutStorageId = 'home-main-devices';
  readonly maxGlbBytes = 15 * 1024 * 1024;

  activeMode: 'edit' | 'preview' = 'edit';
  traceMode: 'wall' | 'floor' | 'calibrate' = 'wall';
  imageDataUrl = '';
  glbModelName = '';
  glbSimplifyPercent = 0;
  glbScale = 1;
  showTracedModel = false;
  corners: PlanPoint[] = this.createSampleCorners();
  wallPathStarts: number[] = [0];
  floorOutline: PlanPoint[] = [];
  floorClosed = false;
  selectedWallPathIndex = -1;
  selectedWallSegmentIndex = -1;
  calibrationPoints: PlanPoint[] = [];
  calibrationMeters = 3;
  scaleMetersPerPixel = 0.008;
  wallHeight = 2.8;
  wallThickness = 0.12;
  closed = true;
  statusText = '示例户型';
  modelDiagnostics: Record<string, number> = null;
  placementMode = false;
  selectedDeviceId = '';
  editUnlocked = false;
  savingPlan = false;
  modelSettingsOpen = false;
  cameraPathOpen = false;
  autoRotate = false;
  modelJumping = false;
  selectedRotationAxis: 'x' | 'y' | 'z' = 'z';
  cameraPath: CameraWaypoint[] = [];
  cameraPathPlaying = false;
  selectedCameraWaypointIndex = -1;
  waypointCardPickMode = false;
  cameraWaypointDragIndex = -1;
  cameraPathDeleteUndo: CameraPathDeleteUndo = null;
  @HostBinding('class.tour-view') tourFullscreenActive = false;
  topViewMode = false;
  cameraPositionX = 0;
  cameraPositionY = 8;
  cameraPositionZ = 8;
  cameraTargetY = 0;
  cameraFov = 36;
  planeCaptureMode = false;
  captureHideDevices = true;
  captureZoom = 1;
  spatialHomes: SpatialHome[] = [];
  selectedHomeId = '';
  selectedRoomId = '';

  private draggingIndex = -1;
  private rotationFineAdjustment = false;
  private rotationInteractionDeviceId = '';
  private draggingFloorIndex = -1;
  private dragMoved = false;
  private glbBuffer: ArrayBuffer = null;
  private glbSpan: ModelSpan = null;
  private glbMeshes: THREE.Mesh[] = [];
  private glbModelRoot: THREE.Group = null;
  private modelVisualRoot: THREE.Group = null;
  private glbGroundObjects: THREE.Object3D[] = [];
  private glbSimplifyTimer: any = null;
  private deviceLayoutWriteQueue: Promise<void> = Promise.resolve();
  private glbAppliedScale = 1;
  private modelJumpStartedAt = 0;
  private modelJumpBaseY = 0;
  private modelRotationY = 0;
  private lastAnimationAt = 0;
  private renderer: THREE.WebGLRenderer = null;
  private scene: THREE.Scene = null;
  private camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = null;
  private perspectiveCamera: THREE.PerspectiveCamera = null;
  private orthographicCamera: THREE.OrthographicCamera = null;
  private perspectiveTarget = new THREE.Vector3();
  private controls: OrbitControls = null;
  private animationFrame = 0;
  private resizeObserver: ResizeObserver = null;
  private pageLayoutObserver: ResizeObserver = null;
  private resizeHandler = () => this.handleHostResize();
  private manualCameraInteractionHandler = () => {
    if (this.selectedCameraWaypointIndex < 0) return;
    this.stopCameraMotion(false);
  };
  private devicePlacements: { [deviceId: string]: DevicePlacement } = {};
  private deviceGlbModels = new Map<string, StoredGlbModel>();
  private deviceMeshes: THREE.Mesh[] = [];
  private deviceDataSubscription: any;
  private draggingDeviceMesh: THREE.Mesh = null;
  private draggingDeviceHitUv: THREE.Vector2 = null;
  private deviceDragMoved = false;
  private devicePointerStart = { x: 0, y: 0 };
  private readonly deviceRaycaster = new THREE.Raycaster();
  private readonly devicePointer = new THREE.Vector2();
  private focusDeviceId = '';
  private returnUrl = '';
  private storageReadFailed = false;
  private pendingPlacementMode = false;
  private pendingTopViewMode = false;
  private cameraPathStartedAt = 0;
  private cameraPathDurationMs = 0;
  private cameraPathSegmentIndex = 0;
  private cameraPathSegmentStartedAt = 0;
  private cameraPathStartSegment = 0;
  private cameraPathStopAfterSegment = -1;
  private cameraPositionCurve: THREE.Curve<THREE.Vector3> = null;
  private cameraTargetCurve: THREE.Curve<THREE.Vector3> = null;
  private cameraPathArcLuts: number[][] = [];
  private cameraWaypointTransition: CameraWaypointTransition = null;
  private waypointLitDeviceIds = new Set<string>();
  private waypointLightingRestoreTimer: any = null;
  private restoredCameraView: CameraViewState = null;
  private restoredTopViewMode = false;
  private placedSwitchPending = new Map<string, { target: 'on' | 'off'; expiresAt: number }>();
  private backgroundPointerStart: { x: number; y: number } = null;
  private canvasPointerDown = (event: PointerEvent) => this.onCanvasPointerDown(event);
  private canvasPointerMove = (event: PointerEvent) => this.onCanvasPointerMove(event);
  private canvasPointerUp = (event: PointerEvent) => this.onCanvasPointerUp(event);
  private fullscreenChangeHandler = () => this.onFullscreenChange();

  constructor(
    private navCtrl: NavController,
    private noticeService: NoticeService,
    private ngZone: NgZone,
    private http: HttpClient,
    private route: ActivatedRoute,
    private router: Router,
    private dataService: DataService,
    private imageService: ImageService,
    private deviceService: DeviceService,
    private spatialHomeService: SpatialHomeService,
    private viewService: ViewService,
    private hostElement: ElementRef<HTMLElement>
  ) { }

  async ngOnInit() {
    if (typeof ResizeObserver !== 'undefined') {
      this.pageLayoutObserver = new ResizeObserver(() => this.updatePageLayout());
      this.pageLayoutObserver.observe(this.hostElement.nativeElement);
    }
    document.addEventListener('fullscreenchange', this.fullscreenChangeHandler);
    document.addEventListener('webkitfullscreenchange', this.fullscreenChangeHandler as EventListener);
    const qaGlb = !environment.production && new URLSearchParams(window.location.search).get('qaGlb');
    this.focusDeviceId = String(this.route.snapshot.queryParamMap.get('device') || '');
    this.returnUrl = String(this.route.snapshot.queryParamMap.get('return') || '');
    this.pendingPlacementMode = this.route.snapshot.queryParamMap.get('place') === '1';
    this.pendingTopViewMode = this.route.snapshot.queryParamMap.get('view') === 'top';
    this.planeCaptureMode = this.route.snapshot.queryParamMap.get('capturePlane') === '1';
    const assignment = this.focusDeviceId ? this.spatialHomeService.getAssignment(this.focusDeviceId) : null;
    const homeId = String(this.route.snapshot.queryParamMap.get('home') || assignment?.homeId || this.spatialHomeService.active.homeId);
    const roomId = String(this.route.snapshot.queryParamMap.get('room') || assignment?.roomId || this.spatialHomeService.active.roomId);
    this.applySpatialSelection(this.spatialHomeService.select(homeId, roomId));
    if (qaGlb) {
      this.storageId = 'qa-home-main';
      this.glbStorageId = 'qa-home-main-glb';
      this.deviceLayoutStorageId = 'qa-home-main-devices';
    }
    await Promise.all([this.restorePlan(), this.restoreDeviceLayout()]);
    this.deviceDataSubscription = this.dataService.userDataLoader.subscribe(loaded => {
      if (loaded && this.scene) this.renderDeviceSprites();
    });
    if (this.canPreview) {
      this.activeMode = 'preview';
      this.editUnlocked = !this.planeCaptureMode && this.route.snapshot.queryParamMap.get('edit') === '1';
      setTimeout(() => this.buildScene());
    } else {
      this.activeMode = 'edit';
      this.editUnlocked = true;
      if (this.planeCaptureMode) {
        this.planeCaptureMode = false;
        this.noticeService.showToast('请先导入 GLB 或完成描墙，再截取俯视图');
      }
    }
    if (!environment.production) {
      setTimeout(() => void this.loadQaGlbFixture());
    }
  }

  ngOnDestroy() {
    this.pageLayoutObserver?.disconnect();
    document.removeEventListener('fullscreenchange', this.fullscreenChangeHandler);
    document.removeEventListener('webkitfullscreenchange', this.fullscreenChangeHandler as EventListener);
    if (this.scene && !this.planeCaptureMode) {
      this.captureHomeBannerPreview();
      void this.writeStoredDeviceLayout().catch(() => { });
    }
    this.deviceDataSubscription?.unsubscribe?.();
    this.placedSwitchPending.clear();
    this.destroyScene();
  }

  @HostListener('window:resize')
  updatePageLayout() {
    // Use logical page width, not the browser width or the scaled phone shell bounds.
    const width = this.hostElement.nativeElement.clientWidth;
    if (!width) return;
    const compact = width <= 720;
    const narrow = width <= 560;
    if (this.compactLayout === compact && this.narrowLayout === narrow) return;
    this.ngZone.run(() => {
      this.compactLayout = compact;
      this.narrowLayout = narrow;
    });
  }

  get wallSegments(): WallSegmentView[] {
    const segments: WallSegmentView[] = [];
    this.getWallPaths().forEach((path, pathIndex) => {
      for (let segmentIndex = 0; segmentIndex < path.length - 1; segmentIndex++) {
        segments.push({
          a: path[segmentIndex],
          b: path[segmentIndex + 1],
          pathIndex,
          segmentIndex,
          closing: false
        });
      }
      if (this.closed && pathIndex === 0 && this.wallPathStarts.length === 1 && path.length > 2) {
        segments.push({
          a: path[path.length - 1],
          b: path[0],
          pathIndex,
          segmentIndex: path.length - 1,
          closing: true
        });
      }
    });
    return segments;
  }

  get floorSegments(): Array<{ a: PlanPoint; b: PlanPoint; index: number }> {
    const segments = this.floorOutline.slice(1).map((point, index) => ({
      a: this.floorOutline[index],
      b: point,
      index
    }));
    if (this.floorClosed && this.floorOutline.length > 2) {
      segments.push({
        a: this.floorOutline[this.floorOutline.length - 1],
        b: this.floorOutline[0],
        index: this.floorOutline.length - 1
      });
    }
    return segments;
  }

  get floorPolygonPoints(): string {
    return this.floorOutline.map(point => `${point.x},${point.y}`).join(' ');
  }

  get planWidthMeters() {
    const points = this.getPlanEditorPoints();
    if (!points.length) return 0;
    const xs = points.map(point => point.x);
    return (Math.max(...xs) - Math.min(...xs)) * this.scaleMetersPerPixel;
  }

  get planDepthMeters() {
    const points = this.getPlanEditorPoints();
    if (!points.length) return 0;
    const ys = points.map(point => point.y);
    return (Math.max(...ys) - Math.min(...ys)) * this.scaleMetersPerPixel;
  }

  get deviceCount(): number {
    return Array.isArray(this.dataService.device?.list)
      ? this.dataService.device.list.length
      : 0;
  }

  get placedDeviceIds(): string[] {
    const ids = Array.isArray(this.dataService.device?.list) ? this.dataService.device.list : [];
    return ids.filter(id => !!this.dataService.device?.dict?.[id] && !!this.devicePlacements[id]);
  }

  get unplacedDeviceIds(): string[] {
    const ids = Array.isArray(this.dataService.device?.list) ? this.dataService.device.list : [];
    return ids.filter(id => !!this.dataService.device?.dict?.[id] && !this.devicePlacements[id]);
  }

  get selectedPlacement(): DevicePlacement | null {
    return this.selectedDeviceId ? this.devicePlacements[this.selectedDeviceId] || null : null;
  }

  get selectedHome(): SpatialHome | null {
    return this.spatialHomes.find(home => home.id === this.selectedHomeId) || null;
  }

  get availableRooms(): SpatialRoom[] {
    return this.selectedHome?.rooms || [];
  }

  get activeSpaceLabel(): string {
    return this.spatialHomeService.roomLabel({
      homeId: this.selectedHomeId,
      roomId: this.selectedRoomId
    });
  }

  get wallPathCount(): number {
    return this.getWallPaths().filter(path => path.length >= 2).length;
  }

  get hasSelectedWall(): boolean {
    return this.selectedWallPathIndex >= 0;
  }

  get selectedDeviceName(): string {
    const device = this.dataService.device?.dict?.[this.selectedDeviceId];
    return device?.config?.customName || this.selectedDeviceId;
  }

  getDeviceName(deviceId: string): string {
    const device = this.dataService.device?.dict?.[deviceId];
    return device?.config?.customName || deviceId;
  }

  getDeviceIconUrl(deviceId: string): string {
    return this.resolveDeviceIconUrl(this.dataService.device?.dict?.[deviceId]);
  }

  async back() {
    if (this.tourFullscreenActive) {
      await this.exitCameraTourFullscreen();
      return;
    }
    if (this.planeCaptureMode) {
      this.navCtrl.navigateBack(this.returnUrl || '/home-2d');
      return;
    }
    if (this.editUnlocked || this.placementMode) this.lockPreviewMode('展示模式已锁定');
    if (this.scene) {
      this.captureHomeBannerPreview();
      try {
        await this.writeStoredDeviceLayout();
      } catch (_error) { }
    }
    this.navCtrl.navigateBack(this.returnUrl || '/view/home');
  }

  async selectHome(homeId: string) {
    const home = this.spatialHomes.find(item => item.id === homeId) || this.spatialHomes[0];
    if (!home) return;
    await this.switchSpatialSelection({ homeId: home.id, roomId: home.rooms[0].id });
  }

  async selectRoom(roomId: string) {
    if (!this.selectedHomeId || !roomId) return;
    await this.switchSpatialSelection({ homeId: this.selectedHomeId, roomId });
  }

  async createHome() {
    await this.switchSpatialSelection(this.spatialHomeService.createHome());
    this.statusText = '已新建住宅，可导入该住宅的 GLB 或描画户型';
  }

  async createRoom() {
    await this.switchSpatialSelection(this.spatialHomeService.createRoom(this.selectedHomeId));
    this.statusText = '已新建房间，可导入独立 GLB 或使用描墙';
  }

  private applySpatialSelection(selection: SpatialSelection) {
    this.selectedHomeId = selection.homeId;
    this.selectedRoomId = selection.roomId;
    this.spatialHomes = this.spatialHomeService.homes;
    const storage = this.spatialHomeService.getStorageIds(selection);
    this.storageId = storage.plan;
    this.glbStorageId = storage.glb;
    this.deviceLayoutStorageId = storage.devices;
  }

  private async switchSpatialSelection(selection: SpatialSelection) {
    if (selection.homeId === this.selectedHomeId && selection.roomId === this.selectedRoomId) return;
    await this.persistCurrentSpaceSilently();
    this.destroyScene();
    this.resetSpaceRuntime();
    this.applySpatialSelection(this.spatialHomeService.select(selection.homeId, selection.roomId));
    await Promise.all([this.restorePlan(), this.restoreDeviceLayout()]);
    if (this.canPreview) {
      this.activeMode = 'preview';
      this.editUnlocked = false;
      setTimeout(() => this.buildScene());
    } else {
      this.activeMode = 'edit';
      this.editUnlocked = true;
    }
  }

  private async persistCurrentSpaceSilently() {
    if (this.storageReadFailed) return;
    try {
      if (this.wallSegments.length > 0 || this.floorOutline.length >= 3) {
        await this.writeStoredPlan({
          id: this.storageId,
          plan: this.createDocument(),
          imageDataUrl: this.imageDataUrl
        });
      }
      if (this.glbBuffer) {
        await this.writeStoredGlb({
          id: this.glbStorageId,
          name: this.glbModelName || 'model.glb',
          buffer: this.glbBuffer.slice(0),
          scale: this.glbScale,
          updatedAt: Date.now()
        });
      }
      await this.writeStoredDeviceLayout();
    } catch (_error) {
      this.noticeService.showToast('切换房间前的本地保存失败');
    }
  }

  private resetSpaceRuntime() {
    this.storageReadFailed = false;
    this.imageDataUrl = '';
    this.glbBuffer = null;
    this.glbSpan = null;
    this.glbMeshes = [];
    if (this.modelJumping && this.glbModelRoot) this.glbModelRoot.position.y = this.modelJumpBaseY;
    this.glbModelRoot = null;
    this.modelVisualRoot = null;
    this.glbGroundObjects = [];
    this.glbModelName = '';
    this.glbScale = 1;
    this.glbAppliedScale = 1;
    this.showTracedModel = false;
    this.modelJumping = false;
    this.glbSimplifyPercent = 0;
    this.modelDiagnostics = null;
    this.corners = this.createSampleCorners();
    this.wallPathStarts = [0];
    this.floorOutline = [];
    this.floorClosed = false;
    this.clearWallSelection();
    this.closed = true;
    this.devicePlacements = {};
    this.selectedDeviceId = '';
    this.cameraPath = [];
    this.cameraPathDeleteUndo = null;
    this.selectedCameraWaypointIndex = -1;
    this.waypointCardPickMode = false;
    this.restoredCameraView = null;
    this.restoredTopViewMode = false;
    this.modelSettingsOpen = false;
    this.cameraPathOpen = false;
    this.placementMode = false;
    this.modelJumping = false;
    this.modelJumpStartedAt = 0;
    this.modelJumpBaseY = 0;
    this.modelRotationY = 0;
    this.lastAnimationAt = 0;
    this.deviceGlbModels.clear();
  }

  setActiveMode(mode: 'edit' | 'preview') {
    if (mode !== this.activeMode) this.commitSelectedCameraWaypointBeforeAction();
    if (mode === 'edit' && !this.editUnlocked) {
      this.noticeService.showToast('请先解锁编辑');
      return;
    }
    if (mode === 'preview' && !this.canPreview) {
      this.noticeService.showToast('请先描画至少一段墙线，或导入 GLB 模型');
      return;
    }
    this.normalizeDimensions();
    this.activeMode = mode;
    if (mode === 'preview') {
      setTimeout(() => this.buildScene());
    } else {
      this.destroyScene();
    }
  }

  openGlbPicker() {
    if (!this.editUnlocked) {
      this.noticeService.showToast('请先解锁编辑');
      return;
    }
    this.glbInput?.nativeElement?.click();
  }

  get canPreview(): boolean {
    return !!this.glbBuffer || this.wallSegments.length > 0
      || (this.floorClosed && this.floorOutline.length >= 3);
  }

  get hasTracedModel(): boolean {
    return this.wallSegments.length > 0 || (this.floorClosed && this.floorOutline.length >= 3);
  }

  get renderImportedGlb(): boolean {
    return !!this.glbBuffer && !(this.showTracedModel && this.hasTracedModel);
  }

  async toggleEditLock() {
    if (!this.canPreview && this.editUnlocked) {
      this.noticeService.showToast('请先描画墙线或导入 GLB 模型');
      return;
    }
    if (this.editUnlocked) {
      await this.savePlan();
    } else {
      this.editUnlocked = true;
      this.modelSettingsOpen = false;
      this.cameraPathOpen = false;
      this.stopCameraMotion();
      this.resetModelRotation();
      this.statusText = '编辑已解锁';
      if (this.activeMode === 'preview') setTimeout(() => this.setPlacementMode(true));
    }
  }

  private lockPreviewMode(statusText: string) {
    this.editUnlocked = false;
    this.modelSettingsOpen = false;
    this.cameraPathOpen = false;
    this.waypointCardPickMode = false;
    this.pendingPlacementMode = false;
    this.pendingTopViewMode = false;
    this.restoredTopViewMode = false;
    this.stopCameraMotion();
    this.resetModelRotation();
    if (this.placementMode) this.setPlacementMode(false);
    else if (this.topViewMode) this.activatePerspectiveCamera(true);
    this.placementMode = false;
    if (this.activeMode !== 'preview') {
      this.activeMode = 'preview';
      setTimeout(() => this.buildScene());
    }
    this.statusText = statusText;
    setTimeout(() => this.captureHomeBannerPreview(), 80);
  }

  setTraceMode(mode: 'wall' | 'floor' | 'calibrate') {
    this.traceMode = mode;
    if (mode === 'calibrate') {
      this.calibrationPoints = [];
      this.statusText = '标定尺寸';
    } else if (mode === 'floor') {
      this.statusText = this.floorClosed ? '地板轮廓已闭合' : '描画可选地板轮廓';
    } else {
      this.statusText = this.closed ? '外墙轮廓已闭合' : '描画墙线';
    }
  }

  setShowTracedModel(enabled: boolean) {
    this.showTracedModel = !!enabled;
    this.statusText = this.showTracedModel
      ? '当前展示描墙模型，已导入 GLB 仍保留在本机'
      : '当前展示已导入 GLB 模型';
    if (this.activeMode === 'preview') setTimeout(() => this.buildScene());
  }

  onStagePointerDown(event: PointerEvent) {
    if (this.draggingIndex >= 0 || this.draggingFloorIndex >= 0) return;
    const point = this.toEditorPoint(event);
    if (!point) return;

    if (this.traceMode === 'calibrate') {
      if (this.calibrationPoints.length >= 2) this.calibrationPoints = [];
      this.calibrationPoints = this.calibrationPoints.concat(point);
      if (this.calibrationPoints.length === 2) this.applyCalibration();
      return;
    }

    if (this.traceMode === 'floor') {
      if (this.floorClosed) {
        this.statusText = '请先打开或清空地板轮廓';
        return;
      }
      this.floorOutline = this.floorOutline.concat(point);
      this.statusText = `${this.floorOutline.length} 个地板轮廓点`;
      return;
    }

    if (this.closed) {
      this.statusText = '请先点击“新墙线”开始增加内墙';
      return;
    }
    this.corners = this.corners.concat(point);
    this.statusText = `${this.corners.length} 个墙角`;
  }

  beginDrag(event: PointerEvent, index: number) {
    event.preventDefault();
    event.stopPropagation();
    this.draggingIndex = index;
    this.selectWallPathByCorner(index);
    this.dragMoved = false;
    if (this.editorSvg?.nativeElement?.setPointerCapture) {
      this.editorSvg.nativeElement.setPointerCapture(event.pointerId);
    }
  }

  beginFloorDrag(event: PointerEvent, index: number) {
    event.preventDefault();
    event.stopPropagation();
    this.draggingFloorIndex = index;
    this.dragMoved = false;
    if (this.editorSvg?.nativeElement?.setPointerCapture) {
      this.editorSvg.nativeElement.setPointerCapture(event.pointerId);
    }
  }

  onStagePointerMove(event: PointerEvent) {
    if (this.draggingIndex < 0 && this.draggingFloorIndex < 0) return;
    const point = this.toEditorPoint(event);
    if (!point) return;
    if (this.draggingFloorIndex >= 0) {
      const nextFloor = this.floorOutline.slice();
      nextFloor[this.draggingFloorIndex] = point;
      this.floorOutline = nextFloor;
    } else {
      const next = this.corners.slice();
      next[this.draggingIndex] = point;
      this.corners = next;
    }
    this.dragMoved = true;
  }

  endDrag(event: PointerEvent) {
    if (this.draggingIndex < 0 && this.draggingFloorIndex < 0) return;
    if (this.editorSvg?.nativeElement?.releasePointerCapture) {
      try { this.editorSvg.nativeElement.releasePointerCapture(event.pointerId); } catch (_error) { }
    }
    if (this.dragMoved) {
      this.statusText = this.draggingFloorIndex >= 0 ? '地板轮廓已调整' : '墙角已调整';
    }
    this.draggingIndex = -1;
    this.draggingFloorIndex = -1;
    this.dragMoved = false;
  }

  toggleClosed() {
    if (this.wallPathStarts.length > 1) {
      this.noticeService.showToast('多段墙线不需要闭合');
      return;
    }
    if (!this.closed && this.corners.length < 3) {
      this.noticeService.showToast('至少需要三个墙角');
      return;
    }
    this.closed = !this.closed;
    this.statusText = this.closed ? '轮廓已闭合' : '轮廓已打开';
  }

  toggleFloorClosed() {
    if (!this.floorClosed && this.floorOutline.length < 3) {
      this.noticeService.showToast('地板轮廓至少需要三个点');
      return;
    }
    this.floorClosed = !this.floorClosed;
    this.statusText = this.floorClosed ? '地板轮廓已闭合' : '地板轮廓已打开';
  }

  undoActivePoint() {
    if (this.traceMode === 'floor') {
      if (!this.floorOutline.length) return;
      this.floorClosed = false;
      this.floorOutline = this.floorOutline.slice(0, -1);
      this.statusText = this.floorOutline.length
        ? `${this.floorOutline.length} 个地板轮廓点`
        : '尚未描画地板轮廓';
      return;
    }
    this.undoPoint();
  }

  undoPoint() {
    if (!this.corners.length) return;
    this.closed = false;
    this.corners = this.corners.slice(0, -1);
    this.wallPathStarts = this.wallPathStarts.filter(start => start < this.corners.length);
    if (!this.wallPathStarts.length) this.wallPathStarts = [0];
    this.statusText = this.corners.length ? `${this.corners.length} 个墙角` : '尚未描画墙角';
  }

  startNewWallPath() {
    const currentStart = this.wallPathStarts[this.wallPathStarts.length - 1] || 0;
    const currentLength = this.corners.length - currentStart;
    if (!this.closed && currentLength > 0 && currentLength < 2) {
      this.noticeService.showToast('当前墙线至少需要两个点');
      return;
    }
    this.closed = false;
    if (this.corners.length > 0 && this.wallPathStarts.indexOf(this.corners.length) < 0) {
      this.wallPathStarts = this.wallPathStarts.concat(this.corners.length);
    }
    this.traceMode = 'wall';
    this.statusText = '新墙线：请依次点选墙角';
  }

  selectWallSegment(event: PointerEvent, segment: WallSegmentView) {
    event.preventDefault();
    event.stopPropagation();
    this.selectedWallPathIndex = segment.pathIndex;
    this.selectedWallSegmentIndex = segment.segmentIndex;
    this.traceMode = 'wall';
    this.statusText = `已选择墙线 ${segment.pathIndex + 1}-${segment.segmentIndex + 1}`;
  }

  isWallSegmentSelected(segment: WallSegmentView): boolean {
    return this.selectedWallPathIndex === segment.pathIndex
      && this.selectedWallSegmentIndex === segment.segmentIndex;
  }

  isCornerInSelectedPath(index: number): boolean {
    return this.findWallPathIndexByCorner(index) === this.selectedWallPathIndex;
  }

  deleteSelectedWallSegment() {
    const paths = this.getWallPaths();
    const pathIndex = this.selectedWallPathIndex;
    const segmentIndex = this.selectedWallSegmentIndex;
    const path = paths[pathIndex];
    if (!path || segmentIndex < 0) {
      this.noticeService.showToast('请先点选要删除的墙段');
      return;
    }
    if (this.closed && pathIndex === 0 && segmentIndex === path.length - 1) {
      this.closed = false;
      this.clearWallSelection();
      this.statusText = '闭合墙段已删除，轮廓保持打开';
      return;
    }
    if (segmentIndex >= path.length - 1) return;
    const replacements = [
      path.slice(0, segmentIndex + 1),
      path.slice(segmentIndex + 1)
    ].filter(part => part.length >= 2);
    paths.splice(pathIndex, 1, ...replacements);
    this.setWallPaths(paths);
    this.closed = false;
    this.clearWallSelection();
    this.statusText = replacements.length > 1 ? '墙段已删除并拆成两条墙线' : '墙段已删除';
  }

  deleteSelectedWallPath() {
    const paths = this.getWallPaths();
    const pathIndex = this.selectedWallPathIndex;
    if (!paths[pathIndex]) {
      this.noticeService.showToast('请先点选一条墙线');
      return;
    }
    paths.splice(pathIndex, 1);
    this.setWallPaths(paths);
    this.closed = false;
    this.clearWallSelection();
    this.statusText = '整条墙线已删除';
  }

  connectSelectedWallPath() {
    const paths = this.getWallPaths();
    const selectedIndex = this.selectedWallPathIndex;
    const selected = paths[selectedIndex];
    if (!selected || selected.length < 2) {
      this.noticeService.showToast('请先点选要连接的墙线');
      return;
    }
    if (paths.filter(path => path.length >= 2).length < 2) {
      this.noticeService.showToast('没有其他墙线可连接');
      return;
    }

    type Join = { targetIndex: number; aEnd: 'start' | 'end'; bEnd: 'start' | 'end'; distance: number };
    const start = selected[0];
    const end = selected[selected.length - 1];
    let nearest: Join = null;
    paths.forEach((path, targetIndex) => {
      if (targetIndex === selectedIndex || path.length < 2) return;
      const targetStart = path[0];
      const targetEnd = path[path.length - 1];
      const candidates: Join[] = [
        { targetIndex, aEnd: 'start', bEnd: 'start', distance: this.pointDistance(start, targetStart) },
        { targetIndex, aEnd: 'start', bEnd: 'end', distance: this.pointDistance(start, targetEnd) },
        { targetIndex, aEnd: 'end', bEnd: 'start', distance: this.pointDistance(end, targetStart) },
        { targetIndex, aEnd: 'end', bEnd: 'end', distance: this.pointDistance(end, targetEnd) }
      ];
      candidates.forEach(candidate => {
        if (!nearest || candidate.distance < nearest.distance) nearest = candidate;
      });
    });
    if (!nearest) return;

    const target = paths[nearest.targetIndex];
    let first: PlanPoint[];
    let second: PlanPoint[];
    if (nearest.aEnd === 'end' && nearest.bEnd === 'start') {
      first = selected;
      second = target;
    } else if (nearest.aEnd === 'end' && nearest.bEnd === 'end') {
      first = selected;
      second = target.slice().reverse();
    } else if (nearest.aEnd === 'start' && nearest.bEnd === 'end') {
      first = target;
      second = selected;
    } else {
      first = selected.slice().reverse();
      second = target;
    }
    const joined = first.concat(
      this.pointDistance(first[first.length - 1], second[0]) < 0.5 ? second.slice(1) : second
    );
    const insertAt = Math.min(selectedIndex, nearest.targetIndex);
    const nextPaths = paths.filter((_path, index) => index !== selectedIndex && index !== nearest.targetIndex);
    nextPaths.splice(insertAt, 0, joined);
    this.setWallPaths(nextPaths);
    this.closed = false;
    this.selectedWallPathIndex = insertAt;
    this.selectedWallSegmentIndex = Math.max(0, first.length - 1);
    this.statusText = `已连接最近墙线，连接距离 ${(nearest.distance * this.scaleMetersPerPixel).toFixed(2)} m`;
  }

  clearFloorOutline() {
    this.floorOutline = [];
    this.floorClosed = false;
    this.traceMode = 'floor';
    this.statusText = '地板轮廓已清空';
  }

  resetPlan() {
    this.imageDataUrl = '';
    this.glbBuffer = null;
    this.glbSpan = null;
    this.glbModelName = '';
    this.glbScale = 1;
    this.glbAppliedScale = 1;
    this.showTracedModel = false;
    this.modelDiagnostics = null;
    this.corners = this.createSampleCorners();
    this.wallPathStarts = [0];
    this.floorOutline = [];
    this.floorClosed = false;
    this.clearWallSelection();
    this.calibrationPoints = [];
    this.calibrationMeters = 3;
    this.scaleMetersPerPixel = 0.008;
    this.wallHeight = 2.8;
    this.wallThickness = 0.12;
    this.closed = true;
    this.traceMode = 'wall';
    this.statusText = '示例户型已恢复';
    this.devicePlacements = {};
    this.selectedDeviceId = '';
    this.cameraPathDeleteUndo = null;
  }

  async importFloorplan(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input?.files?.[0];
    if (!file) return;
    try {
      this.imageDataUrl = await this.resizeImage(file);
      this.corners = [];
      this.wallPathStarts = [0];
      this.floorOutline = [];
      this.floorClosed = false;
      this.clearWallSelection();
      this.calibrationPoints = [];
      this.closed = false;
      this.traceMode = 'wall';
      this.statusText = '图片已导入';
    } catch (error) {
      this.noticeService.showToast(error instanceof Error ? error.message : '户型图导入失败');
    } finally {
      input.value = '';
    }
  }

  async importGlb(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input?.files?.[0];
    if (!file) return;
    try {
      if (!/\.glb$/i.test(file.name)) {
        throw new Error('请选择 .glb 模型文件');
      }
      if (file.size > this.maxGlbBytes) {
        throw new Error('GLB 模型不能超过 15MB');
      }
      const buffer = await file.arrayBuffer();
      this.validateGlbBuffer(buffer);
      this.glbBuffer = buffer;
      this.glbModelName = file.name;
      this.glbScale = 1;
      this.glbAppliedScale = 1;
      this.statusText = 'GLB 模型已导入，保存后生效于本机';
      this.setActiveMode('preview');
    } catch (error) {
      this.noticeService.showToast(error instanceof Error ? error.message : 'GLB 导入失败');
    } finally {
      input.value = '';
    }
  }

  async removeGlb() {
    this.glbBuffer = null;
    this.glbSpan = null;
    this.glbModelName = '';
    this.glbScale = 1;
    this.glbAppliedScale = 1;
    this.showTracedModel = false;
    this.modelDiagnostics = null;
    try {
      await this.deleteStoredGlb();
    } catch (_error) { }
    this.statusText = '已移除 GLB 模型';
    if (this.activeMode === 'preview') {
      if (this.canPreview) {
        setTimeout(() => this.buildScene());
      } else {
        this.setActiveMode('edit');
      }
    }
  }

  private async savePlan() {
    if (this.savingPlan) return;
    if (this.storageReadFailed) {
      this.noticeService.showToast('本地配置读取失败，原记录已保留；请重新打开编辑器后再保存');
      return;
    }
    const hasOutline = this.wallSegments.length > 0 || this.floorOutline.length >= 3;
    if (!hasOutline && !this.glbBuffer) {
      this.noticeService.showToast('请先描画至少一段墙线，或导入 GLB 模型');
      return;
    }
    this.normalizeDimensions();
    this.savingPlan = true;
    try {
      if (hasOutline) {
        const stored: StoredFloorPlan = {
          id: this.storageId,
          plan: this.createDocument(),
          imageDataUrl: this.imageDataUrl
        };
        await this.writeStoredPlan(stored);
      }
      if (this.glbBuffer) {
        await this.writeStoredGlb({
          id: this.glbStorageId,
          name: this.glbModelName || 'model.glb',
          buffer: this.glbBuffer.slice(0),
          scale: this.glbScale,
          updatedAt: Date.now()
        });
      }
      this.commitCameraWaypointFromView(this.selectedCameraWaypointIndex);
      await this.deviceLayoutWriteQueue.catch(() => { });
      await this.writeStoredDeviceLayout();
      this.lockPreviewMode('已保存到本机');
      try {
        localStorage.setItem('blinker.home3d.enabled', '1');
        localStorage.setItem('blinker.viewMode', '3d');
      } catch (_error) { }
      this.noticeService.showToast('3D 户型已保存');
      setTimeout(() => {
        if (!this.scene) this.buildScene();
        setTimeout(() => this.captureHomeBannerPreview(), 120);
      });
    } catch (_error) {
      this.noticeService.showToast('本地存储失败');
    } finally {
      this.savingPlan = false;
    }
  }

  async copyPlanJson() {
    this.commitSelectedCameraWaypointBeforeAction();
    this.normalizeDimensions();
    const text = JSON.stringify(this.createDocument());
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        textarea.remove();
      }
      this.noticeService.showToast('户型 JSON 已复制');
    } catch (_error) {
      this.noticeService.showToast('复制失败');
    }
  }

  resetCamera() {
    this.commitSelectedCameraWaypointBeforeAction();
    if (!this.camera || !this.controls) return;
    this.frameCamera();
    this.controls.update();
  }

  centerModel() {
    if (!this.glbModelRoot || !this.scene) {
      return;
    }
    // 归中只移动模型和操作中心，不改变用户当前镜头；“视角”按钮才负责重新取景。
    this.resetModelRotation();
    this.recenterGlbRoot(false);
    this.controls?.target.set(0, this.glbSpan?.centerY || 0, 0);
    this.controls?.update();
    this.captureHomeBannerPreview();
    this.statusText = '模型与操作中心已归中';
  }

  async playCameraTourFullscreen() {
    if (this.cameraPath.length < 2) {
      this.noticeService.showToast('至少记录两个镜头位置');
      return;
    }
    if (!this.camera || !this.controls) {
      this.noticeService.showToast('模型尚未加载完成');
      return;
    }
    const workspace = this.previewWorkspace?.nativeElement as any;
    const request = workspace?.requestFullscreen || workspace?.webkitRequestFullscreen;
    this.ngZone.run(() => {
      this.tourFullscreenActive = true;
      this.previewCameraPath();
    });
    setTimeout(() => this.handleHostResize());
    if (!request) return;
    try {
      await request.call(workspace);
    } catch (_error) {
      // 浏览器或嵌入式 WebView 禁止原生全屏时，保留页面级全屏兜底。
      this.ngZone.run(() => {
        this.tourFullscreenActive = true;
      });
    }
  }

  async exitCameraTourFullscreen() {
    this.stopCameraMotion();
    const fullscreenDocument = document as any;
    const exit = fullscreenDocument.exitFullscreen || fullscreenDocument.webkitExitFullscreen;
    try {
      if (exit && this.getFullscreenElement()) await exit.call(fullscreenDocument);
    } catch (_error) { }
    this.ngZone.run(() => {
      this.tourFullscreenActive = false;
    });
    setTimeout(() => this.handleHostResize());
  }

  @HostListener('document:keydown.escape')
  onTourEscape() {
    if (this.tourFullscreenActive) void this.exitCameraTourFullscreen();
  }

  private onFullscreenChange() {
    const active = this.getFullscreenElement() === this.previewWorkspace?.nativeElement;
    this.ngZone.run(() => {
      if (this.tourFullscreenActive && !active) this.stopCameraMotion();
      this.tourFullscreenActive = active;
    });
    setTimeout(() => this.handleHostResize());
  }

  private getFullscreenElement(): Element | null {
    const fullscreenDocument = document as any;
    return document.fullscreenElement || fullscreenDocument.webkitFullscreenElement || null;
  }

  toggleModelSettings() {
    this.commitSelectedCameraWaypointBeforeAction();
    this.modelSettingsOpen = !this.modelSettingsOpen;
    if (this.modelSettingsOpen) {
      this.cameraPathOpen = false;
      if (this.placementMode) this.setPlacementMode(false);
    }
  }

  resetGlbSimplify() {
    if (this.glbSimplifyPercent === 0) return;
    this.glbSimplifyPercent = 0;
    this.onGlbSimplifyChange();
  }

  onGlbScaleChange() {
    const target = this.clampNumber(this.glbScale, 1, 0.25, 3);
    this.glbScale = target;
    if (!this.glbModelRoot) return;
    this.resetModelRotation();
    const previous = Math.max(0.001, this.glbAppliedScale || 1);
    this.glbModelRoot.scale.multiplyScalar(target / previous);
    this.glbAppliedScale = target;
    this.recenterGlbRoot(false);
    this.persistDeviceLayout();
    this.statusText = `模型大小 ${target.toFixed(2)}×`;
  }

  resetGlbScale() {
    if (Math.abs(this.glbScale - 1) < 0.001) return;
    this.glbScale = 1;
    this.onGlbScaleChange();
  }

  toggleCameraPathPanel() {
    if (this.cameraPathOpen) this.commitSelectedCameraWaypointBeforeAction();
    this.cameraPathOpen = !this.cameraPathOpen;
    if (this.cameraPathOpen) {
      this.modelSettingsOpen = false;
      if (this.placementMode) this.setPlacementMode(false);
      if (this.camera !== this.perspectiveCamera) this.activatePerspectiveCamera(true);
      this.syncCameraSettingFields();
    }
  }

  toggleAutoRotate() {
    if (!this.modelVisualRoot || this.placementMode || this.editUnlocked) return;
    this.stopCameraPathOnly();
    this.clearWaypointCardLighting();
    this.autoRotate = !this.autoRotate;
    this.lastAnimationAt = performance.now();
    if (this.controls) this.controls.autoRotate = false;
    this.statusText = this.autoRotate ? '模型自动旋转' : '模型旋转已暂停';
  }

  toggleModelJump() {
    if (!this.glbModelRoot) return;
    this.modelJumping = !this.modelJumping;
    if (this.modelJumping) {
      this.modelJumpBaseY = this.glbModelRoot.position.y;
      this.modelJumpStartedAt = performance.now();
      this.statusText = '模型上下跳跃预览';
      return;
    }
    this.glbModelRoot.position.y = this.modelJumpBaseY;
    this.modelJumpStartedAt = 0;
    this.statusText = '模型已停止跳跃并恢复原位置';
  }

  togglePlacementMode() {
    this.commitSelectedCameraWaypointBeforeAction();
    this.setPlacementMode(!this.placementMode);
  }

  toggleTopView() {
    this.commitSelectedCameraWaypointBeforeAction();
    if (!this.camera || !this.controls) return;
    this.stopCameraMotion();
    this.pendingTopViewMode = false;
    this.restoredTopViewMode = false;
    if (!this.topViewMode) {
      this.setTopView();
      this.statusText = '俯视摆放视图';
    } else {
      // OrbitControls captures camera.up when it is created. Rebuild it with world Y as
      // the orbit axis while preserving this orthographic camera's framing and target.
      const camera = this.camera;
      const target = this.controls.target.clone();
      this.topViewMode = false;
      camera.up.set(0, 1, 0);
      this.bindControls(camera, target);
      this.controls.enablePan = true;
      this.controls.enableZoom = true;
      this.statusText = '鸟瞰视图，可自由旋转观察';
    }
    this.controls?.update();
    this.captureHomeBannerPreview();
    void this.writeStoredDeviceLayout().catch(() => { });
  }

  rotateSelected(direction: -1 | 1) {
    const mesh = this.deviceMeshes.find(item => item.userData?.deviceId === this.selectedDeviceId);
    const placement = this.devicePlacements[this.selectedDeviceId];
    if (!mesh || !placement) return;
    placement.rotationY = this.normalizeSignedAngle(placement.rotationY + direction * Math.PI / 2);
    this.applyDeviceMeshRotation(mesh, placement);
    placement.updatedAt = Date.now();
    this.persistDeviceLayout();
  }

  scaleSelected(direction: -1 | 1) {
    const mesh = this.deviceMeshes.find(item => item.userData?.deviceId === this.selectedDeviceId);
    const placement = this.devicePlacements[this.selectedDeviceId];
    if (!mesh || !placement) return;
    placement.scale = this.clampNumber(placement.scale + direction * 0.1, 1, 0.5, 2);
    this.applyDeviceMeshScale(mesh, placement);
    placement.updatedAt = Date.now();
    this.persistDeviceLayout();
  }

  setSelectedScale(value: unknown) {
    const placement = this.selectedPlacement;
    const mesh = this.deviceMeshes.find(item => item.userData?.deviceId === this.selectedDeviceId);
    if (!placement || !mesh) return;
    placement.scale = this.clampNumber(value, placement.scale || 1, 0.5, 2.5);
    placement.updatedAt = Date.now();
    this.applyDeviceMeshScale(mesh, placement);
    this.persistDeviceLayout();
  }

  setSelectedHeight(value: unknown) {
    const placement = this.selectedPlacement;
    const mesh = this.deviceMeshes.find(item => item.userData?.deviceId === this.selectedDeviceId);
    if (!placement || !mesh) return;
    placement.y = this.clampPlacementY(Number(value));
    placement.updatedAt = Date.now();
    mesh.position.y = placement.y;
    this.persistDeviceLayout();
  }

  selectRotationAxis(axis: 'x' | 'y' | 'z') {
    this.syncRotationInteractionDevice();
    this.selectedRotationAxis = axis;
    if (!this.rotationFineAdjustment) {
      this.applySelectedRotation(axis, this.getSelectedRotationDegrees(axis) + 90);
    }
  }

  getSelectedRotationDegrees(axis: 'x' | 'y' | 'z'): number {
    const placement = this.selectedPlacement;
    if (!placement) return 0;
    const value = axis === 'x' ? placement.rotationX : axis === 'y' ? placement.rotationY : placement.rotationZ;
    return Math.round(THREE.MathUtils.radToDeg(value || 0));
  }

  setSelectedRotation(axis: 'x' | 'y' | 'z', degrees: unknown) {
    this.syncRotationInteractionDevice();
    this.rotationFineAdjustment = true;
    this.applySelectedRotation(axis, this.snapFineRotationDegrees(
      this.clampNumber(degrees, 0, -180, 180)
    ));
  }

  private applySelectedRotation(axis: 'x' | 'y' | 'z', degrees: number) {
    const placement = this.selectedPlacement;
    const mesh = this.deviceMeshes.find(item => item.userData?.deviceId === this.selectedDeviceId);
    if (!placement || !mesh) return;
    const normalized = THREE.MathUtils.radToDeg(this.normalizeSignedAngle(THREE.MathUtils.degToRad(degrees)));
    const radians = THREE.MathUtils.degToRad(normalized);
    if (axis === 'x') placement.rotationX = radians;
    if (axis === 'y') placement.rotationY = radians;
    if (axis === 'z') placement.rotationZ = radians;
    placement.updatedAt = Date.now();
    this.applyDeviceMeshRotation(mesh, placement);
    this.persistDeviceLayout();
  }

  private syncRotationInteractionDevice() {
    if (this.rotationInteractionDeviceId === this.selectedDeviceId) return;
    this.rotationInteractionDeviceId = this.selectedDeviceId;
    this.rotationFineAdjustment = false;
  }

  private snapFineRotationDegrees(value: number): number {
    const targets = [-180, -90, 90, 180];
    const target = targets.find(item => Math.abs(value - item) <= 4);
    return target === undefined ? value : target;
  }

  setSelectedCardStyle(style: DevicePlacementStyle) {
    const placement = this.selectedPlacement;
    if (!placement || !['icon', 'card', 'switch', 'model'].includes(style)) return;
    if (style === 'model' && !this.deviceGlbModels.has(placement.deviceId)) {
      this.deviceGlbInput?.nativeElement?.click();
      return;
    }
    placement.style = style;
    placement.updatedAt = Date.now();
    this.renderDeviceMeshes();
    this.persistDeviceLayout();
  }

  openSelectedDeviceGlbPicker() {
    if (!this.selectedPlacement) return;
    this.deviceGlbInput?.nativeElement?.click();
  }

  async importSelectedDeviceGlb(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input?.files?.[0];
    const placement = this.selectedPlacement;
    if (!file || !placement) {
      if (input) input.value = '';
      return;
    }
    try {
      if (!/\.glb$/i.test(file.name)) throw new Error('请选择 .glb 设备模型');
      if (file.size > this.maxGlbBytes) throw new Error('设备 GLB 不能超过 15MB');
      const buffer = await file.arrayBuffer();
      this.validateGlbBuffer(buffer);
      const stored: StoredGlbModel = {
        id: this.getDeviceGlbStorageId(placement.deviceId),
        name: file.name,
        buffer,
        updatedAt: Date.now()
      };
      this.deviceGlbModels.set(placement.deviceId, stored);
      await this.writeStoredGlb(stored);
      placement.style = 'model';
      placement.updatedAt = Date.now();
      this.renderDeviceMeshes();
      this.persistDeviceLayout();
      this.statusText = `${this.selectedDeviceName} 的 3D 模型已导入`;
    } catch (error) {
      this.noticeService.showToast(error instanceof Error ? error.message : '设备 GLB 导入失败');
    } finally {
      input.value = '';
    }
  }

  async removeSelectedDeviceGlb() {
    const placement = this.selectedPlacement;
    if (!placement) return;
    this.deviceGlbModels.delete(placement.deviceId);
    try { await this.deleteStoredRecord(this.getDeviceGlbStorageId(placement.deviceId)); } catch (_error) { }
    placement.style = 'icon';
    placement.updatedAt = Date.now();
    this.renderDeviceMeshes();
    this.persistDeviceLayout();
  }

  toggleSelectedDeviceJump() {
    const placement = this.selectedPlacement;
    if (!placement) return;
    placement.jump = !placement.jump;
    placement.updatedAt = Date.now();
    this.persistDeviceLayout();
  }

  applyCameraSettings() {
    if (!this.camera || !this.controls) return;
    // A manual adjustment owns the current view. Do not let the point-preview
    // transition overwrite it when the user switches to another point.
    this.stopCameraMotion(false);
    if (this.topViewMode) this.activatePerspectiveCamera(false);
    const camera = this.perspectiveCamera;
    if (!camera || !this.controls) return;
    const range = this.cameraSettingRange;
    this.cameraPositionX = this.clampNumber(this.cameraPositionX, camera.position.x, -range, range);
    this.cameraPositionY = this.clampNumber(this.cameraPositionY, camera.position.y, 0.1, range);
    this.cameraPositionZ = this.clampNumber(this.cameraPositionZ, camera.position.z, -range, range);
    this.cameraTargetY = this.clampNumber(this.cameraTargetY, this.controls.target.y, -range / 2, range / 2);
    this.cameraFov = this.clampNumber(this.cameraFov, camera.fov, 20, 90);
    camera.position.set(this.cameraPositionX, this.cameraPositionY, this.cameraPositionZ);
    this.controls.target.y = this.cameraTargetY;
    camera.fov = this.cameraFov;
    camera.updateProjectionMatrix();
    this.perspectiveTarget.copy(this.controls.target);
    this.controls.update();
    this.persistDeviceLayout();
  }

  moveCamera(direction: 'forward' | 'back' | 'left' | 'right' | 'up' | 'down') {
    const control = this.prepareManualCameraControl();
    if (!control) return;
    const { camera, target } = control;
    const span = this.getSceneSpan();
    const step = Math.max(0.2, Math.max(span.width, span.depth, span.height) * 0.055);
    const forward = target.clone().sub(camera.position);
    forward.y = 0;
    if (forward.lengthSq() < 0.0001) forward.set(0, 0, -1);
    forward.normalize();
    const right = new THREE.Vector3().crossVectors(forward, camera.up).normalize();
    const delta = new THREE.Vector3();
    if (direction === 'forward') delta.copy(forward).multiplyScalar(step);
    if (direction === 'back') delta.copy(forward).multiplyScalar(-step);
    if (direction === 'left') delta.copy(right).multiplyScalar(-step);
    if (direction === 'right') delta.copy(right).multiplyScalar(step);
    if (direction === 'up') delta.set(0, step, 0);
    if (direction === 'down') delta.set(0, -step, 0);
    if (camera.position.y + delta.y < 0.08) delta.y = 0.08 - camera.position.y;
    camera.position.add(delta);
    target.add(delta);
    this.finishManualCameraControl();
  }

  lookCamera(direction: 'left' | 'right' | 'up' | 'down') {
    const control = this.prepareManualCameraControl();
    if (!control) return;
    const { camera, target } = control;
    const offset = target.clone().sub(camera.position);
    if (offset.lengthSq() < 0.0001) offset.set(0, 0, -1);
    if (direction === 'left' || direction === 'right') {
      offset.applyAxisAngle(
        new THREE.Vector3(0, 1, 0),
        THREE.MathUtils.degToRad(direction === 'left' ? 10 : -10)
      );
    } else {
      const distance = Math.max(0.5, offset.length());
      const delta = distance * 0.16 * (direction === 'up' ? 1 : -1);
      offset.y = this.clampNumber(offset.y + delta, offset.y, -distance * 0.9, distance * 0.9);
    }
    target.copy(camera.position).add(offset);
    this.finishManualCameraControl();
  }

  private prepareManualCameraControl(): { camera: THREE.PerspectiveCamera; target: THREE.Vector3 } | null {
    this.stopCameraMotion(false);
    if (this.camera !== this.perspectiveCamera) this.activatePerspectiveCamera(true);
    const camera = this.perspectiveCamera;
    if (!camera || !this.controls) return null;
    return { camera, target: this.controls.target };
  }

  private finishManualCameraControl() {
    if (!this.perspectiveCamera || !this.controls) return;
    this.perspectiveTarget.copy(this.controls.target);
    this.controls.update();
    this.syncCameraSettingFields();
    this.persistDeviceLayout();
  }

  private syncCameraSettingFields() {
    const camera = this.perspectiveCamera;
    if (!camera) return;
    const target = this.camera === camera && this.controls ? this.controls.target : this.perspectiveTarget;
    this.cameraPositionX = Number(camera.position.x.toFixed(2));
    this.cameraPositionY = Number(camera.position.y.toFixed(2));
    this.cameraPositionZ = Number(camera.position.z.toFixed(2));
    this.cameraTargetY = Number(target.y.toFixed(2));
    this.cameraFov = Number(camera.fov.toFixed(1));
  }

  get cameraSettingRange(): number {
    const span = this.getSceneSpan();
    return Math.max(10, Math.ceil(Math.max(span.width, span.depth, span.height) * 5));
  }

  get placementHeightRange(): number {
    return Math.max(1, this.getSceneSpan().height);
  }

  removeSelectedPlacement() {
    if (!this.selectedDeviceId || !this.devicePlacements[this.selectedDeviceId]) return;
    const name = this.selectedDeviceName;
    this.spatialHomeService.clearDevice(this.selectedDeviceId, {
      homeId: this.selectedHomeId,
      roomId: this.selectedRoomId
    });
    delete this.devicePlacements[this.selectedDeviceId];
    this.selectedDeviceId = '';
    this.renderDeviceSprites();
    this.persistDeviceLayout();
    this.statusText = `${name} 已移回底部列表`;
  }

  onUnplacedDeviceClick(deviceId: string) {
    if (!this.placementMode) {
      this.router.navigate(['/device', deviceId]);
      return;
    }
    const span = this.getSceneSpan();
    this.addDevicePlacement(deviceId, span.centerX, span.centerZ);
  }

  onUnplacedDeviceDragStart(event: DragEvent, deviceId: string) {
    if (!this.placementMode || !event.dataTransfer) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/blinker-device-id', deviceId);
  }

  beginUnplacedTouchDrag(event: PointerEvent, deviceId: string) {
    if (!this.placementMode || event.pointerType === 'mouse') return;
    event.preventDefault();
    event.stopPropagation();
    const ghost = document.createElement('div');
    ghost.textContent = this.getDeviceName(deviceId);
    Object.assign(ghost.style, {
      position: 'fixed',
      zIndex: '10000',
      left: `${event.clientX + 12}px`,
      top: `${event.clientY + 12}px`,
      maxWidth: '140px',
      padding: '7px 10px',
      border: '1px solid #389bee',
      borderRadius: '6px',
      color: '#287fbd',
      background: 'rgba(255,255,255,0.96)',
      boxShadow: '0 3px 10px rgba(38,62,78,0.18)',
      fontSize: '11px',
      pointerEvents: 'none'
    });
    document.body.appendChild(ghost);
    let moved = false;
    const move = (pointerEvent: PointerEvent) => {
      moved = true;
      ghost.style.left = `${pointerEvent.clientX + 12}px`;
      ghost.style.top = `${pointerEvent.clientY + 12}px`;
    };
    const finish = (pointerEvent: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      ghost.remove();
      if (!moved) return;
      const canvas = this.renderer?.domElement;
      const rect = canvas?.getBoundingClientRect();
      if (!rect || pointerEvent.clientX < rect.left || pointerEvent.clientX > rect.right
        || pointerEvent.clientY < rect.top || pointerEvent.clientY > rect.bottom) return;
      const point = this.intersectPlacementPlane(pointerEvent);
      const span = this.getSceneSpan();
      this.addDevicePlacement(deviceId, point?.x ?? span.centerX, point?.z ?? span.centerZ);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }

  allowDeviceDrop(event: DragEvent) {
    if (!this.placementMode) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  }

  dropDeviceOnModel(event: DragEvent) {
    if (!this.placementMode) return;
    event.preventDefault();
    const deviceId = String(event.dataTransfer?.getData('text/blinker-device-id') || '');
    if (!deviceId || !this.dataService.device?.dict?.[deviceId]) return;
    const point = this.intersectPlacementPlane(event as unknown as PointerEvent);
    const span = this.getSceneSpan();
    this.addDevicePlacement(deviceId, point?.x ?? span.centerX, point?.z ?? span.centerZ);
  }

  recordCameraWaypoint() {
    this.commitSelectedCameraWaypointBeforeAction();
    const point = this.captureCameraWaypoint(`camera-${Date.now()}-${this.cameraPath.length}`);
    if (!point) return;
    this.cameraPath = this.cameraPath.concat(point);
    this.selectedCameraWaypointIndex = -1;
    this.persistDeviceLayout();
    this.statusText = `已添加点位 ${this.cameraPath.length}，可继续移动镜头`;
  }

  moveCameraWaypoint(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (index < 0 || target < 0 || index >= this.cameraPath.length || target >= this.cameraPath.length) return;
    this.reorderCameraWaypoint(index, target, true);
  }

  previewCameraWaypoint(index: number) {
    this.commitSelectedCameraWaypointBeforeAction();
    const point = this.cameraPath[index];
    if (!point) return;
    this.stopCameraMotion();
    this.startCameraWaypointTransition(point);
    this.selectedCameraWaypointIndex = index;
    this.applyWaypointCardLighting(point);
    this.statusText = `正在查看点位 ${index + 1}，调整镜头后可更新`;
  }

  private commitCameraWaypointFromView(index: number): boolean {
    const current = this.cameraPath[index];
    if (!this.cameraPathOpen || !current) return false;
    const point = this.captureCameraWaypoint(current.id, current.durationMs, current.litDeviceIds);
    if (!point) return false;
    const next = this.cameraPath.slice();
    next[index] = point;
    this.cameraPath = next;
    return true;
  }

  commitSelectedCameraWaypointBeforeAction() {
    const selectedIndex = this.selectedCameraWaypointIndex;
    if (selectedIndex < 0) return;
    if (this.cameraPathPlaying) {
      this.stopCameraMotion();
      this.selectedCameraWaypointIndex = -1;
      this.waypointCardPickMode = false;
      return;
    }
    if (this.cameraWaypointTransition) this.finishCameraWaypointTransition();
    const committed = this.commitCameraWaypointFromView(selectedIndex);
    this.selectedCameraWaypointIndex = -1;
    this.waypointCardPickMode = false;
    this.clearWaypointCardLighting();
    if (committed) this.persistDeviceLayout();
  }

  get waypointCardDeviceIds(): string[] {
    return Object.keys(this.devicePlacements)
      .filter(deviceId => {
        const style = this.normalizeDeviceStyle(this.devicePlacements[deviceId]?.style);
        return (style === 'card' || style === 'switch') && !!this.dataService.device?.dict?.[deviceId];
      })
      .sort((left, right) => this.getDeviceName(left).localeCompare(this.getDeviceName(right), 'zh-CN'));
  }

  getWaypointLitCardCount(index: number): number {
    return this.normalizeWaypointLitDeviceIds(this.cameraPath[index]?.litDeviceIds).length;
  }

  toggleWaypointCardPickMode(index: number) {
    if (index !== this.selectedCameraWaypointIndex || !this.cameraPath[index]) return;
    if (!this.waypointCardPickMode && !this.waypointCardDeviceIds.length) {
      this.noticeService.showToast('请先把设备显示形式设为卡片式或卡片带开关');
      return;
    }
    this.waypointCardPickMode = !this.waypointCardPickMode;
    this.statusText = this.waypointCardPickMode
      ? '选择卡片：请直接点击 3D 模型中的设备卡片'
      : `点位 ${index + 1} 的点亮卡片已保存`;
  }

  private toggleWaypointCardLighting(index: number, deviceId: string) {
    const point = this.cameraPath[index];
    if (!point || !this.waypointCardDeviceIds.includes(deviceId)) return;
    const selected = new Set(this.normalizeWaypointLitDeviceIds(point.litDeviceIds));
    if (selected.has(deviceId)) selected.delete(deviceId);
    else selected.add(deviceId);
    const next = this.cameraPath.slice();
    next[index] = { ...point, litDeviceIds: Array.from(selected) };
    this.cameraPath = next;
    this.applyWaypointCardLighting(next[index]);
    this.persistDeviceLayout();
    this.statusText = selected.has(deviceId)
      ? `${this.getDeviceName(deviceId)} 将在点位 ${index + 1} 点亮`
      : `${this.getDeviceName(deviceId)} 已取消动画点亮`;
  }

  insertCameraWaypointAfter(index: number) {
    this.commitSelectedCameraWaypointBeforeAction();
    const point = this.captureCameraWaypoint(`camera-${Date.now()}-${index + 1}`);
    if (!point || index < -1 || index >= this.cameraPath.length) return;
    const next = this.cameraPath.slice();
    next.splice(index + 1, 0, point);
    this.cameraPath = next;
    this.selectedCameraWaypointIndex = -1;
    this.stopCameraMotion();
    this.persistDeviceLayout();
    this.statusText = `已插入点位 ${index + 2}，可继续移动镜头`;
  }

  getCameraSegmentSeconds(index: number): number {
    return this.normalizeCameraSegmentDuration(this.cameraPath[index]?.durationMs) / 1000;
  }

  setCameraSegmentSeconds(index: number, seconds: unknown) {
    const point = this.cameraPath[index];
    if (!point || index >= this.cameraPath.length - 1) return;
    point.durationMs = this.normalizeCameraSegmentDuration(Number(seconds) * 1000);
    this.persistDeviceLayout();
  }

  selectCameraWaypointFromDuration(event: MouseEvent, index: number) {
    if ((event.target as HTMLElement)?.closest('input')) return;
    event.preventDefault();
    this.previewCameraWaypoint(index);
  }

  onCameraWaypointDragStart(event: DragEvent, index: number) {
    this.commitSelectedCameraWaypointBeforeAction();
    this.cameraWaypointDragIndex = index;
    if (!event.dataTransfer) return;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/blinker-camera-waypoint', String(index));
  }

  allowCameraWaypointDrop(event: DragEvent) {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  }

  dropCameraWaypoint(event: DragEvent, index: number) {
    event.preventDefault();
    const transferred = Number(event.dataTransfer?.getData('text/blinker-camera-waypoint'));
    const source = Number.isInteger(transferred) ? transferred : this.cameraWaypointDragIndex;
    this.reorderCameraWaypoint(source, index, true);
    this.cameraWaypointDragIndex = -1;
  }

  endCameraWaypointDrag() {
    this.cameraWaypointDragIndex = -1;
  }

  beginCameraWaypointTouchDrag(event: PointerEvent, index: number) {
    if (event.pointerType === 'mouse') return;
    event.preventDefault();
    event.stopPropagation();
    this.commitSelectedCameraWaypointBeforeAction();
    this.cameraWaypointDragIndex = index;
    let currentIndex = index;
    let moved = false;
    const move = (pointerEvent: PointerEvent) => {
      const target = (document.elementFromPoint(pointerEvent.clientX, pointerEvent.clientY) as HTMLElement)
        ?.closest<HTMLElement>('[data-waypoint-index]');
      const targetIndex = Number(target?.dataset?.waypointIndex);
      if (!Number.isInteger(targetIndex) || targetIndex === currentIndex) return;
      moved = true;
      this.reorderCameraWaypoint(currentIndex, targetIndex, false);
      currentIndex = targetIndex;
      this.cameraWaypointDragIndex = currentIndex;
    };
    const finish = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      this.cameraWaypointDragIndex = -1;
      if (moved) this.persistDeviceLayout();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }

  removeCameraWaypoint(index: number) {
    this.commitSelectedCameraWaypointBeforeAction();
    const point = this.cameraPath[index];
    if (!point) return;
    this.cameraPathDeleteUndo = {
      kind: 'point',
      points: [{ ...point, litDeviceIds: this.normalizeWaypointLitDeviceIds(point.litDeviceIds) }],
      index,
      selectedIndex: this.selectedCameraWaypointIndex
    };
    this.cameraPath = this.cameraPath.filter((_item, itemIndex) => itemIndex !== index);
    if (this.selectedCameraWaypointIndex === index) this.selectedCameraWaypointIndex = -1;
    else if (this.selectedCameraWaypointIndex > index) this.selectedCameraWaypointIndex--;
    this.stopCameraMotion();
    this.persistDeviceLayout();
    this.statusText = `点位 ${index + 1} 已删除，可撤销`;
  }

  clearCameraPath() {
    this.commitSelectedCameraWaypointBeforeAction();
    if (!this.cameraPath.length) return;
    this.cameraPathDeleteUndo = {
      kind: 'all',
      points: this.cameraPath.map(point => ({
        ...point,
        litDeviceIds: this.normalizeWaypointLitDeviceIds(point.litDeviceIds)
      })),
      index: 0,
      selectedIndex: this.selectedCameraWaypointIndex
    };
    this.cameraPath = [];
    this.selectedCameraWaypointIndex = -1;
    this.stopCameraMotion();
    this.persistDeviceLayout();
    this.statusText = '镜头路径已清空，可撤销';
  }

  undoCameraPathDelete() {
    this.commitSelectedCameraWaypointBeforeAction();
    const undo = this.cameraPathDeleteUndo;
    if (!undo || !undo.points.length) return;
    if (undo.kind === 'all') {
      this.cameraPath = undo.points.map(point => ({
        ...point,
        litDeviceIds: this.normalizeWaypointLitDeviceIds(point.litDeviceIds)
      }));
      this.selectedCameraWaypointIndex = undo.selectedIndex >= 0
        ? Math.min(undo.selectedIndex, this.cameraPath.length - 1)
        : -1;
      this.statusText = `已恢复 ${this.cameraPath.length} 个镜头点位`;
    } else {
      const insertAt = Math.min(Math.max(0, undo.index), this.cameraPath.length);
      const next = this.cameraPath.slice();
      next.splice(insertAt, 0, {
        ...undo.points[0],
        litDeviceIds: this.normalizeWaypointLitDeviceIds(undo.points[0].litDeviceIds)
      });
      this.cameraPath = next;
      this.selectedCameraWaypointIndex = undo.selectedIndex >= 0
        ? Math.min(undo.selectedIndex, this.cameraPath.length - 1)
        : -1;
      this.statusText = `点位 ${insertAt + 1} 已恢复`;
    }
    this.cameraPathDeleteUndo = null;
    this.stopCameraMotion();
    this.persistDeviceLayout();
  }

  previewCameraPath() {
    this.commitSelectedCameraWaypointBeforeAction();
    if (!this.camera || !this.controls || this.cameraPath.length < 2) {
      this.noticeService.showToast('至少记录两个镜头位置');
      return;
    }
    this.startCameraPathPlayback(0, this.cameraPath.length - 2);
  }

  previewCameraSegment(index: number) {
    this.commitSelectedCameraWaypointBeforeAction();
    if (!Number.isInteger(index) || index < 0 || index >= this.cameraPath.length - 1) return;
    this.startCameraPathPlayback(index, index);
  }

  private startCameraPathPlayback(startSegment: number, stopAfterSegment: number) {
    this.stopCameraMotion();
    if (this.topViewMode) this.activatePerspectiveCamera(true);
    this.autoRotate = false;
    if (this.modelJumping && this.glbModelRoot) this.glbModelRoot.position.y = this.modelJumpBaseY;
    this.modelJumping = false;
    this.modelJumpStartedAt = 0;
    this.controls.autoRotate = false;
    const positions = this.cameraPath.map(point => new THREE.Vector3(point.px, point.py, point.pz));
    const targets = this.cameraPath.map(point => new THREE.Vector3(point.tx, point.ty, point.tz));
    this.cameraPositionCurve = this.createCameraCurve(positions);
    this.cameraTargetCurve = this.createCameraCurve(targets);
    this.cameraPathArcLuts = this.createCameraPathArcLuts(
      this.cameraPositionCurve,
      this.cameraTargetCurve,
      this.cameraPath.length - 1
    );
    this.cameraPathStartSegment = startSegment;
    this.cameraPathStopAfterSegment = stopAfterSegment;
    this.cameraPathDurationMs = this.cameraPath.slice(startSegment, stopAfterSegment + 1)
      .reduce((total, point) => total + this.normalizeCameraSegmentDuration(point.durationMs), 0);
    this.applyCameraWaypoint(this.cameraPath[startSegment]);
    this.applyWaypointCardLighting(this.cameraPath[startSegment]);
    this.selectedCameraWaypointIndex = startSegment;
    this.cameraPathPlaying = true;
    this.cameraPathStartedAt = performance.now();
    this.cameraPathSegmentStartedAt = this.cameraPathStartedAt;
    this.cameraPathSegmentIndex = startSegment;
    this.statusText = startSegment === 0 && stopAfterSegment === this.cameraPath.length - 2
      ? '正在预览镜头路径'
      : `正在播放点位 ${startSegment + 1} → ${startSegment + 2}`;
  }

  private captureCameraWaypoint(id: string, durationMs?: number, litDeviceIds?: string[]): CameraWaypoint | null {
    if (!this.camera || !this.controls) return null;
    if (this.camera !== this.perspectiveCamera) this.activatePerspectiveCamera(false);
    const camera = this.perspectiveCamera;
    if (!camera || !this.controls) return null;
    return {
      id,
      px: camera.position.x,
      py: camera.position.y,
      pz: camera.position.z,
      tx: this.controls.target.x,
      ty: this.controls.target.y,
      tz: this.controls.target.z,
      fov: camera.fov,
      durationMs: this.normalizeCameraSegmentDuration(durationMs),
      litDeviceIds: this.normalizeWaypointLitDeviceIds(litDeviceIds)
    };
  }

  private applyCameraWaypoint(point: CameraWaypoint) {
    if (this.camera !== this.perspectiveCamera) this.activatePerspectiveCamera(false);
    const camera = this.perspectiveCamera;
    if (!camera || !this.controls) return;
    camera.position.set(point.px, point.py, point.pz);
    this.controls.target.set(point.tx, point.ty, point.tz);
    camera.fov = this.clampNumber(point.fov, 36, 20, 90);
    camera.updateProjectionMatrix();
    this.perspectiveTarget.copy(this.controls.target);
    this.controls.update();
    this.syncCameraSettingFields();
  }

  private startCameraWaypointTransition(point: CameraWaypoint) {
    if (this.camera !== this.perspectiveCamera) this.activatePerspectiveCamera(false);
    const camera = this.perspectiveCamera;
    if (!camera || !this.controls) return;
    const toPosition = new THREE.Vector3(point.px, point.py, point.pz);
    const toTarget = new THREE.Vector3(point.tx, point.ty, point.tz);
    const travel = camera.position.distanceTo(toPosition)
      + this.controls.target.distanceTo(toTarget) * 0.35;
    this.cameraWaypointTransition = {
      startedAt: performance.now(),
      durationMs: this.clampNumber(travel * 95, 750, 450, 1400),
      fromPosition: camera.position.clone(),
      toPosition,
      fromTarget: this.controls.target.clone(),
      toTarget,
      fromFov: camera.fov,
      toFov: this.clampNumber(point.fov, 36, 20, 90)
    };
  }

  private updateCameraWaypointTransition(now: number) {
    const transition = this.cameraWaypointTransition;
    const camera = this.perspectiveCamera;
    if (!transition || !camera || this.camera !== camera || !this.controls) {
      this.cameraWaypointTransition = null;
      return;
    }
    const progress = Math.min(1, Math.max(0, now - transition.startedAt) / transition.durationMs);
    const smooth = progress * progress * progress * (progress * (progress * 6 - 15) + 10);
    camera.position.lerpVectors(transition.fromPosition, transition.toPosition, smooth);
    this.controls.target.lerpVectors(transition.fromTarget, transition.toTarget, smooth);
    camera.fov = THREE.MathUtils.lerp(transition.fromFov, transition.toFov, smooth);
    camera.updateProjectionMatrix();
    this.perspectiveTarget.copy(this.controls.target);
    if (progress < 1) return;
    this.finishCameraWaypointTransition();
  }

  private finishCameraWaypointTransition() {
    const transition = this.cameraWaypointTransition;
    const camera = this.perspectiveCamera;
    if (!transition || !camera || this.camera !== camera || !this.controls) {
      this.cameraWaypointTransition = null;
      return;
    }
    camera.position.copy(transition.toPosition);
    this.controls.target.copy(transition.toTarget);
    camera.fov = transition.toFov;
    camera.updateProjectionMatrix();
    this.perspectiveTarget.copy(this.controls.target);
    this.controls.update();
    this.cameraWaypointTransition = null;
    this.syncCameraSettingFields();
  }

  private reorderCameraWaypoint(source: number, target: number, persist: boolean) {
    if (source < 0 || target < 0 || source >= this.cameraPath.length || target >= this.cameraPath.length
      || source === target) return;
    const selectedId = this.cameraPath[this.selectedCameraWaypointIndex]?.id;
    const next = this.cameraPath.slice();
    const [point] = next.splice(source, 1);
    next.splice(target, 0, point);
    this.cameraPath = next;
    this.selectedCameraWaypointIndex = selectedId
      ? this.cameraPath.findIndex(item => item.id === selectedId)
      : -1;
    this.stopCameraMotion();
    if (persist) this.persistDeviceLayout();
  }

  private normalizeCameraSegmentDuration(value: unknown): number {
    return this.clampNumber(value, 3000, 500, 30000);
  }

  private createCameraCurve(points: THREE.Vector3[]): THREE.Curve<THREE.Vector3> {
    return points.length === 2
      ? new THREE.LineCurve3(points[0], points[1])
      : new THREE.CatmullRomCurve3(points, false, 'centripetal', 0.5);
  }

  private createCameraPathArcLuts(
    positionCurve: THREE.Curve<THREE.Vector3>,
    targetCurve: THREE.Curve<THREE.Vector3>,
    segmentCount: number
  ): number[][] {
    const samplesPerSegment = 48;
    const luts: number[][] = [];
    for (let segment = 0; segment < segmentCount; segment++) {
      const cumulative = [0];
      let previousPosition = positionCurve.getPoint(segment / segmentCount);
      let previousTarget = targetCurve.getPoint(segment / segmentCount);
      let total = 0;
      for (let sample = 1; sample <= samplesPerSegment; sample++) {
        const curveProgress = (segment + sample / samplesPerSegment) / segmentCount;
        const position = positionCurve.getPoint(curveProgress);
        const target = targetCurve.getPoint(curveProgress);
        total += previousPosition.distanceTo(position) + previousTarget.distanceTo(target) * 0.35;
        cumulative.push(total);
        previousPosition = position;
        previousTarget = target;
      }
      luts.push(cumulative);
    }
    return luts;
  }

  private getCameraCurveProgress(segmentIndex: number, segmentProgress: number): number {
    const segmentCount = Math.max(1, this.cameraPath.length - 1);
    const progress = Math.min(1, Math.max(0, segmentProgress));
    const lut = this.cameraPathArcLuts[segmentIndex];
    const total = lut?.[lut.length - 1] || 0;
    if (!lut || lut.length < 2 || total <= 1e-6) {
      return (segmentIndex + progress) / segmentCount;
    }
    const targetDistance = total * progress;
    let low = 1;
    let high = lut.length - 1;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (lut[middle] < targetDistance) low = middle + 1;
      else high = middle;
    }
    const upper = low;
    const lower = Math.max(0, upper - 1);
    const span = lut[upper] - lut[lower];
    const fraction = span > 1e-6 ? (targetDistance - lut[lower]) / span : 0;
    const localProgress = (lower + fraction) / (lut.length - 1);
    return (segmentIndex + localProgress) / segmentCount;
  }

  openSelectedDevice() {
    if (!this.selectedDeviceId) return;
    this.router.navigate(['/device', this.selectedDeviceId]);
  }

  private setPlacementMode(enabled: boolean) {
    if (!this.camera || !this.controls) {
      this.pendingPlacementMode = enabled;
      return;
    }
    this.placementMode = enabled;
    this.pendingPlacementMode = false;
    this.selectedDeviceId = enabled
      ? (this.devicePlacements[this.focusDeviceId]
        ? this.focusDeviceId
        : (this.selectedDeviceId || this.deviceMeshes[0]?.userData?.deviceId || ''))
      : '';
    this.stopCameraMotion();
    if (enabled) this.resetModelRotation();
    this.controls.enableRotate = !this.topViewMode;
    this.controls.enablePan = true;
    this.controls.enableZoom = true;
    if (enabled) {
      this.setTopView();
      this.statusText = '俯视摆放：拖动设备图标，完成后点保存';
    } else {
      this.activatePerspectiveCamera(true);
      this.statusText = '设备位置已保存在本机';
    }
    this.updateDeviceSpriteSelection();
    this.controls.update();
    setTimeout(() => this.reframeIfActive());
  }

  private setTopView() {
    if (!this.renderer) return;
    const span = this.getSceneSpan();
    const size = Math.max(3, span.width, span.depth);
    const host = this.threeHost?.nativeElement;
    const aspect = Math.max(0.2, (host?.clientWidth || 1) / Math.max(1, host?.clientHeight || 1));
    const viewHeight = Math.max(span.depth * 1.22, span.width / aspect * 1.22, 3);
    const viewWidth = viewHeight * aspect;
    const camera = this.orthographicCamera || new THREE.OrthographicCamera(
      -viewWidth / 2,
      viewWidth / 2,
      viewHeight / 2,
      -viewHeight / 2,
      Math.max(0.01, size / 1000),
      Math.max(100, size * 20)
    );
    if (this.camera === this.perspectiveCamera && this.controls) {
      this.perspectiveTarget.copy(this.controls.target);
    }
    this.orthographicCamera = camera;
    camera.left = -viewWidth / 2;
    camera.right = viewWidth / 2;
    camera.top = viewHeight / 2;
    camera.bottom = -viewHeight / 2;
    camera.near = Math.max(0.01, size / 1000);
    camera.far = Math.max(100, size * 20);
    camera.zoom = 1;
    camera.up.set(0, 0, -1);
    camera.position.set(span.centerX, Math.max(size * 2, span.height + size), span.centerZ + 0.0001);
    const target = new THREE.Vector3(span.centerX, 0, span.centerZ);
    camera.lookAt(target);
    camera.updateProjectionMatrix();
    this.topViewMode = true;
    this.bindControls(camera, target);
    this.controls.enableRotate = false;
    if (this.planeCaptureMode) camera.zoom = this.captureZoom;
    camera.updateProjectionMatrix();
    this.controls.update();
  }

  applyCaptureZoom(value: number) {
    this.captureZoom = this.clampNumber(Number(value), 1, 0.5, 2.5);
    if (!this.planeCaptureMode || this.camera !== this.orthographicCamera || !this.orthographicCamera) return;
    this.orthographicCamera.zoom = this.captureZoom;
    this.orthographicCamera.updateProjectionMatrix();
    this.controls?.update();
  }

  setCaptureHideDevices(hidden: boolean) {
    this.captureHideDevices = !!hidden;
    if (!this.planeCaptureMode) return;
    this.deviceMeshes.forEach(mesh => mesh.visible = !this.captureHideDevices);
  }

  async savePlaneCapture() {
    if (!this.planeCaptureMode || !this.renderer || !this.scene || !this.camera) return;
    const previousBackground = this.scene.background;
    const previousClearColor = this.renderer.getClearColor(new THREE.Color()).clone();
    const previousClearAlpha = this.renderer.getClearAlpha();
    const auxiliaryObjects: Array<{ object: THREE.Object3D; visible: boolean }> = [];
    let captureSaved = false;
    try {
      this.scene.traverse(object => {
        if (object.userData?.captureAuxiliary) {
          auxiliaryObjects.push({ object, visible: object.visible });
          object.visible = false;
        }
      });
      this.scene.background = null;
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.render(this.scene, this.camera);
      const source = this.renderer.domElement;
      if (!source.width || !source.height) throw new Error('3D 画面尚未完成');
      const canvas = document.createElement('canvas');
      const maxSide = 1600;
      const scale = Math.min(1, maxSide / Math.max(source.width, source.height));
      canvas.width = Math.max(1, Math.round(source.width * scale));
      canvas.height = Math.max(1, Math.round(source.height * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('当前设备无法截取 3D 画面');
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      const now = new Date();
      const pad = (value: number) => String(value).padStart(2, '0');
      const name = `3D俯视图-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.png`;
      const saved = await this.viewService.setHome2dBackground({
        img: canvas.toDataURL('image/png'),
        isFull: false,
        name
      });
      if (!saved) throw new Error('本机存储空间不足');
      this.viewService.setViewMode('2d', false);
      this.noticeService.showToast('俯视图已保存到平面视图');
      captureSaved = true;
    } catch (error) {
      this.noticeService.showToast(error instanceof Error ? error.message : '俯视图截取失败');
    } finally {
      auxiliaryObjects.forEach(item => item.object.visible = item.visible);
      this.scene.background = previousBackground;
      this.renderer.setClearColor(previousClearColor, previousClearAlpha);
      this.renderer.render(this.scene, this.camera);
    }
    if (captureSaved) this.navCtrl.navigateBack(this.returnUrl || '/home-2d');
  }

  onCalibrationMetersInput(event: Event) {
    const input = event.target as HTMLInputElement;
    const value = Number(input?.value);
    if (!Number.isFinite(value) || value <= 0) return;
    this.calibrationMeters = this.clampNumber(value, 3, 0.1, 100);
    if (this.calibrationPoints.length === 2) this.applyCalibration();
  }

  onDimensionsChange() {
    this.normalizeDimensions();
  }

  private applyCalibration() {
    const first = this.calibrationPoints[0];
    const second = this.calibrationPoints[1];
    const pixelDistance = Math.hypot(second.x - first.x, second.y - first.y);
    this.calibrationMeters = this.clampNumber(this.calibrationMeters, 3, 0.1, 100);
    if (!pixelDistance) return;
    this.scaleMetersPerPixel = this.calibrationMeters / pixelDistance;
    this.statusText = `已标定 ${this.calibrationMeters.toFixed(2)} m`;
  }

  private normalizeDimensions() {
    this.wallHeight = this.clampNumber(this.wallHeight, 2.8, 1.8, 8);
    this.wallThickness = this.clampNumber(this.wallThickness, 0.12, 0.05, 0.6);
    this.scaleMetersPerPixel = this.clampNumber(this.scaleMetersPerPixel, 0.008, 0.000001, 10);
  }

  private isValidCameraWaypoint(value: any): value is CameraWaypoint {
    if (!value || typeof value !== 'object' || !String(value.id || '')) return false;
    return ['px', 'py', 'pz', 'tx', 'ty', 'tz'].every(key => Number.isFinite(Number(value[key])));
  }

  private isValidCameraView(value: any): value is CameraViewState {
    if (!value || typeof value !== 'object') return false;
    return ['px', 'py', 'pz', 'tx', 'ty', 'tz', 'fov']
      .every(key => Number.isFinite(Number(value[key])));
  }

  private getCurrentCameraView(): CameraViewState | undefined {
    const camera = this.perspectiveCamera;
    if (!camera) return undefined;
    const target = this.camera === camera && this.controls ? this.controls.target : this.perspectiveTarget;
    return {
      px: camera.position.x,
      py: camera.position.y,
      pz: camera.position.z,
      tx: target.x,
      ty: target.y,
      tz: target.z,
      fov: camera.fov
    };
  }

  private applyRestoredCameraView(): boolean {
    const camera = this.perspectiveCamera;
    if (!camera || !this.controls || !this.restoredCameraView) return false;
    const view = this.restoredCameraView;
    this.restoredCameraView = null;
    camera.position.set(view.px, view.py, view.pz);
    this.controls.target.set(view.tx, view.ty, view.tz);
    this.perspectiveTarget.copy(this.controls.target);
    camera.fov = this.clampNumber(view.fov, 36, 20, 90);
    camera.updateProjectionMatrix();
    this.controls.update();
    this.syncCameraSettingFields();
    return true;
  }

  private clampNumber(value: unknown, fallback: number, minimum: number, maximum: number) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(minimum, Math.min(maximum, parsed));
  }

  private toEditorPoint(event: PointerEvent): PlanPoint | null {
    const element = this.editorSvg?.nativeElement;
    if (!element) return null;
    const matrix = element.getScreenCTM();
    if (!matrix) return null;
    const screenPoint = element.createSVGPoint();
    screenPoint.x = event.clientX;
    screenPoint.y = event.clientY;
    const point = screenPoint.matrixTransform(matrix.inverse());
    return {
      x: Math.max(0, Math.min(this.editorWidth, point.x)),
      y: Math.max(0, Math.min(this.editorHeight, point.y))
    };
  }

  private bindControls(
    camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
    target?: THREE.Vector3
  ) {
    if (!this.renderer) return;
    const nextTarget = target?.clone() || this.controls?.target?.clone() || new THREE.Vector3();
    this.controls?.dispose();
    this.camera = camera;
    this.controls = new OrbitControls(camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.rotateSpeed = 3.3;
    this.controls.zoomSpeed = 1.2;
    this.controls.panSpeed = 1.1;
    this.controls.screenSpacePanning = true;
    this.controls.minPolarAngle = 0.05;
    this.controls.maxPolarAngle = Math.PI - 0.05;
    this.controls.minDistance = 2;
    this.controls.maxDistance = 80;
    this.controls.minZoom = 0.25;
    this.controls.maxZoom = 8;
    this.controls.enableRotate = !this.topViewMode;
    this.controls.target.copy(nextTarget);
    this.controls.addEventListener('start', this.manualCameraInteractionHandler);
    this.controls.update();
  }

  private activatePerspectiveCamera(frame: boolean) {
    if (!this.renderer) return;
    const camera = this.perspectiveCamera || new THREE.PerspectiveCamera(36, 1, 0.01, 500);
    this.perspectiveCamera = camera;
    camera.up.set(0, 1, 0);
    this.topViewMode = false;
    this.bindControls(camera, this.perspectiveTarget);
    if (frame) this.frameCamera();
  }

  private buildScene() {
    this.destroyScene();
    const host = this.threeHost?.nativeElement;
    if (!host) return;

    try {
      this.scene = new THREE.Scene();
      const glbMode = this.renderImportedGlb;
      this.modelVisualRoot = new THREE.Group();
      this.modelVisualRoot.name = 'RotatingModelRoot';
      if (!glbMode) {
        const span = this.getSceneSpan();
        this.modelVisualRoot.position.set(span.centerX, 0, span.centerZ);
      }
      this.scene.add(this.modelVisualRoot);
      this.perspectiveCamera = new THREE.PerspectiveCamera(36, 1, 0.01, 500);
      this.camera = this.perspectiveCamera;
      this.renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: true,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: true
      });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      configureSpatialRenderer(THREE, this.renderer);
      host.appendChild(this.renderer.domElement);
      this.attachDeviceCanvasEvents();

      this.bindControls(this.perspectiveCamera);

      configureSpatialScene(THREE, this.scene, glbMode);

      if (glbMode) {
        this.loadGlbIntoScene();
      } else {
        this.glbSpan = null;
        const floorPoints = this.floorClosed && this.floorOutline.length >= 3
          ? this.toFloorMeters()
          : [];
        const scenePoints = this.getSceneMeterPoints();
        if (floorPoints.length >= 3) this.addFloor(floorPoints);
        this.addWalls(this.toMeterSegments());
        this.addGround(scenePoints);
        this.resizeRenderer();
        this.frameCamera();
        this.renderDeviceSprites();
        if (this.pendingPlacementMode) this.setPlacementMode(true);
        else if (this.pendingTopViewMode || this.restoredTopViewMode) {
          this.restoredTopViewMode = false;
          this.setTopView();
        }
        this.statusText = '3D 白模已生成';
        setTimeout(() => this.captureHomeBannerPreview(), 260);
      }
      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(() => this.handleHostResize());
        this.resizeObserver.observe(host);
      }
      window.addEventListener('resize', this.resizeHandler);
      this.ngZone.runOutsideAngular(() => this.animate());
    } catch (_error) {
      this.statusText = '当前设备无法启用 WebGL';
      this.noticeService.showToast('3D 渲染不可用，请返回描墙模式');
      this.destroyScene();
    }
  }

  private addFloor(points: Array<{ x: number; z: number }>) {
    if (!this.scene || points.length < 3) return;
    const shape = new THREE.Shape();
    shape.moveTo(points[0].x, -points[0].z);
    for (let index = 1; index < points.length; index++) {
      shape.lineTo(points[index].x, -points[index].z);
    }
    shape.closePath();
    const geometry = new THREE.ShapeGeometry(shape);
    const material = new THREE.MeshStandardMaterial({ color: 0xc5d2da, roughness: 0.92, metalness: 0 });
    const floor = new THREE.Mesh(geometry, material);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.addModelVisual(floor);
  }

  private addWalls(segments: Array<{ a: { x: number; z: number }; b: { x: number; z: number } }>) {
    if (!this.scene || !segments.length) return;
    const material = new THREE.MeshStandardMaterial({ color: 0xf2f4f5, roughness: 0.86, metalness: 0 });
    const edgeMaterial = new THREE.LineBasicMaterial({ color: 0x667985, transparent: true, opacity: 0.82 });
    for (const segment of segments) {
      const start = segment.a;
      const end = segment.b;
      const dx = end.x - start.x;
      const dz = end.z - start.z;
      const length = Math.hypot(dx, dz);
      if (length < 0.02) continue;
      const geometry = new THREE.BoxGeometry(length, this.wallHeight, this.wallThickness);
      const wall = new THREE.Mesh(geometry, material);
      wall.position.set((start.x + end.x) / 2, this.wallHeight / 2, (start.z + end.z) / 2);
      wall.rotation.y = -Math.atan2(dz, dx);
      wall.castShadow = true;
      wall.receiveShadow = true;
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 24), edgeMaterial);
      edges.position.copy(wall.position);
      edges.rotation.copy(wall.rotation);
      this.addModelVisual(wall);
      this.addModelVisual(edges);
    }
  }

  private addModelVisual(object: THREE.Object3D) {
    if (!this.modelVisualRoot) {
      this.scene?.add(object);
      return;
    }
    object.position.x -= this.modelVisualRoot.position.x;
    object.position.z -= this.modelVisualRoot.position.z;
    this.modelVisualRoot.add(object);
  }

  private addGround(points: Array<{ x: number; z: number }>) {
    if (!this.scene || !points.length) return;
    const bounds = this.getBounds(points);
    const size = Math.max(10, Math.ceil(Math.max(bounds.width, bounds.depth) + 6));
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(size, size),
      new THREE.MeshStandardMaterial({ color: 0xe5eaed, roughness: 1 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(bounds.centerX, -0.03, bounds.centerZ);
    ground.receiveShadow = true;
    ground.userData.captureAuxiliary = true;
    this.scene.add(ground);

    const grid = new THREE.GridHelper(size, Math.min(40, size * 2), 0xaebbc4, 0xcbd4da);
    grid.position.set(bounds.centerX, -0.01, bounds.centerZ);
    grid.userData.captureAuxiliary = true;
    this.scene.add(grid);
  }

  private frameCamera() {
    if (!this.camera || !this.controls) return;
    if (this.topViewMode) {
      this.setTopView();
      return;
    }
    if (this.camera !== this.perspectiveCamera) {
      this.activatePerspectiveCamera(false);
    }
    if (this.applyRestoredCameraView()) return;
    if (this.renderImportedGlb && this.glbSpan) {
      this.frameCameraToSpan(this.glbSpan);
      return;
    }
    const points = this.getSceneMeterPoints();
    const bounds = this.getBounds(points);
    this.frameCameraToSpan({
      width: bounds.width,
      depth: bounds.depth,
      height: this.wallHeight,
      centerX: bounds.centerX,
      centerY: this.wallHeight / 2,
      centerZ: bounds.centerZ
    });
  }

  private reframeIfActive() {
    if (this.activeMode !== 'preview' || !this.camera || !this.renderer) return;
    const host = this.threeHost?.nativeElement;
    if (!host || host.clientWidth < 10 || host.clientHeight < 10) return;
    this.resizeRenderer();
    this.frameCamera();
    this.controls?.update();
  }

  private frameCameraToSpan(span: ModelSpan) {
    const camera = this.perspectiveCamera;
    if (!camera || !this.controls) return;
    if (![span.width, span.depth, span.height, span.centerX, span.centerY, span.centerZ]
      .every(value => Number.isFinite(value))) {
      return;
    }
    const size = Math.max(3, span.width, span.depth);
    this.controls.target.set(span.centerX, span.centerY, span.centerZ);
    const direction = new THREE.Vector3(1, 1.24, 1).normalize();
    const verticalFov = THREE.MathUtils.degToRad(camera.fov);
    const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * Math.max(0.2, camera.aspect));
    const planDiagonal = Math.hypot(span.width, span.depth);
    const horizontalDistance = planDiagonal / (2 * Math.tan(horizontalFov / 2)) * 1.18;
    const verticalDistance = (span.height + planDiagonal * 0.62) / (2 * Math.tan(verticalFov / 2)) * 1.12;
    const distance = Math.max(size * 2.1, horizontalDistance, verticalDistance);
    camera.position.copy(this.controls.target).add(direction.multiplyScalar(distance));
    camera.near = Math.max(0.01, size / 1000);
    camera.far = Math.max(100, size * 20);
    camera.updateProjectionMatrix();
    this.perspectiveTarget.copy(this.controls.target);
    this.controls.update();
  }

  private loadGlbIntoScene() {
    if (!this.scene || !this.glbBuffer) return;
    const targetScene = this.scene;
    const targetBuffer = this.glbBuffer;
    const manager = new THREE.LoadingManager();
    manager.setURLModifier(url => {
      if (/^(?:data|blob):/i.test(url)) return url;
      throw new Error('GLB contains an external resource');
    });
    const loader = new GLTFLoader(manager);
    this.statusText = 'GLB 模型加载中…';
    const onError = () => {
      if (this.scene !== targetScene || this.glbBuffer !== targetBuffer) return;
      this.statusText = 'GLB 解析失败';
      this.noticeService.showToast('GLB 解析失败，仅支持自包含、未压缩的 .glb 文件');
    };
    try {
      loader.parse(targetBuffer.slice(0), '', gltf => {
      const root = gltf.scene || (gltf.scenes && gltf.scenes[0]);
      if (this.scene !== targetScene || this.glbBuffer !== targetBuffer) {
        if (root) this.disposeObject3D(root);
        return;
      }
      if (!root) {
        this.statusText = 'GLB 没有可用场景';
        return;
      }
      this.glbMeshes = convertSpatialGlbMaterials(THREE, root) as THREE.Mesh[];
      const modelRoot = new THREE.Group();
      modelRoot.name = 'ImportedGlbCenterRoot';
      modelRoot.add(root);
      this.addModelVisual(modelRoot);
      this.glbModelRoot = modelRoot;
      // 用分位数包围盒而不是原始 Box3：扫描件常带离群杂点，
      // 原始包围盒会把房间主体缩成一个点或把中心拉偏
      const rawBox = this.computeRobustBox(modelRoot);
      const rawSize = rawBox.getSize(new THREE.Vector3());
      const rawMax = Math.max(rawSize.x, rawSize.y, rawSize.z);
      if (Number.isFinite(rawMax) && rawMax > 0 && (rawMax < 4 || rawMax > 30)) {
        modelRoot.scale.multiplyScalar(12 / rawMax);
        modelRoot.updateMatrixWorld(true);
      }
      this.glbScale = this.clampNumber(this.glbScale, 1, 0.25, 3);
      modelRoot.scale.multiplyScalar(this.glbScale);
      this.glbAppliedScale = this.glbScale;
      modelRoot.updateMatrixWorld(true);
      // 增量平移贴地居中，不覆盖模型自带的根节点位置
      // Every import/load starts from a deterministic model orientation, then
      // aligns the model, floor and OrbitControls target around one center.
      this.resetModelRotation();
      this.recenterGlbRoot(true);
      // 缩放/距离限制必须跟随模型实际尺寸，固定 2~80 只适用于米级白模
      // 布局/字体/分屏可能晚于模型加载完成，多兜底几次重取景，避免首帧取景拿到错误尺寸
      [250, 900].forEach(wait => setTimeout(() => this.reframeIfActive(), wait));
      setTimeout(() => this.captureHomeBannerPreview(), 1050);
      if (this.glbSimplifyPercent > 0) {
        this.applyGlbSmoothing();
      }
      this.statusText = `GLB 模型已载入（${this.glbSpan.width.toFixed(1)}×${this.glbSpan.depth.toFixed(1)}×${this.glbSpan.height.toFixed(1)}m）`;
      }, onError);
    } catch (_error) {
      onError();
    }
  }

  private computeRobustBox(root: THREE.Object3D): THREE.Box3 {
    return computeSpatialRobustBox(THREE, root) as THREE.Box3;
  }

  private addModelGround(span: ModelSpan) {
    if (!this.scene) return;
    this.removeModelGround();
    const size = Math.max(10, Math.ceil(Math.max(span.width, span.depth) + 6));
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(size, size),
      new THREE.MeshStandardMaterial({ color: 0xe5eaed, roughness: 1 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(span.centerX, -0.03, span.centerZ);
    ground.receiveShadow = true;
    ground.userData.captureAuxiliary = true;
    this.scene.add(ground);
    this.glbGroundObjects.push(ground);

    const grid = new THREE.GridHelper(size, Math.min(40, size * 2), 0xaebbc4, 0xcbd4da);
    grid.position.set(span.centerX, -0.01, span.centerZ);
    grid.userData.captureAuxiliary = true;
    this.scene.add(grid);
    this.glbGroundObjects.push(grid);
  }

  private recenterGlbRoot(frame = false) {
    if (!this.glbModelRoot || !this.scene) return;
    if (this.modelJumping) this.glbModelRoot.position.y = this.modelJumpBaseY;
    this.modelJumping = false;
    this.modelJumpStartedAt = 0;
    this.glbModelRoot.updateMatrixWorld(true);
    const box = this.computeRobustBox(this.glbModelRoot);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());

    // RotatingModelRoot is reset before recentering, so its child coordinates
    // are world-aligned here even when the imported GLTF root has transforms.
    this.glbModelRoot.position.x -= center.x;
    this.glbModelRoot.position.y -= box.min.y;
    this.glbModelRoot.position.z -= center.z;
    this.glbModelRoot.updateMatrixWorld(true);
    this.modelJumpBaseY = this.glbModelRoot.position.y;

    const centeredBox = this.computeRobustBox(this.glbModelRoot);
    const size = centeredBox.getSize(new THREE.Vector3());
    const centered = centeredBox.getCenter(new THREE.Vector3());
    this.glbSpan = {
      width: Math.max(0.1, size.x),
      depth: Math.max(0.1, size.z),
      height: Math.max(0.1, size.y),
      centerX: centered.x,
      centerY: centered.y,
      centerZ: centered.z
    };

    const orbitSpan = Math.max(this.glbSpan.width, this.glbSpan.depth, this.glbSpan.height);
    if (this.controls) {
      this.controls.minDistance = Math.max(0.3, orbitSpan * 0.35);
      this.controls.maxDistance = Math.max(20, orbitSpan * 8);
      this.controls.target.set(centered.x, centered.y, centered.z);
    }
    this.addModelGround(this.glbSpan);
    this.resizeRenderer();
    if (frame) this.frameCamera();
    this.controls?.update();
    this.renderDeviceSprites();
    if (this.pendingPlacementMode) this.setPlacementMode(true);
    else if (this.pendingTopViewMode || this.restoredTopViewMode) {
      this.restoredTopViewMode = false;
      this.setTopView();
    }
    this.modelDiagnostics = {
      centerX: centered.x,
      centerY: centered.y,
      centerZ: centered.z,
      targetX: this.controls?.target?.x || 0,
      targetY: this.controls?.target?.y || 0,
      targetZ: this.controls?.target?.z || 0,
      rootX: this.glbModelRoot.position.x,
      rootY: this.glbModelRoot.position.y,
      rootZ: this.glbModelRoot.position.z,
      width: this.glbSpan.width,
      height: this.glbSpan.height,
      depth: this.glbSpan.depth
    };
  }

  private async loadQaGlbFixture() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('qaGlb') !== 'offset-cube') return;
    const repeats = Math.max(1, Math.min(3, Number(params.get('qaGlbRepeats')) || 1));
    try {
      for (let index = 0; index < repeats; index++) {
        const buffer = await this.http.get('/qa-offset-cube.glb', {
          responseType: 'arraybuffer'
        }).toPromise();
        this.validateGlbBuffer(buffer);
        this.glbBuffer = buffer.slice(0);
        this.glbModelName = `qa-offset-cube-${index + 1}.glb`;
        this.statusText = `QA GLB 第 ${index + 1}/${repeats} 次载入`;
        this.setActiveMode('preview');
        if (index + 1 < repeats) {
          await new Promise(resolve => setTimeout(resolve, 30));
        }
      }
    } catch (error) {
      this.statusText = 'QA GLB 加载失败';
      console.error('QA GLB fixture failed', error);
    }
  }

  private removeModelGround() {
    if (!this.scene) {
      this.glbGroundObjects = [];
      return;
    }
    this.glbGroundObjects.forEach(object => {
      this.scene.remove(object);
      this.disposeObject3D(object);
    });
    this.glbGroundObjects = [];
  }

  private getSceneSpan(): ModelSpan {
    if (this.renderImportedGlb && this.glbSpan) return this.glbSpan;
    const points = this.getSceneMeterPoints();
    if (points.length) {
      const bounds = this.getBounds(points);
      return {
        width: Math.max(0.5, bounds.width),
        depth: Math.max(0.5, bounds.depth),
        height: Math.max(0.5, this.wallHeight),
        centerX: bounds.centerX,
        centerY: this.wallHeight / 2,
        centerZ: bounds.centerZ
      };
    }
    return { width: 8, depth: 6, height: 2.8, centerX: 0, centerY: 1.4, centerZ: 0 };
  }

  private renderDeviceSprites() {
    if (!this.scene) return;
    this.clearDeviceSprites();
    const ids = Array.isArray(this.dataService.device?.list)
      ? this.dataService.device.list.filter(id => !!this.dataService.device?.dict?.[id])
      : [];
    if (!ids.length) return;

    const activeIds = new Set(ids);
    Object.keys(this.devicePlacements).forEach(id => {
      if (!activeIds.has(id)) delete this.devicePlacements[id];
    });
    ids.filter(deviceId => !!this.devicePlacements[deviceId]).forEach(deviceId => {
      const placement = this.devicePlacements[deviceId];
      const mesh = this.createDeviceMesh(deviceId, placement);
      mesh.visible = !(this.planeCaptureMode && this.captureHideDevices);
      (this.modelVisualRoot || this.scene).add(mesh);
      this.deviceMeshes.push(mesh);
    });

    if (this.focusDeviceId && activeIds.has(this.focusDeviceId) && this.devicePlacements[this.focusDeviceId]) {
      this.selectedDeviceId = this.focusDeviceId;
    }
    this.updateDeviceSpriteSelection();
  }

  private renderDeviceMeshes() {
    this.renderDeviceSprites();
  }

  private createDeviceMesh(deviceId: string, placement: DevicePlacement): THREE.Mesh {
    const device = this.dataService.device.dict[deviceId];
    placement.style = this.normalizeDeviceStyle(placement.style);
    const model = placement.style === 'model' ? this.deviceGlbModels.get(deviceId) : null;
    const switchValue = this.deviceService.getDeviceSwitchValue(device);
    const texture = model ? null : this.createDeviceLabelTexture(
      device?.config?.customName || deviceId,
      this.resolveDeviceIconUrl(device),
      placement.style === 'model' ? 'icon' : placement.style,
      switchValue === 'on'
    );
    const geometry = model ? new THREE.BoxGeometry(1, 1, 1) : new THREE.PlaneGeometry(1, 1);
    const material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      opacity: model ? 0 : 1,
      depthTest: true,
      depthWrite: false,
      alphaTest: 0.035,
      side: THREE.DoubleSide
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `DevicePlacement:${deviceId}`;
    mesh.userData = {
      kind: 'device-placement',
      deviceId,
      aspect: Number(texture?.userData?.aspect) || 1,
      style: placement.style,
      switchState: switchValue || '',
      switchPending: false,
      switchPendingPhase: -1,
      jumpPhase: Math.random() * 900
    };
    placement.x = this.clampPlacementX(placement.x);
    placement.y = this.clampPlacementY(placement.y);
    placement.z = this.clampPlacementZ(placement.z);
    this.positionDeviceMesh(mesh, placement);
    placement.rotationX = Number(placement.rotationX) || 0;
    placement.rotationY = Number(placement.rotationY) || 0;
    placement.rotationZ = Number(placement.rotationZ) || 0;
    placement.scale = this.clampNumber(placement.scale, 1, 0.5, 2.5);
    this.applyDeviceMeshRotation(mesh, placement);
    this.applyDeviceMeshScale(mesh, placement);
    if (model) this.attachDeviceGlb(mesh, model.buffer);
    return mesh;
  }

  private createDeviceLabelTexture(
    name: string,
    iconUrl: string,
    style: Exclude<DevicePlacementStyle, 'model'>,
    switchOn: boolean
  ): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    const cardLike = style === 'card' || style === 'switch';
    canvas.width = cardLike ? 320 : 256;
    canvas.height = cardLike ? 200 : 256;
    const context = canvas.getContext('2d');
    const texture = new THREE.CanvasTexture(canvas);
    texture.encoding = THREE.sRGBEncoding;
    texture.userData = { aspect: canvas.width / canvas.height };
    let loadedImage: HTMLImageElement | undefined;
    let renderedSwitchOn = switchOn;
    let renderedPending = false;
    let renderedPendingPhase = 0;
    const draw = () => {
      if (!context) return;
      const image = loadedImage;
      context.clearRect(0, 0, canvas.width, canvas.height);
      if (style === 'icon') {
        if (image) {
          const ratio = Math.min(236 / Math.max(1, image.naturalWidth), 236 / Math.max(1, image.naturalHeight));
          const width = Math.max(36, image.naturalWidth * ratio);
          const height = Math.max(36, image.naturalHeight * ratio);
          context.drawImage(image, 128 - width / 2, 128 - height / 2, width, height);
        } else {
          context.fillStyle = '#389bee';
          context.font = '72px sans-serif';
          context.textAlign = 'center';
          context.textBaseline = 'middle';
          context.fillText('?', 128, 128);
        }
        texture.needsUpdate = true;
        return;
      }
      if (cardLike) {
        context.save();
        context.shadowColor = 'rgba(30, 74, 105, 0.22)';
        context.shadowBlur = 12;
        context.shadowOffsetY = 4;
        this.roundedCanvasPath(context, 10, 10, 300, 180, 16);
        context.fillStyle = renderedSwitchOn ? '#438ff2' : 'rgba(255,255,255,0.97)';
        context.fill();
        context.restore();

        if (image) {
          const ratio = Math.min(94 / Math.max(1, image.naturalWidth), 82 / Math.max(1, image.naturalHeight));
          const width = Math.max(38, image.naturalWidth * ratio);
          const height = Math.max(38, image.naturalHeight * ratio);
          context.drawImage(image, 72 - width / 2, 75 - height / 2, width, height);
        } else {
          context.fillStyle = renderedSwitchOn ? '#fff' : '#389bee';
          context.font = '58px sans-serif';
          context.textAlign = 'center';
          context.textBaseline = 'middle';
          context.fillText('⌂', 72, 76);
        }

        context.fillStyle = renderedSwitchOn ? '#fff' : '#34434d';
        context.font = '600 23px sans-serif';
        context.textAlign = 'left';
        context.textBaseline = 'middle';
        context.fillText(this.ellipsizeCanvasText(context, name, 205), 24, 151);

        if (style === 'switch') {
          context.beginPath();
          context.arc(270, 145, 32, 0, Math.PI * 2);
          context.fillStyle = '#fff';
          context.fill();
          context.strokeStyle = renderedSwitchOn ? '#fff' : '#d8e0e5';
          context.lineWidth = 2;
          context.stroke();
          context.strokeStyle = '#389bee';
          context.lineWidth = 5;
          context.lineCap = 'round';
          context.beginPath();
          context.arc(270, 147, 13, -Math.PI * 0.35, Math.PI * 1.35);
          context.stroke();
          context.beginPath();
          context.moveTo(270, 125);
          context.lineTo(270, 143);
          context.stroke();
          if (renderedPending) {
            const start = (renderedPendingPhase % 60) / 60 * Math.PI * 2 - Math.PI / 2;
            context.beginPath();
            context.arc(270, 145, 38, 0, Math.PI * 2);
            context.strokeStyle = renderedSwitchOn
              ? 'rgba(255,255,255,0.28)'
              : 'rgba(56,155,238,0.22)';
            context.lineWidth = 4;
            context.stroke();
            context.beginPath();
            context.arc(270, 145, 38, start, start + Math.PI * 0.72);
            context.strokeStyle = renderedSwitchOn ? '#fff' : '#389bee';
            context.lineWidth = 4;
            context.lineCap = 'round';
            context.stroke();
          }
        }
        texture.needsUpdate = true;
        return;
      }
      context.save();
      context.shadowColor = 'rgba(30, 74, 105, 0.25)';
      context.shadowBlur = 14;
      context.shadowOffsetY = 5;
      this.roundedCanvasPath(context, 12, 12, 232, 232, 18);
      context.fillStyle = 'rgba(255,255,255,0.96)';
      context.fill();
      context.restore();
      if (image) {
        const iconBox = 154;
        const ratio = Math.min(iconBox / Math.max(1, image.naturalWidth), iconBox / Math.max(1, image.naturalHeight));
        const width = Math.max(36, image.naturalWidth * ratio);
        const height = Math.max(36, image.naturalHeight * ratio);
        context.drawImage(image, 128 - width / 2, 28 + (iconBox - height) / 2, width, height);
      } else {
        context.fillStyle = '#389bee';
        context.font = '72px sans-serif';
        context.textAlign = 'center';
        context.fillText('⌂', 128, 145);
      }
      context.fillStyle = '#34434d';
      context.font = '600 27px sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText(this.ellipsizeCanvasText(context, name, 196), 128, 216);
      texture.needsUpdate = true;
    };
    (texture.userData as any).redraw = (nextSwitchOn: boolean, pending: boolean, phase: number) => {
      renderedSwitchOn = nextSwitchOn;
      renderedPending = pending;
      renderedPendingPhase = phase;
      draw();
    };
    draw();
    const image = new Image();
    if (/^https?:/i.test(iconUrl)) image.crossOrigin = 'anonymous';
    let fallbackUsed = false;
    image.onload = () => {
      loadedImage = image;
      draw();
    };
    image.onerror = () => {
      if (!fallbackUsed && iconUrl !== 'assets/img/map-device.png') {
        fallbackUsed = true;
        image.removeAttribute('crossorigin');
        image.src = 'assets/img/map-device.png';
        return;
      }
      loadedImage = undefined;
      draw();
    };
    image.src = iconUrl;
    return texture;
  }

  private normalizeDeviceStyle(value: unknown): DevicePlacementStyle {
    return value === 'card' || value === 'switch' || value === 'model' ? value : 'icon';
  }

  private attachDeviceGlb(mesh: THREE.Mesh, buffer: ArrayBuffer) {
    const loader = new GLTFLoader();
    try {
      loader.parse(buffer.slice(0), '', gltf => {
        if (!this.deviceMeshes.includes(mesh) || mesh.userData?.style !== 'model') return;
        const root = gltf.scene || gltf.scenes?.[0];
        if (!root) return;
        root.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(root);
        if (box.isEmpty()) return;
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        root.position.x -= center.x;
        root.position.y -= box.min.y;
        root.position.z -= center.z;
        root.traverse(object => {
          const child = object as THREE.Mesh;
          if (!(child as any).isMesh) return;
          child.castShadow = true;
          child.receiveShadow = true;
          const materials = Array.isArray(child.material) ? child.material : [child.material];
          materials.filter(Boolean).forEach(material => {
            material.depthTest = true;
            material.depthWrite = true;
          });
        });
        const wrapper = new THREE.Group();
        wrapper.name = `DeviceGlb:${String(mesh.userData?.deviceId || '')}`;
        wrapper.scale.setScalar(1 / Math.max(0.001, size.x, size.y, size.z));
        wrapper.add(root);
        mesh.add(wrapper);
        mesh.userData.modelReady = true;
      }, () => {
        this.ngZone.run(() => this.noticeService.showToast('设备 GLB 解析失败，已保留原文件'));
      });
    } catch (_error) {
      this.noticeService.showToast('设备 GLB 解析失败，已保留原文件');
    }
  }

  private resolveDeviceIconUrl(device: any): string {
    const filename = String(device?.config?.image || 'unknown');
    if (/^https?:\/\//i.test(filename)) return filename;
    const normalized = filename.replace(/\.png$/i, '');
    if (ImageList.indexOf(normalized) >= 0) {
      return `assets/img/devices/icon/${normalized}.png`;
    }
    if (this.imageService.deviceIconList.indexOf(normalized) >= 0) {
      return this.imageService.deviceIconDict[normalized];
    }
    return 'assets/img/devices/icon/unknown.png';
  }

  private roundedCanvasPath(
    context: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: number
  ) {
    context.beginPath();
    context.moveTo(x + radius, y);
    context.lineTo(x + width - radius, y);
    context.quadraticCurveTo(x + width, y, x + width, y + radius);
    context.lineTo(x + width, y + height - radius);
    context.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    context.lineTo(x + radius, y + height);
    context.quadraticCurveTo(x, y + height, x, y + height - radius);
    context.lineTo(x, y + radius);
    context.quadraticCurveTo(x, y, x + radius, y);
    context.closePath();
  }

  private ellipsizeCanvasText(context: CanvasRenderingContext2D, text: string, maxWidth: number): string {
    const value = String(text || '设备');
    if (context.measureText(value).width <= maxWidth) return value;
    let output = value;
    while (output.length > 1 && context.measureText(`${output}…`).width > maxWidth) {
      output = output.slice(0, -1);
    }
    return `${output}…`;
  }

  private applyDeviceMeshScale(mesh: THREE.Mesh, placement: DevicePlacement) {
    const span = this.getSceneSpan();
    const base = this.clampNumber(Math.max(span.width, span.depth) * 0.105, 0.85, 0.55, 1.8);
    const height = base * placement.scale;
    if (placement.style === 'model') {
      mesh.scale.setScalar(height);
      return;
    }
    const aspect = this.clampNumber(mesh.userData?.aspect, 1, 0.4, 3);
    mesh.scale.set(height * aspect, height, 1);
  }

  private applyDeviceMeshRotation(mesh: THREE.Mesh, placement: DevicePlacement) {
    mesh.rotation.order = 'YXZ';
    if (placement.style === 'model') {
      mesh.rotation.set(
        Number(placement.rotationX) || 0,
        Number(placement.rotationY) || 0,
        Number(placement.rotationZ) || 0,
        'YXZ'
      );
      return;
    }
    mesh.rotation.set(
      -Math.PI / 2 + (Number(placement.rotationX) || 0),
      Number(placement.rotationY) || 0,
      Number(placement.rotationZ) || 0,
      'YXZ'
    );
  }

  private positionDeviceMesh(mesh: THREE.Mesh, placement: DevicePlacement) {
    const pivot = this.modelVisualRoot?.position || new THREE.Vector3();
    mesh.position.set(placement.x - pivot.x, placement.y, placement.z - pivot.z);
  }

  private clampPlacementY(value: number): number {
    const span = this.getSceneSpan();
    return this.clampNumber(value, 1, -Math.max(1, span.height), Math.max(1, span.height * 2));
  }

  private addDevicePlacement(deviceId: string, x: number, z: number) {
    if (!deviceId || this.devicePlacements[deviceId]) return;
    this.devicePlacements[deviceId] = {
      deviceId,
      x: this.clampPlacementX(x),
      y: 1,
      z: this.clampPlacementZ(z),
      rotation: 0,
      rotationX: 0,
      rotationY: 0,
      rotationZ: 0,
      scale: 1,
      style: 'icon',
      jump: false,
      updatedAt: Date.now()
    };
    this.spatialHomeService.assignDevice(deviceId, {
      homeId: this.selectedHomeId,
      roomId: this.selectedRoomId
    });
    this.selectedDeviceId = deviceId;
    this.renderDeviceSprites();
    this.persistDeviceLayout();
    this.statusText = `${this.selectedDeviceName} 已放入户型`;
  }

  private updateDeviceSpriteSelection() {
    this.deviceMeshes.forEach(mesh => {
      const selected = mesh.userData?.deviceId === this.selectedDeviceId;
      const material = mesh.material as THREE.MeshBasicMaterial;
      if (mesh.userData?.style === 'model') {
        material.opacity = 0;
        return;
      }
      material.opacity = selected ? 1 : (this.placementMode ? 0.78 : 0.94);
      material.color.set(selected ? 0xdcefff : 0xffffff);
    });
  }

  private attachDeviceCanvasEvents() {
    const canvas = this.renderer?.domElement;
    if (!canvas) return;
    canvas.addEventListener('pointerdown', this.canvasPointerDown);
    canvas.addEventListener('pointermove', this.canvasPointerMove);
    canvas.addEventListener('pointerup', this.canvasPointerUp);
    canvas.addEventListener('pointercancel', this.canvasPointerUp);
  }

  private detachDeviceCanvasEvents() {
    const canvas = this.renderer?.domElement;
    if (!canvas) return;
    canvas.removeEventListener('pointerdown', this.canvasPointerDown);
    canvas.removeEventListener('pointermove', this.canvasPointerMove);
    canvas.removeEventListener('pointerup', this.canvasPointerUp);
    canvas.removeEventListener('pointercancel', this.canvasPointerUp);
  }

  private onCanvasPointerDown(event: PointerEvent) {
    const hit = this.pickDeviceMesh(event);
    if (!hit) {
      this.backgroundPointerStart = { x: event.clientX, y: event.clientY };
      if (this.placementMode) {
        this.selectedDeviceId = '';
        this.updateDeviceSpriteSelection();
      }
      return;
    }
    if (this.waypointCardPickMode && this.selectedCameraWaypointIndex >= 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const deviceId = String(hit.mesh.userData?.deviceId || '');
      const style = this.normalizeDeviceStyle(this.devicePlacements[deviceId]?.style);
      if (style !== 'card' && style !== 'switch') {
        this.statusText = '该设备不是卡片形式，请点击卡片式设备';
        return;
      }
      this.stopCameraMotion(false);
      this.toggleWaypointCardLighting(this.selectedCameraWaypointIndex, deviceId);
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    this.stopCameraMotion();
    this.selectedDeviceId = String(hit.mesh.userData.deviceId || '');
    this.draggingDeviceMesh = hit.mesh;
    this.draggingDeviceHitUv = hit.uv;
    this.deviceDragMoved = false;
    this.devicePointerStart = { x: event.clientX, y: event.clientY };
    this.controls.enabled = false;
    this.updateDeviceSpriteSelection();
    try { this.renderer.domElement.setPointerCapture(event.pointerId); } catch (_error) { }
  }

  private onCanvasPointerMove(event: PointerEvent) {
    if (this.backgroundPointerStart
      && Math.hypot(event.clientX - this.backgroundPointerStart.x, event.clientY - this.backgroundPointerStart.y) > 5) {
      this.backgroundPointerStart = null;
      this.stopCameraMotion(!this.waypointCardPickMode);
    }
    if (!this.draggingDeviceMesh) return;
    if (Math.hypot(event.clientX - this.devicePointerStart.x, event.clientY - this.devicePointerStart.y) > 3) {
      this.deviceDragMoved = true;
    }
    if (!this.placementMode) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const point = this.intersectPlacementPlane(event);
    if (!point) return;
    const deviceId = String(this.draggingDeviceMesh.userData.deviceId || '');
    const placement = this.devicePlacements[deviceId];
    if (!placement) return;
    placement.x = this.clampPlacementX(point.x);
    placement.z = this.clampPlacementZ(point.z);
    placement.updatedAt = Date.now();
    this.positionDeviceMesh(this.draggingDeviceMesh, placement);
  }

  private onCanvasPointerUp(event: PointerEvent) {
    const mesh = this.draggingDeviceMesh;
    if (!mesh) {
      const click = this.backgroundPointerStart
        && Math.hypot(event.clientX - this.backgroundPointerStart.x, event.clientY - this.backgroundPointerStart.y) <= 5;
      this.backgroundPointerStart = null;
      if (click && !this.placementMode && !this.editUnlocked) this.toggleAutoRotate();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    try { this.renderer?.domElement?.releasePointerCapture(event.pointerId); } catch (_error) { }
    this.draggingDeviceMesh = null;
    if (this.controls) this.controls.enabled = true;
    if (this.deviceDragMoved) {
      this.statusText = `${this.selectedDeviceName} 的位置已更新`;
      this.persistDeviceLayout();
    } else if (!this.placementMode && !this.editUnlocked) {
      const deviceId = String(mesh.userData.deviceId || '');
      if (mesh.userData?.style === 'switch' && (this.draggingDeviceHitUv?.x || 0) > 0.62) {
        this.togglePlacedDeviceSwitch(deviceId);
      } else {
        this.router.navigate(['/device', deviceId]);
      }
    }
    this.draggingDeviceHitUv = null;
    this.deviceDragMoved = false;
  }

  private pickDeviceMesh(event: PointerEvent): { mesh: THREE.Mesh; uv: THREE.Vector2 | null } | null {
    if (!this.camera || !this.renderer || !this.deviceMeshes.length) return null;
    this.updatePointer(event);
    this.deviceRaycaster.setFromCamera(this.devicePointer, this.camera);
    const hit = this.deviceRaycaster.intersectObjects(this.deviceMeshes, false)[0];
    return hit ? { mesh: hit.object as THREE.Mesh, uv: hit.uv?.clone?.() || null } : null;
  }

  private togglePlacedDeviceSwitch(deviceId: string) {
    const device = this.dataService.device?.dict?.[deviceId];
    if (!device) return;
    if (this.placedSwitchPending.has(deviceId)) return;
    const current = this.deviceService.getDeviceSwitchValue(device) || 'off';
    const next = current === 'on' ? 'off' : 'on';
    this.placedSwitchPending.set(deviceId, {
      target: next,
      expiresAt: Date.now() + 10000
    });
    this.deviceService.sendData(device, JSON.stringify({ switch: next }));
    this.statusText = `${this.getDeviceName(deviceId)}：总开关指令已发送`;
  }

  private intersectPlacementPlane(event: PointerEvent): THREE.Vector3 | null {
    if (!this.camera || !this.renderer) return null;
    this.updatePointer(event);
    this.deviceRaycaster.setFromCamera(this.devicePointer, this.camera);
    const point = new THREE.Vector3();
    return this.deviceRaycaster.ray.intersectPlane(
      new THREE.Plane(new THREE.Vector3(0, 1, 0), 0),
      point
    ) || null;
  }

  private updatePointer(event: PointerEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.devicePointer.x = ((event.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    this.devicePointer.y = -((event.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
  }

  private clampPlacementX(value: number): number {
    const span = this.getSceneSpan();
    return this.clampNumber(value, span.centerX, span.centerX - span.width / 2, span.centerX + span.width / 2);
  }

  private clampPlacementZ(value: number): number {
    const span = this.getSceneSpan();
    return this.clampNumber(value, span.centerZ, span.centerZ - span.depth / 2, span.centerZ + span.depth / 2);
  }

  private normalizeAngle(value: number): number {
    const full = Math.PI * 2;
    return ((value % full) + full) % full;
  }

  private normalizeSignedAngle(value: number): number {
    const normalized = this.normalizeAngle(value);
    return normalized > Math.PI ? normalized - Math.PI * 2 : normalized;
  }

  private persistDeviceLayout() {
    this.deviceLayoutWriteQueue = this.deviceLayoutWriteQueue
      .catch(() => { })
      .then(() => this.writeStoredDeviceLayout())
      .catch(() => {
        this.ngZone.run(() => this.noticeService.showToast('设备位置保存失败'));
      });
  }

  private clearDeviceSprites() {
    this.deviceMeshes.forEach(mesh => {
      mesh.parent?.remove(mesh);
      this.disposeObject3D(mesh);
    });
    this.deviceMeshes = [];
  }

  onGlbSimplifyChange() {
    if (this.glbSimplifyTimer) clearTimeout(this.glbSimplifyTimer);
    this.glbSimplifyTimer = setTimeout(() => {
      this.glbSimplifyTimer = null;
      this.applyGlbSmoothing();
    }, 260);
  }

  private applyGlbSmoothing() {
    if (!this.glbMeshes.length) return;
    const percent = Math.max(0, Math.min(100, Math.round(Number(this.glbSimplifyPercent) || 0)));
    const iterations = Math.round((percent / 100) * 8);
    this.statusText = percent > 0 ? `简化平滑 ${percent}% 处理中…` : '正在还原模型…';
    // 先让状态文字绘制，再做重计算
    setTimeout(() => {
      for (const mesh of this.glbMeshes) {
        this.smoothMeshGeometry(mesh, iterations);
      }
      this.recenterGlbRoot(false);
      this.statusText = percent > 0 ? `简化平滑 ${percent}%` : 'GLB 模型已载入';
    }, 30);
  }

  private smoothMeshGeometry(mesh: THREE.Mesh, iterations: number) {
    const geometry = (mesh as any).geometry as THREE.BufferGeometry;
    const position = geometry?.getAttribute?.('position');
    if (!position) return;

    let context = (mesh as any).userData.smoothContext;
    if (!context) {
      context = this.buildSmoothingContext(position, geometry.getIndex());
      if (!context) return;
      (mesh as any).userData.smoothContext = context;
    }

    const { canonical, basePositions, neighborOffsets, neighbors, pinned } = context;
    const count = basePositions.length / 3;
    let current = new Float32Array(basePositions);
    if (iterations > 0) {
      let next = new Float32Array(current.length);
      const applyPass = (source: Float32Array, target: Float32Array, amount: number) => {
        target.set(source);
        for (let v = 0; v < count; v++) {
          if (pinned[v]) continue;
          const start = neighborOffsets[v];
          const end = neighborOffsets[v + 1];
          if (end <= start) continue;
          let ax = 0;
          let ay = 0;
          let az = 0;
          for (let n = start; n < end; n++) {
            const w = neighbors[n] * 3;
            ax += source[w];
            ay += source[w + 1];
            az += source[w + 2];
          }
          const degree = end - start;
          const vi = v * 3;
          target[vi] = source[vi] + amount * (ax / degree - source[vi]);
          target[vi + 1] = source[vi + 1] + amount * (ay / degree - source[vi + 1]);
          target[vi + 2] = source[vi + 2] + amount * (az / degree - source[vi + 2]);
        }
      };
      for (let step = 0; step < iterations; step++) {
        // Taubin's positive/negative pair smooths scan noise without the
        // severe volume loss of repeated one-way Laplacian averaging.
        applyPass(current, next, 0.33);
        const swap = current;
        current = next;
        next = swap;
        applyPass(current, next, -0.34);
        const reverseSwap = current;
        current = next;
        next = reverseSwap;
      }

      const bounds = (values: Float32Array) => {
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        for (let v = 0; v < values.length; v += 3) {
          for (let axis = 0; axis < 3; axis++) {
            min[axis] = Math.min(min[axis], values[v + axis]);
            max[axis] = Math.max(max[axis], values[v + axis]);
          }
        }
        return { min, max };
      };
      const baseBounds = bounds(basePositions);
      const currentBounds = bounds(current);
      const baseCenter = baseBounds.min.map((value, axis) => (value + baseBounds.max[axis]) / 2);
      const currentCenter = currentBounds.min.map((value, axis) => (value + currentBounds.max[axis]) / 2);
      const scale = baseBounds.min.map((value, axis) => {
        const originalSpan = baseBounds.max[axis] - value;
        const smoothedSpan = currentBounds.max[axis] - currentBounds.min[axis];
        return originalSpan > 1e-8 && smoothedSpan > 1e-8 ? originalSpan / smoothedSpan : 1;
      });
      for (let v = 0; v < current.length; v += 3) {
        current[v] = baseCenter[0] + (current[v] - currentCenter[0]) * scale[0];
        current[v + 1] = baseCenter[1] + (current[v + 1] - currentCenter[1]) * scale[1];
        current[v + 2] = baseCenter[2] + (current[v + 2] - currentCenter[2]) * scale[2];
      }
    }

    const array = (position as any).array as Float32Array;
    for (let i = 0; i < canonical.length; i++) {
      const source = canonical[i] * 3;
      const target = i * 3;
      array[target] = current[source];
      array[target + 1] = current[source + 1];
      array[target + 2] = current[source + 2];
    }
    (position as any).needsUpdate = true;
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
  }

  private buildSmoothingContext(position: any, index: any) {
    const vertexCount = position.count;
    if (!vertexCount) return null;

    // 按坐标焊接重复顶点，索引/非索引几何统一走规范顶点
    const canonical = new Int32Array(vertexCount);
    const keyToCanonical = new Map<string, number>();
    const base: number[] = [];
    for (let i = 0; i < vertexCount; i++) {
      const x = position.getX(i);
      const y = position.getY(i);
      const z = position.getZ(i);
      const key = `${Math.round(x * 1e6)},${Math.round(y * 1e6)},${Math.round(z * 1e6)}`;
      let target = keyToCanonical.get(key);
      if (target === undefined) {
        target = base.length / 3;
        keyToCanonical.set(key, target);
        base.push(x, y, z);
      }
      canonical[i] = target;
    }

    const count = base.length / 3;
    const triangleCount = Math.floor((index ? index.count : vertexCount) / 3);
    const triangles = new Int32Array(triangleCount * 3);
    for (let t = 0; t < triangleCount * 3; t++) {
      triangles[t] = canonical[index ? index.getX(t) : t];
    }

    // 每个角点贡献两个邻接对；邻接表用 CSR 布局，避免几十万个 Set 撑爆内存
    const degree = new Int32Array(count);
    const edgeUse = new Map<number, number>();
    const edgeKey = (a: number, b: number) => (a < b ? a * count + b : b * count + a);
    for (let t = 0; t < triangleCount; t++) {
      const a = triangles[t * 3];
      const b = triangles[t * 3 + 1];
      const c = triangles[t * 3 + 2];
      degree[a] += 2;
      degree[b] += 2;
      degree[c] += 2;
      edgeUse.set(edgeKey(a, b), (edgeUse.get(edgeKey(a, b)) || 0) + 1);
      edgeUse.set(edgeKey(b, c), (edgeUse.get(edgeKey(b, c)) || 0) + 1);
      edgeUse.set(edgeKey(c, a), (edgeUse.get(edgeKey(c, a)) || 0) + 1);
    }

    const neighborOffsets = new Int32Array(count + 1);
    for (let v = 0; v < count; v++) {
      neighborOffsets[v + 1] = neighborOffsets[v] + degree[v];
    }
    const neighbors = new Int32Array(neighborOffsets[count]);
    const cursor = neighborOffsets.slice(0, count);
    for (let t = 0; t < triangleCount; t++) {
      const a = triangles[t * 3];
      const b = triangles[t * 3 + 1];
      const c = triangles[t * 3 + 2];
      neighbors[cursor[a]++] = b;
      neighbors[cursor[a]++] = c;
      neighbors[cursor[b]++] = a;
      neighbors[cursor[b]++] = c;
      neighbors[cursor[c]++] = a;
      neighbors[cursor[c]++] = b;
    }

    // 边界边（只被一个三角形使用）上的顶点固定，避免平滑让轮廓收缩变形
    const pinned = new Uint8Array(count);
    edgeUse.forEach((uses, key) => {
      if (uses !== 1) return;
      pinned[Math.floor(key / count)] = 1;
      pinned[key % count] = 1;
    });

    return {
      canonical,
      basePositions: new Float32Array(base),
      neighborOffsets,
      neighbors,
      pinned
    };
  }

  private getBounds(points: Array<{ x: number; z: number }>) {
    const xs = points.map(point => point.x);
    const zs = points.map(point => point.z);
    const minX = xs.length ? Math.min(...xs) : 0;
    const maxX = xs.length ? Math.max(...xs) : 1;
    const minZ = zs.length ? Math.min(...zs) : 0;
    const maxZ = zs.length ? Math.max(...zs) : 1;
    return {
      width: maxX - minX,
      depth: maxZ - minZ,
      centerX: (minX + maxX) / 2,
      centerZ: (minZ + maxZ) / 2
    };
  }

  private toMeters() {
    return this.corners.map(point => this.editorPointToMeters(point));
  }

  private toFloorMeters() {
    return this.floorOutline.map(point => this.editorPointToMeters(point));
  }

  private getSceneMeterPoints() {
    return this.getPlanEditorPoints().map(point => this.editorPointToMeters(point));
  }

  private toMeterSegments() {
    return this.wallSegments.map(segment => ({
      a: this.editorPointToMeters(segment.a),
      b: this.editorPointToMeters(segment.b)
    }));
  }

  private editorPointToMeters(point: PlanPoint) {
    const origin = this.getEditorOrigin();
    return {
      x: (point.x - origin.x) * this.scaleMetersPerPixel,
      z: (point.y - origin.y) * this.scaleMetersPerPixel
    };
  }

  private getEditorOrigin(): PlanPoint {
    const points = this.getPlanEditorPoints();
    return {
      x: points.length ? Math.min(...points.map(point => point.x)) : 0,
      y: points.length ? Math.min(...points.map(point => point.y)) : 0
    };
  }

  private getPlanEditorPoints(): PlanPoint[] {
    return this.corners.concat(this.floorOutline);
  }

  private animate() {
    if (!this.renderer || !this.scene || !this.camera || this.activeMode !== 'preview') return;
    this.animationFrame = requestAnimationFrame(() => this.animate());
    const now = performance.now();
    const deltaSeconds = this.lastAnimationAt
      ? Math.min(0.05, Math.max(0, now - this.lastAnimationAt) / 1000)
      : 0;
    this.lastAnimationAt = now;
    if (this.cameraWaypointTransition) this.updateCameraWaypointTransition(now);
    if (this.cameraPathPlaying) this.updateCameraPath(now);
    if (this.autoRotate && this.modelVisualRoot) {
      this.modelRotationY = this.normalizeAngle(this.modelRotationY + deltaSeconds * 1.24);
      this.modelVisualRoot.rotation.y = this.modelRotationY;
    }
    if (this.modelJumping && this.glbModelRoot) {
      const amplitude = Math.max(1.2, Math.min(7.5, (this.glbSpan?.height || 2) * 0.525));
      this.glbModelRoot.position.y = this.modelJumpBaseY
        + Math.max(0, Math.sin((now - this.modelJumpStartedAt) * 0.006)) * amplitude;
    }
    this.refreshPlacedSwitchTextures(now);
    this.deviceMeshes.forEach(mesh => {
      const placement = this.devicePlacements[String(mesh.userData?.deviceId || '')];
      if (!placement) return;
      const amplitude = Math.max(0.2, Math.min(1, mesh.scale.y * 0.8));
      mesh.position.y = placement.y + (placement.jump
        ? Math.max(0, Math.sin((now + Number(mesh.userData?.jumpPhase || 0)) * 0.007)) * amplitude
        : 0);
    });
    this.controls?.update();
    this.renderer.render(this.scene, this.camera);
  }

  private refreshPlacedSwitchTextures(now: number) {
    this.deviceMeshes.forEach(mesh => {
      const style = this.normalizeDeviceStyle(mesh.userData?.style);
      if (style !== 'card' && style !== 'switch') return;
      const deviceId = String(mesh.userData?.deviceId || '');
      const device = this.dataService.device?.dict?.[deviceId];
      if (!device) return;

      const switchState = this.deviceService.getDeviceSwitchValue(device) || '';
      const visuallyLit = this.waypointLitDeviceIds.has(deviceId);
      let pending = style === 'switch' && !visuallyLit ? this.placedSwitchPending.get(deviceId) : undefined;
      if (pending && switchState === pending.target) {
        this.placedSwitchPending.delete(deviceId);
        pending = undefined;
      } else if (pending && Date.now() >= pending.expiresAt) {
        this.placedSwitchPending.delete(deviceId);
        pending = undefined;
        this.ngZone.run(() => {
          this.statusText = `${this.getDeviceName(deviceId)}：设备未反馈总开关状态`;
        });
      }

      const renderedSwitchState = visuallyLit || switchState === 'on' ? 'on' : 'off';
      const phase = pending ? Math.floor(now / 16) % 60 : -1;
      if (mesh.userData.switchState === renderedSwitchState
        && mesh.userData.switchPending === !!pending
        && mesh.userData.switchPendingPhase === phase) return;

      mesh.userData.switchState = renderedSwitchState;
      mesh.userData.switchPending = !!pending;
      mesh.userData.switchPendingPhase = phase;
      const material = mesh.material as THREE.MeshBasicMaterial;
      const texture = material?.map as THREE.CanvasTexture;
      (texture?.userData as any)?.redraw?.(renderedSwitchState === 'on', !!pending, Math.max(0, phase));
    });
  }

  private updateCameraPath(now: number) {
    const camera = this.perspectiveCamera;
    if (!camera || this.camera !== camera || !this.controls || this.cameraPath.length < 2
      || !this.cameraPositionCurve || !this.cameraTargetCurve || this.cameraPathDurationMs <= 0) {
      this.stopCameraMotion();
      return;
    }
    const segmentIndex = Math.min(this.cameraPath.length - 2, this.cameraPathSegmentIndex);
    const durationMs = this.normalizeCameraSegmentDuration(this.cameraPath[segmentIndex].durationMs);
    const segmentProgress = Math.min(1, Math.max(0, now - this.cameraPathSegmentStartedAt) / durationMs);
    const curveProgress = this.getCameraCurveProgress(segmentIndex, segmentProgress);
    camera.position.copy(this.cameraPositionCurve.getPoint(curveProgress));
    this.controls.target.copy(this.cameraTargetCurve.getPoint(curveProgress));
    camera.fov = THREE.MathUtils.lerp(
      this.cameraPath[segmentIndex].fov || 36,
      this.cameraPath[segmentIndex + 1].fov || 36,
      segmentProgress
    );
    camera.updateProjectionMatrix();
    this.perspectiveTarget.copy(this.controls.target);
    if (segmentProgress < 1) return;

    // Land on the saved waypoint exactly before advancing, even on a slow frame.
    const destination = this.cameraPath[segmentIndex + 1];
    camera.position.set(destination.px, destination.py, destination.pz);
    this.controls.target.set(destination.tx, destination.ty, destination.tz);
    camera.fov = this.clampNumber(destination.fov, 36, 20, 90);
    camera.updateProjectionMatrix();
    this.perspectiveTarget.copy(this.controls.target);
    this.applyWaypointCardLighting(destination);
    this.ngZone.run(() => {
      this.selectedCameraWaypointIndex = segmentIndex + 1;
    });
    if (segmentIndex >= this.cameraPathStopAfterSegment || segmentIndex >= this.cameraPath.length - 2) {
      const previewStart = this.cameraPathStartSegment;
      const isSingleSegment = this.cameraPathStopAfterSegment === previewStart;
      this.stopCameraMotion();
      this.applyWaypointCardLighting(destination, 900);
      this.ngZone.run(() => {
        this.statusText = isSingleSegment
          ? `点位 ${previewStart + 1} → ${previewStart + 2} 播放完成`
          : '镜头路径预览完成';
      });
      return;
    }
    this.cameraPathSegmentIndex = segmentIndex + 1;
    this.cameraPathSegmentStartedAt = now;
  }

  private stopCameraPathOnly() {
    this.cameraPathPlaying = false;
    this.cameraPathStartedAt = 0;
    this.cameraPathDurationMs = 0;
    this.cameraPathSegmentIndex = 0;
    this.cameraPathSegmentStartedAt = 0;
    this.cameraPathStartSegment = 0;
    this.cameraPathStopAfterSegment = -1;
    this.cameraPositionCurve = null;
    this.cameraTargetCurve = null;
    this.cameraPathArcLuts = [];
  }

  private stopCameraMotion(clearWaypointLighting = true) {
    this.stopCameraPathOnly();
    this.cameraWaypointTransition = null;
    this.autoRotate = false;
    if (this.controls) this.controls.autoRotate = false;
    if (clearWaypointLighting) this.clearWaypointCardLighting();
  }

  private normalizeWaypointLitDeviceIds(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return Array.from(new Set(value.map(item => String(item || '')).filter(Boolean)));
  }

  private applyWaypointCardLighting(point: CameraWaypoint, restoreAfterMs = 0) {
    if (this.waypointLightingRestoreTimer) {
      clearTimeout(this.waypointLightingRestoreTimer);
      this.waypointLightingRestoreTimer = null;
    }
    this.waypointLitDeviceIds = new Set(this.normalizeWaypointLitDeviceIds(point?.litDeviceIds));
    this.refreshPlacedSwitchTextures(performance.now());
    if (restoreAfterMs > 0) {
      this.waypointLightingRestoreTimer = setTimeout(() => this.clearWaypointCardLighting(), restoreAfterMs);
    }
  }

  private clearWaypointCardLighting() {
    if (this.waypointLightingRestoreTimer) {
      clearTimeout(this.waypointLightingRestoreTimer);
      this.waypointLightingRestoreTimer = null;
    }
    if (!this.waypointLitDeviceIds.size) return;
    this.waypointLitDeviceIds.clear();
    this.waypointCardPickMode = false;
    this.refreshPlacedSwitchTextures(performance.now());
  }

  private resetModelRotation() {
    this.autoRotate = false;
    this.modelRotationY = 0;
    this.lastAnimationAt = performance.now();
    if (this.modelVisualRoot) this.modelVisualRoot.rotation.y = 0;
  }

  private captureHomeBannerPreview() {
    if (this.storageReadFailed) return;
    if (!this.renderer || !this.scene || !this.camera) return;
    try {
      this.renderer.render(this.scene, this.camera);
      const source = this.renderer.domElement;
      if (!source.width || !source.height) return;
      const canvas = document.createElement('canvas');
      canvas.width = 720;
      canvas.height = 280;
      const context = canvas.getContext('2d');
      if (!context) return;
      context.fillStyle = '#eef1f3';
      context.fillRect(0, 0, canvas.width, canvas.height);
      const scale = Math.max(canvas.width / source.width, canvas.height / source.height);
      const width = source.width * scale;
      const height = source.height * scale;
      context.drawImage(source, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
      this.viewService.setHome3dPreview(
        this.glbStorageId,
        canvas.toDataURL('image/jpeg', 0.76)
      );
    } catch (_error) { }
  }

  private resizeRenderer() {
    const host = this.threeHost?.nativeElement;
    if (!host || !this.renderer || !this.camera) return;
    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);
    this.renderer.setSize(width, height, false);
    const aspect = width / height;
    if ((this.camera as any).isPerspectiveCamera) {
      (this.camera as THREE.PerspectiveCamera).aspect = aspect;
    } else {
      const camera = this.camera as THREE.OrthographicCamera;
      const viewHeight = Math.max(0.01, camera.top - camera.bottom);
      camera.left = -viewHeight * aspect / 2;
      camera.right = viewHeight * aspect / 2;
    }
    this.camera.updateProjectionMatrix();
  }

  private handleHostResize() {
    if (!this.camera) return;
    // Panels can change the canvas aspect while a device is selected. Preserve the
    // user's orbit/zoom and update projection dimensions only; never auto-frame here.
    this.resizeRenderer();
    this.controls?.update();
  }

  private destroyScene() {
    window.removeEventListener('resize', this.resizeHandler);
    this.detachDeviceCanvasEvents();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.glbSimplifyTimer) {
      clearTimeout(this.glbSimplifyTimer);
      this.glbSimplifyTimer = null;
    }
    if (this.waypointLightingRestoreTimer) {
      clearTimeout(this.waypointLightingRestoreTimer);
      this.waypointLightingRestoreTimer = null;
    }
    this.waypointLitDeviceIds.clear();
    this.glbMeshes = [];
    this.glbModelRoot = null;
    this.modelVisualRoot = null;
    this.modelDiagnostics = null;
    this.glbGroundObjects = [];
    this.clearDeviceSprites();
    this.draggingDeviceMesh = null;
    this.draggingDeviceHitUv = null;
    this.backgroundPointerStart = null;
    this.placementMode = false;
    this.cameraPathPlaying = false;
    this.cameraPathStartedAt = 0;
    this.cameraPathDurationMs = 0;
    this.cameraPathSegmentIndex = 0;
    this.cameraPathSegmentStartedAt = 0;
    this.cameraPathStartSegment = 0;
    this.cameraPathStopAfterSegment = -1;
    this.cameraPositionCurve = null;
    this.cameraTargetCurve = null;
    this.cameraPathArcLuts = [];
    this.cameraWaypointTransition = null;
    this.autoRotate = false;
    this.modelRotationY = 0;
    this.lastAnimationAt = 0;
    if (this.animationFrame) cancelAnimationFrame(this.animationFrame);
    this.animationFrame = 0;
    this.controls?.dispose();
    this.controls = null;
    if (this.scene) this.disposeObject3D(this.scene);
    if (this.renderer) {
      const canvas = this.renderer.domElement;
      (this.renderer as any).renderLists?.dispose?.();
      this.renderer.dispose();
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    }
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.perspectiveCamera = null;
    this.orthographicCamera = null;
    this.perspectiveTarget.set(0, 0, 0);
  }

  private createDocument(): FloorPlanDocument {
    return {
      v: 3,
      unit: 'm',
      height: Number(this.wallHeight.toFixed(2)),
      wallThickness: Number(this.wallThickness.toFixed(3)),
      scaleMetersPerPixel: Number(this.scaleMetersPerPixel.toFixed(8)),
      corners: this.corners.map(point => [Math.round(point.x), Math.round(point.y)]),
      paths: this.getWallPaths().map(path => path.map(point => (
        [Math.round(point.x), Math.round(point.y)] as [number, number]
      ))),
      closed: this.closed,
      floor: this.floorOutline.map(point => [
        Math.round(point.x), Math.round(point.y)
      ] as [number, number]),
      floorClosed: this.floorClosed,
      showTracedModel: this.showTracedModel,
      updatedAt: Date.now()
    };
  }

  private async restorePlan() {
    let restoredOutline = false;
    try {
      const stored = await this.readStoredPlan();
      if (stored?.plan && (
        Array.isArray(stored.plan.paths)
        || Array.isArray(stored.plan.corners)
        || Array.isArray(stored.plan.floor)
      )) {
        const paths = Array.isArray(stored.plan.paths)
          ? stored.plan.paths
            .map(path => Array.isArray(path) ? path.map(point => ({ x: Number(point[0]), y: Number(point[1]) })) : [])
            .filter(path => path.length > 0)
          : [];
        if (paths.length) {
          this.setWallPaths(paths);
        } else {
          this.corners = (stored.plan.corners || []).map(point => ({ x: Number(point[0]), y: Number(point[1]) }));
          this.wallPathStarts = [0];
        }
        this.floorOutline = Array.isArray(stored.plan.floor)
          ? stored.plan.floor
            .map(point => ({ x: Number(point[0]), y: Number(point[1]) }))
            .filter(point => Number.isFinite(point.x) && Number.isFinite(point.y))
          : [];
          this.floorClosed = stored.plan.floorClosed === true && this.floorOutline.length >= 3;
          this.showTracedModel = stored.plan.showTracedModel === true;
        if (this.corners.length >= 2 || this.floorOutline.length >= 3) {
          this.wallHeight = Number(stored.plan.height) || 2.8;
          this.wallThickness = Number(stored.plan.wallThickness) || 0.12;
          this.scaleMetersPerPixel = Number(stored.plan.scaleMetersPerPixel) || 0.008;
          this.closed = stored.plan.closed !== false;
          this.imageDataUrl = stored.imageDataUrl || '';
          restoredOutline = true;
        }
      }
    } catch (_error) {
      this.storageReadFailed = true;
      this.noticeService.showToast('户型读取失败，原配置已保留');
    }
    try {
      const glb = await this.readStoredGlb();
      if (glb) {
        this.validateGlbBuffer(glb.buffer);
        this.glbBuffer = glb.buffer;
        this.glbModelName = glb.name || 'model.glb';
        this.glbScale = this.clampNumber(glb.scale, 1, 0.25, 3);
        this.glbAppliedScale = this.glbScale;
      }
    } catch (_error) {
      this.storageReadFailed = true;
      this.noticeService.showToast('模型读取失败，原模型和配置已保留');
    }
    if (restoredOutline || this.glbBuffer) {
      this.statusText = '已载入本机户型';
    }
  }

  private async restoreDeviceLayout() {
    try {
      const database = await this.openDatabase();
      const stored = await new Promise<StoredDeviceLayout | null>((resolve, reject) => {
        const request = database.transaction('plans', 'readonly')
          .objectStore('plans')
          .get(this.deviceLayoutStorageId);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      });
      database.close();
      const next: { [deviceId: string]: DevicePlacement } = {};
      // v1 automatically created a position for every account device. Treat it
      // as an unsaved recommendation so the new editor starts with an empty home.
      const hasPlacementData = stored?.v === 2 || stored?.v === 3 || stored?.v === 4
        || stored?.v === 5 || stored?.v === 6;
      const savedPlacements = hasPlacementData ? stored.placements || [] : [];
      savedPlacements.forEach(item => {
        const deviceId = String(item?.deviceId || '');
        if (!deviceId) return;
        const x = Number(item.x);
        const rawY = Number((item as any).y);
        const z = Number(item.z);
        if (!Number.isFinite(x) || !Number.isFinite(z)) return;
        const legacyGroundDefault = stored?.v !== 5 && rawY >= 0.05 && rawY <= 0.12;
        next[deviceId] = {
          deviceId,
          x,
          y: legacyGroundDefault ? 1 : this.clampPlacementY(rawY),
          z,
          rotation: this.normalizeAngle(Number(item.rotation) || 0),
          rotationX: this.normalizeSignedAngle(Number((item as any).rotationX) || 0),
          rotationY: this.normalizeSignedAngle(
            Number((item as any).rotationY) || Number((item as any).rotation) || 0
          ),
          rotationZ: this.normalizeSignedAngle(Number((item as any).rotationZ) || 0),
          scale: this.clampNumber(item.scale, 1, 0.5, 2.5),
          style: this.normalizeDeviceStyle((item as any).style),
          jump: (item as any).jump === true,
          updatedAt: Number(item.updatedAt) || Date.now()
        };
      });
      this.devicePlacements = next;
      Object.keys(next).forEach(deviceId => this.spatialHomeService.assignDevice(deviceId, {
        homeId: this.selectedHomeId,
        roomId: this.selectedRoomId
      }));
      this.deviceGlbModels.clear();
      await Promise.all(Object.values(next)
        .filter(item => item.style === 'model')
        .map(async item => {
          const model = await this.readStoredRecord<StoredGlbModel>(this.getDeviceGlbStorageId(item.deviceId));
          if (model?.buffer?.byteLength) this.deviceGlbModels.set(item.deviceId, model);
          else item.style = 'icon';
        }));
      this.cameraPath = hasPlacementData && Array.isArray(stored?.cameraPath)
        ? stored.cameraPath.filter(item => this.isValidCameraWaypoint(item)).map(item => ({
          ...item,
          durationMs: this.normalizeCameraSegmentDuration(item.durationMs),
          litDeviceIds: this.normalizeWaypointLitDeviceIds(item.litDeviceIds)
        }))
        : [];
      this.cameraPathDeleteUndo = null;
      this.selectedCameraWaypointIndex = -1;
      this.waypointCardPickMode = false;
      this.restoredCameraView = (stored?.v === 3 || stored?.v === 4 || stored?.v === 5 || stored?.v === 6)
        && this.isValidCameraView(stored.cameraView)
        ? { ...stored.cameraView }
        : null;
      this.restoredTopViewMode = stored?.v === 6 && stored.viewMode === 'top';
    } catch (_error) {
      this.storageReadFailed = true;
      this.noticeService.showToast('设备位置与镜头读取失败，原配置已保留');
      this.devicePlacements = {};
      this.cameraPath = [];
      this.cameraPathDeleteUndo = null;
      this.selectedCameraWaypointIndex = -1;
      this.waypointCardPickMode = false;
    }
  }

  private async writeStoredDeviceLayout() {
    if (this.storageReadFailed) return;
    const stored: StoredDeviceLayout = {
      id: this.deviceLayoutStorageId,
      v: 6,
      placements: Object.keys(this.devicePlacements).map(id => ({ ...this.devicePlacements[id] })),
      cameraPath: this.cameraPath.map(item => ({
        ...item,
        litDeviceIds: this.normalizeWaypointLitDeviceIds(item.litDeviceIds)
      })),
      cameraView: this.getCurrentCameraView(),
      viewMode: this.topViewMode ? 'top' : 'perspective',
      updatedAt: Date.now()
    };
    const database = await this.openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('plans', 'readwrite');
      transaction.objectStore('plans').put(stored);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  }

  private getDeviceGlbStorageId(deviceId: string): string {
    const safeDeviceId = String(deviceId || '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 80);
    return `${this.deviceLayoutStorageId}-device-${safeDeviceId}-glb`;
  }

  private async readStoredRecord<T>(id: string): Promise<T | null> {
    const database = await this.openDatabase();
    const result = await new Promise<T | null>((resolve, reject) => {
      const request = database.transaction('plans', 'readonly').objectStore('plans').get(id);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return result;
  }

  private async deleteStoredRecord(id: string) {
    const database = await this.openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('plans', 'readwrite');
      transaction.objectStore('plans').delete(id);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  }

  private async writeStoredGlb(stored: StoredGlbModel) {
    const database = await this.openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('plans', 'readwrite');
      transaction.objectStore('plans').put(stored);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  }

  private async readStoredGlb(): Promise<StoredGlbModel | null> {
    const database = await this.openDatabase();
    const result = await new Promise<StoredGlbModel | null>((resolve, reject) => {
      const request = database.transaction('plans', 'readonly').objectStore('plans').get(this.glbStorageId);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return result;
  }

  private async deleteStoredGlb() {
    const database = await this.openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('plans', 'readwrite');
      transaction.objectStore('plans').delete(this.glbStorageId);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  }

  private openDatabase(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const request = indexedDB.open('blinker-floorplan', 1);
      request.onerror = () => reject(request.error);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('plans')) database.createObjectStore('plans', { keyPath: 'id' });
      };
      request.onsuccess = () => resolve(request.result);
    });
  }

  private validateGlbBuffer(buffer: ArrayBuffer) {
    if (!buffer || buffer.byteLength < 20) {
      throw new Error('GLB 文件内容为空或不完整');
    }
    const view = new DataView(buffer);
    const magic = view.getUint32(0, true);
    const version = view.getUint32(4, true);
    const declaredLength = view.getUint32(8, true);
    const jsonLength = view.getUint32(12, true);
    const jsonType = view.getUint32(16, true);
    if (magic !== 0x46546c67 || version !== 2 || declaredLength !== buffer.byteLength) {
      throw new Error('仅支持标准 GLB 2.0 模型');
    }
    if (jsonType !== 0x4e4f534a || jsonLength <= 0 || 20 + jsonLength > buffer.byteLength) {
      throw new Error('GLB 模型缺少有效的 JSON 场景');
    }
    let document: any;
    try {
      const jsonBytes = new Uint8Array(buffer, 20, jsonLength);
      document = JSON.parse(new TextDecoder('utf-8').decode(jsonBytes).trim());
    } catch (_error) {
      throw new Error('GLB 场景描述无法解析');
    }
    const uris = ([] as string[])
      .concat((document.buffers || []).map((item: any) => item?.uri).filter(Boolean))
      .concat((document.images || []).map((item: any) => item?.uri).filter(Boolean));
    if (uris.some(uri => !/^data:/i.test(String(uri)))) {
      throw new Error('GLB 必须包含全部模型与纹理，不能引用网络文件');
    }
    const extensions = Array.isArray(document.extensionsRequired) ? document.extensionsRequired : [];
    if (extensions.some((name: string) =>
      name === 'KHR_draco_mesh_compression' ||
      name === 'KHR_texture_basisu' ||
      name === 'EXT_meshopt_compression')) {
      throw new Error('当前版本暂不支持压缩网格或压缩纹理');
    }
  }

  private disposeObject3D(root: THREE.Object3D) {
    const geometries = new Set<any>();
    const materials = new Set<any>();
    const textures = new Set<any>();
    root.traverse(object => {
      const mesh = object as THREE.Mesh;
      const geometry = (mesh as any).geometry;
      if (geometry?.dispose) geometries.add(geometry);
      const value = (mesh as any).material;
      const list = Array.isArray(value) ? value : value ? [value] : [];
      list.forEach(material => {
        if (!material) return;
        materials.add(material);
        Object.keys(material).forEach(key => {
          const texture = material[key];
          if (texture?.isTexture && texture.dispose) textures.add(texture);
        });
      });
    });
    textures.forEach(texture => texture.dispose());
    materials.forEach(material => material.dispose());
    geometries.forEach(geometry => geometry.dispose());
  }

  private async writeStoredPlan(stored: StoredFloorPlan) {
    const database = await this.openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('plans', 'readwrite');
      transaction.objectStore('plans').put(stored);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  }

  private async readStoredPlan(): Promise<StoredFloorPlan | null> {
    const database = await this.openDatabase();
    const result = await new Promise<StoredFloorPlan | null>((resolve, reject) => {
      const request = database.transaction('plans', 'readonly').objectStore('plans').get(this.storageId);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return result;
  }

  private resizeImage(file: File): Promise<string> {
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      return Promise.reject(new Error('请选择 PNG、JPEG 或 WebP 户型图'));
    }
    if (file.size > 20 * 1024 * 1024) {
      return Promise.reject(new Error('户型图不能超过 20MB'));
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('无法读取户型图'));
      reader.onload = () => {
        const image = new Image();
        image.onerror = () => reject(new Error('户型图格式无法识别'));
        image.onload = () => {
          const maxSide = 1600;
          const ratio = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
          canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
          const context = canvas.getContext('2d');
          if (!context) {
            reject(new Error('当前设备无法处理户型图'));
            return;
          }
          context.fillStyle = '#ffffff';
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.82));
        };
        image.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
  }

  private createSampleCorners(): PlanPoint[] {
    return createSpatialSampleCorners();
  }

  private getWallPaths(): PlanPoint[][] {
    const starts = this.wallPathStarts
      .filter(start => Number.isInteger(start) && start >= 0 && start < this.corners.length)
      .sort((a, b) => a - b);
    if (!starts.length && this.corners.length) starts.push(0);
    return starts.map((start, index) => this.corners.slice(start, starts[index + 1] ?? this.corners.length));
  }

  private setWallPaths(paths: PlanPoint[][]) {
    const corners: PlanPoint[] = [];
    const starts: number[] = [];
    paths.forEach(path => {
      const valid = path.filter(point => Number.isFinite(point.x) && Number.isFinite(point.y));
      if (!valid.length) return;
      starts.push(corners.length);
      corners.push(...valid);
    });
    this.corners = corners;
    this.wallPathStarts = starts.length ? starts : [0];
  }

  private findWallPathIndexByCorner(index: number): number {
    const starts = this.wallPathStarts
      .filter(start => Number.isInteger(start) && start >= 0 && start < this.corners.length)
      .sort((a, b) => a - b);
    for (let pathIndex = starts.length - 1; pathIndex >= 0; pathIndex--) {
      if (index >= starts[pathIndex]) return pathIndex;
    }
    return this.corners.length ? 0 : -1;
  }

  private selectWallPathByCorner(index: number) {
    this.selectedWallPathIndex = this.findWallPathIndexByCorner(index);
    this.selectedWallSegmentIndex = -1;
  }

  private clearWallSelection() {
    this.selectedWallPathIndex = -1;
    this.selectedWallSegmentIndex = -1;
  }

  private pointDistance(a: PlanPoint, b: PlanPoint): number {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
}
