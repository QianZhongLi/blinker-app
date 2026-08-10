import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';

@Injectable({
  providedIn: 'root'
})
export class DebugService {

  private readonly autoScrollKey = 'blinker-debug-auto-scroll';
  private readonly timestampKey = 'blinker-debug-show-timestamp';

  state = new Subject();
  enable = false;
  modal;
  dataList = {};
  autoScroll = this.readBoolean(this.autoScrollKey, true);
  showTimestamp = this.readBoolean(this.timestampKey, true);

  constructor(
  ) { }

  init() {
    this.enable = true
  }

  end() {
    this.enable = false
  }

  update(message) {
    const text = this.processMessage(message.data);
    const timestamp = `<span class="debug-ts">[${this.formatTime(Date.now())}] </span>`;
    const className = message.type == 'send'
      ? 'senddata'
      : message.type == 'unknown'
        ? 'errordata'
        : message.type == 'retry'
          ? 'retrydata'
          : 'receivedata';
    const newData = `<div class="${className}">${timestamp}${text}</div>`;
    if (typeof this.dataList[message.deviceName] == 'undefined') this.dataList[message.deviceName] = '';
    this.dataList[message.deviceName] = this.dataList[message.deviceName] + newData;
    if (this.dataList[message.deviceName].length > 12000) {
      const raw = this.dataList[message.deviceName];
      const cutoff = raw.length - 12000;
      const nextEntry = raw.indexOf('<div class=', cutoff);
      const lastEntry = raw.lastIndexOf('<div class=');
      const safeEntry = nextEntry >= 0 ? nextEntry : lastEntry;
      if (safeEntry > 0) {
        this.dataList[message.deviceName] = raw.substring(safeEntry);
      }
    }
    this.state.next({ type: 'update', deviceName: message.deviceName });
  }

  clean(device) {
    this.dataList[device.deviceName] = '';
    this.state.next({ type: 'clean', deviceName: device.deviceName });
  }

  setAutoScroll(value: boolean) {
    if (this.autoScroll == value) return;
    this.autoScroll = value;
    this.writeBoolean(this.autoScrollKey, value);
  }

  setShowTimestamp(value: boolean) {
    if (this.showTimestamp == value) return;
    this.showTimestamp = value;
    this.writeBoolean(this.timestampKey, value);
  }

  getPlainText(deviceOrName: any, includeTimestamp = false): string {
    const deviceName = typeof deviceOrName === 'string'
      ? deviceOrName
      : deviceOrName?.deviceName;
    const raw = deviceName ? (this.dataList[deviceName] || '') : '';
    if (!raw) return '';

    const text = includeTimestamp
      ? raw
      : raw.replace(/<span class="debug-ts">.*?<\/span>/gi, '');
    return this.htmlToText(text).trim();
  }

  processMessage(message) {
    if (typeof message == 'string')
      return this.escapeHtml(message).replace(/\r\n/g, `\n`);
    if (typeof message == 'object') {
      return this.escapeHtml(JSON.stringify(message, null, 2));
    }
    return this.escapeHtml(String(message));
  }

  formatTime(timestamp: number): string {
    const date = new Date(timestamp);
    const pad = (value: number, length = 2) => String(value).padStart(length, '0');
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
  }

  private escapeHtml(text: string): string {
    return text
      .replace(/&/g, `&amp;`)
      .replace(/</g, `&lt;`)
      .replace(/>/g, `&gt;`);
  }

  private htmlToText(raw: string): string {
    return raw
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/div>/gi, '\n')
      .replace(/<div[^>]*>/gi, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/<[^>]+>/g, '');
  }

  private readBoolean(key: string, fallback: boolean): boolean {
    try {
      const value = window.localStorage.getItem(key);
      if (value == null) return fallback;
      return value == 'true';
    } catch (error) {
      return fallback;
    }
  }

  private writeBoolean(key: string, value: boolean) {
    try {
      window.localStorage.setItem(key, value ? 'true' : 'false');
    } catch (error) {
      return;
    }
  }

}
