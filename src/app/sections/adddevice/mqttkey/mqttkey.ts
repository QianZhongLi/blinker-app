import { Component } from '@angular/core';
import { NavController } from '@ionic/angular';
import { UserService } from 'src/app/core/services/user.service';
import { Clipboard } from '@ionic-native/clipboard/ngx';
import { ActivatedRoute } from '@angular/router';
import { GeolocationService } from 'src/app/core/services/geolocation.service';
import { AdddeviceService } from '../adddevice.service';
import { NoticeService } from 'src/app/core/services/notice.service';

function generateDeviceName(length = 16): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

@Component({
  selector: 'page-mqttkey',
  templateUrl: 'mqttkey.html',
  styleUrls: ['mqttkey.scss'],
  providers: [Clipboard]
})
export class MqttkeyPage {
  showKey = false;
  showExit = false;

  step = 0;
  secretKey: string;
  showBroker: string;
  deviceType;

  get latitude() {
    return this.geolocationService.latitude
  }
  get longitude() {
    return this.geolocationService.longitude
  }
  get address() {
    return this.geolocationService.address
  }

  constructor(
    private adddeviceService: AdddeviceService,
    private userService: UserService,
    private noticeService: NoticeService,
    private activatedRoute: ActivatedRoute,
    private navCtrl: NavController,
    private clipboard: Clipboard,
    private geolocationService: GeolocationService,
  ) {
  }

  ngOnInit() {
    this.deviceType = this.activatedRoute.snapshot.params['deviceType'];
  }

  ngAfterViewInit() {
    this.registerDevice('blinker')
  }

  async registerDevice(broker = 'blinker') {
    this.showBroker = broker;
    this.step++;
    let image;
    if (this.deviceType == 'DiyArduino') {
      image = "diyarduino.png"
    } else if (this.deviceType == 'DiyLinux') {
      image = "diylinux.png";
    }
    // 离线编辑器：直接生成一个虚拟设备，不需要真实设备端通信
    const deviceName = generateDeviceName(16);
    let device = {
      "deviceName": deviceName,
      "deviceType": this.deviceType,
      "config": {
        "mode": "mqtt",
        "broker": broker,
        "image": image,
        "customName": "新的设备",
        "showSwitch": true
      }
    }
    console.log('register offline device', deviceName);

    let newDevice = await this.adddeviceService.addDevice(device)
    if (newDevice) {
      this.secretKey = newDevice.authKey;
      this.step++;
    } else {
      this.showExit = true;
      console.log('注册失败');
    }
  }

  copyKey() {
    this.clipboard.copy(this.secretKey);
    this.noticeService.showToast('copySuccess')
  }

  gotoHome() {
    this.navCtrl.navigateRoot('/');
    this.userService.getAllInfo();
  }

  showToast() {
    this.noticeService.showToast('您的账号暂不支持该功能');
  }

}
