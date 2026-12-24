import { Component, OnDestroy } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TimerService } from './timer.service';
import { DeviceConfigService } from 'src/app/core/services/device-config.service';
import { DataService } from 'src/app/core/services/data.service';
import { NoticeService } from 'src/app/core/services/notice.service';
import { DeviceActionConfigService } from 'src/app/core/services/device-action-config.service';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';

@Component({
  selector: 'blinker-timer',
  templateUrl: 'timer.html',
  styleUrls: ['timer.scss']
})
export class TimerPage implements OnDestroy {
  selectedIndex = 0;
  deviceId;

  device;
  private readonly destroy$ = new Subject<void>();
  private offlineNoticeShown = false;

  get deviceDataDict() {
    return this.dataService.device.dict;
  }

  get deviceConfig() {
    return this.device.config.isDev ? this.deviceConfigService.devDeviceConfig : this.deviceConfigService.deviceConfigs;
  }

  get isDiy() {
    // if (this.deviceConfig[this.device.deviceType].component == "Layouter2")
    if (this.device.deviceType.indexOf('Diy') > -1)
      return true
    else
      return false
  }

  constructor(
    private dataService: DataService,
    private activatedRoute: ActivatedRoute,
    private deviceConfigService: DeviceConfigService,
    private timerService: TimerService,
    private noticeService: NoticeService,
    private deviceActionConfigService: DeviceActionConfigService,
    private router: Router
  ) {

  }

  ngOnInit(): void {
    this.activatedRoute.params.pipe(takeUntil(this.destroy$)).subscribe(params => {
      this.deviceId = params['deviceId'];
      // console.log(this.deviceId);
      this.dataService.userDataLoader.pipe(takeUntil(this.destroy$)).subscribe(loaded => {
        if (loaded) {
          this.device = this.deviceDataDict[this.deviceId];
          if (!this.device) return;
          this.timerService.currentDevice = this.device;
          if (typeof this.device.data.timing == 'undefined') {
            this.device.data['timing'] = []
          }
          if (typeof this.device.data.countdown == 'undefined') {
            this.device.data['countdown'] = false
          }
          if (typeof this.device.data.loop == 'undefined') {
            this.device.data['loop'] = false
          }
          if (this.device.data.state == 'offline' || this.device.data.state == 'disconnected') {
            if (!this.offlineNoticeShown) {
              this.offlineNoticeShown = true;
              void this.noticeService.showAlert('timingOffline');
            }
            return;
          }
          this.offlineNoticeShown = false;
          this.maybeGenerateLocalActions();
        }
      })
    })
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
  }

  ionViewWillLeave() {
    this.offlineNoticeShown = false;
    void this.noticeService.hideLoading();
    void this.noticeService.hideAlert();
  }

  private async maybeGenerateLocalActions() {
    if (!this.device || !this.isDiy) return;
    if (!this.deviceActionConfigService.hasSchedulableWidgets(this.device)) return;

    const promptKey = `blinker.timerActionPrompt:${this.device.deviceName || this.deviceId}`;
    if (sessionStorage.getItem(promptKey) === '1') return;
    sessionStorage.setItem(promptKey, '1');

    const shouldGenerate = await this.noticeService.confirmAction(
      '是否拉取按钮/滑块生成动作配置以便定时控制？',
      '是',
      '否'
    );
    if (!shouldGenerate) return;

    const count = await this.deviceActionConfigService.ensureLocalActions(this.device);
    if (count > 0) {
      this.noticeService.showToast('importSuccess');
    }
  }

  tabBarTabOnPress(pressParam: any) {
    this.selectedIndex = pressParam.index;
    switch (this.selectedIndex) {
      case 0:
        this.router.navigate(['timer', this.deviceId, 'timing'])
        break;
      case 1:
        this.router.navigate(['timer', this.deviceId, 'countdown'])
        break;
      default:
        break;
    }
  }

}
