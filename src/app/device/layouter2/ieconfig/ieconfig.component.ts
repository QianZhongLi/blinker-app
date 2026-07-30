import { Component, Input } from '@angular/core';
import { DeviceService } from 'src/app/core/services/device.service';
import { stringify } from 'zipson';
import { Clipboard } from '@ionic-native/clipboard/ngx';
import { NoticeService } from 'src/app/core/services/notice.service';
import { parseLayouterConfigText } from 'src/app/core/functions/layouter-config-codec';

@Component({
  selector: 'layouter-ieconfig',
  templateUrl: './ieconfig.component.html',
  styleUrls: ['./ieconfig.component.scss'],
  providers: [Clipboard]
})
export class IeconfigComponent {
  // id;
  // get device() {
  //   return this.deviceService.devices[this.id]
  // }

  @Input() device;

  configData;
  private baseline = '';

  constructor(
    private clipboard: Clipboard,
    private deviceService: DeviceService,
    private noticeService: NoticeService
  ) { }

  ngOnInit() {
    this.exportData();
  }

  async importData(silent = false): Promise<boolean> {
    try {
      const imported = parseLayouterConfigText(this.configData);
      const importedConfig = imported.data;
      this.configData = imported.text;
      this.device.config.layouter = importedConfig == null ? 'null' : JSON.stringify(importedConfig)
      console.log(this.device.config.layouter);
      let layouterDataConfig = {
        "layouter": this.device.config.layouter
      }
      const result = await this.deviceService.saveDeviceConfig(this.device, layouterDataConfig);
      if (result) {
        this.baseline = this.configData;
        if (!silent) this.noticeService.showToast('importSuccess')
      }
      return !!result;
    } catch (error) {
      if (!silent) this.noticeService.showToast('不是 JSON 或 Zipson')
      return false;
    }
  }

  exportData() {
    let layouter = this.device.config.layouter;
    if (typeof layouter === 'string') {
      try {
        layouter = JSON.parse(layouter);
      } catch (error) {
        console.warn('ieconfig parse error', error);
        layouter = null;
      }
    }
    if (typeof layouter === 'undefined') {
      layouter = null;
    }
    this.configData = stringify(layouter == null ? null : layouter)
    this.baseline = this.configData;
  }

  copy() {
    this.clipboard.copy(this.configData);
    this.noticeService.showToast('copySuccess')
  }

  get isChanged() {
    return this.configData !== this.baseline;
  }

}
