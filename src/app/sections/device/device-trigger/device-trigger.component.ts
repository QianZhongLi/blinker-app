import { Component, Input, OnInit } from '@angular/core';
import { DataService } from 'src/app/core/services/data.service';
import { ActivatedRoute } from '@angular/router';
import { NoticeService } from 'src/app/core/services/notice.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { DeviceActionConfigService } from 'src/app/core/services/device-action-config.service';
import { Observable, Subscription } from 'rxjs';

@Component({
  selector: 'blinker-device-trigger',
  templateUrl: './device-trigger.component.html',
  styleUrls: ['./device-trigger.component.scss'],
})
export class DeviceTriggerComponent implements OnInit {
  id;


  @Input() device;

  configData;
  layouterData;
  private baseline = '';
  private baselineReady = false;
  private binding = false;
  private bound = false;
  private loaderSub: Subscription;

  constructor(
    private noticeService: NoticeService,
    public deviceService: DeviceService,
    private activatedRoute: ActivatedRoute,
    private dataService: DataService,
    private deviceActionConfigService: DeviceActionConfigService
  ) { }

  ngOnInit(): void {
    this.id = this.activatedRoute.snapshot.params['id'];
    this.loaderSub = this.dataService.userDataLoader.subscribe(loaded => {
      if (loaded) void this.bindDevice();
    });
    void this.bindDevice();
  }

  ngOnDestroy(): void {
    if (this.loaderSub) this.loaderSub.unsubscribe();
  }

  async saveData(silent = false): Promise<boolean> {
    try {
      this.layouterData.triggers = JSON.parse(this.configData);
      const localLayouter = JSON.parse(JSON.stringify(this.layouterData));
      const serverLayouter = this.deviceActionConfigService.stripActions(localLayouter);
      const result = await this.deviceService.saveDeviceConfig(this.device, {
        layouter: JSON.stringify(serverLayouter)
      });
      if (!result) return false;

      this.deviceActionConfigService.writeLocalLayouter(this.device, localLayouter);
      await this.deviceActionConfigService.cacheLocalLayouter(this.device, localLayouter);
      this.layouterData = localLayouter;
      this.baseline = this.configData;
      if (!silent) this.noticeService.showToast("importSuccess");
      return true;
    } catch (error) {
      if (!silent) this.noticeService.showToast("notJson")
      return false;
    }
  }

  canDeactivate(): Observable<boolean> | Promise<boolean> | boolean {
    if (!this.baselineReady || this.configData === this.baseline) return true;
    return this.noticeService.confirmUnsavedChanges(() => this.saveData(true));
  }

  private setConfigData(value: string) {
    this.configData = value;
    this.baseline = value;
    this.baselineReady = true;
  }

  private async bindDevice() {
    if (this.binding || this.bound) return;
    const device = this.dataService.device?.dict?.[this.id];
    if (!device) return;
    this.device = device;

    this.binding = true;
    try {
      const loadedConfig = await this.deviceService.loadDeviceConfig(this.device);
      if (loadedConfig && typeof loadedConfig === 'object') {
        Object.assign(this.device.config, loadedConfig);
      }
      await this.deviceActionConfigService.ensureLocalActions(this.device);

      this.layouterData = this.deviceActionConfigService.getLayouter(this.device);
      if (!this.layouterData || typeof this.layouterData !== 'object') {
        this.layouterData = {};
      }
      const triggers = Array.isArray(this.layouterData.triggers)
        ? this.layouterData.triggers
        : [];
      this.setConfigData(JSON.stringify(triggers));
      this.bound = true;
    } finally {
      this.binding = false;
    }
  }

}
