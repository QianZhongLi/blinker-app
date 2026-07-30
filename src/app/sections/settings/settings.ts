import { Component } from '@angular/core';
import { Platform } from '@ionic/angular';
import { NoticeService } from 'src/app/core/services/notice.service';
import { UserService } from 'src/app/core/services/user.service';
import { WebAdapterService } from 'src/app/core/services/web-adapter.service';

@Component({
  selector: 'page-settings',
  templateUrl: 'settings.html',
  styleUrls: ['settings.scss']
})
export class SettingsPage {
  isAndroid = false;
  allowNotice = false;
  private readonly allowNoticeKey = 'blinker.allowNotice';

  constructor(
    public userService: UserService,
    public plt: Platform,
    private noticeService: NoticeService,
    private webAdapter: WebAdapterService
  ) {
    if (plt.is('android')) this.isAndroid = true;
    this.allowNotice = localStorage.getItem(this.allowNoticeKey) === '1';
  }

  async valueChange() {
    if (this.allowNotice) {
      const permission = await this.webAdapter.requestNotificationPermission();
      if (permission !== 'granted') {
        this.allowNotice = false;
        localStorage.setItem(this.allowNoticeKey, '0');
        this.noticeService.showToast('通知权限未开启');
        return;
      }
    }

    localStorage.setItem(this.allowNoticeKey, this.allowNotice ? '1' : '0');
  }
}
