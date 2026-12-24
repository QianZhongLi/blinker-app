import { Injectable } from '@angular/core';
import { BLINKER_DEMO_ENABLED, BLINKER_DEMO_SCREENSHOT } from './demo-mode';
import { parseLayouterConfigText } from '../functions/layouter-config-codec';

@Injectable({ providedIn: 'root' })
export class DemoDeviceService {
  readonly enabled = BLINKER_DEMO_ENABLED;
  readonly screenshot = BLINKER_DEMO_SCREENSHOT;
  readonly onlineText = BLINKER_DEMO_SCREENSHOT ? '\u5728\u7ebf' : '\u6a21\u62df\u5728\u7ebf';

  markOnline(device: any, emit = false): boolean {
    if (!this.enabled || !device) return false;
    device.data = device.data || {};
    device.data.simulated = true;
    device.data.enable = true;
    device.data.state = device.config?.mode === 'ble' ? 'connected' : 'online';
    device.state = 'online';
    if (emit) device.subject?.next({ key: 'loaded', simulated: true });
    return true;
  }

  echo(device: any, message: any): boolean {
    if (!this.enabled || !device || device.config?.disabled) return false;
    let payload = message;
    try {
      if (typeof payload === 'string') payload = JSON.parse(payload);
    } catch (_) {
      return false;
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
    // Device settings, protocol control, OTA and arbitrary debug text are not
    // simulated as successes. Only data commands/queries reach the local echo.
    const reserved = ['__proto__', 'constructor', 'prototype', 'config', 'deviceName',
      'deviceType', 'state', 'onlineStatus', 'enable', 'simulated', 'set', 'tlv', 'c'];
    const keys = Object.keys(payload);
    if (keys.some(key => reserved.indexOf(key) >= 0)) return false;
    const dataKeys = keys.filter(key => key !== 'get' && key !== 'rt');
    const layouter = this.getLayouter(device);
    this.markOnline(device);
    dataKeys.forEach(key => {
      let value = JSON.parse(JSON.stringify(payload[key]));
      const widget = layouter?.dashboard?.find(item => item.key === key);
      if (value === null || typeof value !== 'object') {
        if (key !== 'switch' && widget?.type === 'btn') value = { swi: value };
        if (widget && ['ran', 'range', 'slider'].indexOf(widget.type) >= 0) value = { val: Number(value) };
      }
      device.data[key] = value && typeof value === 'object' && !Array.isArray(value)
        ? { ...(typeof device.data[key] === 'object' ? device.data[key] : {}), ...value }
        : value;
    });
    device.data.demoLastCommand = { payload, simulated: true, at: Date.now() };
    device.subject?.next({ key: 'loaded', dataKeys, simulated: true });
    return true;
  }

  getLayouter(device: any): any {
    if (device?.data?.layouterData) return device.data.layouterData;
    try {
      const raw = device?.config?.layouter;
      return raw ? parseLayouterConfigText(typeof raw === 'string' ? raw : JSON.stringify(raw)).data : null;
    } catch (_) { return null; }
  }

  saveConfig(device: any, config: any): boolean {
    if (!this.enabled || !device) return false;
    const copy = JSON.parse(JSON.stringify(config || {}));
    device.config = { ...(device.config || {}), ...copy };
    if (Object.prototype.hasOwnProperty.call(copy, 'layouter')) {
      device.data = device.data || {};
      delete device.data.layouterData;
      device.data.layouterData = this.getLayouter(device);
    }
    this.markOnline(device, true);
    return true;
  }
}
