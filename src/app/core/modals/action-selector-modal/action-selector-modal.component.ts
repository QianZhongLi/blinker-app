import { Component, EventEmitter, Input, OnInit, Output, SimpleChanges } from '@angular/core';
import { ModalController } from '@ionic/angular';
import { DeviceConfigService } from 'src/app/core/services/device-config.service';

@Component({
  selector: 'blinker-action-selector-modal',
  templateUrl: './action-selector-modal.component.html',
  styleUrls: ['./action-selector-modal.component.scss'],
})
export class ActionSelectorModalComponent implements OnInit {


  @Input() data = '0000000';
  @Output() dataChange = new EventEmitter()

  @Output() done = new EventEmitter()
  @Output() cancel = new EventEmitter()

  @Input() device;
  @Output() updateAct = new EventEmitter;

  selectedItem;

  get deviceConfig() {
    return this.device.config.isDev ? this.deviceConfigService.devDeviceConfig : this.deviceConfigService.deviceConfigs;
  }

  get isDiy() {
    if (this.device.deviceType.indexOf('Diy') > -1)
      return true
    else
      return false
  }

  actions = []
  sliderValues: Record<string, number> = {};

  constructor(
    private modalController: ModalController,
    private deviceConfigService: DeviceConfigService
  ) { }

  ngOnInit(): void {
    if (this.isDiy) {
      let deviceConfig = JSON.parse(this.device.config.layouter)
      if (deviceConfig == null) return;
      if (typeof deviceConfig == 'undefined') return
      if (typeof deviceConfig.actions == 'undefined') return
      this.actions = deviceConfig.actions;
    } else {
      let deviceConfig = this.deviceConfigService.getDeviceConfig(this.device)
      if (typeof deviceConfig.actions == 'undefined') deviceConfig['actions'] = '[]';
      this.actions = JSON.parse(deviceConfig.actions)
    }
    this.actions.forEach(action => {
      if (action?.kind !== 'slider' || !action?.key) return;
      const value = Number(action?.cmd?.[action.key]);
      this.sliderValues[action.key] = Number.isFinite(value)
        ? value
        : Number(action.min || 0);
    });

  }

  updateSelectedAction(event) {
    // console.log(event[0]);
    this.done.emit(event[0])
    this.modalController.dismiss(event[0])
  }

  selectAction(item: any) {
    if (item?.kind === 'slider') return;
    this.updateSelectedAction([item.cmd]);
  }

  selectSliderAction(item: any, event?: Event) {
    event?.stopPropagation();
    const key = String(item?.key || '');
    if (!key) return;
    const min = Number(item?.min);
    const max = Number(item?.max);
    let value = Number(this.sliderValues[key]);
    if (!Number.isFinite(value)) value = Number.isFinite(min) ? min : 0;
    if (Number.isFinite(min)) value = Math.max(min, value);
    if (Number.isFinite(max)) value = Math.min(max, value);
    this.sliderValues[key] = value;
    this.updateSelectedAction([{ [key]: value }]);
  }

  clickConfirm() {
    this.done.emit(this.data)
    this.modalController.dismiss(this.data)
  }

  clickCancel() {
    this.cancel.emit()
    this.modalController.dismiss()
  }
}
