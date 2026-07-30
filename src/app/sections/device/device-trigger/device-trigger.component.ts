import { Component, Input, OnInit } from '@angular/core';
import { DataService } from 'src/app/core/services/data.service';
import { ActivatedRoute } from '@angular/router';
import { NoticeService } from 'src/app/core/services/notice.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { Observable, of, Subscription } from 'rxjs';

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
  private loaderSub: Subscription;

  constructor(
    private noticeService: NoticeService,
    public deviceService: DeviceService,
    private activatedRoute: ActivatedRoute,
    private dataService: DataService
  ) { }

  ngOnInit(): void {
    this.id = this.activatedRoute.snapshot.params['id'];
    this.loaderSub = this.dataService.userDataLoader.subscribe(loaded => {
      if (loaded) this.bindDevice();
    });
    this.bindDevice();
  }

  ngOnDestroy(): void {
    if (this.loaderSub) this.loaderSub.unsubscribe();
  }

  saveData(silent = false): Promise<boolean> {
    try {
      this.layouterData.triggers = JSON.parse(this.configData);
      let layouterDataString = JSON.stringify(this.layouterData);
      let layouterDataConfig = {
        "layouter": layouterDataString
      }
      return this.deviceService.saveDeviceConfig(this.device, layouterDataConfig).then(result => {
        this.device.config['layouter'] = layouterDataString;
        if (result) {
          this.baseline = this.configData;
          if (!silent) this.noticeService.showToast("importSuccess")
        }
        return !!result;
      });
    } catch (error) {
      if (!silent) this.noticeService.showToast("notJson")
      return Promise.resolve(false);
    }
  }

  canDeactivate(): Observable<boolean> | Promise<boolean> | boolean {
    if (this.configData === this.baseline) return true;
    const shouldSave = window.confirm('是否保存？');
    if (shouldSave) return this.saveData(true);
    return of(window.confirm('确认丢弃未保存的修改？'));
  }

  private setConfigData(value: string) {
    this.configData = value;
    this.baseline = value;
  }

  private bindDevice() {
    const device = this.dataService.device.dict[this.id];
    if (!device) return;
    this.device = device;

    const raw = this.device.config?.layouter;
    try {
      this.layouterData = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (error) {
      this.layouterData = null;
    }
    if (!this.layouterData || typeof this.layouterData !== 'object') {
      this.layouterData = {};
    }
    const triggers = Array.isArray(this.layouterData.triggers)
      ? this.layouterData.triggers
      : [];
    this.setConfigData(JSON.stringify(triggers));
  }

}
