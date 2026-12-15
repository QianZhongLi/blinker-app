import { ChangeDetectorRef, Component, OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { IonHeader, IonToolbar, IonTitle, IonButtons, IonBackButton, IonContent, AlertController } from '@ionic/angular/standalone';
import { NetworkMaintenanceService, MaintenanceView } from '../../../core/services/network-maintenance.service';
import { ProvisioningMode } from '../../../core/device-v2/ble-direct/network-maintenance';

@Component({standalone: true, selector: 'app-provision-mode',
  imports: [FormsModule, IonHeader, IonToolbar, IonTitle, IonButtons, IonBackButton, IonContent],
  template: `
    <ion-header><ion-toolbar><ion-buttons slot="start"><ion-back-button defaultHref="/home/device" /></ion-buttons>
      <ion-title>切换配网方式</ion-title></ion-toolbar></ion-header>
    <ion-content class="ion-padding">
      <p>保留设备和现有授权，仅切换配网通道。切换会断开原连接，不会发送 Wi-Fi 配置。</p>
      @if (service.enabled) {
        <label>目标方式 <select [(ngModel)]="target" [disabled]="busy || unresolved"><option value="ble">蓝牙配网</option><option value="softap">设备热点配网</option></select></label>
        <button type="button" [disabled]="busy || unresolved" (click)="start()">切换配网方式</button>
        @if (operation) {
          <p role="status">{{ status }}</p>
          <p>连接目标设备后，重新认证并查询原操作。连接成功本身不代表切换完成。</p>
          <label>设备配对码（如设备要求）<input type="password" [(ngModel)]="pop" [disabled]="busy" autocomplete="off" /></label>
          @if (operation.target === 'softap') { <label>设备热点密码（如设备要求）<input type="password" [(ngModel)]="password" [disabled]="busy" autocomplete="off" /></label> }
          <button type="button" [disabled]="busy" (click)="query()">已出现目标配网设备：连接并查询</button>
          <p>若设备仍在原连接方式，可重新连接，只查询这次操作。</p>
          <button type="button" [disabled]="busy" (click)="queryDirect()">设备仍在原连接方式：重新查询</button>
        }
      } @else { <p>当前版本未开放此操作，请使用设备支持的正常配网入口。</p> }
      @if (error) { <p role="alert">{{ error }}</p> }
    </ion-content>`,
})
export class ProvisionModePage implements OnInit, OnDestroy {
  id = ''; target: ProvisioningMode = 'ble'; pop = ''; password = ''; busy = false; error = '';
  operation?: MaintenanceView;
  private epoch = 0;
  private destroyed = false;
  private dialog?: HTMLIonAlertElement;
  private owner?: symbol;
  constructor(private readonly route: ActivatedRoute, readonly service: NetworkMaintenanceService,
    private readonly alerts: AlertController, private readonly cd: ChangeDetectorRef) {}
  get unresolved() { return !!this.operation && !['ready', 'rejected'].includes(this.operation.state); }
  get status() { return ({accepted: '设备已接受，尚待确认目标通道就绪。', pending: '切换正在进行，尚待确认。',
    ready: '已认证确认目标配网通道就绪。', unknown: '切换完成情况未知，请仅查询原操作，不要重复切换。',
    rejected: '设备已认证拒绝本次操作。'})[this.operation?.state ?? 'unknown']; }
  ngOnInit() {
    this.owner = this.service.claimView();
    this.id = this.route.snapshot.paramMap.get('id') ?? '';
    try { this.operation = this.service.current(this.id); } catch { this.error = '当前账号或设备授权已变化，请返回后重新核对。'; }
  }
  async start() {
    if (!this.service.enabled || this.busy || this.unresolved || this.destroyed) return;
    const epoch = this.epoch, target = this.target;
    let dialog: HTMLIonAlertElement | undefined;
    this.busy = true; this.error = '';
    try {
      dialog = await this.alerts.create({header: '切换配网方式？',
        message: '设备会断开原控制连接。此操作不会重置密钥或发送 Wi-Fi 配置，完成后需重新认证查询。',
        buttons: [{text: '取消', role: 'cancel'}, {text: '切换', role: 'confirm'}]});
      if (this.destroyed || epoch !== this.epoch) { await dialog.dismiss(); return; }
      this.dialog = dialog;
      await dialog.present(); const result = await dialog.onDidDismiss();
      if (this.destroyed || epoch !== this.epoch || result.role !== 'confirm') return;
      await this.service.start(this.id, target, this.owner);
      if (!this.destroyed && epoch === this.epoch) this.operation = this.service.current(this.id);
    } catch { if (!this.destroyed && epoch === this.epoch) this.failed(); }
    finally {
      if (dialog && this.dialog === dialog) {this.dialog = undefined; void dialog.dismiss().catch(() => undefined);}
      if (!this.destroyed && epoch === this.epoch) { this.busy = false; this.cd.markForCheck(); }
    }
  }
  async query() {
    if (!this.operation || this.busy || this.destroyed || !this.service.enabled) return;
    const epoch = this.epoch; this.busy = true; this.error = '';
    try {
      const result = await this.service.query(this.id, this.operation.operationId, this.pop, this.password, this.owner);
      if (!this.destroyed && epoch === this.epoch) this.operation = result;
    } catch { if (!this.destroyed && epoch === this.epoch) this.failed(); }
    finally { this.pop = ''; this.password = ''; if (!this.destroyed && epoch === this.epoch) { this.busy = false; this.cd.markForCheck(); } }
  }
  private failed() {
    try { this.operation = this.service.current(this.id); } catch { this.operation = undefined; }
    this.error = this.operation ? '尚未确认完成。请保留原操作，仅查询状态；不会自动重发。'
      : '当前设备授权、通道能力或连接尚未确认，未开放切换。';
  }
  async queryDirect() {
    if (!this.operation || this.busy || this.destroyed || !this.service.enabled) return;
    const epoch = this.epoch; this.busy = true; this.error = '';
    try {
      const result = await this.service.queryDirect(this.id, this.operation.operationId, this.owner);
      if (!this.destroyed && epoch === this.epoch) this.operation = result;
    } catch { if (!this.destroyed && epoch === this.epoch) this.failed(); }
    finally { if (!this.destroyed && epoch === this.epoch) { this.busy = false; this.cd.markForCheck(); } }
  }
  ionViewWillLeave() {
    this.epoch++; this.destroyed = true; this.pop = ''; this.password = '';
    const dialog = this.dialog; this.dialog = undefined;
    void dialog?.dismiss().catch(() => undefined); if (this.owner) void this.service.leave(this.owner).catch(() => undefined);
  }
  ionViewWillEnter() {
    if (!this.destroyed) return;
    this.destroyed = false; this.owner = this.service.claimView();
    try {this.operation = this.service.current(this.id);} catch {this.operation = undefined;}
    this.busy = false;
  }
  ngOnDestroy() { this.ionViewWillLeave(); }
}
