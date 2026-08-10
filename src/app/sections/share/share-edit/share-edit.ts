import { Component } from '@angular/core';
import { AlertController } from '@ionic/angular';
import { DeviceService } from 'src/app/core/services/device.service';
import { UserService } from 'src/app/core/services/user.service';
import { deviceName12 } from 'src/app/core/functions/func';
import { ActivatedRoute } from '@angular/router';
import { ShareService } from '../share.service';
import { DataService } from 'src/app/core/services/data.service';
import { API } from 'src/app/configs/api.config';
import { NoticeService } from 'src/app/core/services/notice.service';
import { Subscription } from 'rxjs';

@Component({
  selector: 'share-edit',
  templateUrl: 'share-edit.html',
  styleUrls: ['share-edit.scss']
})
export class ShareEditPage {

  id;
  device;
  private loaderSub: Subscription;

  alert;

  get shareData() {
    return this.dataService.share;
  }

  get deviceName() {
    return this.device ? deviceName12(this.device.deviceName) : '';
  }

  get AVATAR_API() {
    return API.USER.AVATAR + '/';
  }

  constructor(
    private activatedRoute: ActivatedRoute,
    public userService: UserService,
    public deviceService: DeviceService,
    private dataService: DataService,
    private shareService: ShareService,
    public alertCtrl: AlertController,
    private noticeService: NoticeService
  ) {
  }

  ngOnInit(): void {
    this.id = this.activatedRoute.snapshot.params['id'];
    this.loaderSub = this.dataService.userDataLoader.subscribe(loaded => {
      if (loaded) this.bindDevice();
    });
    this.bindDevice();
  }

  ngOnDestroy(): void {
    if (this.loaderSub) this.loaderSub.unsubscribe();
    if (typeof this.alert != 'undefined')
      this.alert.dismiss();
  }

  async addShare() {
    let share0Length = 0, shareLength = 0;
    if (typeof this.shareData.share0[this.deviceName] != 'undefined')
      share0Length = this.shareData.share0[this.deviceName].length;
    if (typeof this.shareData.share[this.deviceName] != 'undefined')
      shareLength = this.shareData.share[this.deviceName].length;
    if (share0Length + shareLength >= 9) {
      this.noticeService.showToast('deviceShareLimit');
      return;
    }

    await this.shareService.shareDevice2User(this.device, '本地离线');
    this.noticeService.showToast('已直接添加到本地离线共享列表');
  }

  shareSelected = 99;
  share0Selected = 99;

  cancel0(uuid, index) {
    this.share0Selected = index;
    setTimeout(() => {
      this.shareService.deleteShareDevice2User(this.deviceName, uuid).then(() => {
        this.share0Selected = 99;
      });
    }, 500);
  }

  cancel(uuid, index) {
    this.shareSelected = index;
    setTimeout(() => {
      this.shareService.deleteShareDevice2User(this.deviceName, uuid).then(() => {
        this.shareSelected = 99;
      });
    }, 500);
  }

  private bindDevice() {
    const device = this.dataService.device?.dict?.[this.id];
    if (device) this.device = device;
  }

}
