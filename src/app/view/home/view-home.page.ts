import {
  Component,
  Input,
  ChangeDetectorRef,
  ElementRef,
  ViewChild,
  NgZone,
} from '@angular/core';
import { DeviceService } from 'src/app/core/services/device.service';
import { BLINKER_DEMO_ENABLED, BLINKER_DEMO_SCREENSHOT } from 'src/app/core/services/demo-mode';
import { NavigationEnd, Router } from '@angular/router';
import { Platform } from '@ionic/angular';
import { ViewService } from '../../core/services/view.service';
import { DataService } from 'src/app/core/services/data.service';
import { GeolocationService } from 'src/app/core/services/geolocation.service';
import { SpatialHomeService } from 'src/app/core/services/spatial-home.service';
import {
  computeSpatialRobustBox,
  configureSpatialRenderer,
  configureSpatialScene,
  convertSpatialGlbMaterials,
  createSpatialSampleCorners,
  spatialViewportFov
} from 'src/app/core/functions/spatial-3d-rendering';

declare var L;

@Component({
  selector: 'view-home',
  templateUrl: 'view-home.page.html',
  styleUrls: ['view-home.page.scss'],
})

export class ViewHomePage {
  readonly demoMode = BLINKER_DEMO_ENABLED;
  readonly screenshotMode = BLINKER_DEMO_SCREENSHOT;

  private homeMapView: ElementRef;
  @ViewChild('homeMap', { read: ElementRef })
  set homeMapElement(value: ElementRef) {
    this.homeMapView = value;
    if (value && this.viewService.viewMode === 'gis') {
      setTimeout(() => this.initHomeMap(), 0);
    }
  }
  private homeMap: any;
  private homeMapMarkerLayer: any;
  private home3dView: ElementRef<HTMLDivElement>;
  @ViewChild('home3dHost', { read: ElementRef })
  set home3dElement(value: ElementRef<HTMLDivElement>) {
    this.home3dView = value;
    if (value && (this.viewService.viewMode === '2d' || this.viewService.viewMode === '3d')) {
      setTimeout(() => void this.initHome3dBanner(), 0);
    }
  }
  home3dPreview = '';
  home3dPreviewLoading = false;
  home3dInteractiveReady = false;
  home3dExpanded = false;
  home3dError = '';
  private home3dPreviewRequest = 0;
  private home3dInteractiveRequest = 0;
  private home3dRenderer: any = null;
  private home3dScene: any = null;
  private home3dCamera: any = null;
  private home3dControls: any = null;
  private home3dAnimationFrame = 0;
  private home3dResizeObserver: ResizeObserver = null;
  private bannerPointers = new Map<number, { x: number; y: number; startedAt: number; moved: boolean }>();
  private suppressBannerClickUntil = 0;

  _roomid = -1;
  @Input()
  set roomid(roomid) {
    this._roomid = roomid
    this.cd.detectChanges()
  };
  get roomid() {
    return this._roomid;
  }

  get deviceNum() {
    if (typeof this.dataService.device == 'undefined')
      return
    return this.dataService.device.list.length
  };

  get appMqttStatusText() {
    return this.deviceService.getAppMqttStatusText();
  }

  loaded = false;
  showSceneButtonGroup = false;
  showSpinner = false;

  showBg = false;

  bgPosition = `114px`


  get sceneDataList() {
    if (typeof this.dataService.scene != 'undefined')
      return this.dataService.scene.list
    return
  }


  isIos = false;
  isIphonex = false;
  isCordova = false;

  sortableMode = false;

  userDataLoader;
  private appMqttStateLoader: any;
  private appForegroundLoader: any;
  private routerNavigationLoader: any;
  private homeRouteSettleTimer: any;
  private homeQueryRetryTimer: any;
  private homeProbeTimer: any;
  private homeQueryBatchStartedAt = 0;
  private homeProbeSessionStartedAt = 0;
  private homeEntryActive = false;
  private homeEntryQueried = false;
  private readonly homeQueryRetryDelays = [0, 1000, 2000, 4000];

  constructor(
    private deviceService: DeviceService,
    private router: Router,
    private platform: Platform,
    public viewService: ViewService,
    private dataService: DataService,
    private geolocationService: GeolocationService,
    private spatialHomeService: SpatialHomeService,
    private cd: ChangeDetectorRef,
    private ngZone: NgZone
  ) { }

  get is2dView() {
    return this.viewService.viewMode === '2d';
  }

  get showSpaceBanner() {
    return this.viewService.viewMode !== 'home';
  }

  get isHome3dExpanded() {
    return this.viewService.viewMode === '3d' && this.home3dExpanded;
  }

  get spaceBannerTitle() {
    if (this.viewService.viewMode === 'gis') return '地图';
    if (this.viewService.viewMode === '2d') return '平面';
    if (this.viewService.viewMode === '3d') return '立体视图';
    return '';
  }

  get spaceBannerHint() {
    return '点击进入全屏';
  }

  get home3dPreviewStyle() {
    return this.home3dPreview ? { 'background-image': `url("${this.home3dPreview}")` } : {};
  }

  get homeBackgroundStyle() {
    const background = this.viewService.getHome2dBackground();
    if (!background.img) {
      return {
        'background-image': 'none',
        'background-color': background.color || '#eef1f4'
      };
    }
    return {
      'background-image': `url("${background.img}")`,
      'background-size': 'contain',
      'background-position': background.isFull ? 'center' : 'center top',
      'background-repeat': 'no-repeat',
      'background-color': background.color || '#eef1f4'
    };
  }

  ngOnInit() {
    void this.viewService.restoreHome2dBackground().then(() => this.cd.detectChanges());
    this.userDataLoader = this.dataService.userDataLoader.subscribe(state => {
      if (state) {
        this.loaded = true;
        this.refreshSpaceBanner();
        if (this.homeEntryActive) this.queryHomeDeviceStates();
      }
    })
    this.appMqttStateLoader = this.deviceService.appMqttState.subscribe(state => {
      if (state !== 'online') {
        this.pauseHomeProbes();
        return;
      }
      if (this.homeEntryActive && this.loaded) {
        // Foreground recovery can start while MQTT is still reconnecting. If
        // those short retries have already fallen back to the normal probe
        // interval, a real MQTT connect must cancel that stale wait and issue
        // exactly one fresh account snapshot immediately.
        this.pauseHomeProbes();
        this.resetHomeProbeSession();
        this.queryHomeDeviceStates();
      }
    });
    this.appForegroundLoader = this.deviceService.appForegroundState.subscribe(foreground => {
      if (!foreground) {
        this.pauseHomeProbes();
        return;
      }
      if (this.homeEntryActive && this.isHomeRouteActive()) {
        this.homeEntryQueried = false;
        this.resetHomeProbeSession();
        if (this.loaded) this.queryHomeDeviceStates();
      }
    });
    this.routerNavigationLoader = this.router.events.subscribe(event => {
      if (!(event instanceof NavigationEnd)) return;
      clearTimeout(this.homeRouteSettleTimer);
      this.homeRouteSettleTimer = null;
      if (!this.isHomeRouteActive()) {
        if (this.homeEntryActive) this.stopHomeProbes();
        return;
      }

      // Ionic keeps the home page alive in its navigation stack. A browser
      // back navigation can restore that cached page without reliably running
      // both Ionic enter hooks, so confirm the route after navigation settles.
      // homeEntryQueried is the shared lock that prevents a duplicate snapshot
      // when the normal Ionic lifecycle has already started the query.
      this.homeRouteSettleTimer = setTimeout(() => {
        this.homeRouteSettleTimer = null;
        if (!this.isHomeRouteActive()) return;
        if (!this.homeEntryActive) {
          this.homeEntryActive = true;
          this.homeEntryQueried = false;
          this.homeQueryBatchStartedAt = 0;
          this.resetHomeProbeSession();
        }
        if (this.loaded && !this.homeEntryQueried) this.queryHomeDeviceStates();
      }, 0);
    });
  }

  ionViewWillEnter() {
    this.homeEntryActive = true;
    this.homeEntryQueried = false;
    this.homeQueryBatchStartedAt = 0;
    this.resetHomeProbeSession();
  }

  ionViewDidEnter() {
    this.homeEntryActive = true;
    this.refreshSpaceBanner();
    if (this.loaded) {
      this.queryHomeDeviceStates();
    }
  }

  ionViewWillLeave() {
    this.destroyHomeMap();
    this.destroyHome3dBanner();
    this.stopHomeProbes();
  }

  ngOnDestroy() {
    if (this.userDataLoader) this.userDataLoader.unsubscribe();
    if (this.appMqttStateLoader) this.appMqttStateLoader.unsubscribe();
    if (this.appForegroundLoader) this.appForegroundLoader.unsubscribe();
    if (this.routerNavigationLoader) this.routerNavigationLoader.unsubscribe();
    clearTimeout(this.homeRouteSettleTimer);
    this.homeRouteSettleTimer = null;
    this.destroyHomeMap();
    this.destroyHome3dBanner();
    this.stopHomeProbes();
  }

  ngAfterViewInit() {
    this.viewService.disableMenuSwipe();
  }

  goto(page) {
    this.router.navigate([page])
  }

  openSpaceView() {
    if (this.viewService.viewMode === 'gis') {
      this.router.navigate(['/view/gis']);
    } else if (this.viewService.viewMode === '2d') {
      this.router.navigate(['/home-2d']);
    } else if (this.viewService.viewMode === '3d') {
      this.home3dExpanded = true;
    }
  }

  toggleHomeDeviceList() {
    this.home3dExpanded = !this.isHome3dExpanded;
  }

  onSpaceBannerKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && this.isHome3dExpanded) {
      event.preventDefault();
      this.home3dExpanded = false;
      return;
    }
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    this.openSpaceView();
  }

  onSpaceBannerClick(event: MouseEvent) {
    if (Date.now() < this.suppressBannerClickUntil) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    this.openSpaceView();
  }

  onSpaceBannerPointerDown(event: PointerEvent) {
    this.bannerPointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      startedAt: performance.now(),
      moved: false
    });
    if (this.bannerPointers.size > 1) this.markSpaceBannerInteraction();
  }

  onSpaceBannerPointerMove(event: PointerEvent) {
    const pointer = this.bannerPointers.get(event.pointerId);
    if (!pointer) return;
    if (!pointer.moved && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 6) {
      pointer.moved = true;
      this.markSpaceBannerInteraction();
    }
  }

  onSpaceBannerPointerUp(event: PointerEvent) {
    const pointer = this.bannerPointers.get(event.pointerId);
    this.bannerPointers.delete(event.pointerId);
    if (!pointer) return;
    if (pointer.moved || performance.now() - pointer.startedAt >= 220) {
      this.markSpaceBannerInteraction();
    }
  }

  onSpaceBannerWheel(event: WheelEvent) {
    if (!this.home3dInteractiveReady && this.viewService.viewMode !== 'gis') return;
    event.preventDefault();
    this.markSpaceBannerInteraction();
  }

  private markSpaceBannerInteraction() {
    this.suppressBannerClickUntil = Date.now() + 420;
  }

  onHomeInteraction() {
    if (!this.homeEntryActive || !this.loaded || !this.isHomeRouteActive()) return;
    if (!this.deviceService.isAppForeground()) return;
    if (!this.deviceService.isAppMqttConnected()) {
      this.deviceService.ensureMqttConnectedFromUserAction();
      return;
    }
    if (this.homeProbeTimer || this.homeQueryRetryTimer || this.homeEntryQueried) return;

    this.resetHomeProbeSession();
    this.queryHomeDeviceStates();
  }

  private queryHomeDeviceStates() {
    if (!this.homeEntryActive || !this.isHomeRouteActive() || !this.deviceService.isAppForeground()) {
      this.stopHomeProbes();
      return;
    }
    if (this.homeEntryQueried) return;
    if (!this.homeProbeSessionStartedAt) this.resetHomeProbeSession();
    this.homeEntryQueried = true;
    const now = Date.now();
    this.homeQueryBatchStartedAt = now;
    clearTimeout(this.homeQueryRetryTimer);
    clearTimeout(this.homeProbeTimer);
    this.homeQueryRetryTimer = null;
    this.homeProbeTimer = null;
    this.runHomeQueryAttempt(0, now);
  }

  private runHomeQueryAttempt(index: number, batchStartedAt: number) {
    if (!this.homeEntryActive || !this.isHomeRouteActive() || !this.deviceService.isAppForeground()) {
      this.stopHomeProbes();
      return;
    }
    if (batchStartedAt !== this.homeQueryBatchStartedAt) return;
    this.deviceService.updateHomeProbeCadence(this.getHomeProbeSessionDurationMs());
    const pending = this.deviceService.queryDevices('home', batchStartedAt);
    if (pending === 0) {
      this.scheduleNextHomeProbe();
      return;
    }
    if (index >= this.homeQueryRetryDelays.length - 1) {
      this.scheduleNextHomeProbe();
      return;
    }

    const delay = this.homeQueryRetryDelays[index + 1];
    this.homeQueryRetryTimer = setTimeout(() => {
      this.homeQueryRetryTimer = null;
      this.runHomeQueryAttempt(index + 1, batchStartedAt);
    }, delay);
  }

  private scheduleNextHomeProbe() {
    clearTimeout(this.homeProbeTimer);
    if (!this.homeEntryActive || !this.isHomeRouteActive() || !this.deviceService.isAppForeground()) return;
    const intervalMs = this.deviceService.updateHomeProbeCadence(
      this.getHomeProbeSessionDurationMs()
    );
    this.homeProbeTimer = setTimeout(() => {
      this.homeProbeTimer = null;
      if (!this.homeEntryActive || !this.loaded || !this.isHomeRouteActive()) {
        this.stopHomeProbes();
        return;
      }
      this.homeEntryQueried = false;
      this.queryHomeDeviceStates();
    }, intervalMs);
  }

  private resetHomeProbeSession() {
    this.homeProbeSessionStartedAt = Date.now();
    this.deviceService.updateHomeProbeCadence(0);
  }

  private getHomeProbeSessionDurationMs(): number {
    if (!this.homeProbeSessionStartedAt) return 0;
    return Math.max(0, Date.now() - this.homeProbeSessionStartedAt);
  }

  private isHomeRouteActive(): boolean {
    const path = String(this.router.url || '')
      .split(/[?#]/, 1)[0]
      .replace(/\/+$/, '');
    return path === '/view/home';
  }

  private stopHomeProbes() {
    this.homeEntryActive = false;
    clearTimeout(this.homeRouteSettleTimer);
    this.homeRouteSettleTimer = null;
    this.pauseHomeProbes();
  }

  private pauseHomeProbes() {
    this.homeEntryQueried = false;
    this.homeQueryBatchStartedAt = 0;
    clearTimeout(this.homeQueryRetryTimer);
    clearTimeout(this.homeProbeTimer);
    this.homeQueryRetryTimer = null;
    this.homeProbeTimer = null;
    this.homeProbeSessionStartedAt = 0;
    this.deviceService.cancelHomeDataRequests();
    this.deviceService.clearHomeProbeCadence();
  }

  private refreshSpaceBanner() {
    this.destroyHomeMap();
    this.destroyHome3dBanner();
    if (this.viewService.viewMode === 'gis') {
      [0, 80, 300].forEach(wait => setTimeout(() => this.initHomeMap(), wait));
      return;
    }
    if (this.viewService.viewMode === '3d') {
      void this.refreshHome3dPreview();
      setTimeout(() => void this.initHome3dBanner(), 0);
    }
  }

  private async refreshHome3dPreview() {
    const request = ++this.home3dPreviewRequest;
    const storageId = this.spatialHomeService.getStorageIds().glb;
    this.home3dPreview = this.viewService.getHome3dPreview(storageId);
    if (this.home3dPreview) return;
    this.home3dPreviewLoading = true;
    this.cd.detectChanges();
    try {
      const stored = await this.readStoredHomeGlb(storageId);
      if (!stored?.buffer || stored.buffer.byteLength < 20) return;
      const preview = await this.renderStoredGlbPreview(stored.buffer, stored.scale);
      if (request !== this.home3dPreviewRequest || !preview) return;
      this.viewService.setHome3dPreview(storageId, preview);
      this.home3dPreview = preview;
    } catch (_error) {
      this.home3dPreview = '';
    } finally {
      if (request === this.home3dPreviewRequest) {
        this.home3dPreviewLoading = false;
        this.cd.detectChanges();
      }
    }
  }

  private readStoredHomeGlb(storageId: string): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        resolve(null);
        return;
      }
      const open = indexedDB.open('blinker-floorplan', 1);
      open.onerror = () => reject(open.error);
      open.onupgradeneeded = () => {
        const database = open.result;
        if (!database.objectStoreNames.contains('plans')) {
          database.createObjectStore('plans', { keyPath: 'id' });
        }
      };
      open.onsuccess = () => {
        const database = open.result;
        const get = database.transaction('plans', 'readonly').objectStore('plans').get(storageId);
        get.onsuccess = () => {
          database.close();
          resolve(get.result || null);
        };
        get.onerror = () => {
          database.close();
          reject(get.error);
        };
      };
    });
  }

  private async initHome3dBanner() {
    const host = this.home3dView?.nativeElement;
    if (!host || !host.isConnected
      || this.viewService.viewMode !== '3d') return;
    this.destroyHome3dBanner();
    const request = this.home3dInteractiveRequest;
    let pendingRenderer: any = null;
    let pendingScene: any = null;
    let pendingControls: any = null;
    this.home3dPreviewLoading = true;
    this.home3dError = '';
    this.cd.detectChanges();
    try {
      const storage = this.spatialHomeService.getStorageIds();
      const [storedGlb, storedPlan, storedLayout, THREE, loaderModule, controlsModule] = await Promise.all([
        this.readStoredHomeGlb(storage.glb),
        this.readStoredHomeGlb(storage.plan),
        this.readStoredHomeGlb(storage.devices),
        import('three'),
        import('three/examples/jsm/loaders/GLTFLoader'),
        import('three/examples/jsm/controls/OrbitControls')
      ]);
      if (request !== this.home3dInteractiveRequest || !host.isConnected) return;
      const plan = storedPlan?.plan || (!storedGlb?.buffer ? {
        corners: createSpatialSampleCorners().map(point => [point.x, point.y]),
        height: 2.8, wallThickness: 0.12, scaleMetersPerPixel: 0.008, closed: true
      } : null);
      const hasPlan = !!plan && (
        (Array.isArray(plan.paths) && plan.paths.some(path => Array.isArray(path) && path.length >= 2))
        || (Array.isArray(plan.corners) && plan.corners.length >= 2)
        || (Array.isArray(plan.floor) && plan.floor.length >= 3)
      );
      const usePlan = hasPlan && (plan.showTracedModel === true || !storedGlb?.buffer);
      if (!usePlan && (!storedGlb?.buffer || storedGlb.buffer.byteLength < 20)) {
        throw new Error('No renderable spatial model');
      }

      const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
      pendingRenderer = renderer;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      configureSpatialRenderer(THREE, renderer);
      renderer.domElement.className = 'space-banner-three-canvas';
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      renderer.domElement.style.display = 'block';
      renderer.domElement.style.touchAction = 'none';
      while (host.firstChild) host.removeChild(host.firstChild);
      host.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      pendingScene = scene;
      configureSpatialScene(THREE, scene, !usePlan);

      let root: any;
      if (usePlan) {
        root = this.createBannerPlanRoot(THREE, plan);
      } else {
        const loader = new loaderModule.GLTFLoader();
        const gltf: any = await new Promise((resolve, reject) => {
          loader.parse(storedGlb.buffer.slice(0), '', resolve, reject);
        });
        const importedRoot = gltf?.scene || gltf?.scenes?.[0];
        if (importedRoot) {
          convertSpatialGlbMaterials(THREE, importedRoot);
          root = new THREE.Group();
          root.add(importedRoot);
          root.updateMatrixWorld(true);
          const rawSize = computeSpatialRobustBox(THREE, root).getSize(new THREE.Vector3());
          const rawMax = Math.max(rawSize.x, rawSize.y, rawSize.z);
          if (Number.isFinite(rawMax) && rawMax > 0 && (rawMax < 4 || rawMax > 30)) {
            root.scale.multiplyScalar(12 / rawMax);
          }
          root.scale.multiplyScalar(Math.max(0.25, Math.min(3, Number(storedGlb.scale) || 1)));
        }
      }
      if (request !== this.home3dInteractiveRequest) return;
      if (!root) throw new Error('Empty spatial model');
      scene.add(root);
      root.updateMatrixWorld(true);
      let bounds = usePlan
        ? new THREE.Box3().setFromObject(root)
        : computeSpatialRobustBox(THREE, root);
      if (bounds.isEmpty()) throw new Error('Empty spatial bounds');
      const center = bounds.getCenter(new THREE.Vector3());
      root.position.x -= center.x;
      root.position.y -= bounds.min.y;
      root.position.z -= center.z;
      root.updateMatrixWorld(true);
      bounds = usePlan
        ? new THREE.Box3().setFromObject(root)
        : computeSpatialRobustBox(THREE, root);
      const size = bounds.getSize(new THREE.Vector3());
      const radius = Math.max(size.x, size.z, size.y * 0.8, 0.5);

      const ground = new THREE.Mesh(
        new THREE.PlaneGeometry(Math.max(10, radius * 2.2), Math.max(10, radius * 2.2)),
        new THREE.MeshStandardMaterial({ color: 0xe7ecef, roughness: 1 })
      );
      ground.rotation.x = -Math.PI / 2;
      ground.position.y = -0.03;
      ground.receiveShadow = true;
      scene.add(ground);
      if (usePlan) {
        const gridSize = Math.max(10, Math.ceil(radius + 6));
        const grid = new THREE.GridHelper(gridSize, Math.min(40, gridSize * 2), 0xaebbc4, 0xcbd4da);
        grid.position.y = -0.01;
        scene.add(grid);
      }

      const cameraView = storedLayout?.cameraView;
      const validCameraView = cameraView && ['px', 'py', 'pz', 'tx', 'ty', 'tz', 'fov']
        .every(key => Number.isFinite(Number(cameraView[key])));
      const savedTopView = storedLayout?.viewMode === 'top';
      const baseFov = validCameraView ? Math.max(20, Math.min(90, Number(cameraView.fov))) : 34;
      const camera = new THREE.PerspectiveCamera(
        baseFov,
        1,
        0.01,
        Math.max(500, radius * 30)
      );
      const target = new THREE.Vector3(0, Math.max(0.05, size.y * 0.32), 0);
      if (savedTopView) {
        camera.up.set(0, 0, -1);
        camera.position.set(0, Math.max(radius * 2.25, size.y + radius), 0.0001);
        target.set(0, 0, 0);
      } else if (validCameraView) {
        camera.position.set(
          Number(cameraView.px) - Number(cameraView.tx),
          Number(cameraView.py) - Number(cameraView.ty) + target.y,
          Number(cameraView.pz) - Number(cameraView.tz)
        );
      } else {
        const sphere = bounds.getBoundingSphere(new THREE.Sphere());
        const fitRadius = sphere.radius + sphere.center.distanceTo(target);
        const distance = fitRadius / Math.sin(baseFov * Math.PI / 360) * 1.08;
        camera.position.set(0.95, 1.15, 1.2).normalize().multiplyScalar(distance).add(target);
      }
      camera.lookAt(target);
      const controls = new controlsModule.OrbitControls(camera, renderer.domElement);
      pendingControls = controls;
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.enablePan = false;
      controls.rotateSpeed = 3.3;
      controls.zoomSpeed = 1.4;
      controls.minDistance = Math.max(0.35, radius * 0.25);
      controls.maxDistance = Math.max(20, radius * 7);
      controls.maxPolarAngle = Math.PI / 2.02;
      controls.target.copy(target);
      controls.update();

      this.home3dRenderer = renderer;
      this.home3dScene = scene;
      this.home3dCamera = camera;
      this.home3dControls = controls;
      pendingRenderer = null;
      pendingScene = null;
      pendingControls = null;
      const resize = () => {
        if (!this.home3dRenderer || !host.isConnected) return;
        const width = Math.max(1, host.clientWidth);
        const height = Math.max(1, host.clientHeight);
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.fov = spatialViewportFov(baseFov, width, height);
        camera.updateProjectionMatrix();
      };
      resize();
      if (typeof ResizeObserver !== 'undefined') {
        this.home3dResizeObserver = new ResizeObserver(resize);
        this.home3dResizeObserver.observe(host);
      }
      const animate = () => {
        if (request !== this.home3dInteractiveRequest || !this.home3dRenderer) return;
        this.home3dAnimationFrame = requestAnimationFrame(animate);
        controls.update();
        renderer.render(scene, camera);
      };
      this.ngZone.runOutsideAngular(animate);
      this.home3dInteractiveReady = true;
    } catch (_error) {
      if (request === this.home3dInteractiveRequest) {
        this.home3dInteractiveReady = false;
        this.home3dError = '无法加载立体模型，请在设置中检查模型或重新加载';
      }
    } finally {
      pendingControls?.dispose?.();
      if (pendingScene) {
        pendingScene.traverse((object: any) => {
          object.geometry?.dispose?.();
          const materials = Array.isArray(object.material) ? object.material : object.material ? [object.material] : [];
          materials.forEach((material: any) => {
            Object.keys(material || {}).forEach(key => material[key]?.isTexture && material[key].dispose?.());
            material?.dispose?.();
          });
        });
      }
      pendingRenderer?.dispose?.();
      pendingRenderer?.forceContextLoss?.();
      const pendingCanvas = pendingRenderer?.domElement;
      if (pendingCanvas?.parentNode) pendingCanvas.parentNode.removeChild(pendingCanvas);
      if (request === this.home3dInteractiveRequest) {
        this.home3dPreviewLoading = false;
        this.cd.detectChanges();
      }
    }
  }

  private createBannerPlanRoot(THREE: any, plan: any): any {
    const group = new THREE.Group();
    const paths = Array.isArray(plan?.paths) && plan.paths.length
      ? plan.paths.filter(path => Array.isArray(path) && path.length >= 2)
      : (Array.isArray(plan?.corners) && plan.corners.length >= 2 ? [plan.corners] : []);
    const floor = Array.isArray(plan?.floor) ? plan.floor : [];
    const all = paths.reduce((result, path) => result.concat(path), [] as any[]).concat(floor);
    if (!all.length) return group;
    const originX = Math.min(...all.map(point => Number(point[0]) || 0));
    const originY = Math.min(...all.map(point => Number(point[1]) || 0));
    const scale = Math.max(0.000001, Number(plan.scaleMetersPerPixel) || 0.008);
    const height = Math.max(1.8, Number(plan.height) || 2.8);
    const thickness = Math.max(0.05, Number(plan.wallThickness) || 0.12);
    const convert = point => ({
      x: ((Number(point[0]) || 0) - originX) * scale,
      z: ((Number(point[1]) || 0) - originY) * scale
    });
    const wallMaterial = new THREE.MeshStandardMaterial({ color: 0xf3f5f6, roughness: 0.88 });
    const edgeMaterial = new THREE.LineBasicMaterial({ color: 0x667985, transparent: true, opacity: 0.82 });
    paths.forEach((path, pathIndex) => {
      const points = path.map(convert);
      const pairs: any[] = [];
      for (let index = 0; index < points.length - 1; index++) pairs.push([points[index], points[index + 1]]);
      if (plan.closed !== false && paths.length === 1 && pathIndex === 0 && points.length > 2) {
        pairs.push([points[points.length - 1], points[0]]);
      }
      pairs.forEach(pair => {
        const dx = pair[1].x - pair[0].x;
        const dz = pair[1].z - pair[0].z;
        const length = Math.hypot(dx, dz);
        if (length < 0.02) return;
        const wall = new THREE.Mesh(new THREE.BoxGeometry(length, height, thickness), wallMaterial);
        wall.position.set((pair[0].x + pair[1].x) / 2, height / 2, (pair[0].z + pair[1].z) / 2);
        wall.rotation.y = -Math.atan2(dz, dx);
        wall.castShadow = true;
        wall.receiveShadow = true;
        wall.add(new THREE.LineSegments(new THREE.EdgesGeometry(wall.geometry, 24), edgeMaterial));
        group.add(wall);
      });
    });
    if (plan.floorClosed === true && floor.length >= 3) {
      const points = floor.map(convert);
      const shape = new THREE.Shape();
      shape.moveTo(points[0].x, -points[0].z);
      points.slice(1).forEach(point => shape.lineTo(point.x, -point.z));
      shape.closePath();
      const mesh = new THREE.Mesh(
        new THREE.ShapeGeometry(shape),
        new THREE.MeshStandardMaterial({ color: 0xc5d2da, roughness: 0.94 })
      );
      mesh.rotation.x = -Math.PI / 2;
      group.add(mesh);
    }
    return group;
  }

  private destroyHome3dBanner() {
    this.home3dInteractiveRequest += 1;
    this.home3dInteractiveReady = false;
    this.bannerPointers.clear();
    if (this.home3dAnimationFrame) cancelAnimationFrame(this.home3dAnimationFrame);
    this.home3dAnimationFrame = 0;
    this.home3dResizeObserver?.disconnect();
    this.home3dResizeObserver = null;
    this.home3dControls?.dispose?.();
    this.home3dControls = null;
    if (this.home3dScene) {
      this.home3dScene.traverse((object: any) => {
        object.geometry?.dispose?.();
        const materials = Array.isArray(object.material) ? object.material : object.material ? [object.material] : [];
        materials.forEach((material: any) => {
          Object.keys(material || {}).forEach(key => material[key]?.isTexture && material[key].dispose?.());
          material?.dispose?.();
        });
      });
    }
    this.home3dRenderer?.dispose?.();
    this.home3dRenderer?.forceContextLoss?.();
    const canvas = this.home3dRenderer?.domElement;
    if (canvas?.parentNode) canvas.parentNode.removeChild(canvas);
    this.home3dRenderer = null;
    this.home3dScene = null;
    this.home3dCamera = null;
  }

  private async renderStoredGlbPreview(buffer: ArrayBuffer, storedScale = 1): Promise<string> {
    const THREE = await import('three');
    const loaderModule = await import('three/examples/jsm/loaders/GLTFLoader');
    const loader = new loaderModule.GLTFLoader();
    const gltf: any = await new Promise((resolve, reject) => {
      loader.parse(buffer.slice(0), '', resolve, reject);
    });
    const importedRoot = gltf?.scene || gltf?.scenes?.[0];
    if (!importedRoot) return '';
    convertSpatialGlbMaterials(THREE, importedRoot);
    const root = new THREE.Group();
    root.add(importedRoot);
    root.updateMatrixWorld(true);
    const rawSize = computeSpatialRobustBox(THREE, root).getSize(new THREE.Vector3());
    const rawMax = Math.max(rawSize.x, rawSize.y, rawSize.z);
    if (Number.isFinite(rawMax) && rawMax > 0 && (rawMax < 4 || rawMax > 30)) {
      root.scale.multiplyScalar(12 / rawMax);
    }
    root.scale.multiplyScalar(Math.max(0.25, Math.min(3, Number(storedScale) || 1)));

    const canvas = document.createElement('canvas');
    canvas.width = 720;
    canvas.height = 280;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(canvas.width, canvas.height, false);
    renderer.setPixelRatio(1);
    configureSpatialRenderer(THREE, renderer);

    const scene = new THREE.Scene();
    configureSpatialScene(THREE, scene, true);
    scene.add(root);

    root.updateMatrixWorld(true);
    let bounds = computeSpatialRobustBox(THREE, root);
    if (bounds.isEmpty()) {
      renderer.dispose();
      renderer.forceContextLoss();
      return '';
    }
    const center = bounds.getCenter(new THREE.Vector3());
    root.position.sub(new THREE.Vector3(center.x, bounds.min.y, center.z));
    root.updateMatrixWorld(true);
    bounds = computeSpatialRobustBox(THREE, root);
    const size = bounds.getSize(new THREE.Vector3());
    const radius = Math.max(size.x, size.z, size.y * 0.8, 0.1);
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(Math.max(10, radius * 2.2), Math.max(10, radius * 2.2)),
      new THREE.MeshStandardMaterial({ color: 0xe7ecef, roughness: 1 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.03;
    ground.receiveShadow = true;
    scene.add(ground);
    const camera = new THREE.PerspectiveCamera(34, canvas.width / canvas.height, 0.01, Math.max(500, radius * 30));
    const target = new THREE.Vector3(0, Math.max(0.05, size.y * 0.32), 0);
    camera.position.set(radius * 0.95, radius * 1.15, radius * 1.2);
    camera.lookAt(target);
    renderer.render(scene, camera);
    const preview = canvas.toDataURL('image/jpeg', 0.78);

    root.traverse((object: any) => {
      object.geometry?.dispose?.();
      const materials = Array.isArray(object.material) ? object.material : object.material ? [object.material] : [];
      materials.forEach((material: any) => material?.dispose?.());
    });
    renderer.dispose();
    renderer.forceContextLoss();
    return preview;
  }

  private initHomeMap() {
    if (this.viewService.viewMode !== 'gis' || !this.homeMapView || typeof L === 'undefined') return;
    if (this.homeMap || !this.homeMapView.nativeElement?.isConnected) return;
    const center = this.resolveHomeMapCenter();
    this.homeMap = L.map(this.homeMapView.nativeElement, {
      center,
      zoom: 18,
      attributionControl: false,
      zoomControl: false,
      dragging: true,
      scrollWheelZoom: true,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
      touchZoom: true,
      preferCanvas: true
    });
    this.homeMap.on('dragstart zoomstart', () => this.markSpaceBannerInteraction());
    L.tileLayer.chinaProvider('GaoDe.Normal.Map', {
      maxZoom: 18,
      minZoom: 5
    }).addTo(this.homeMap);
    this.renderHomeMapMarkers();
    setTimeout(() => this.homeMap?.invalidateSize?.(), 80);
  }

  private resolveHomeMapCenter(): [number, number] {
    for (const deviceId of this.dataService.device?.list || []) {
      const position = this.dataService.device?.dict?.[deviceId]?.config?.position;
      if (Array.isArray(position?.location) && position.location.length >= 2) {
        return [Number(position.location[1]), Number(position.location[0])];
      }
    }
    return [Number(this.geolocationService.latitude) || 39.9042, Number(this.geolocationService.longitude) || 116.4074];
  }

  private renderHomeMapMarkers() {
    if (!this.homeMap) return;
    this.homeMapMarkerLayer = L.layerGroup().addTo(this.homeMap);
    const icon = L.icon({
      iconUrl: 'assets/img/map-device.png',
      iconSize: [30, 30],
      className: 'mapicon'
    });
    for (const deviceId of this.dataService.device?.list || []) {
      const device = this.dataService.device?.dict?.[deviceId];
      const position = device?.config?.position;
      if (!Array.isArray(position?.location) || position.location.length < 2) continue;
      L.marker([Number(position.location[1]), Number(position.location[0])], { icon })
        .addTo(this.homeMapMarkerLayer);
    }
  }

  private destroyHomeMap() {
    if (this.homeMap) this.homeMap.remove();
    this.homeMap = null;
    this.homeMapMarkerLayer = null;
  }

}
