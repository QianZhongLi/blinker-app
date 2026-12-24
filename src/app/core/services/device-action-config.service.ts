import { Injectable } from '@angular/core';
import { Storage } from '@ionic/storage';
import { stringify as zipsonStringify } from 'zipson';
import { BlinkerDevice } from '../model/device.model';
import { BLINKER_DEMO_ENABLED } from './demo-mode';

export interface LocalDeviceAction {
  cmd: Record<string, string>;
  text: string;
  kind?: 'slider';
  key?: string;
  min?: number;
  max?: number;
  step?: number;
}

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
    return this.hasSchedulableWidgets(device);
  }

  hasSchedulableWidgets(device: BlinkerDevice): boolean {
    const layouter = this.getLayouter(device);
    return Array.isArray(layouter?.dashboard)
      && layouter.dashboard.some(widget => this.isButtonWidget(widget) || this.isSliderWidget(widget));
  }

  generateActions(layouter: any): LocalDeviceAction[] {
    const dashboard = Array.isArray(layouter?.dashboard) ? layouter.dashboard.slice() : [];
    const widgets = dashboard
      .filter(widget => (this.isButtonWidget(widget) || this.isSliderWidget(widget)) && widget?.key)
      .sort((left, right) => {
        const yDiff = Number(left.y || 0) - Number(right.y || 0);
        if (yDiff !== 0) return yDiff;
        return Number(left.x || 0) - Number(right.x || 0);
      });

    const actions: LocalDeviceAction[] = [];

    widgets.forEach((widget, index) => {
      if (this.isSliderWidget(widget)) {
        const title = this.getSliderTitle(widget, index + 1);
        const min = this.normalizeSliderValue(widget?.min, 0);
        const max = this.normalizeSliderValue(widget?.max, 100);
        const step = Math.max(0.001, this.normalizeSliderValue(widget?.step, 1));
        const value = Math.min(max, Math.max(min, this.normalizeSliderValue(widget?.val, min)));

        actions.push({
          cmd: { [widget.key]: String(value) },
          text: `设置${title}`,
          kind: 'slider',
          key: widget.key,
          min,
          max,
          step
        });
        return;
      }

      const title = this.getButtonTitle(widget, index + 1);

      if (Number(widget.mode || 0) === 1) {
        actions.push({
          cmd: { [widget.key]: 'on' },
          text: `打开${widget.key}${title}`
        });
        actions.push({
          cmd: { [widget.key]: 'off' },
          text: `关闭${widget.key}${title}`
        });
        return;
      }

      const command = widget.custom || widget.cus || 'tap';
      actions.push({
        cmd: { [widget.key]: command },
        text: `${widget.key}${title}`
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
    if (BLINKER_DEMO_ENABLED) return;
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

  private getSliderTitle(widget: any, index: number) {
    const rawTitle = String(widget?.t0 || widget?.tex || widget?.text || '').trim();
    if (rawTitle && !this.isPlaceholderTitle(rawTitle)) {
      return rawTitle;
    }
    return `滑块${index}`;
  }

  private normalizeSliderValue(value: any, fallback: number) {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return num;
  }

  private isButtonWidget(widget: any) {
    return widget?.type === 'btn';
  }

  private isSliderWidget(widget: any) {
    return widget?.type === 'ran' || widget?.type === 'slider' || widget?.type === 'range';
  }

  private isPlaceholderTitle(title: string) {
    return /^文本\d*$/.test(title)
      || /^按钮\d*$/.test(title) && title === '按钮'
      || title === '滑动条'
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
