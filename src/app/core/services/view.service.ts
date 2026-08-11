import { Injectable, NgZone } from '@angular/core';
import { ActionSheetController, NavController, Platform, MenuController, ModalController } from '@ionic/angular';
// import { StatusBar } from '@ionic-native/status-bar/ngx';
import { AppMinimize } from '@ionic-native/app-minimize/ngx';
import { PlatformLocation } from '@angular/common';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';
import { BehaviorSubject, Subject } from 'rxjs';
import { SpatialAssetStoreService } from './spatial-asset-store.service';

declare var window;
declare var StatusBar;

export type HomeViewMode = 'home' | 'gis' | '2d' | '3d';
export interface Home2dBackgroundConfig {
  img: string;
  isFull: boolean;
  color?: string;
  name?: string;
  updatedAt?: number;
}

@Injectable({
  providedIn: 'root'
})
export class ViewService {
  private readonly home2dBackgroundKey = 'blinker.home2d.background';
  private readonly home2dBackgroundBackupId = 'home-main-2d-background';
  private readonly home2dDefaultColor = '#eef1f4';
  viewMode = this.readViewMode();
  spaceBannerHeight = this.readSpaceBannerHeight();
  swipeEnable = true;
  menuSwipeEnable = false;
  showSpeechModal = false;
  devicePageIsRoot = false;

  // statusBar = StatusBar
  statusBarHeight = new BehaviorSubject(0);
  appReady = new BehaviorSubject(false);

  get isIos() {
    return this.platform.is('ios');
  }

  constructor(
    private actionSheetController: ActionSheetController,
    private navCtrl: NavController,
    private platform: Platform,
    // private statusBar: StatusBar,
    private platformLocation: PlatformLocation,
    private menu: MenuController,
    private appMinimize: AppMinimize,
    private router: Router,
    private modalCtrl: ModalController,
    private ngzone: NgZone,
    private spatialAssetStore: SpatialAssetStoreService
  ) { }

  async init() {
    this.platform.ready().then(result => {
      if (result) this.appReady.next(true)
    })
    this.getStatusBarHeight().then(value => {
      this.statusBarHeight.next(value)
    })
    this.listenRouter();
    this.listenBackButton();
    this.checkShortcut();
  }

  listenBackButton() {
    this.platform.backButton.subscribeWithPriority(9999, async () => {
      if (typeof await this.modalCtrl.getTop() != 'undefined') {
        console.log('close modal');
        this.modalCtrl.dismiss();
      } else if (this.menuSwipeEnable && this.platformLocation.pathname.indexOf('/view') > -1) {
        console.log('close menu');
        this.menu.close();
      } else if (this.showSpeechModal) {
        this.showSpeechModal = false
      }
      else if (this.platformLocation.pathname.indexOf('/view') > -1) {
        this.appMinimize.minimize();
      }
      else if (this.devicePageIsRoot && this.platformLocation.pathname.indexOf('/device/') > -1) {
        this.devicePageIsRoot = false;
        this.navCtrl.navigateRoot('/view/home');
      } else {
        this.navCtrl.pop()
      }
    })
  }

  disableSwipeBack() {
    setTimeout(() => {
      this.swipeEnable = false
    });
  }

  enableSwipeBack() {
    setTimeout(() => {
      this.swipeEnable = true
    });
  }

  disableMenuSwipe() {
    this.menuSwipeEnable = false;
  }

  enableMenuSwipe() {
    this.menuSwipeEnable = true;
  }

  async changeView() {
    const actionSheet = await this.actionSheetController.create({
      header: '视图模式切换',
      buttons: [{
        text: '常规视图',
        handler: () => {
          this.setViewMode('home')
        }
      },
      {
        text: '地理视图',
        handler: () => {
          this.setViewMode('gis')
        }
      },
      {
        text: '立体视图',
        handler: () => {
          this.setViewMode('3d')
        }
      },
        // {
        //   text: '卡片视图',
        //   handler: () => {
        //     this.viewMode = 'card'
        //     this.navCtrl.navigateRoot('/view/card');
        //   }
        // },
        // {
        //   text: '列表视图',
        //   handler: () => {
        //     this.viewMode = 'list'
        //     this.navCtrl.navigateRoot('/view/list');
        //   }
        // },
        // {
        //   text: '聚合视图',
        //   handler: () => {
        //     this.viewMode = 'dashboard'
        //     this.navCtrl.navigateRoot('/view/dashboard');
        //   }
        // }
      ]
    });
    await actionSheet.present();
  }

  setViewMode(mode: HomeViewMode, navigateHome = true) {
    this.viewMode = mode;
    try {
      localStorage.setItem('blinker.viewMode', mode);
      localStorage.setItem('blinker.home3d.enabled', mode === '3d' ? '1' : '0');
    } catch (_error) { }
    if (navigateHome) this.navCtrl.navigateRoot('/view/home');
  }

  isHome3dEnabled(): boolean {
    try {
      return this.viewMode === '3d' || localStorage.getItem('blinker.home3d.enabled') === '1';
    } catch (_error) {
      return this.viewMode === '3d';
    }
  }

  getHome3dPreview(storageId = 'home-main-glb'): string {
    try {
      const scoped = localStorage.getItem(`blinker.home3d.preview.${storageId}`) || '';
      if (scoped) return scoped;
      return storageId === 'home-main-glb'
        ? localStorage.getItem('blinker.home3d.preview') || ''
        : '';
    } catch (_error) {
      return '';
    }
  }

  setHome3dPreview(storageId: string, preview: string): boolean {
    if (!storageId || !preview) return false;
    try {
      localStorage.setItem(`blinker.home3d.preview.${storageId}`, preview);
      if (storageId === 'home-main-glb') {
        localStorage.setItem('blinker.home3d.preview', preview);
      }
      return true;
    } catch (_error) {
      return false;
    }
  }

  clearHome3dPreview(storageId = 'home-main-glb') {
    try {
      localStorage.removeItem(`blinker.home3d.preview.${storageId}`);
      if (storageId === 'home-main-glb') {
        localStorage.removeItem('blinker.home3d.preview');
      }
    } catch (_error) { }
  }

  getHome2dBackground(): Home2dBackgroundConfig {
    try {
      const raw = localStorage.getItem(this.home2dBackgroundKey);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed.img === 'string') {
        return {
          img: parsed.img,
          isFull: parsed.isFull !== false,
          color: this.normalizeHome2dColor(parsed.color),
          name: typeof parsed.name === 'string' ? parsed.name : this.inferImageName(parsed.img),
          updatedAt: Number(parsed.updatedAt) || 0
        };
      }
    } catch (_error) { }
    return {
      img: 'assets/img/headerbg.jpg',
      isFull: true,
      color: this.home2dDefaultColor,
      name: 'headerbg.jpg',
      updatedAt: 0
    };
  }

  async setHome2dBackground(background: Home2dBackgroundConfig): Promise<boolean> {
    if (!background || typeof background.img !== 'string') return false;
    const normalized: Home2dBackgroundConfig = {
      img: background.img,
      isFull: background.isFull !== false,
      color: this.normalizeHome2dColor(background.color),
      name: String(background.name || this.inferImageName(background.img)),
      updatedAt: Number(background.updatedAt) || Date.now()
    };
    let localSaved = false;
    let indexedDbSaved = false;
    try {
      localStorage.setItem(this.home2dBackgroundKey, JSON.stringify(normalized));
      localSaved = true;
    } catch (_error) { }
    try {
      await this.spatialAssetStore.writeImage({
        id: this.home2dBackgroundBackupId,
        name: normalized.name || '',
        dataUrl: normalized.img,
        isFull: normalized.isFull,
        color: normalized.color,
        updatedAt: normalized.updatedAt || Date.now()
      });
      indexedDbSaved = true;
    } catch (_error) { }
    return localSaved || indexedDbSaved;
  }

  async restoreHome2dBackground(): Promise<Home2dBackgroundConfig> {
    const local = this.getHome2dBackground();
    let backup = null;
    try {
      backup = await this.spatialAssetStore.readImage(this.home2dBackgroundBackupId);
    } catch (_error) { }
    const useBackup = !!backup && (
      !local.img || Number(backup.updatedAt) > Number(local.updatedAt || 0)
    );
    if (useBackup) {
      const restored: Home2dBackgroundConfig = {
        img: backup.dataUrl,
        isFull: backup.isFull !== false,
        color: this.normalizeHome2dColor(backup.color),
        name: backup.name || this.inferImageName(backup.dataUrl),
        updatedAt: Number(backup.updatedAt) || Date.now()
      };
      try {
        localStorage.setItem(this.home2dBackgroundKey, JSON.stringify(restored));
      } catch (_error) { }
      return restored;
    }
    if (local.img && (!backup || Number(local.updatedAt || 0) > Number(backup.updatedAt || 0))) {
      void this.spatialAssetStore.writeImage({
        id: this.home2dBackgroundBackupId,
        name: local.name || this.inferImageName(local.img),
        dataUrl: local.img,
        isFull: local.isFull !== false,
        color: this.normalizeHome2dColor(local.color),
        updatedAt: Number(local.updatedAt) || Date.now()
      }).catch(() => { });
    }
    return local;
  }

  private normalizeHome2dColor(value: unknown): string {
    const color = String(value || '').trim();
    return /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : this.home2dDefaultColor;
  }

  private inferImageName(source: string): string {
    if (!source) return '空白';
    if (/^data:image\//i.test(source)) return '平面图.jpg';
    try {
      if (/^https?:\/\//i.test(source)) {
        return decodeURIComponent(new URL(source).pathname.split('/').pop() || '网络图片');
      }
    } catch (_error) { }
    return source.split('/').pop() || '平面图';
  }

  setSpaceBannerHeight(value: unknown) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return;
    this.spaceBannerHeight = Math.round(Math.max(120, Math.min(360, parsed)));
    try {
      localStorage.setItem('blinker.spaceBannerHeight', String(this.spaceBannerHeight));
    } catch (_error) { }
  }

  private readSpaceBannerHeight(): number {
    try {
      const parsed = Number(localStorage.getItem('blinker.spaceBannerHeight'));
      if (Number.isFinite(parsed) && parsed >= 120 && parsed <= 360) return Math.round(parsed);
    } catch (_error) { }
    return 190;
  }

  private readViewMode(): HomeViewMode {
    try {
      const mode = localStorage.getItem('blinker.viewMode');
      return mode === 'gis' || mode === '2d' || mode === '3d' ? mode : 'home';
    } catch (_error) {
      return 'home';
    }
  }

  // lastStatusBar = 'dark';
  currentStatusBar = 'dark'
  setLightStatusBar() {
    if (!this.platform.is('cordova')) return;
    // this.lastStatusBar = this.currentStatusBar;
    StatusBar.styleLightContent();
    this.currentStatusBar = 'light';
  }

  setDarkStatusBar() {
    if (!this.platform.is('cordova')) return;
    // this.lastStatusBar = this.currentStatusBar;
    StatusBar.styleDefault();
    this.currentStatusBar = 'dark';
  }

  // 用于改变StatusBar颜色
  listenRouter() {
    this.changeStatusBar(this.router.url)
    this.router.events.subscribe(e => {
      if (e instanceof NavigationEnd) {
        this.changeStatusBar(e.url)
      }
    })
  }

  changeStatusBar(url) {
    // console.log('url:', url);
    // if (url == '/view/home' || url == '/view/gis') this.setDarkStatusBar()
    // else if (url == '/device-manager/') this.setDarkStatusBar()
    // else if (url == '/device-manager') this.setLightStatusBar()
    // else if (url == '/timer/') this.setDarkStatusBar()
    // else if (url == '/location') this.setLightStatusBar()
    setTimeout(() => {
      let els = document.querySelectorAll('ion-header')
      if (typeof els[els.length - 1] == 'undefined') return
      if (typeof els[els.length - 1].attributes['whitebg'] != 'undefined') {
        this.setDarkStatusBar()
      } else {
        this.setLightStatusBar()
      }
    }, 800);

  }

  // 从shortcut进入app
  newIntentData = new Subject<any>();
  checkShortcut() {
    if (!this.platform.is("cordova")) return
    this.getIntentData().then(url => {
      if (url != null) {
        this.devicePageIsRoot = true;
        this.navCtrl.navigateRoot(url);
      }
    })
    this.getNewIntentData();
    this.newIntentData.subscribe(url => {
      console.log(url);
      this.ngzone.run(() => {
        if (url == null) {
          if (this.platformLocation.pathname.indexOf('/device/') > -1) {
            this.navCtrl.navigateRoot('/');
          }
        } else {
          if (this.platformLocation.pathname.indexOf('/device/') > -1 && this.devicePageIsRoot) {
            this.navCtrl.navigateRoot(url);
            setTimeout(() => {
              this.devicePageIsRoot = true;
            }, 500);
          } else
            this.router.navigate([url]);
        }
      })

    })
    // window.plugins.Shortcuts.getIntent(intent => {
    //   if (typeof intent.data != 'undefined') {
    //     this.devicePageIsRoot = true;
    //     this.navCtrl.navigateRoot(intent.data);
    //   }
    // })
    // window.plugins.Shortcuts.onNewIntent(intent => {
    //   // 设备shortcut进入
    //   if (typeof intent.data != 'undefined') {
    //     if (this.platformLocation.pathname.indexOf('/device/') > -1 && this.devicePageIsRoot) {
    //       this.navCtrl.navigateRoot(intent.data);
    //       setTimeout(() => {
    //         this.devicePageIsRoot = true;
    //       }, 500);
    //     } else
    //       this.router.navigate([intent.data]);
    //   }
    //   // blinker icon进入
    //   else if (this.platformLocation.pathname.indexOf('/device/') > -1) {
    //     this.navCtrl.navigateRoot('/');
    //   }
    // })

  }

  getIntentData(): Promise<any> {
    return new Promise((resolve, reject) => {
      window.plugins.Shortcuts.getIntent(intent => {
        if (typeof intent.data != 'undefined') {
          resolve(intent.data)
        } else
          resolve(null)
      })
    })
  }

  getNewIntentData() {
    window.plugins.Shortcuts.onNewIntent(intent => {
      console.log(intent);
      if (typeof intent.data != 'undefined') {
        this.newIntentData.next(intent.data)
      }
    })
  }

  getStatusBarHeight(): Promise<number> {
    return new Promise((resolve, reject) => {
      if (!this.platform.is("cordova"))
        resolve(0)
      else
        this.platform.ready().then(() => {
          StatusBar.height((height) => {
            resolve(height)
          }, (error) => {
            console.log(error);
            resolve(0)
          });
        })

    })
  }

}
