import { Component } from '@angular/core';
import { ShareService } from '../share.service';
import { DataService } from 'src/app/core/services/data.service';

@Component({
  selector: 'share-manager',
  templateUrl: 'share-manager.html',
  styleUrls: ['share-manager.scss']
})
export class ShareManagerPage {

  loaded = false;

  _tab = 0;
  sharedSelected;
  shared0Selected0;
  shared0Selected1;

  sharedDeviceList = [];

  set tab(tab) {
    this._tab = tab;
  }

  get tab() {
    return this._tab;
  }

  get deviceDataDict() {
    return this.dataService.device.dict;
  }

  get deviceDataList() {
    return this.dataService.device.list;
  }

  get shareData() {
    return this.dataService.share;
  }

  constructor(
    private shareService: ShareService,
    private dataService: DataService
  ) {
  }

  subscription;
  ngOnInit() {
    this.subscription = this.dataService.userDataLoader.subscribe(loaded => {
      if (loaded && !this.loaded) {
        this.shareService.getShareList().then(result => {
          if (result) {
            if (this.shareData.shared0.length > 0) this.changeTab(1);
            this.sharedDeviceList = this.shareService.sharedDeviceList.slice();
            this.loaded = loaded;
          }
        });
      } else if (loaded) {
        this.sharedDeviceList = this.shareService.sharedDeviceList.slice();
      }
    });
  }

  ngOnDestroy() {
    this.subscription.unsubscribe();
  }

  changeTab(num) {
    this.tab = num;
  }

  isSharedDevice(deviceId) {
    return this.sharedDeviceList.indexOf(deviceId) > -1;
  }

  accept(item, index = 99) {
    this.shared0Selected0 = index;
    setTimeout(() => {
      this.shareService.acceptSharedDevice(item).then(result => {
        this.shared0Selected0 = 99;
        if (result && item.deviceName && this.sharedDeviceList.indexOf(item.deviceName) < 0) {
          this.sharedDeviceList.push(item.deviceName);
        }
      });
    }, 500);
  }

  refuse(item, index = 99) {
    this.shared0Selected1 = index;
    setTimeout(() => {
      this.shareService.refuseSharedDevice(item).then(() => {
        this.shared0Selected1 = 99;
      });
    }, 500);
  }

  cancel(deviceName, index = 99) {
    this.sharedSelected = index;
    setTimeout(() => {
      this.shareService.deleteSharedDevice(deviceName).then(() => {
        this.sharedSelected = 99;
        this.sharedDeviceList = this.sharedDeviceList.filter(item => item != deviceName);
      });
    }, 500);
  }

}
