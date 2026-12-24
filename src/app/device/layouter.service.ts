import { Injectable } from '@angular/core';
import { Mode } from './layouter2/layouter2-mode';
import { Subject } from 'rxjs';

@Injectable({
  providedIn: 'root'
})
export class LayouterService {
  action: Subject<any> = new Subject;
  mode = Mode.Default;
  gridLength;
  gridMargin;
  private activeDeviceName = '';
  private activeDeviceOwner: any = null;

  updateConfig = new Subject();

  constructor(
  ) { }

  init() {

  }

  setActiveDevice(deviceOrName: any, owner: any = null) {
    this.activeDeviceName = typeof deviceOrName === 'string'
      ? deviceOrName
      : deviceOrName?.deviceName || '';
    this.activeDeviceOwner = owner;
  }

  clearActiveDevice(deviceOrName: any, owner: any = null) {
    if (owner != null && this.activeDeviceOwner !== owner) return;
    const deviceName = typeof deviceOrName === 'string'
      ? deviceOrName
      : deviceOrName?.deviceName || '';
    if (!deviceName || this.activeDeviceName === deviceName) {
      this.activeDeviceName = '';
      this.activeDeviceOwner = null;
    }
  }

  isForDevice(action: any, deviceOrName: any): boolean {
    const deviceName = typeof deviceOrName === 'string'
      ? deviceOrName
      : deviceOrName?.deviceName || '';
    return !action?.deviceName || !deviceName || action.deviceName === deviceName;
  }

  private dispatch(name: string, data?: any, options?: any) {
    this.action.next({
      name,
      data,
      options,
      deviceName: this.activeDeviceName || undefined
    });
  }

  changeWidget() {
    this.dispatch('changeWidget')
  }

  delWidget(widget) {
    this.dispatch('delWidget', widget)
  }

  refreshWidget(widget) {
    this.dispatch('refreshWidget', widget)
  }

  send(data, options?: { realtime?: boolean }) {
    this.dispatch('send', data, options)
  }

  addWidget(data) {
    this.dispatch('addWidget', data)
  }

  changeMode(mode) {
    this.mode = mode
    this.dispatch('changeMode', mode)
  }

  changeBackground(imgData) {
    this.dispatch('changeBackground', imgData)
  }

  cleanWidgets() {
    this.dispatch('cleanWidgets')
  }

  requestSave() {
    this.dispatch('saveLayout')
  }

}
