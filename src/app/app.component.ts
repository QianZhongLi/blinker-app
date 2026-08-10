import { Component, ChangeDetectorRef, ViewChild, ViewContainerRef, ElementRef, HostListener } from '@angular/core';
import { Platform, NavController } from '@ionic/angular';
import { SplashScreen } from '@ionic-native/splash-screen/ngx';
import { StatusBar } from '@ionic-native/status-bar/ngx';
import { UserService } from 'src/app/core/services/user.service';
import { ViewService } from './core/services/view.service';
import { NoticeService } from './core/services/notice.service';
// import { PusherService } from './core/services/pusher.service';
import { UpdateService } from './core/services/update.service';
import { DeviceConfigService } from './core/services/device-config.service';
import { DataService } from './core/services/data.service';
import { DeviceService } from './core/services/device.service';
import { AuthService } from './core/services/auth.service';
import { NetworkService } from './core/services/network.service';
import { ScreenOrientation } from '@ionic-native/screen-orientation/ngx';
import { ImageService } from './core/services/image.service';
import { ToastService } from './core/services/toast.service';
import { TipService } from './core/services/tip.service';
import { TranslationService } from './core/services/translation.service';
import { AudioService } from './core/services/audio.service';
import { environment } from 'src/environments/environment';

@Component({
  selector: 'app-root',
  templateUrl: 'app.component.html'
})
export class AppComponent {
  isPWA;

  get swipeEnable() {
    return this.viewService.swipeEnable
  }

  get toastList() {
    return this.toastService.list
  }

  get tipList() {
    return this.tipService.list
  }

  @ViewChild("audio", { read: ElementRef, static: true }) audio: ElementRef;

  constructor(
    private platform: Platform,
    private splashScreen: SplashScreen,
    private statusBar: StatusBar,
    private viewService: ViewService,
    private authService: AuthService,
    private userService: UserService,
    private dataService: DataService,
    private noticeService: NoticeService,
    // private pusherService: PusherService,
    private updateService: UpdateService,
    private networkService: NetworkService,
    private deviceConfigService: DeviceConfigService,
    private navCtrl: NavController,
    private deviceService: DeviceService,
    private screenOrientation: ScreenOrientation,
    private imageService: ImageService,
    private toastService: ToastService,
    private tipService: TipService,
    private translationService: TranslationService,
    private audioService: AudioService
  ) { }

  ngOnInit() {
    this.initApp();
  }

  ngAfterViewInit() {
    this.initService();
  }

  @HostListener('document:pointerdown')
  @HostListener('document:keydown')
  onUserInteraction() {
    this.deviceService.ensureMqttConnectedFromUserAction();
  }

  initApp() {
    this.platform.ready().then(() => {
      if (this.platform.is("cordova")) {
        this.statusBar.overlaysWebView(true);
        this.screenOrientation.lock(this.screenOrientation.ORIENTATIONS.PORTRAIT);
        // if (!isDevMode() && this.platform.is("android")) this.checkApkUpdate();
        // if (!isDevMode())
        this.updateService.checkUpdate();
        // this.watchProgressbar();
        this.splashScreen.hide();
      } else {
        this.unregisterLocalServiceWorker();
        this.isPWA = true
      }
      // this.initService();
    });
  }

  private unregisterLocalServiceWorker() {
    if (typeof window === 'undefined' || !window.location) return;
    const host = window.location.hostname;
    if (host !== 'localhost' && host !== '127.0.0.1') return;
    const tasks: Promise<any>[] = [];
    if ('serviceWorker' in navigator) {
      tasks.push(
        navigator.serviceWorker.getRegistrations()
          .then(registrations => Promise.all(registrations.map(registration => registration.unregister())))
      );
    }
    if ('caches' in window) {
      tasks.push(
        caches.keys().then(names => Promise.all(
          names
            .filter(name => name.indexOf('ngsw') > -1 || name.indexOf('blinker') > -1)
            .map(name => caches.delete(name))
        ))
      );
    }
    if (tasks.length) {
      Promise.all(tasks).catch(error => console.warn('local cache cleanup failed', error));
    }
  }

  async initService() {
    await this.dataService.init();
    this.viewService.init();
    await this.checkLoginStatus();
    this.authService.init();
    this.deviceConfigService.init();
    this.deviceService.init();
    this.networkService.init();
    this.noticeService.init();
    this.imageService.init();
    this.translationService.init()
    this.audioService.init(this.audio.nativeElement)
    // 应相关部门要求，在通过同意后，才能使用推送服务
    // if (localStorage.getItem('showFirstModal') == '1') this.pusherService.init()
  }

  async checkLoginStatus() {
    if (this.authService.isLogin()) {
      await this.userService.getAllInfo();
    } else if (environment.devAuthBypass) {
      await this.authService.login('localuser', 'dev-bypass');
      await this.userService.getAllInfo();
    } else {
      this.navCtrl.navigateRoot('/login');
    }
  }

}
