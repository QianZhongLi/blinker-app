import { Component, Input } from '@angular/core';
import { Layouter2Widget } from '../config';
import { ModalController } from '@ionic/angular';
import { InputBoxComponent } from 'src/app/core/components/input-box/input-box.component';
import { LayouterService } from '../../../layouter.service';

@Component({
  selector: 'widget-input',
  templateUrl: 'widget-input.html',
  styleUrls: ['widget-input.scss']
})
export class WidgetInputComponent implements Layouter2Widget {

  @Input() widget;
  @Input() device;

  get key() {
    return this.widget.key;
  }

  get t0() {
    return this.getValue(['tex','t0'])
  }

  get t1() {
    return this.getValue(['tex1','t1'])
  }

  get ico() {
    return this.getValue(['ico','icon'])
  }

  get color() {
    return this.getValue(['clr','col','color'])
  }

  get displayValue() {
    const value = this.device?.data?.[this.key];
    if (value != null && typeof value !== 'object') {
      return String(value);
    }
    const label = String(this.t0 || '').trim();
    return label && !/^输入\d+$/.test(label) ? label : '';
  }

  get inputMode() {
    return this.widget?.inputMode || 'text';
  }

  get numericValue() {
    const deviceValue = this.device?.data?.[this.key];
    const raw = deviceValue && typeof deviceValue === 'object'
      ? (deviceValue.val ?? deviceValue.value)
      : deviceValue;
    const value = Number(raw ?? this.widget?.value ?? 0);
    return Number.isFinite(value) ? value : 0;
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

  sendmess;

  constructor(
    private modalCtrl: ModalController,
    private layouterService: LayouterService
  ) {}


  send() {
    this.showInputModal();
  }

  async showInputModal() {
    const modal = await this.modalCtrl.create({
      component: InputBoxComponent,
      backdropDismiss: false,
      componentProps: {
        device: this.device,
        widgetKey: this.key,
        placeholder: this.t0 || '请输入内容'
      }
    });
    await modal.present();
  }

  adjustValue(direction: number) {
    const step = Math.max(0.000001, Number(this.widget?.step) || 1);
    this.sendNumericValue(this.numericValue + direction * step);
  }

  onNumberInput(event: Event) {
    const input = event.target as HTMLInputElement;
    this.sendNumericValue(Number(input.value));
  }

  private sendNumericValue(value: number) {
    if (!Number.isFinite(value)) return;
    const min = Number(this.widget?.min);
    const max = Number(this.widget?.max);
    let next = value;
    if (Number.isFinite(min)) next = Math.max(min, next);
    if (Number.isFinite(max)) next = Math.min(max, next);
    this.widget.value = next;
    this.layouterService.send(`${JSON.stringify({ [this.key]: next })}\n`);
  }

}
