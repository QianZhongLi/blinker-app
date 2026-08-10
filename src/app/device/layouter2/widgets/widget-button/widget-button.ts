import { Component, Input, ElementRef, ViewChild, Renderer2, Injectable } from '@angular/core';
import { Layouter2Widget } from '../config';
import { NativeService } from 'src/app/core/services/native.service';
import { LayouterService } from '../../../layouter.service';
import { Router } from '@angular/router';
import { deviceName12 } from 'src/app/core/functions/func';



@Component({
  selector: 'widget-button',
  templateUrl: 'widget-button.html',
  styleUrls: ['widget-button.scss']
})
export class WidgetButtonComponent implements Layouter2Widget {

  @Input() device;
  @Input() widget;

  get key() {
    return this.widget.key;
  }

  get t0() {
    return this.getValue(['tex', 't0', 'text'])
  }

  get ico() {
    return this.getValue(['ico', 'icon'])
  }

  get color() {
    return this.getValue(['clr', 'col', 'color'])
  }

  get state() {
    return this.normalizeState(this.readStateValue())
  }

  get mode() {
    return this.getValue(['mode'])
  }

  get custom() {
    return this.getValue(['cus', 'custom'])
  }

  get special() {
    return this.widget?.special || '';
  }

  getValue(valueKeys: string[]): any {
    for (let valueKey of valueKeys) {
      if (typeof this.device.data[this.key] != 'undefined')
        if (typeof this.device.data[this.key][valueKey] != 'undefined')
          return this.device.data[this.key][valueKey]
      if (typeof this.widget[valueKey] != 'undefined')
        return this.widget[valueKey]
    };
    return
  }

  readStateValue(): any {
    const deviceData = this.device && this.device.data ? this.device.data[this.key] : undefined;
    if (typeof deviceData == 'string' || typeof deviceData == 'number' || typeof deviceData == 'boolean') {
      return deviceData;
    }

    if (deviceData && typeof deviceData == 'object') {
      for (let valueKey of ['swi', 'switch', 'state', 'value', 'val']) {
        if (typeof deviceData[valueKey] != 'undefined') {
          return deviceData[valueKey];
        }
      }
    }

    for (let valueKey of ['swi', 'switch', 'state']) {
      if (typeof this.widget[valueKey] != 'undefined') {
        return this.widget[valueKey];
      }
    }

    return undefined;
  }

  normalizeState(value: any): string {
    if (typeof value == 'boolean') {
      return value ? 'on' : 'off';
    }

    if (typeof value == 'number') {
      return value == 1 ? 'on' : 'off';
    }

    if (typeof value == 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized == 'on' || normalized == 'true' || normalized == '1') return 'on';
      if (normalized == 'off' || normalized == 'false' || normalized == '0') return 'off';
      return normalized;
    }

    return 'off';
  }

  _lstyle
  @Input()
  set lstyle(lstyle) {
    this._lstyle = lstyle
  }
  get lstyle() {
    if (typeof this._lstyle != 'undefined')
      return this._lstyle
    if (typeof this.widget.lstyle != 'undefined')
      return this.widget.lstyle
    return 0;
  }

  pressed = false;
  private lastHammerTapAt = 0;

  @ViewChild("button", { read: ElementRef, static: true }) button: ElementRef;

  constructor(
    public render: Renderer2,
    private nativeService: NativeService,
    private LayouterService: LayouterService,
    private router: Router
  ) { }

  ngAfterViewInit() {
    this.listenGesture();
  }

  ngOnDestroy() {
    this.unlistenGesture();
  }

  mouseupEvent;
  touchendEvent;
  listenGesture() {
    // 修复手指移动后无法触发pressup的问题
    this.mouseupEvent = this.render.listen(this.button.nativeElement, 'mouseup', e => this.pressup(e));
    this.touchendEvent = this.render.listen(this.button.nativeElement, 'touchend', e => this.pressup(e));
  }

  unlistenGesture() {
    this.mouseupEvent();
    this.touchendEvent();
  }

  press(event) {
    if (this.special === 'timer' || this.special === 'refresh') return;
    this.pressed = true;
    let data = `{"${this.key}":"press"}\n`;
    this.LayouterService.send(data + '\n')
  }

  pressup(event) {
    if (this.special === 'timer' || this.special === 'refresh') return;
    if (this.pressed) {
      this.pressed = false;
      let data = `{"${this.key}":"pressup"}\n`;
      this.LayouterService.send(data + '\n')
    }
  }

  tap(event) {
    this.lastHammerTapAt = Date.now();
    this.sendTapCommand();
  }

  click(event) {
    if (Date.now() - this.lastHammerTapAt < 700) return;
    this.sendTapCommand();
  }

  private sendTapCommand() {
    if (this.special === 'timer') {
      if (this.device?.config?.mode !== 'test') {
        this.router.navigate(['timer', deviceName12(this.device.deviceName)]);
      }
      return;
    }
    let data;
    if (this.mode == 0) {
      data = `{"${this.key}":"tap"}`;
    } else if (this.mode == 1) {
      data = (this.state == 'on') ? `{"${this.key}":"off"}` : `{"${this.key}":"on"}`;
    } else if (this.mode == 2) {
      data = `{"${this.key}":"${this.custom}"}`;
    }
    this.LayouterService.send(data + '\n')
    // this.nativeService.vibrate();
  }

}
