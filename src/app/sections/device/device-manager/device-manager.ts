import { Component } from '@angular/core';
import { AlertController } from '@ionic/angular';
import { DataService } from 'src/app/core/services/data.service';
import { DeviceService } from 'src/app/core/services/device.service';


@Component({
  selector: 'page-device-manager',
  templateUrl: 'device-manager.html',
  styleUrls: ['device-manager.scss']
})
export class DeviceManagerPage {

  loaded = false;
  confirm;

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
    this.dataService.userDataLoader.subscribe(loaded => {
      if (loaded) this.loaded = loaded
    })
  }

  ngOnDestroy() {
    if (this.confirm)
      this.confirm.dismiss();
  }

  async showAuthKeyList() {
    const confirm = await this.alertCtrl.create({
      header: '查看授权码',
      message: '授权码可用于设备接入。不要截图防止泄露。',
      buttons: [
        {
          text: '取消',
          role: 'cancel'
        },
        {
          text: '继续查看',
          role: 'confirm'
        }
      ]
    });

    this.confirm = confirm;
    await confirm.present();
    const result = await confirm.onDidDismiss();
    if (this.confirm === confirm) this.confirm = undefined;

    if (result.role === 'confirm') {
      await this.presentAuthKeyList();
    }
  }

  private async presentAuthKeyList() {
    const text = this.buildAuthKeyText();
    const rows = Math.max(4, Math.min(14, text.split('\n').length));

    const alert = await this.alertCtrl.create({
      header: '设备授权码',
      message: '可拖选复制，使用后及时关闭。',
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

  private buildAuthKeyText() {
    const rows = this.deviceDataList
      .map(deviceName => this.deviceDataDict[deviceName])
      .filter(device => device?.config?.authKey && !device?.config?.isShared)
      .map(device => {
        const name = device.config.customName || device.deviceName;
        return `${name}\n设备ID: ${device.deviceName}\n授权码: ${device.config.authKey}`;
      });

    return rows.length ? rows.join('\n\n') : '当前没有可显示的授权码。';
  }
}
