import { Injectable } from '@angular/core';
import { DeviceService } from './device.service';
import { Geolocation } from '@ionic-native/geolocation/ngx';
import { Vibration } from '@ionic-native/vibration/ngx';
import { NoticeService } from './notice.service';
import { Platform } from '@ionic/angular';
import { WebAdapterService } from './web-adapter.service';

@Injectable({
  providedIn: 'root'
})
export class NativeService {
  // 存储事件监听器引用
  private ahrsEventListener: any = null;

  constructor(
    // private deviceService: DeviceService,
    private geolocation: Geolocation,
    private vibration: Vibration,
    private noticeService: NoticeService,
    private platform: Platform,
    private webAdapter: WebAdapterService
  ) {
  }

  init() {

  }

  //震动
  vibrate(time = 100) {
    if (this.platform.is('cordova')) {
      this.vibration.vibrate(time);
    } else {
      // 使用Web API进行振动
      this.webAdapter.vibrate(time);
    }
  }

  //AHRS
  ahrsStop() {
    // 如果存在事件监听器，则移除它
    if (this.ahrsEventListener) {
      window.removeEventListener("deviceorientation", this.ahrsEventListener);
      this.ahrsEventListener = null;
    }
  }
  
  lastSendTime = 0;
  ahrsStart(device) {
    this.ahrsStop();
    if (device.config.mode == "mqtt") return;
    
    // 创建一个新的事件处理函数
    const listener = (e: DeviceOrientationEvent) => {
      if (new Date().getTime() > this.lastSendTime) {
        this.lastSendTime = new Date().getTime() + 200;
        // 检查e是否有alpha、beta、gamma属性
        if (e && typeof e.alpha !== 'undefined' && typeof e.beta !== 'undefined' && typeof e.gamma !== 'undefined') {
          let ahrsData = `{"ahrs":[${e.alpha.toFixed(0)},${e.beta.toFixed(0)},${e.gamma.toFixed(0)}]}\n`;
          // 在PWA版本中，我们不直接发送数据
          console.log('AHRS数据:', ahrsData);
        }
      }
    };
    this.ahrsEventListener = listener;
    
    // 检查设备方向API是否可用
    if (typeof DeviceOrientationEvent !== 'undefined') {
      // 在某些浏览器中，DeviceOrientationEvent需要请求权限
      if (typeof (DeviceOrientationEvent as any).requestPermission === 'function') {
        (DeviceOrientationEvent as any).requestPermission()
          .then((permissionState: string) => {
            if (permissionState === 'granted' && this.ahrsEventListener === listener) {
              window.addEventListener("deviceorientation", listener);
            } else {
              if (this.ahrsEventListener === listener) this.ahrsEventListener = null;
              console.log('DeviceOrientation permission not granted');
            }
          })
          .catch(error => {
            if (this.ahrsEventListener === listener) this.ahrsEventListener = null;
            console.error(error);
          });
      } else {
        // 对于不需要权限的浏览器
        window.addEventListener("deviceorientation", listener);
      }
    } else {
      console.log('DeviceOrientation not supported');
    }
  }

  // 经纬度
  getLocation(device): Promise<void> {
    if (this.platform.is('cordova')) {
      return this.geolocation.getCurrentPosition({ enableHighAccuracy: true }).then(resp => {
        // console.log(resp);
        let latitude = resp.coords.latitude.toString();
        let longitude = resp.coords.longitude.toString();
        let gps = `{"gps":[${longitude},${latitude}]}\n`;
        // console.log(gps);
        // this.deviceService.sendData(device, gps);
      }).catch((error) => {
        this.noticeService.showAlert('openLocation');
        console.log('Error getting location2', error);
      });
    } else {
      // 使用Web API获取地理位置
      return this.webAdapter.getGeolocation()
        .then((position: any) => {
          let latitude = position.latitude.toString();
          let longitude = position.longitude.toString();
          let gps = `{"gps":[${longitude},${latitude}]}\n`;
          // console.log(gps);
          // this.deviceService.sendData(device, gps);
        })
        .catch((error) => {
          this.noticeService.showAlert('openLocation');
          console.log('Error getting location in web environment', error);
        });
    }
  }

  // 停止震动和AHRS输出
  allStop(device) {
    this.ahrsStop();
    if (device) {
      device.ahrs = 'stop';
    }
    
    if (this.platform.is('cordova')) {
      this.vibrate(0);
    } else {
      // 使用Web API停止振动
      this.webAdapter.vibrate(0);
    }
  }
}

