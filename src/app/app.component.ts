import { Component, ChangeDetectorRef, ViewChild, ElementRef, HostListener } from '@angular/core';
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
import { BLINKER_DEMO_ENABLED } from './core/services/demo-mode';
import { NetworkService } from './core/services/network.service';
import { ScreenOrientation } from '@ionic-native/screen-orientation/ngx';
import { ImageService } from './core/services/image.service';
import { ToastService } from './core/services/toast.service';
import { TipService } from './core/services/tip.service';
import { TranslationService } from './core/services/translation.service';
import { AudioService } from './core/services/audio.service';
import { environment } from 'src/environments/environment';
import { AppearanceService } from './core/services/appearance.service';
import { OfflineService } from './core/services/offline.service';
import { NavigationError, Router } from '@angular/router';

const PC_BROWSER_MIN_WIDTH = 600;
const PC_PHONE_FRAME_WIDTH = 430;
const PC_PHONE_FRAME_HEIGHT = PC_PHONE_FRAME_WIDTH * 19.5 / 9;
const PC_PHONE_FRAME_MARGIN = 20;

@Component({
  selector: 'app-root',
  templateUrl: 'app.component.html',
  styleUrls: ['./app.component.scss']
})
export class AppComponent {
  isPWA;
  isPcBrowser = false;
  phoneShellScale = 1;
  private handlingNavigationFailure = false;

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
    private audioService: AudioService,
    private appearanceService: AppearanceService,
    private offlineService: OfflineService,
    private router: Router,
    private cdr: ChangeDetectorRef
  ) { }

  ngOnInit() {
    this.isPcBrowser = this.checkIsPcBrowser();
    this.phoneShellScale = this.calculatePhoneShellScale(this.isPcBrowser);
    this.appearanceService.init();
    this.initNavigationFailureHandling();
    this.initApp();
  }

  ngAfterViewInit() {
    this.initService();
  }

  @HostListener('window:resize')
  onWindowResize() {
    this.refreshPcBrowserMode();
  }

  @HostListener('document:pointerdown')
  @HostListener('document:keydown')
  onUserInteraction() {
    this.deviceService.ensureMqttConnectedFromUserAction();
  }

  initApp() {
    this.platform.ready().then(() => {
      this.refreshPcBrowserMode();
      if (this.platform.is("cordova")) {
        this.statusBar.overlaysWebView(true);
        this.screenOrientation.lock(this.screenOrientation.ORIENTATIONS.PORTRAIT);
        // if (!isDevMode() && this.platform.is("android")) this.checkApkUpdate();
        // if (!isDevMode())
        this.updateService.checkUpdate();
        // this.watchProgressbar();
        this.splashScreen.hide();
      } else {
        this.isPWA = true
      }
      // this.initService();
    });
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
    if (BLINKER_DEMO_ENABLED) {
      await this.userService.getAllInfo();
      await this.navCtrl.navigateRoot('/view/home');
      return;
    }
    if (this.authService.isLogin()) {
      await this.userService.getAllInfo();
    } else if (environment.devAuthBypass) {
      await this.authService.login('localuser', 'dev-bypass');
      await this.userService.getAllInfo();
    } else {
      this.navCtrl.navigateRoot('/login');
    }
  }

  private initNavigationFailureHandling() {
    this.router.events.subscribe(event => {
      if (!(event instanceof NavigationError)
        || this.handlingNavigationFailure
        || !this.offlineService.handleNavigationError(event.error)) {
        return;
      }

      this.handlingNavigationFailure = true;
      this.navCtrl.navigateRoot('/view/home')
        .then(() => this.offlineService.showNavigationRecoveryMessage())
        .catch(error => console.warn('PWA 路由恢复失败:', error))
        .finally(() => {
          this.handlingNavigationFailure = false;
        });
    });
  }

  checkIsPcBrowser(): boolean {
    if (typeof window === 'undefined') return false;
    return window.innerWidth >= PC_BROWSER_MIN_WIDTH && !this.isNativePlatform();
  }

  private isNativePlatform(): boolean {
    const capacitor = (window as any).Capacitor;
    const isCapacitorNative = capacitor
      && typeof capacitor.isNativePlatform === 'function'
      && capacitor.isNativePlatform();
    return this.platform.is('hybrid') || this.platform.is('cordova') || Boolean(isCapacitorNative);
  }

  private refreshPcBrowserMode() {
    const nextIsPcBrowser = this.checkIsPcBrowser();
    const nextPhoneShellScale = this.calculatePhoneShellScale(nextIsPcBrowser);
    if (nextIsPcBrowser === this.isPcBrowser
      && Math.abs(nextPhoneShellScale - this.phoneShellScale) < 0.001) return;
    this.isPcBrowser = nextIsPcBrowser;
    this.phoneShellScale = nextPhoneShellScale;
    this.cdr.detectChanges();
  }

  private calculatePhoneShellScale(isPcBrowser: boolean): number {
    if (!isPcBrowser || typeof window === 'undefined') return 1;
    const availableWidth = Math.max(1, window.innerWidth - PC_PHONE_FRAME_MARGIN);
    const availableHeight = Math.max(1, window.innerHeight - PC_PHONE_FRAME_MARGIN);
    return Math.min(
      1,
      availableWidth / PC_PHONE_FRAME_WIDTH,
      availableHeight / PC_PHONE_FRAME_HEIGHT
    );
  }

}
