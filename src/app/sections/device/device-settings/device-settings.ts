import { Component } from '@angular/core';
import { AlertController, Platform, NavController, ModalController } from '@ionic/angular';
import { DeviceService } from 'src/app/core/services/device.service';
import { UserService } from 'src/app/core/services/user.service';
import { ActivatedRoute, Router } from '@angular/router';
import { DeviceIconPage } from '../../../core/pages/device-icon/device-icon';
import { ShareService } from '../../share/share.service';
import { DataService } from 'src/app/core/services/data.service';
import { BlinkerDevice } from 'src/app/core/model/device.model';
import { NoticeService } from 'src/app/core/services/notice.service';
import { ImageList } from 'src/app/configs/app.config';
import { ImageService } from 'src/app/core/services/image.service';
import { FileTransfer, FileTransferObject } from '@ionic-native/file-transfer/ngx';
import { File } from '@ionic-native/file/ngx';
import { ViewService } from 'src/app/core/services/view.service';
import { AdddeviceService } from '../../adddevice/adddevice.service';
import { DeviceActionConfigService } from 'src/app/core/services/device-action-config.service';
import { Storage } from '@ionic/storage';

declare var window;

@Component({
  selector: 'device-settings',
  templateUrl: 'device-settings.html',
  styleUrls: ['device-settings.scss']
})
export class DeviceSettingsPage {
  id;
  device: BlinkerDevice;

  showKey = false;
  securityBusy = false;
  activePanel: '' | 'automation' | 'interface' | 'permissions' = '';

  confirm;

  loaded;

  get isSharedDevice() {
    return this.device.config.isShared
  }

  get isAdvancedDeveloper() {
    return this.dataService.isAdvancedDeveloper
  }

  get isDevDevice() {
    return this.device.config.isDev
  }

  get hasTimerTask() {
    if (typeof this.device.data.timer != 'undefined')
      if (this.device.data.timer != '000')
        return true
    return false
  }

  get hasNewVersion() {
    return this.device.data.hasNewVersion
  }

  get deviceLocationLink() {
    return this.viewService.isHome3dEnabled()
      ? ['/floorplan-3d']
      : ['/device-manager', this.id, 'location'];
  }

  get deviceLocationQueryParams() {
    if (!this.viewService.isHome3dEnabled()) return null;
    return {
      device: this.id,
      place: '1',
      return: `/device-manager/${this.id}`
    };
  }

  get pageTitle() {
    if (this.activePanel === 'automation') return '自动化';
    if (this.activePanel === 'interface') return '界面配置';
    if (this.activePanel === 'permissions') return '权限管理';
    return `${this.device?.config?.customName || ''} 设置`;
  }

  settingList = [
    'CustomName',
    'CustomIcon',
    'LoadingExample',
    'VoiceAssistant',
    'AddShortcut',
    'UpdateFirmware',
  ]
  constructor(
    private activatedRoute: ActivatedRoute,
    private userService: UserService,
    public deviceService: DeviceService,
    private dataService: DataService,
    private alertCtrl: AlertController,
    private noticeService: NoticeService,
    public platform: Platform,
    private navCtrl: NavController,
    private modalCtrl: ModalController,
    private shareService: ShareService,
    private imageService: ImageService,
    private fileTransfer: FileTransfer,
    private file: File,
    public viewService: ViewService,
    private adddeviceService: AdddeviceService,
    private deviceActionConfigService: DeviceActionConfigService,
    private storage: Storage,
    private router: Router
  ) {
  }

  subscription;
  ngOnInit() {
    this.subscription = this.dataService.userDataLoader.subscribe(loaded => {
      if (loaded) {
        this.id = this.activatedRoute.snapshot.params['id'];
        this.device = this.dataService.device.dict[this.id]
        this.loaded = loaded
      }
    })
  }

  ngOnDestroy() {
    this.subscription.unsubscribe();
    if (this.confirm)
      this.confirm.dismiss();
  }

  changeName() {
    this.showChangeNameConfirm();
  }

  showAuthKey() {
    this.showKey = true;
  }

  async openPanel(panel: 'automation' | 'interface' | 'permissions') {
    this.activePanel = panel;
    if (panel !== 'automation' || !this.device || this.isSharedDevice) return;
    try {
      const loadedConfig = await this.deviceService.loadDeviceConfig(this.device);
      if (loadedConfig && typeof loadedConfig === 'object') {
        Object.assign(this.device.config, loadedConfig);
      }
      await this.deviceActionConfigService.ensureLocalActions(this.device);
    } catch (_error) {
      this.noticeService.showToast('本地动作配置生成失败');
    }
  }

  closePanel() {
    this.activePanel = '';
  }

  async showAuthKeyConflictNotice() {
    const conflict = this.device?.data?.['authKeyConflict'];
    const alert = await this.alertCtrl.create({
      header: conflict ? '检测到授权码重复使用' : '未发现授权码泄露',
      message: conflict
        ? '当前授权码曾被另一物理设备使用。请先核对设备，再更换授权码或重新绑定物理设备。'
        : '当前没有收到授权码重复使用告警。授权码仍应避免截图、公开或写入开源代码。',
      cssClass: 'blinker-confirm-alert',
      buttons: ['知道了']
    });
    this.confirm = alert;
    await alert.present();
    await alert.onDidDismiss();
    if (this.confirm === alert) this.confirm = undefined;
  }

  async showChangeNameConfirm() {
    this.confirm = await this.alertCtrl.create({
      header: '自定义设备名',
      inputs: [
        {
          name: 'customName',
          value: this.device.config.customName,
          placeholder: this.device.config.customName
        },
      ],
      buttons: [
        {
          text: '取消',
          handler: () => {
          }
        },
        {
          text: '确认修改',
          handler: data => {
            this.saveName(data.customName);
          }
        }
      ]
    });
    this.confirm.present();
  }

  async saveName(customName) {
    let newConfig = {
      "customName": customName
    }
    if (await this.deviceService.saveDeviceConfig(this.device, newConfig))
      this.device.config.customName = customName
  }

  async selectIcon() {
    let modal = await this.modalCtrl.create({
      component: DeviceIconPage,
    });
    modal.onDidDismiss().then(async image => {
      if (typeof image.data == 'undefined') return
      let newConfig = {
        "image": image.data
      }
      if (await this.deviceService.saveDeviceConfig(this.device, newConfig)) {
        this.device.config.image = image.data
      }
    });
    modal.present();
  }

  unbind() {
    this.showUnbindConfirm();
  }

  async cloneDevice() {
    if (!this.device || this.isSharedDevice) return;
    const allowed = await this.adddeviceService.checkCreateDeviceQuota({
      operation: 'clone',
      sourceDeviceId: this.device.deviceName
    });
    if (!allowed) {
      this.noticeService.showToast('设备额度不足，暂时无法克隆');
      return;
    }

    const confirm = await this.alertCtrl.create({
      header: '克隆设备',
      message: '将创建一个新的授权码并复制当前设备的界面配置。在线状态、历史数据和设备凭证不会复制。',
      buttons: [
        { text: '取消', role: 'cancel' },
        {
          text: '确认克隆',
          handler: () => {
            this.router.navigate(['/adddevice', 'DiyArduino', 'KeyConfig'], {
              queryParams: { cloneFrom: this.id }
            });
          }
        }
      ]
    });
    this.confirm = confirm;
    await confirm.present();
    await confirm.onDidDismiss();
    if (this.confirm === confirm) this.confirm = undefined;
  }

  async archiveAndUnbind() {
    if (!this.device || this.isSharedDevice || this.securityBusy) return;
    const accepted = await this.confirmSecurityAction(
      '界面存档并下线设备',
      '界面配置会保存在本机，随后删除当前云端设备并释放授权码额度。在线状态、历史数据和设备凭据不会进入存档。',
      '继续'
    );
    if (!accepted) return;
    const confirmed = await this.confirmSecurityAction(
      '确认存档并下线？',
      '设备删除后将立即离线；以后可从界面存档重新创建设备，但不会恢复原授权码。',
      '确认'
    );
    if (!confirmed) return;

    this.securityBusy = true;
    try {
      const loadedConfig = await this.deviceService.loadDeviceConfig(this.device);
      const sourceConfig: any = {
        ...(this.device.config || {}),
        ...(loadedConfig && typeof loadedConfig === 'object' ? loadedConfig : {})
      };
      const layouter = this.deviceActionConfigService.getLayouter(this.device)
        || this.parseArchiveValue(sourceConfig.layouter);
      const archiveId = `${this.device.id || this.device.deviceName}-${Date.now()}`;
      await this.storage.set(`blinker.device.archive:${archiveId}`, {
        version: 2,
        archivedAt: Date.now(),
        source: {
          deviceId: this.device.id || this.device.deviceName,
          deviceType: this.device.deviceType,
          productKey: sourceConfig.productKey || '',
          mode: sourceConfig.mode || ''
        },
        config: {
          customName: sourceConfig.customName || '',
          image: sourceConfig.image || '',
          layouter: layouter || null,
          dataSchemaConfig: this.cloneArchiveValue(sourceConfig.dataSchemaConfig),
          tlvControl: this.cloneArchiveValue(sourceConfig.tlvControl)
        }
      });
      const deleted = await this.userService.delDevice(this.device);
      if (!deleted) {
        this.noticeService.showToast('界面已存档，但设备下线失败');
        return;
      }
      this.dataService.removeLocalDevice(this.device.id || this.device.deviceName);
      this.noticeService.showToast('界面已存档，设备已下线');
      this.navCtrl.navigateRoot('/view/home');
      this.userService.getAllInfo();
    } catch (_error) {
      this.noticeService.showToast('本地存档失败，设备未删除');
    } finally {
      this.securityBusy = false;
    }
  }

  async rotateAuthKey() {
    if (!this.device || this.isSharedDevice || this.securityBusy) return;
    const accepted = await this.confirmSecurityAction(
      '更换授权码',
      '旧授权码和当前 MQTT 凭据会立即失效，设备将离线。烧录新授权码后才能重新连接。',
      '继续'
    );
    if (!accepted) return;
    const confirmed = await this.confirmSecurityAction(
      '确认更换？',
      '这是安全操作。确认后无法恢复旧授权码。',
      '确认更换'
    );
    if (!confirmed) return;

    this.securityBusy = true;
    try {
      const result = await this.userService.rotateDeviceAuthKey(this.device);
      if (!result?.authKey) {
        this.noticeService.showToast('更换授权码失败，请稍后重试');
        return;
      }
      this.device.config.authKey = result.authKey;
      this.showKey = true;
      this.applyAuthorizationResetLocally();
      let copied = false;
      try {
        await navigator.clipboard.writeText(result.authKey);
        copied = true;
      } catch {
        copied = false;
      }
      this.noticeService.showToast(copied
        ? '新授权码已显示并复制，请立即更新设备程序'
        : '新授权码已显示，请立即更新设备程序');
    } finally {
      this.securityBusy = false;
    }
  }

  async rebindReplacementDevice() {
    if (!this.device || this.isSharedDevice || this.securityBusy) return;
    const accepted = await this.confirmSecurityAction(
      '更换设备 / 重新绑定',
      '请先断开旧设备电源。操作后当前 MQTT 凭据会失效，下一台使用此授权码完成鉴权的设备将成为可信设备。',
      '继续'
    );
    if (!accepted) return;
    const confirmed = await this.confirmSecurityAction(
      '确认重新绑定？',
      '如果旧设备仍在运行，它可能先于新设备重新取得绑定。',
      '确认'
    );
    if (!confirmed) return;

    this.securityBusy = true;
    try {
      const result = await this.userService.resetDeviceAuthIdentity(this.device);
      if (!result) {
        this.noticeService.showToast('重新绑定失败，请稍后重试');
        return;
      }
      this.applyAuthorizationResetLocally();
      this.noticeService.showToast('旧设备绑定已清除，请让新设备重新鉴权');
    } finally {
      this.securityBusy = false;
    }
  }

  private async confirmSecurityAction(header: string, message: string, confirmText: string): Promise<boolean> {
    const alert = await this.alertCtrl.create({
      header,
      message,
      backdropDismiss: false,
      cssClass: 'blinker-confirm-alert',
      buttons: [
        { text: '取消', role: 'cancel' },
        { text: confirmText, role: 'confirm' }
      ]
    });
    this.confirm = alert;
    await alert.present();
    const result = await alert.onDidDismiss();
    if (this.confirm === alert) this.confirm = undefined;
    return result?.role === 'confirm';
  }

  private applyAuthorizationResetLocally() {
    this.device.data = this.device.data || {} as any;
    const current = this.device.data['onlineStatus'] || {};
    this.device.data['onlineStatus'] = {
      ...current,
      httpAuthed: false,
      httpAuthAt: null,
      mqttOnline: false,
      mqttConnectedAt: null,
      mqttLastSeenAt: null,
      lastDataAt: null,
      lastRequestResult: 'offline'
    };
    this.device.data['state'] = 'offline';
    delete this.device.data['authKeyConflict'];
  }

  async showUnbindConfirm() {
    if (!this.device || this.securityBusy) return;
    const accepted = await this.confirmSecurityAction(
      this.isSharedDevice ? '移除分享设备' : '删除设备',
      this.isSharedDevice
        ? '移除后，这台分享设备将从当前账户消失。'
        : '删除后将无法控制这台设备，关联自动化也会失效。需要保留界面时请先使用“界面存档并下线设备”。',
      '继续'
    );
    if (!accepted) return;
    const confirmed = await this.confirmSecurityAction(
      this.isSharedDevice ? '确认移除？' : '确认删除？',
      this.isSharedDevice
        ? '此操作只移除当前分享关系。'
        : '设备、绑定关系和当前授权码将被删除，此操作无法撤销。',
      '确认'
    );
    if (!confirmed) return;

    this.securityBusy = true;
    try {
      const deleted = this.isSharedDevice
        ? await this.shareService.deleteSharedDevice(this.device.id)
        : await this.userService.delDevice(this.device);
      if (!deleted) {
        this.noticeService.showToast(this.isSharedDevice ? '移除失败，请稍后重试' : '删除失败，请稍后重试');
        return;
      }
      this.dataService.removeLocalDevice(this.device.id || this.device.deviceName);
      this.navCtrl.navigateRoot('/view/home');
      this.userService.getAllInfo();
    } finally {
      this.securityBusy = false;
    }
  }

  private parseArchiveValue(value: any) {
    if (!value || value === 'null') return null;
    if (typeof value !== 'string') return this.cloneArchiveValue(value);
    try {
      return JSON.parse(value);
    } catch (_error) {
      return null;
    }
  }

  private cloneArchiveValue(value: any) {
    if (value == null) return null;
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (_error) {
      return null;
    }
  }

  async addShortcut() {
    if (!this.platform.is('cordova')) {
      console.warn('该功能需要android真机运行');
      return;
    }
    if (!await this.checkSupportShort()) return;
    // console.log(this.device.config.image);
    let base64Data;
    if (this.device.config.image.indexOf('https://') > -1 || this.device.config.image.indexOf('http://') > -1) {
      base64Data = await this.getBase64ImageByUrl(this.device.config.image)
    } else {
      base64Data = await this.getBase64Image(this.getImagePath(this.device.config.image))
    }
    let shortcut = {
      id: this.device.id,
      shortLabel: this.device.config.customName,
      longLabel: 'a blinker device',
      iconBitmap: base64Data,
      intent: {
        data: '/device/' + this.device.id,
      }
    }

    window.plugins.Shortcuts.addPinned(shortcut,
      () => {
        this.noticeService.showAlert('ShortcutPinnedSuccessfully')
      },
      error => {
        // window.alert('Error: ' + error);ShortcutPinnedfailed
        this.noticeService.showAlert('ShortcutPinnedfailed');
        // console.log(error);
      })
  }

  getBase64ImageByUrl(imgurl): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      console.log(imgurl);
      let path = this.file.externalDataDirectory + 'temp.png';
      const fileTransfer: FileTransferObject = this.fileTransfer.create();
      fileTransfer.download(imgurl, path).then((entry) => {
        console.log('download complete: ' + entry.toURL());
        // let filename=entry.toURL().slice(entry.toURL().lastIndexOf("/"))
        this.file.readAsDataURL(this.file.externalDataDirectory, 'temp.png').then(base64 => {
          base64 = base64.replace("data:image/png;base64,", '');
          return resolve(base64);
        })
      })
    })
  }

  getBase64Image(imgurl) {
    return new Promise<string>((resolve, reject) => {
      let image = new Image();
      image.setAttribute('crossOrigin', 'anonymous');
      image.src = imgurl;
      image.onload = () => {
        let canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        let ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0, image.width, image.height);
        // console.log(image.src);
        let ext = image.src.substring(image.src.lastIndexOf(".") + 1).toLowerCase();
        // console.log(ext);
        let base64 = canvas.toDataURL("image/" + ext);
        base64 = base64.replace("data:image/png;base64,", '');
        return resolve(base64);
      }
    })
  }

  getImagePath(filename) {
    let url
    if (filename.indexOf('.png') > -1)
      filename = filename.substring(0, filename.indexOf('.png'))
    if (ImageList.indexOf(filename) > -1) {
      url = `assets/img/devices/icon/${filename}.png`
    } else if (this.imageService.deviceIconList.indexOf(filename) > -1) {
      url = this.imageService.deviceIconDict[filename]
    } else {
      url = `assets/img/devices/icon/unknown.png`
    }
    return url
  }

  checkSupportShort(): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      window.plugins.Shortcuts.supportsPinned(
        supported => {
          if (supported) {
            return resolve(true)
          } else {
            window.alert('当前android版本不支持该功能');
            return resolve(false)
          }
        },
        error => {
          console.log(error);
        })
    })
  }

}
