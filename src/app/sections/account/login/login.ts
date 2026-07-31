import { Component } from '@angular/core';
import { NavController, ModalController } from '@ionic/angular';
import { UserService } from 'src/app/core/services/user.service';
import { ViewService } from 'src/app/core/services/view.service';
import { AuthService } from 'src/app/core/services/auth.service';
import { CONFIG } from 'src/app/configs/app.config';
import { DocPage } from 'src/app/core/pages/doc/doc.page';
import { NoticeService } from 'src/app/core/services/notice.service';
import { FirstModalComponent } from '../first-modal/first-modal.component';

@Component({
  selector: 'page-login',
  templateUrl: 'login.html',
  styleUrls: ['login.scss'],
})
export class LoginPage {
  LOGO = CONFIG.LOGIN_LOGO;

  email: string = "";
  code: string = "";
  sendingCode = false;

  showPoweredBy = true;

  USER_AGREEMENT = CONFIG.USER_AGREEMENT;
  PRIVACY_POLICY = CONFIG.PRIVACY_POLICY;

  constructor(
    private authService: AuthService,
    private userService: UserService,
    private noticeService: NoticeService,
    private navCtrl: NavController,
    private viewService: ViewService,
    private modalCtrl: ModalController
  ) {
  }

  ngOnInit(): void {
    if (localStorage.getItem('showFirstModal') == null) this.openFirstModal()
    this.viewService.setDarkStatusBar();
  }

  async login() {
    if (!this.isEmailValid()) {
      this.noticeService.showToast('请输入正确的邮箱地址')
      return;
    }
    if (!/^\d{6}$/.test(this.code)) {
      this.noticeService.showToast('请输入 6 位邮箱验证码')
      return;
    }
    await this.noticeService.showLoading('login')
    try {
      if (!await this.authService.login(this.email.trim(), this.code)) {
        this.noticeService.showToast('邮箱或验证码错误')
        return;
      }
      if (!await this.userService.getAllInfo()) {
        this.noticeService.showToast('登录成功，但设备信息加载失败')
        return;
      }
      this.navCtrl.navigateRoot('/');
    } finally {
      await this.noticeService.hideLoading()
    }
  }

  async sendCode() {
    if (!this.isEmailValid()) {
      this.noticeService.showToast('请输入正确的邮箱地址')
      return;
    }
    this.sendingCode = true;
    try {
      if (await this.authService.sendEmailCode(this.email.trim())) {
        this.noticeService.showToast('验证码已发送')
      } else {
        this.noticeService.showToast('验证码发送失败')
      }
    } finally {
      this.sendingCode = false;
    }
  }

  private isEmailValid() {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(this.email.trim());
  }

  onFocus() {
    this.showPoweredBy = false;
  }

  onBlur() {
    this.showPoweredBy = true;
  }

  async openUrl(url, title) {
    // let browser = this.iab.create(url, '_system', 'location=no,hidden=no');
    const modal = await this.modalCtrl.create({
      component: DocPage,
      backdropDismiss: false,
      componentProps: {
        'docTitle': title,
        'docUrl': url,
      }
    });
    modal.present();
  }

  async openFirstModal() {
    const modal = await this.modalCtrl.create({
      component: FirstModalComponent,
      backdropDismiss: false,
    });
    modal.present();
  }

}
