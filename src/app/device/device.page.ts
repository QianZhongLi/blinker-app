import { Component, OnInit, ComponentFactoryResolver, ViewChild, ViewContainerRef, ChangeDetectorRef } from '@angular/core';
import { DeviceService } from 'src/app/core/services/device.service';
import { ActivatedRoute } from '@angular/router';
import { ModalController } from '@ionic/angular';
import { Mode } from './layouter2/layouter2-mode';
import { Observable, of, Subscription } from 'rxjs';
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
  private initialLoadTimer;
  private headerStyleTimer;
  private versionCheckTimer;
  private initialQueryTimer;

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
  ) { }

  ngOnInit() {
    this.routeParamsSub = this.activatedRoute.params.subscribe(params => {
      this.id = params['id']
      console.log('load device:' + this.id);
    })

    this.initCompleted = this.dataService.initCompleted.subscribe(state => {
      if (!state) return;

      this.device = this.dataService.device.dict[this.id]
      if (!this.device) {
        this.loaded = false;
        console.warn(`device not found: ${this.id}`);
        return;
      }
      this.loaded = state;
      clearTimeout(this.initialLoadTimer);
      this.initialLoadTimer = setTimeout(() => {
        this.loadDevice();
        this.initConnect();
      }, 20);
      this.viewService.setLightStatusBar();

      if (this.deviceSubject) {
        this.deviceSubject.unsubscribe();
      }
      this.deviceSubject = this.device.subject.subscribe(() => {
        this.cd.detectChanges()
      })
    });

    this.debugService.init();

    this.layoutActionSub = this.layouterService.action.subscribe(act => {
      if (act.name == 'changeMode') {
        this.editMode = act.data != Mode.Default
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

  ngOnDestroy() {
    if (this.initCompleted) this.initCompleted.unsubscribe();
    if (this.routeParamsSub) this.routeParamsSub.unsubscribe();
    if (this.deviceConfigLoadedSub) this.deviceConfigLoadedSub.unsubscribe();
    if (this.layoutActionSub) this.layoutActionSub.unsubscribe();
    if (this.layoutConfigSub) this.layoutConfigSub.unsubscribe();
    if (this.deviceSubject) this.deviceSubject.unsubscribe();
    clearTimeout(this.initialLoadTimer);
    clearTimeout(this.headerStyleTimer);
    clearTimeout(this.versionCheckTimer);
    clearTimeout(this.initialQueryTimer);
    clearTimeout(this.timer);

    this.disconnectDevice();
    this.debugService.end();

    if (this.deviceComponentRef) {
      this.deviceComponentRef.destroy();
      this.deviceComponentRef = null;
    }

    if (this.viewService.devicePageIsRoot) {
      this.viewService.devicePageIsRoot = false;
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

    if (this.device.deviceType && this.device.deviceType.indexOf('Diy') > -1) {
      await this.deviceProtocolService.prepareDevice(this.device);
    }

    if (this.deviceComponent.indexOf('Customizer?') > -1) {
      this.customizerUrl = this.deviceComponent.substr(11)
      console.log(this.customizerUrl);
      this.deviceComponent = 'Customizer'
    }

    console.log('load component:' + this.deviceComponent);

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

    if (this.deviceComponent == 'Customizer') {
      this.deviceComponentRef.instance.customizerUrl = this.customizerUrl;
    }
    else if (this.deviceComponent.indexOf('Layouter') > -1) {
      let layouterData;

      if (typeof this.device.config.layouter != 'undefined' && this.device.config.layouter != null && this.device.config.layouter !== '') {
        layouterData = this.device.config.layouter;
      } else if (typeof this.deviceConfig?.layouter != 'undefined') {
        layouterData = this.deviceConfig.layouter;
      }
      this.deviceComponentRef.instance.layouterData = layouterData;
    }

    this.headerStyle = this.deviceConfig?.headerStyle || 'dark'
  }

  async connectDevice() {
    if (this.device.config.mode == 'ble') {
      await this.deviceService.connectDevice(this.device);
    }

    clearInterval(this.heartbeatTimer);
    clearTimeout(this.initialQueryTimer);
    this.initialQueryTimer = setTimeout(() => {
      this.deviceService.queryDevice(this.device);
    }, this.device.config.mode == 'mqtt' ? 10 : 1000)

    this.heartbeatTimer = window.setInterval(() => {
      this.deviceService.queryDeviceIfDue(this.device);
    }, 1000)
  }

  disconnectDevice() {
    if (!this.device) return;
    this.deviceService.disconnectDevice(this.device);
    clearInterval(this.heartbeatTimer);
    clearTimeout(this.initialQueryTimer);
  }

  lock() {
    this.layouterService.changeMode(Mode.Default)
    this.saveLayouterData();
  }

  unlock() {
    if (this.deviceComponent.indexOf('Layouter') > -1) {
      this.layouterService.changeMode(Mode.Edit)
    }
    this.oldLayouterData = JSON.stringify(this.device.data['layouterData']);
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
    const shouldSave = window.confirm('是否保存？');
    if (shouldSave) return this.saveLayouterData();
    return of(window.confirm('确认丢弃未保存的修改？'));
  };

  enterDebug() {
    clearTimeout(this.timer);
    if (this.clickTime != 0) {
      this.timer = setTimeout(() => {
        this.clickTime = 0;
      }, 5000);
    }
    this.clickTime++;
    if (this.clickTime == 5) {
      this.clickTime = 0;
      this.showDebugModal();
    }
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
