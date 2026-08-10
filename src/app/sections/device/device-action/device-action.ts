import { Component, Input, OnInit } from '@angular/core';
import { DataService } from 'src/app/core/services/data.service';
import { ActivatedRoute } from '@angular/router';
import { NoticeService } from 'src/app/core/services/notice.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { DeviceActionConfigService } from 'src/app/core/services/device-action-config.service';
import { Observable } from 'rxjs';

@Component({
  selector: 'blinker-device-action',
  templateUrl: './device-action.html',
  styleUrls: ['./device-action.scss'],
})
export class DeviceActionComponent implements OnInit {

  id;


  @Input() device;

  configData;
  layouterData;
  private baseline = '';

  get dashboard() {
    return this.layouterData['dashboard']
  }

  subscription;

  constructor(
    private noticeService: NoticeService,
    public deviceService: DeviceService,
    private activatedRoute: ActivatedRoute,
    private dataService: DataService,
    private deviceActionConfigService: DeviceActionConfigService
  ) { }

  ngOnInit(): void {

    this.subscription = this.dataService.userDataLoader.subscribe(loaded => {
      if (loaded) {
        void this.bindDevice();
      }
    })
  }

  ngOnDestroy() {
    this.subscription.unsubscribe();
  }

  // 通过Layouter布局自动生成动作列表
  layouter2Actions() {
    const nextLayouter = this.deviceActionConfigService.applyGeneratedActions(this.layouterData || {});
    this.layouterData = nextLayouter;
    this.configData = JSON.stringify(nextLayouter.actions)
  }

  async saveData(silent = false): Promise<boolean> {
    try {
      this.layouterData.actions = JSON.parse(this.configData);
      this.deviceActionConfigService.writeLocalLayouter(this.device, this.layouterData);
      await this.deviceActionConfigService.cacheLocalLayouter(this.device, this.layouterData);
      this.baseline = this.configData;
      if (!silent) this.noticeService.showToast("importSuccess")
      return true;
    } catch (error) {
      if (!silent) this.noticeService.showToast("notJson")
      return false;
    }
  }

  canDeactivate(): Observable<boolean> | Promise<boolean> | boolean {
    if (this.configData === this.baseline) return true;
    return this.noticeService.confirmUnsavedChanges(() => this.saveData(true));
  }

  private setConfigData(value: string) {
    this.configData = value;
    this.baseline = value;
  }

  private async bindDevice() {
    this.id = this.activatedRoute.snapshot.params['id'];
    this.device = this.dataService.device.dict[this.id];
    if (!this.device) return;

    const loadedConfig = await this.deviceService.loadDeviceConfig(this.device);
    if (loadedConfig && typeof loadedConfig === 'object') {
      Object.assign(this.device.config, loadedConfig);
    }
    await this.deviceActionConfigService.ensureLocalActions(this.device);
    this.layouterData = this.deviceActionConfigService.getLayouter(this.device);
    if (!this.layouterData || !Array.isArray(this.layouterData.actions)) {
      this.setConfigData(`[\n]`);
      return;
    }
    this.setConfigData(JSON.stringify(this.layouterData.actions));
  }
}
