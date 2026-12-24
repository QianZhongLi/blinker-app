import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';

interface DebugLatencyProbe {
  startedAt: number;
  keys: string[];
  wildcard: boolean;
}

@Injectable({
  providedIn: 'root'
})
export class DebugService {

  private readonly autoScrollKey = 'blinker-debug-auto-scroll';
  private readonly timestampKey = 'blinker-debug-show-timestamp';
  private readonly latencyKey = 'blinker-debug-show-latency';
  private readonly latencyProbeTtlMs = 60000;

  state = new Subject();
  modal;
  dataList = {};
  autoScroll = this.readBoolean(this.autoScrollKey, true);
  showTimestamp = this.readBoolean(this.timestampKey, true);
  showLatency = this.readBoolean(this.latencyKey, true);
  private readonly activeViews = new Set<any>();
  private readonly legacyView = {};
  private latencyProbes: { [deviceName: string]: DebugLatencyProbe[] } = {};

  constructor(
  ) { }

  get enable(): boolean {
    return this.activeViews.size > 0;
  }

  init(view: any = this.legacyView) {
    this.activeViews.add(view);
  }

  end(view: any = this.legacyView) {
    this.activeViews.delete(view);
  }

  update(message) {
    const now = Date.now();
    if (message.type == 'send') {
      this.trackLatencyProbe(message.deviceName, message.data, now);
    }
    const latencyMs = this.isFeedbackMessage(message)
      ? this.consumeLatencyProbe(message.deviceName, message.data, now)
      : null;
    const text = this.insertLatency(this.processMessage(message.data), latencyMs);
    const timestamp = `<span class="debug-ts">[${this.formatTime(now)}] </span>`;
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
    delete this.latencyProbes[device.deviceName];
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

  setShowLatency(value: boolean) {
    if (this.showLatency == value) return;
    this.showLatency = value;
    this.writeBoolean(this.latencyKey, value);
  }

  getPlainText(deviceOrName: any, includeTimestamp = false, includeLatency = false): string {
    const deviceName = typeof deviceOrName === 'string'
      ? deviceOrName
      : deviceOrName?.deviceName;
    const raw = deviceName ? (this.dataList[deviceName] || '') : '';
    if (!raw) return '';

    let text = includeTimestamp
      ? raw
      : raw.replace(/<span class="debug-ts">.*?<\/span>/gi, '');
    if (!includeLatency) {
      text = text.replace(/<span class="debug-latency">.*?<\/span>/gi, '');
    }
    return this.htmlToText(text).trim();
  }

  private trackLatencyProbe(deviceName: string, data: any, startedAt: number) {
    if (!deviceName) return;
    const keys = this.extractMonitorPayloadKeys(data);
    const wildcard = !keys || keys.length === 0;
    const probes = (this.latencyProbes[deviceName] || [])
      .filter(probe => startedAt - probe.startedAt <= this.latencyProbeTtlMs)
      .filter(probe => {
        if (wildcard || probe.wildcard) return false;
        return !probe.keys.some(key => keys!.indexOf(key) >= 0);
      });
    probes.push({
      startedAt,
      keys: keys || [],
      wildcard
    });
    this.latencyProbes[deviceName] = probes.slice(-24);
  }

  private consumeLatencyProbe(deviceName: string, data: any, receivedAt: number): number | null {
    const probes = (this.latencyProbes[deviceName] || [])
      .filter(probe => receivedAt - probe.startedAt <= this.latencyProbeTtlMs);
    if (probes.length === 0) {
      delete this.latencyProbes[deviceName];
      return null;
    }

    const receivedKeys = this.extractMonitorPayloadKeys(data);
    const matches = (probe: DebugLatencyProbe) => {
      if (probe.wildcard || !receivedKeys || receivedKeys.length === 0) return true;
      return probe.keys.some(key => receivedKeys.indexOf(key) >= 0);
    };
    const matched = probes.filter(matches);
    this.latencyProbes[deviceName] = probes.filter(probe => !matches(probe));
    if (this.latencyProbes[deviceName].length === 0) delete this.latencyProbes[deviceName];
    if (matched.length === 0) return null;

    const startedAt = Math.min(...matched.map(probe => probe.startedAt));
    return Math.max(0, Math.round(receivedAt - startedAt));
  }

  private isFeedbackMessage(message: any): boolean {
    if (message?.type == 'receive') return true;
    return typeof message?.data === 'string' && message.data.indexOf('[设备反馈]') >= 0;
  }

  private insertLatency(text: string, latencyMs: number | null): string {
    if (latencyMs == null) return text;
    const marker = '[设备反馈]';
    const markerIndex = text.indexOf(marker);
    if (markerIndex < 0) return text;
    const insertAt = markerIndex + marker.length;
    const latency = `<span class="debug-latency">[延迟 ${latencyMs} ms]</span>`;
    return `${text.slice(0, insertAt)} ${latency}${text.slice(insertAt)}`;
  }

  private extractMonitorPayloadKeys(data: any): string[] | null {
    let payload = data;
    if (typeof data === 'string') {
      const start = data.indexOf('{');
      const end = data.lastIndexOf('}');
      if (start < 0 || end < start) return null;
      try {
        payload = JSON.parse(data.slice(start, end + 1));
      } catch (error) {
        return null;
      }
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    return Object.keys(payload).filter(key => (
      key !== 'get' && key !== 'rt' && key !== 'tlv' && key !== 'c'
    ));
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
