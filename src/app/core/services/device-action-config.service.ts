import { Injectable } from '@angular/core';
import { Storage } from '@ionic/storage';
import { stringify as zipsonStringify } from 'zipson';
import { BlinkerDevice } from '../model/device.model';

@Injectable({
  providedIn: 'root'
})
export class DeviceActionConfigService {
  constructor(
    private storage: Storage
  ) { }

  getLayouter(device: BlinkerDevice): any {
    if (device?.data?.layouterData && typeof device.data.layouterData === 'object') {
      return this.clone(device.data.layouterData);
    }

    const raw = device?.config?.layouter;
    if (typeof raw === 'string' && raw.length > 0 && raw !== 'null') {
      try {
        return JSON.parse(raw);
      } catch (error) {
        return null;
      }
    }

    return raw && typeof raw === 'object' ? this.clone(raw) : null;
  }

  hasButtonWidgets(device: BlinkerDevice): boolean {
    const layouter = this.getLayouter(device);
    return Array.isArray(layouter?.dashboard)
      && layouter.dashboard.some(widget => widget?.type === 'btn');
  }

  generateActions(layouter: any): Array<{ cmd: Record<string, string>; text: string }> {
    const dashboard = Array.isArray(layouter?.dashboard) ? layouter.dashboard.slice() : [];
    const buttons = dashboard
      .filter(widget => widget?.type === 'btn' && widget?.key)
      .sort((left, right) => {
        const yDiff = Number(left.y || 0) - Number(right.y || 0);
        if (yDiff !== 0) return yDiff;
        return Number(left.x || 0) - Number(right.x || 0);
      });

    const actions: Array<{ cmd: Record<string, string>; text: string }> = [];

    buttons.forEach((widget, index) => {
      const title = this.getButtonTitle(widget, index + 1);

      if (Number(widget.mode || 0) === 1) {
        actions.push({
          cmd: { [widget.key]: 'on' },
          text: `打开${title}`
        });
        actions.push({
          cmd: { [widget.key]: 'off' },
          text: `关闭${title}`
        });
        return;
      }

      const command = widget.custom || widget.cus || 'tap';
      actions.push({
        cmd: { [widget.key]: command },
        text: title
      });
    });

    return actions;
  }

  applyGeneratedActions(layouter: any) {
    const nextLayouter = this.clone(layouter || {});
    nextLayouter.dashboard = Array.isArray(nextLayouter.dashboard) ? nextLayouter.dashboard : [];
    nextLayouter.actions = this.generateActions(nextLayouter);
    return nextLayouter;
  }

  stripActions(layouter: any) {
    const nextLayouter = this.clone(layouter || {});
    delete nextLayouter.actions;
    return nextLayouter;
  }

  async ensureLocalActions(device: BlinkerDevice): Promise<number> {
    const layouter = this.getLayouter(device);
    if (!layouter) return 0;

    const nextLayouter = this.applyGeneratedActions(layouter);
    this.writeLocalLayouter(device, nextLayouter);
    await this.cacheLocalLayouter(device, nextLayouter);
    return nextLayouter.actions.length;
  }

  writeLocalLayouter(device: BlinkerDevice, layouter: any) {
    if (!device || !layouter) return;
    device.data = device.data || {};
    device.data.layouterData = layouter;
    device.config = device.config || {} as any;
    device.config.layouter = JSON.stringify(layouter);
  }

  async cacheLocalLayouter(device: BlinkerDevice, layouter: any) {
    if (!device || !layouter) return;
    const key = this.getDeviceConfigCacheKey(device);
    const cached = await this.storage.get(key).catch(() => ({}));
    await this.storage.set(key, {
      ...(cached || {}),
      layouterZipson: zipsonStringify(layouter)
    });
  }

  private getButtonTitle(widget: any, index: number) {
    const rawTitle = String(widget?.t0 || widget?.tex || widget?.text || '').trim();
    if (rawTitle && !this.isPlaceholderTitle(rawTitle)) {
      return rawTitle;
    }
    return `按钮${index}`;
  }

  private isPlaceholderTitle(title: string) {
    return /^文本\d*$/.test(title)
      || /^按钮\d*$/.test(title) && title === '按钮'
      || title === '点我'
      || title === '点我开关灯';
  }

  private getDeviceConfigCacheKey(device: BlinkerDevice) {
    return `device-config-cache:${device?.deviceName || device?.id || ''}`;
  }

  private clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value == null ? null : value));
  }
}
