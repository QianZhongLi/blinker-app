import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';

@Injectable({
  providedIn: 'root'
})
export class DebugService {

  state = new Subject();
  enable = false;
  modal;
  dataList = {};

  constructor(
  ) { }

  init() {
    this.enable = true
  }

  end() {
    this.enable = false
  }

  update(message) {
    let newData;
    if (message.type == "unknown" || message.type == "receive") {
      newData = this.processMessage(message.data) + '<br />';
      // console.log(newData);
    } else if (message.type == "send") {
      newData = `<div class="senddata" style="color: #389BEE">` + this.processMessage(message.data) + '</div>';
    }
    if (typeof this.dataList[message.deviceName] == 'undefined') this.dataList[message.deviceName] = '';
    this.dataList[message.deviceName] = this.dataList[message.deviceName] + newData;
    if (this.dataList[message.deviceName].length > 12000) {
      this.dataList[message.deviceName] = this.dataList[message.deviceName].substr(1000);
    }
    this.state.next('update');
  }

  clean(device) {
    this.dataList[device.deviceName] = ''
  }

  getPlainText(deviceOrName: any): string {
    const deviceName = typeof deviceOrName === 'string'
      ? deviceOrName
      : deviceOrName?.deviceName;
    const raw = deviceName ? (this.dataList[deviceName] || '') : '';
    if (!raw) return '';

    return raw
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/div>/gi, '\n')
      .replace(/<div[^>]*>/gi, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/<[^>]+>/g, '')
      .trim();
  }

  processMessage(message) {
    if (typeof message == 'string')
      return message
        .replace(/&/g, `&amp;`)
        .replace(/</g, `&lt;`)
        .replace(/>/g, `&gt;`)
        .replace(/\r\n/g, `\n`);
    if (typeof message == 'object') {
      return JSON.stringify(message, null, 2)
    }
  }

}
