import { Component } from '@angular/core';
import { DeviceConfigService } from 'src/app/core/services/device-config.service';
import { Router } from '@angular/router';
import { AdddeviceService } from './adddevice.service';
import { DataService } from 'src/app/core/services/data.service';
import { ModalController } from '@ionic/angular';
import { PasteConfigComponent } from './paste-config/paste-config.component';
import { DeviceService } from 'src/app/core/services/device.service';

@Component({
  selector: 'page-adddevice',
  templateUrl: 'adddevice.html',
  styleUrls: ['adddevice.scss'],
})
export class AddDevicePage {
  searchQuery: string = '';

  _items;
  _originalItems;
  get items() {
    if (typeof this._items != 'undefined') return this._items;
    if (typeof this._originalItems != 'undefined') return this._originalItems;
    return this.deviceConfigService.addDeviceList;
  }
  set items(items) {
    this._items = items;
  }

  get isAdvancedDeveloper() {
    return this.dataService.isAdvancedDeveloper
  }

  constructor(
    private deviceConfigService: DeviceConfigService,
    private router: Router,
    private addservice: AdddeviceService,
    private dataService: DataService,
    private modalCtrl: ModalController,
    public deviceService: DeviceService,
  ) { }

  get statusDisplayMode() {
    return this.deviceService.getDeviceStatusDisplayMode();
  }

  setStatusDisplayMode(mode: string) {
    this.deviceService.setDeviceStatusDisplayMode(mode);
  }

  ngOnInit(): void {
    let temp = localStorage.getItem('addDevicePage:showMode')
    if (temp != null) {
      this.showMode = temp
    } else {
      this.showMode = 'list'
    }
  }

  ngAfterViewInit(): void {
    this.deviceConfigService.loaded.subscribe(loaded => {
      if (loaded) {
        this._originalItems = this.transformDeviceList(this.deviceConfigService.addDeviceList);
        this._items = this._originalItems;
        console.log(this.items);
      }
    })
  }

  transformDeviceList(list) {
    let replaced = false;
    let newList = JSON.parse(JSON.stringify(list));
    for (let group of newList) {
      if (group.vendername != '点灯') continue;
      for (let device of group.devices) {
        if (device.name == '独立设备' && !replaced) {
          replaced = true;
          device.name = '粘贴界面配置导入';
          device.deviceType = 'PasteLayout';
          device.isSpecial = true;
        }
      }
    }
    return newList;
  }

  getItems(e: any) {
    let list = this._originalItems || this.transformDeviceList(this.deviceConfigService.addDeviceList);
    let items2 = [];
    let val = e.target.value;
    if (val && val.trim() != '') {
      list.filter((item) => {
        let itemVendername = item.vendername;
        let itemDevices = item.devices.filter((device) => {
          return (device.name.toLowerCase().indexOf(val.toLowerCase()) > -1);
        });
        if (itemDevices.length > 0) {
          let result = {
            vendername: itemVendername,
            devices: itemDevices
          }
          items2.push(result);
        }
      });
      this.items = items2;
    } else {
      this.items = list;
    }
  }

  isShowSearchbar = false;
  switchSearchbar() {
    this.isShowSearchbar = !this.isShowSearchbar;
  }

  scanQrcode() {
    this.router.navigate(['/adddevice/qrscanner'])
  }

  gotoGuide(device) {
    if (device.isSpecial) {
      if (device.deviceType == 'PasteLayout') return this.openPasteConfig();
    }
    this.addservice.isDev = device.isDev
    this.router.navigate(['/adddevice', device.deviceType])
  }

  async openPasteConfig() {
    let modal = await this.modalCtrl.create({
      component: PasteConfigComponent
    });
    modal.onDidDismiss().then(result => {
      if (result.data && result.data.created && result.data.returnHome) {
        this.router.navigateByUrl('/', { replaceUrl: true });
      }
    });
    modal.present();
  }

  showMode = 'list'
  switchShowMode() {
    this.showMode = this.showMode == 'list' ? 'block' : 'list';
    localStorage.setItem('addDevicePage:showMode', this.showMode)
  }

}
