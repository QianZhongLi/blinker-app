import { Component, OnInit, ComponentFactoryResolver, ViewChild, ViewContainerRef, ChangeDetectorRef } from '@angular/core';
import { DeviceService } from 'src/app/core/services/device.service';
import { ActivatedRoute, Router } from '@angular/router';
import { ModalController } from '@ionic/angular';
import { Mode } from './layouter2/layouter2-mode';
import { Observable, Subscription } from 'rxjs';
import { ViewService } from 'src/app/core/services/view.service';
import { DebugService } from 'src/app/debug/debug.service';
import { DebugComponent } from 'src/app/debug/debug.component';
import { deviceComponentDict } from 'src/app/configs/components.config';
import { LayouterService } from './layouter.service';
import { BlinkerDevice } from '../core/model/device.model';
import { DataService } from '../core/services/data.service';
import { DeviceConfigService } from '../core/services/device-config.service';
import { DeviceProtocolService } from '../core/services/device-protocol.service';
import { DeviceActionConfigService } from '../core/services/device-action-config.service';
import { NoticeService } from '../core/services/notice.service';

declare var window;

@Component({
  selector: 'app-device',
  templateUrl: './device.page.html',
  styleUrls: ['./device.page.scss'],
})
export class DevicePage implements OnInit {

  loaded;
  id;

  initCompleted: Subscription;
  routeParamsSub: Subscription;
  deviceConfigLoadedSub: Subscription;
  layoutActionSub: Subscription;
  layoutConfigSub: Subscription;
  deviceSubject: Subscription;
  appForegroundSub: Subscription;
  appMqttStateSub: Subscription;

  device: BlinkerDevice;
  deviceConfig;
  headerStyle = 'dark';
  editMode = false;
  deviceComponentRef;
  deviceComponent;
  customizerUrl;
  oldLayouterData;
  heartbeatTimer;
  clickTime = 0;
  timer;
  private titleHoldTimer: any;
  private titleHoldStart = { x: 0, y: 0 };
  private titleHoldTriggered = false;
  private initialLoadTimer;
  private headerStyleTimer;
  private versionCheckTimer;
  private initialQueryTimer;
  private pageActive = false;
  private initialQueryForce = false;
  private deviceProbeSessionStartedAt = 0;
  private generatedWidgetAdded = false;
  private generatedWidgetBaseline = '';
  generatedPlacementActive = false;
  generatedPlacementAwaitingRelease = false;
  private generatedPlacementWidget: any = null;
  private generatedPlacementTimer: any;
  private generatedPlacementCleanupTimers: any[] = [];
  private returnToInterfaceGenerator = false;
  private generatedPlacementReturnUrl = '';

  @ViewChild('deviceView', { read: ViewContainerRef, static: false }) deviceViewContainer: ViewContainerRef;

  get isSharedDevice() {
    return this.device.config.isShared
  }

  get isDiyDevice() {
    return this.device.config.isDiy
  }

  get layouterData() {
    return this.device.data.layouterData
  }

  constructor(
    private activatedRoute: ActivatedRoute,
    private router: Router,
    public deviceService: DeviceService,
    private dataService: DataService,
    private viewService: ViewService,
    private componentFactoryResolver: ComponentFactoryResolver,
    private deviceConfigService: DeviceConfigService,
    private deviceProtocolService: DeviceProtocolService,
    private deviceActionConfigService: DeviceActionConfigService,
    private debugService: DebugService,
    private modalCtrl: ModalController,
    private layouterService: LayouterService,
    private cd: ChangeDetectorRef,
    private noticeService: NoticeService,
  ) { }

  ngOnInit() {
    this.returnToInterfaceGenerator = !!this.activatedRoute.snapshot.queryParamMap.get('generated');
    this.routeParamsSub = this.activatedRoute.params.subscribe(params => {
      this.id = params['id']
      this.bindLoadedDevice();
    })

    this.initCompleted = this.dataService.initCompleted.subscribe(state => {
      if (state) this.bindLoadedDevice();
    });

    this.appForegroundSub = this.deviceService.appForegroundState.subscribe(foreground => {
      if (!foreground) {
        this.pauseDevicePolling('app-background');
        return;
      }
      if (this.pageActive && this.device) {
        this.startDevicePolling(true, true);
      }
    });
    this.appMqttStateSub = this.deviceService.appMqttState.subscribe(state => {
      if (state !== 'online') {
        if (this.device?.config?.mode === 'mqtt') this.pauseDevicePolling('mqtt-offline');
        return;
      }
      if (this.pageActive && this.deviceService.isAppForeground() && this.device) {
        this.startDevicePolling(true, true);
      }
    });

    this.layoutActionSub = this.layouterService.action.subscribe(act => {
      if (!this.layouterService.isForDevice(act, this.device)) return;
      if (act.name == 'changeMode') {
        this.editMode = act.data != Mode.Default
      } else if (act.name == 'saveLayout') {
        this.saveLayoutFromShortcut();
      }
    })

    this.layoutConfigSub = this.layouterService.updateConfig.subscribe(() => {
      if (typeof this.device?.data == 'undefined') return;
      if (typeof this.device.data['layouterData'] == 'undefined') return;
      if (typeof this.device.data['layouterData']['config'] == 'undefined') return;

      clearTimeout(this.headerStyleTimer);
      this.headerStyleTimer = setTimeout(() => {
        this.headerStyle = this.device.data['layouterData']['config'].headerStyle
      })
    })
  }

  private bindLoadedDevice() {
    if (!this.id || !this.dataService.initCompleted.value) return;
    const nextDevice = this.dataService.device?.dict?.[this.id];
    if (!nextDevice) {
      this.loaded = false;
      console.warn(`device not found: ${this.id}`);
      return;
    }
    if (this.device === nextDevice && this.loaded) return;

    this.device = nextDevice;
    this.loaded = true;
    if (this.pageActive) this.activateDevicePage();
    clearTimeout(this.initialLoadTimer);
    this.initialLoadTimer = setTimeout(() => {
      this.loadDevice();
      this.initConnect();
    }, 20);
    this.viewService.setLightStatusBar();

    this.deviceSubject?.unsubscribe();
    this.deviceSubject = this.device.subject?.subscribe(() => this.cd.detectChanges());
  }

  ngOnDestroy() {
    if (this.initCompleted) this.initCompleted.unsubscribe();
    if (this.routeParamsSub) this.routeParamsSub.unsubscribe();
    if (this.deviceConfigLoadedSub) this.deviceConfigLoadedSub.unsubscribe();
    if (this.layoutActionSub) this.layoutActionSub.unsubscribe();
    if (this.layoutConfigSub) this.layoutConfigSub.unsubscribe();
    if (this.deviceSubject) this.deviceSubject.unsubscribe();
    if (this.appForegroundSub) this.appForegroundSub.unsubscribe();
    if (this.appMqttStateSub) this.appMqttStateSub.unsubscribe();
    clearTimeout(this.initialLoadTimer);
    clearTimeout(this.headerStyleTimer);
    clearTimeout(this.versionCheckTimer);
    clearTimeout(this.initialQueryTimer);
    clearTimeout(this.timer);
    this.clearTitleHoldTimer();
    clearInterval(this.generatedPlacementTimer);
    this.clearGeneratedPlacementCleanupTimers();
    if (this.generatedPlacementActive && this.device) {
      this.deviceProtocolService.cancelRecommendedWidgetPlacement(this.device);
      this.restoreGeneratedPlacementBaseline();
    }

    this.disconnectDevice();
    this.debugService.end(this);
    this.layouterService.clearActiveDevice(this.device, this);

    if (this.deviceComponentRef) {
      this.deviceComponentRef.destroy();
      this.deviceComponentRef = null;
    }

    if (this.viewService.devicePageIsRoot) {
      this.viewService.devicePageIsRoot = false;
    }
  }

  ionViewWillEnter() {
    this.pageActive = true;
    this.bindLoadedDevice();
    this.activateDevicePage();
  }

  ionViewDidEnter() {
    this.pageActive = true;
    this.activateDevicePage();
    if (this.device) this.startDevicePolling(true, true);
  }

  ionViewWillLeave() {
    this.pageActive = false;
    this.debugService.end(this);
    this.layouterService.clearActiveDevice(this.device, this);
    this.pauseDevicePolling('route-leave');
  }

  private activateDevicePage() {
    this.debugService.init(this);
    if (!this.device) return;
    this.layouterService.setActiveDevice(this.device, this);
    if (this.deviceComponentRef?.instance) {
      this.deviceComponentRef.instance.device = this.device;
      this.deviceComponentRef.instance.activate?.();
    }
  }

  initConnect() {
    this.connectDevice();
    if (this.isSharedDevice) return;
    if (this.device.deviceType.indexOf('Diy') > -1) return;
    if (this.device.config.mode == 'mqtt') {
      clearTimeout(this.versionCheckTimer);
      this.versionCheckTimer = setTimeout(() => {
        this.deviceService.checkDeviceVersion(this.device)
      }, 2000);
    }
  }

  loadDevice() {
    if (this.deviceConfigLoadedSub) {
      this.deviceConfigLoadedSub.unsubscribe();
    }

    this.deviceConfigLoadedSub = this.deviceConfigService.loaded.subscribe(loaded => {
      if (!loaded) return;
      this.loadDeviceComponent();
    })
  }

  private async loadDeviceComponent() {
    if (!this.device || !this.deviceViewContainer) return;

    this.deviceConfig = this.deviceConfigService.getDeviceConfig(this.device);
    this.deviceComponent = typeof this.deviceConfig == 'undefined'
      ? 'Layouter2'
      : this.deviceConfig.component;
    if (typeof this.deviceComponent !== 'string' || !this.deviceComponent) {
      this.deviceComponent = 'Layouter2';
    }

    if (this.deviceComponent.indexOf('Layouter') > -1) {
      const loadedConfig = await this.deviceService.loadDeviceConfig(this.device);
      if (loadedConfig && typeof loadedConfig === 'object') {
        Object.assign(this.device.config, loadedConfig);
      }
    }

    if (this.device.deviceType && this.device.deviceType.indexOf('Diy') > -1) {
      await this.deviceProtocolService.prepareDevice(this.device);
    }
    const baselineSource = this.device.data?.['layouterData']
      || this.device.config?.layouter
      || this.deviceConfig?.layouter
      || null;
    const generatedWidgetBaseline = typeof baselineSource === 'string'
      ? baselineSource
      : JSON.stringify(baselineSource);
    const generatedPlacement = this.deviceProtocolService.beginRecommendedWidgetPlacement(this.device);
    this.generatedWidgetAdded = !!generatedPlacement;
    this.generatedPlacementWidget = generatedPlacement?.widget || null;
    this.generatedPlacementActive = !!generatedPlacement;
    this.generatedPlacementAwaitingRelease = !!generatedPlacement?.awaitRelease;
    this.generatedPlacementReturnUrl = generatedPlacement?.returnUrl || '';
    this.generatedWidgetBaseline = this.generatedWidgetAdded ? generatedWidgetBaseline : '';

    if (this.deviceComponent.indexOf('Customizer?') > -1) {
      this.customizerUrl = this.deviceComponent.substr(11)
      this.deviceComponent = 'Customizer'
    }

    if (this.deviceComponentRef) {
      this.deviceComponentRef.destroy();
      this.deviceComponentRef = null;
    }
    this.deviceViewContainer.clear();

    let factoryClass = deviceComponentDict[this.deviceComponent] || deviceComponentDict['Layouter2']
    if (!factoryClass) {
      console.error(`unsupported device component: ${this.deviceComponent}`);
      return;
    }
    let componentFactory = this.componentFactoryResolver.resolveComponentFactory(factoryClass);
    this.deviceComponentRef = this.deviceViewContainer.createComponent(componentFactory);
    this.deviceComponentRef.instance.device = this.device;
    if (this.pageActive) this.activateDevicePage();

    if (this.deviceComponent == 'Customizer') {
      this.deviceComponentRef.instance.customizerUrl = this.customizerUrl;
    }
    else if (this.deviceComponent.indexOf('Layouter') > -1) {
      let layouterData;

      if (this.generatedWidgetAdded && this.device.data?.['layouterData']) {
        layouterData = JSON.stringify(this.device.data['layouterData']);
      } else if (typeof this.device.config.layouter != 'undefined' && this.device.config.layouter != null && this.device.config.layouter !== '') {
        layouterData = this.device.config.layouter;
      } else if (typeof this.deviceConfig?.layouter != 'undefined') {
        layouterData = this.deviceConfig.layouter;
      }
      this.deviceComponentRef.instance.layouterData = layouterData;
    }

    this.headerStyle = this.deviceConfig?.headerStyle || 'dark'
    if (this.generatedWidgetAdded) {
      this.generatedWidgetAdded = false;
      setTimeout(() => {
        this.unlock(this.generatedWidgetBaseline);
        if (typeof this.deviceComponentRef?.instance?.scrollToBottom === 'function') {
          this.deviceComponentRef.instance.scrollToBottom();
        }
        if (this.generatedPlacementAwaitingRelease) {
          this.watchGeneratedPlacementRelease();
        }
      }, 120);
    }
  }

  commitGeneratedPlacement() {
    if (!this.generatedPlacementActive || !this.device) return;
    clearInterval(this.generatedPlacementTimer);
    this.generatedPlacementTimer = null;
    const placementId = this.generatedPlacementWidget?.__generatedPlacementPreview
      || this.deviceProtocolService.getRecommendedWidgetPlacementState(this.device)?.placementId;
    this.deviceProtocolService.commitRecommendedWidgetPlacement(this.device);
    this.generatedPlacementActive = false;
    this.generatedPlacementAwaitingRelease = false;
    this.generatedPlacementWidget = null;
    this.generatedWidgetBaseline = '';
    this.clearGeneratedPlacementCleanupTimers();
    [0, 120, 400].forEach(delay => {
      const timer = window.setTimeout(() => this.clearGeneratedPlacementMarker(placementId), delay);
      this.generatedPlacementCleanupTimers.push(timer);
    });
    this.cd.detectChanges();
    this.noticeService.showToast('组件已放到底部，可继续拖动排版');
  }

  async cancelGeneratedPlacement() {
    if (!this.generatedPlacementActive || !this.device) return;
    clearInterval(this.generatedPlacementTimer);
    this.generatedPlacementTimer = null;
    this.deviceProtocolService.cancelRecommendedWidgetPlacement(this.device);
    this.restoreGeneratedPlacementBaseline();
    this.generatedPlacementActive = false;
    this.generatedPlacementAwaitingRelease = false;
    this.generatedPlacementWidget = null;
    this.generatedWidgetBaseline = '';
    this.returnToInterfaceGenerator = false;
    this.cd.detectChanges();
    await this.navigateToGeneratedPlacementReturn('cancelled');
  }

  private watchGeneratedPlacementRelease() {
    clearInterval(this.generatedPlacementTimer);
    const finishIfReleased = () => {
      const state = this.deviceProtocolService.getRecommendedWidgetPlacementState(this.device);
      if (!state) {
        clearInterval(this.generatedPlacementTimer);
        this.generatedPlacementTimer = null;
        return true;
      }
      if (!state.released) return false;
      this.commitGeneratedPlacement();
      return true;
    };
    if (finishIfReleased()) return;
    this.generatedPlacementTimer = window.setInterval(finishIfReleased, 50);
  }

  private clearGeneratedPlacementMarker(placementId?: string) {
    if (!placementId) return;
    const dashboard = this.device?.data?.['layouterData']?.dashboard;
    if (!Array.isArray(dashboard)) return;
    dashboard.forEach(widget => {
      if (widget?.__generatedPlacementPreview === placementId) {
        delete widget.__generatedPlacementPreview;
      }
    });
    this.cd.detectChanges();
  }

  private clearGeneratedPlacementCleanupTimers() {
    this.generatedPlacementCleanupTimers.forEach(timer => clearTimeout(timer));
    this.generatedPlacementCleanupTimers = [];
  }

  private restoreGeneratedPlacementBaseline() {
    if (!this.generatedWidgetBaseline || !this.device) return;
    try {
      const baseline = JSON.parse(this.generatedWidgetBaseline);
      if (baseline && typeof baseline === 'object') {
        this.device.data = this.device.data || {};
        this.device.data['layouterData'] = baseline;
      }
    } catch (error) {
      console.warn('generated widget baseline restore skipped', error);
    }
  }

  async connectDevice() {
    if (this.device.config.mode == 'ble') {
      await this.deviceService.connectDevice(this.device);
    }

    this.startDevicePolling(true);
  }

  private startDevicePolling(
    forceInitialQuery: boolean = false,
    resetSession: boolean = false
  ) {
    if (!this.device || !this.pageActive || !this.deviceService.isAppForeground()) return;
    if (resetSession || !this.deviceProbeSessionStartedAt) {
      this.deviceProbeSessionStartedAt = Date.now();
      this.deviceService.updateDeviceProbeCadence(this.device, 0);
      this.deviceService.traceDeviceProbe('device-probe-session-start', this.device, {
        resetSession,
        forceInitialQuery
      });
    }
    this.initialQueryForce = this.initialQueryForce || forceInitialQuery;
    clearInterval(this.heartbeatTimer);
    clearTimeout(this.initialQueryTimer);
    this.initialQueryTimer = setTimeout(() => {
      if (!this.pageActive || !this.deviceService.isAppForeground()) return;
      const force = this.initialQueryForce;
      this.initialQueryForce = false;
      if (force) this.deviceService.queryDevice(this.device);
      else this.deviceService.queryDeviceIfDue(
        this.device,
        this.getDeviceProbeSessionDurationMs()
      );
    }, this.device.config.mode == 'mqtt' ? 10 : 1000)

    // The control page performs one state read on entry. Ongoing liveness comes
    // from real device data and Broker connect/disconnect state; continuously
    // polling get=state made every open page behave like a heartbeat generator.
    // Manual refresh and feedback-timeout recovery still issue an explicit read.
  }

  private getDeviceProbeSessionDurationMs(): number {
    if (!this.deviceProbeSessionStartedAt) return 0;
    return Math.max(0, Date.now() - this.deviceProbeSessionStartedAt);
  }

  private pauseDevicePolling(reason: string = 'inactive') {
    const sessionDurationMs = this.getDeviceProbeSessionDurationMs();
    if (this.deviceProbeSessionStartedAt && this.device) {
      this.deviceService.traceDeviceProbe('device-probe-session-stop', this.device, {
        reason,
        sessionDurationMs
      });
    }
    clearInterval(this.heartbeatTimer);
    clearTimeout(this.initialQueryTimer);
    this.initialQueryForce = false;
    this.deviceProbeSessionStartedAt = 0;
    this.deviceService.cancelDeviceDataRequest(this.device, 'control');
    this.deviceService.clearDeviceProbeCadence(this.device);
  }

  disconnectDevice() {
    if (!this.device) return;
    this.deviceService.disconnectDevice(this.device);
    this.pauseDevicePolling('disconnect');
  }

  async lock() {
    if (this.generatedPlacementActive && this.device) {
      this.commitGeneratedPlacement();
    }
    this.layouterService.changeMode(Mode.Default)
    const saved = await this.saveLayouterData();
    if (saved && this.returnToInterfaceGenerator) {
      this.returnToInterfaceGenerator = false;
      await this.navigateToGeneratedPlacementReturn('placed');
    }
  }

  private async navigateToGeneratedPlacementReturn(status: 'placed' | 'cancelled') {
    const fallback = `/device-manager/${this.id}/interface-generator`;
    const target = this.generatedPlacementReturnUrl || fallback;
    this.generatedPlacementReturnUrl = '';
    const separator = target.indexOf('?') >= 0 ? '&' : '?';
    await this.router.navigateByUrl(`${target}${separator}${status}=1`);
  }

  unlock(baseline?: string) {
    if (this.deviceComponent.indexOf('Layouter') > -1) {
      this.layouterService.changeMode(Mode.Edit)
    }
    this.oldLayouterData = typeof baseline === 'string' && baseline.length > 0
      ? baseline
      : JSON.stringify(this.device.data['layouterData']);
  }

  async saveLayouterData(): Promise<boolean> {
    let data = JSON.stringify(this.device.data['layouterData']);
    if (this.deviceComponentRef && this.deviceComponentRef.instance && typeof this.deviceComponentRef.instance.prepareSaveState === 'function') {
      const preparedLayouter = this.deviceComponentRef.instance.prepareSaveState(this.oldLayouterData);
      if (preparedLayouter == null) {
        return false;
      }
      data = preparedLayouter;
    }

    let localLayouter = null;
    try {
      localLayouter = this.deviceActionConfigService.applyGeneratedActions(JSON.parse(data));
      data = JSON.stringify(localLayouter);
      this.deviceActionConfigService.writeLocalLayouter(this.device, localLayouter);
    } catch (error) {
      console.warn('auto generate actions failed', error);
    }

    if (this.oldLayouterData == data) return true;
    const serverLayouterData = localLayouter
      ? JSON.stringify(this.deviceActionConfigService.stripActions(localLayouter))
      : data;
    let layouterConfig = {
      layouter: serverLayouterData
    }
    const result = await this.deviceService.saveDeviceConfig(this.device, layouterConfig);
    if (result) {
      this.oldLayouterData = data;
      this.device.config.layouter = data;
      if (localLayouter) {
        await this.deviceActionConfigService.cacheLocalLayouter(this.device, localLayouter);
      }
    }
    return !!result;
  }

  private saveLayoutShortcutInFlight = false;

  private async saveLayoutFromShortcut() {
    if (this.saveLayoutShortcutInFlight) return;
    this.saveLayoutShortcutInFlight = true;
    try {
      const saved = await this.saveLayouterData();
      this.noticeService.showToast(saved ? '界面配置已保存' : '保存失败，请稍后重试');
    } finally {
      this.saveLayoutShortcutInFlight = false;
    }
  }

  editBackground() {
    this.layouterService.changeMode(Mode.EditBackground)
  }

  cleanWidgets() {
    this.layouterService.cleanWidgets()
  }

  canDeactivate(): Observable<boolean> | Promise<boolean> | boolean {
    if (!this.editMode) return true;
    if (!this.deviceComponentRef?.instance?.isChanged) return true;
    return this.confirm();
  }

  confirm(message?: string): Observable<boolean> | Promise<boolean> {
    return this.noticeService.confirmUnsavedChanges(() => this.saveLayouterData());
  };

  enterDebug() {
    if (this.titleHoldTriggered) {
      this.titleHoldTriggered = false;
      return;
    }
    clearTimeout(this.timer);
    if (this.clickTime != 0) {
      this.timer = setTimeout(() => {
        this.clickTime = 0;
      }, 5000);
    }
    this.clickTime++;
    if (this.clickTime == 5) {
      this.clickTime = 0;
      if (this.canOpenGlassTuning()) {
        this.deviceComponentRef?.instance?.openGlassTuning?.();
      }
    }
  }

  onTitlePointerDown(event: PointerEvent) {
    if (typeof event.button === 'number' && event.button !== 0) return;
    this.clearTitleHoldTimer();
    this.titleHoldTriggered = false;
    this.titleHoldStart = { x: event.clientX, y: event.clientY };
    this.titleHoldTimer = setTimeout(() => {
      this.titleHoldTimer = null;
      this.titleHoldTriggered = true;
      this.clickTime = 0;
      clearTimeout(this.timer);
      this.showDebugModal();
    }, 5000);
  }

  onTitlePointerMove(event: PointerEvent) {
    if (!this.titleHoldTimer) return;
    if (Math.hypot(event.clientX - this.titleHoldStart.x, event.clientY - this.titleHoldStart.y) > 10) {
      this.clearTitleHoldTimer();
    }
  }

  onTitlePointerEnd() {
    this.clearTitleHoldTimer();
    if (this.titleHoldTriggered) {
      setTimeout(() => {
        this.titleHoldTriggered = false;
      }, 500);
    }
  }

  private canOpenGlassTuning() {
    return this.editMode
      && String(this.deviceComponent || '').indexOf('Layouter') >= 0
      && typeof this.deviceComponentRef?.instance?.openGlassTuning === 'function';
  }

  private clearTitleHoldTimer() {
    if (this.titleHoldTimer) clearTimeout(this.titleHoldTimer);
    this.titleHoldTimer = null;
  }

  async showDebugModal() {
    const modal = await this.modalCtrl.create({
      component: DebugComponent,
      backdropDismiss: false,
      componentProps: {
        device: this.device,
      }
    });
    modal.present();
  }
}
