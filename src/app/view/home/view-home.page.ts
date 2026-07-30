import {
  Component,
  Input,
  ChangeDetectorRef,
} from '@angular/core';
import { DeviceService } from 'src/app/core/services/device.service';
import { NavigationEnd, Router } from '@angular/router';
import { Platform } from '@ionic/angular';
import { ViewService } from '../../core/services/view.service';
import { DataService } from 'src/app/core/services/data.service';
import { Subscription } from 'rxjs';

@Component({
  selector: 'view-home',
  templateUrl: 'view-home.page.html',
  styleUrls: ['view-home.page.scss'],
})

export class ViewHomePage {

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
  private routerEventsSub: Subscription;
  private lastHomeStateQueryAt = 0;
  private homeQueryRetryTimer: any;
  private homeStatePollTimer: any;
  private homeQueryBatchStartedAt = 0;
  private readonly homeQueryRetryDelays = [0, 1000, 2000, 4000];

  constructor(
    private deviceService: DeviceService,
    private router: Router,
    private platform: Platform,
    private viewService: ViewService,
    private dataService: DataService,
    private cd: ChangeDetectorRef
  ) { }

  ngOnInit() {
    this.userDataLoader = this.dataService.userDataLoader.subscribe(state => {
      if (state) {
        this.loaded = true;
        this.queryHomeDeviceStates();
      }
    })
    this.routerEventsSub = this.router.events.subscribe(event => {
      if (!(event instanceof NavigationEnd) || !this.loaded) return;
      const path = String(event.urlAfterRedirects || event.url || '').split('?')[0];
      if (path === '/view/home' || path === '/view/home/') {
        this.queryHomeDeviceStates();
      }
    });
    this.homeStatePollTimer = setInterval(() => {
      if (!this.loaded || !this.isHomeRoute()) return;
      this.deviceService.queryHomeDevicesIfDue();
    }, 1000);
  }

  ionViewDidEnter() {
    if (this.loaded) {
      this.queryHomeDeviceStates();
    }
  }

  ngOnDestroy() {
    if (this.userDataLoader) this.userDataLoader.unsubscribe();
    if (this.routerEventsSub) this.routerEventsSub.unsubscribe();
    clearTimeout(this.homeQueryRetryTimer);
    clearInterval(this.homeStatePollTimer);
  }

  ngAfterViewInit() {
    this.viewService.disableMenuSwipe();
  }

  goto(page) {
    this.router.navigate([page])
  }

  private queryHomeDeviceStates() {
    const now = Date.now();
    if (now - this.lastHomeStateQueryAt < 1000) return;
    this.lastHomeStateQueryAt = now;
    this.homeQueryBatchStartedAt = now;
    clearTimeout(this.homeQueryRetryTimer);
    this.runHomeQueryAttempt(0, now);
  }

  private isHomeRoute() {
    const path = String(this.router.url || '').split('?')[0];
    return path === '/view/home' || path === '/view/home/';
  }

  private runHomeQueryAttempt(index: number, batchStartedAt: number) {
    if (batchStartedAt !== this.homeQueryBatchStartedAt) return;
    const pending = this.deviceService.queryDevices('home', batchStartedAt);
    if (pending === 0 || index >= this.homeQueryRetryDelays.length - 1) return;

    const delay = this.homeQueryRetryDelays[index + 1];
    this.homeQueryRetryTimer = setTimeout(() => {
      this.runHomeQueryAttempt(index + 1, batchStartedAt);
    }, delay);
  }

  // 弹出视图模式菜单
  changeView() {
    this.viewService.changeView();
  }

}
