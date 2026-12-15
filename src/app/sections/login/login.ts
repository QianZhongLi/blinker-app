import { parseConsoleLink } from '../../core/services/device-console.service';
import { isServiceRegion } from '../../configs/service-region.config';
import { parseShareInvitation } from '../../core/device-v2/sharing/invitation-link';
import { AlertController } from '@ionic/angular';
import { ActivatedRoute } from '@angular/router';

import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
} from '@angular/core';

import {
  IonButton,
  IonButtons,
  IonContent,
  IonHeader,
  IonToolbar,
  ModalController,
  NavController,
} from '@ionic/angular/standalone';

import { UserService } from 'src/app/core/services/user.service';
import { AuthService } from 'src/app/core/services/auth.service';
import { CONFIG } from 'src/app/configs/app.config';
import { DocPage } from 'src/app/core/pages/doc/doc.page';
import { NoticeService } from 'src/app/core/services/notice.service';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import { DataService } from 'src/app/core/services/data.service';
import { DeviceV2ShareInvitationService } from 'src/app/core/services/device-v2-share-invitation.service';

@Component({
  selector: 'app-login',
  templateUrl: 'login.html',
  styleUrls: ['login.scss'],
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [
    FormsModule,
    TranslatePipe,
    IonHeader,
    IonToolbar,
    IonButtons,
    IonButton,
    IonContent,
  ],
})

export class LoginPage implements OnDestroy {
  LOGO = CONFIG.LOGIN_LOGO;

  email: string = '';
  code: string = '';
  countdown: number = 0;
  busy = false;
  private countdownTimer?: ReturnType<typeof setInterval>;
  private destroyed = false;
  private operation?: AbortController;

  showPoweredBy = true;
  USER_AGREEMENT = CONFIG.USER_AGREEMENT;
  PRIVACY_POLICY = CONFIG.PRIVACY_POLICY;

  constructor(
    private authService: AuthService,
    private userService: UserService,
    private noticeService: NoticeService,
    private navCtrl: NavController,
    private modalCtrl: ModalController,
    private dataService: DataService,
    private shareInvitation: DeviceV2ShareInvitationService,
    private route: ActivatedRoute,
  ) { }

  ngOnDestroy(): void {
    this.destroyed = true;
    const operation = this.operation;
    this.operation = undefined;
    this.busy = false;
    operation?.abort();
    this.clearCountdown();
  }

  openSettings(): void {
    this.navCtrl.navigateForward('/settings', {
      queryParams: { from: 'login' },
    });
  }

  openSharedDevices(): void {
    void this.navCtrl.navigateForward('/share-manager');
  }

  private returnAfterLogin(): void {
    const token = parseConsoleLink('diandeng://console/' + this.route.snapshot.queryParamMap.get('returnConsole'));
    const region = this.route.snapshot.queryParamMap.get('returnConsoleRegion');
    const invitation = parseShareInvitation(this.route.snapshot.queryParamMap.get('returnInvitation'));
    const sharing = this.route.snapshot.queryParamMap.get('returnSharing') === '1';

    const target = token ? '/s/' + token : invitation ? '/share-invitation/' + invitation
      : this.shareInvitation.hasPending ? '/share-invitation' : sharing ? '/share-manager' : '/';
    if (token && isServiceRegion(region)) {
      void this.navCtrl.navigateRoot(target, { queryParams: { region } });
    } else {
      void this.navCtrl.navigateRoot(target);
    }
  }
  // 验证邮箱格式
  isValidEmail(email: string): boolean {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    return emailRegex.test(email);
  }

  // 发送验证码
  async sendCode(event: Event) {
    event.preventDefault();
    if (this.destroyed || this.busy || this.countdown > 0) return;

    if (!this.email || !this.isValidEmail(this.email)) {
      this.noticeService.showToast('needValidEmail');

      return;
    }

    const email = this.email;
    const operation = this.beginOperation();
    try {
      await this.noticeService.showLoading('sendingCode', operation.signal);
      if (!this.isCurrent(operation)) return;
      const success = await this.authService.sendEmailCode(email);
      if (!this.isCurrent(operation)) return;
      await this.noticeService.hideLoading(operation.signal);
      if (!this.isCurrent(operation)) return;
      this.noticeService.showToast(success ? 'codeSent' : 'sendCodeFailed');
      if (success) this.startCountdown();
    } catch {
      if (this.isCurrent(operation)) {
        await this.noticeService.hideLoading(operation.signal);
        if (this.isCurrent(operation)) this.noticeService.showToast('sendCodeFailed');
      }
    } finally {
      this.endOperation(operation);
    }
  }

  // 开始倒计时
  startCountdown() {
    if (this.destroyed) return;
    this.clearCountdown();
    this.countdown = 60;

    this.countdownTimer = setInterval(() => {
      this.countdown--;

      if (this.countdown <= 0) {
        this.clearCountdown();
      }
    }, 1000);
  }

  async login() {
    if (this.destroyed || this.busy) return;
    if (!this.email || !this.isValidEmail(this.email)) {
      this.noticeService.showToast('needValidEmail');

      return;
    }

    if (!this.code || this.code.length < 4) {
      this.noticeService.showToast('needVerifyCode');

      return;
    }

    const email = this.email;
    const code = this.code;
    await this.authenticate(() => this.authService.loginWithEmailCode(email, code), true);
  }

  onFocus() {
    this.showPoweredBy = false;
  }

  onBlur() {
    this.showPoweredBy = true;
  }

  async openUrl(url, title) {
    if (this.destroyed) return;
    const modal = await this.modalCtrl.create({
      component: DocPage,
      backdropDismiss: false,
      componentProps: {
        docTitle: title,
        docUrl: url,
      },
    });

    if (this.destroyed) {
      modal.remove();
      return;
    }
    await modal.present();
    if (this.destroyed) await modal.dismiss();
  }

  async loginWithGithub() {
    await this.authenticate(() => this.authService.loginWithGithub());
  }

  async loginWithWechat() {
    await this.authenticate(() => this.authService.loginWithWechat());
  }

  private async authenticate(login: () => Promise<boolean>, notifyOnFalse = false): Promise<void> {
    if (this.destroyed || this.busy) return;
    const operation = this.beginOperation();
    let epoch = this.dataService.sessionEpoch;
    let authenticated = false;
    const isCurrent = () => {
      const auth = this.dataService.auth;
      return this.isCurrent(operation) && this.dataService.sessionEpoch === epoch &&
        (!authenticated || !!(auth?.accessToken?.trim() && auth.refreshToken?.trim() && auth.tokenType?.trim()));
    };
    try {
      await this.noticeService.showLoading('login', operation.signal);
      if (!isCurrent()) return;
      const success = await login();
      if (!this.isCurrent(operation)) return;
      if (success) {
        epoch = this.dataService.sessionEpoch;
        authenticated = true;
      }
      if (!isCurrent()) return;
      const inventoryReady = success && await this.userService.getAllInfo();
      if (!isCurrent()) return;
      await this.noticeService.hideLoading(operation.signal);
      if (!isCurrent()) return;
      if (inventoryReady) this.returnAfterLogin();
      else if (success || notifyOnFalse) this.noticeService.showToast('loginFailed');
    } catch {
      if (isCurrent()) {
        await this.noticeService.hideLoading(operation.signal);
        if (isCurrent()) this.noticeService.showToast('loginFailed');
      }
    } finally {
      this.endOperation(operation);
    }
  }

  private beginOperation(): AbortController {
    this.busy = true;
    return this.operation = new AbortController();
  }

  private isCurrent(operation: AbortController): boolean {
    return !this.destroyed && this.operation === operation;
  }

  private endOperation(operation: AbortController): void {
    operation.abort();
    if (this.operation === operation) {
      this.operation = undefined;
      this.busy = false;
    }
  }

  private clearCountdown(): void {
    if (this.countdownTimer !== undefined) clearInterval(this.countdownTimer);
    this.countdownTimer = undefined;
  }
}
