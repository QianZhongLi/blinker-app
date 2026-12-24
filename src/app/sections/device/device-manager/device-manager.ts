import { Component } from '@angular/core';
import { AlertController } from '@ionic/angular';
import { DataService } from 'src/app/core/services/data.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { Subscription } from 'rxjs';


@Component({
  selector: 'page-device-manager',
  templateUrl: 'device-manager.html',
  styleUrls: ['device-manager.scss']
})
export class DeviceManagerPage {

  loaded = false;
  confirm;
  showAuthKeys = false;
  private userDataSubscription?: Subscription;

  get deviceDataList() {
    return this.dataService.device.list
  }

  get deviceDataDict() {
    return this.dataService.device.dict
  }

  constructor(
    private dataService: DataService,
    public deviceService: DeviceService,
    private alertCtrl: AlertController,
  ) { }


  ngOnInit(): void {
    this.userDataSubscription = this.dataService.userDataLoader.subscribe(loaded => {
      if (loaded) this.loaded = loaded
    })
  }

  ngOnDestroy() {
    this.userDataSubscription?.unsubscribe();
    if (this.confirm)
      this.confirm.dismiss();
  }

  async showAuthKeyOptions() {
    const confirm = await this.alertCtrl.create({
      header: '查看授权码',
      message: '授权码可用于设备接入。不要截图防止泄露。',
      buttons: [
        {
          text: '取消',
          role: 'cancel'
        },
        {
          text: this.showAuthKeys ? '隐藏列表' : '列表显示',
          handler: () => {
            this.showAuthKeys = !this.showAuthKeys;
          }
        },
        {
          text: '批量复制',
          handler: () => {
            setTimeout(() => this.presentAuthKeyList(), 0);
          }
        }
      ]
    });

    this.confirm = confirm;
    await confirm.present();
    await confirm.onDidDismiss();
    if (this.confirm === confirm) this.confirm = undefined;
  }

  private async presentAuthKeyList() {
    const text = this.buildAuthKeyTsv();
    const rows = Math.max(4, Math.min(14, text.split('\n').length));

    const alert = await this.alertCtrl.create({
      header: '批量授权码',
      message: '每行格式：设备名、设备ID、授权码，字段用 tab 分隔。',
      inputs: [
        {
          name: 'authKeys',
          type: 'textarea',
          value: text,
          attributes: {
            readonly: true,
            rows,
            spellcheck: false
          }
        }
      ],
      buttons: [
        {
          text: '关闭',
          role: 'cancel'
        }
      ]
    });

    this.confirm = alert;
    await alert.present();
    await alert.onDidDismiss();
    if (this.confirm === alert) this.confirm = undefined;
  }

  getAuthKeyText(device) {
    if (!device?.config?.authKey) return '-';
    return this.showAuthKeys ? device.config.authKey : '*************';
  }

  stopInlineAuthClick(event) {
    event.stopPropagation();
  }

  private buildAuthKeyTsv() {
    const rows = this.deviceDataList
      .map(deviceName => this.deviceDataDict[deviceName])
      .filter(device => device?.config?.authKey && !device?.config?.isShared)
      .map(device => {
        const name = device.config.customName || device.deviceName;
        return [name, device.deviceName, device.config.authKey].join('\t');
      });

    return rows.length ? rows.join('\n') : '当前没有可显示的授权码。';
  }
}
