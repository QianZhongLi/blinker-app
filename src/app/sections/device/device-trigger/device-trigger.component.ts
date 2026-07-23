import { Component, Input, OnInit } from '@angular/core';
import { DataService } from 'src/app/core/services/data.service';
import { ActivatedRoute } from '@angular/router';
import { NoticeService } from 'src/app/core/services/notice.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { Observable, of } from 'rxjs';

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

  constructor(
    private noticeService: NoticeService,
    public deviceService: DeviceService,
    private activatedRoute: ActivatedRoute,
    private dataService: DataService
  ) { }

  ngOnInit(): void {
    this.id = this.activatedRoute.snapshot.params['id'];
    this.device = this.dataService.device.dict[this.id]
    console.log(this.id);
    console.log(this.device);
    this.layouterData = JSON.parse(this.device.config.layouter);
    console.log(this.device);
    console.log(this.layouterData);
    if (this.layouterData == null) {
      this.setConfigData(`[\n]`)
      return
    }
    if (typeof this.layouterData.triggers == 'undefined') {
      this.setConfigData(`[\n]`)
      return
    }
    this.setConfigData(JSON.stringify(this.layouterData.triggers))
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
    const shouldSave = window.confirm('触发器配置尚未保存，是否保存？\n确定保存并退出，取消放弃保存并退出。');
    if (!shouldSave) return of(true);
    return this.saveData(true);
  }

  private setConfigData(value: string) {
    this.configData = value;
    this.baseline = value;
  }

}
