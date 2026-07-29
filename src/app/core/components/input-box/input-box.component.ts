import { Component, OnInit } from '@angular/core';
import { ModalController } from '@ionic/angular';
import { DeviceService } from '../../services/device.service';

@Component({
  selector: 'widget-input-sub',
  templateUrl: './input-box.component.html',
  styleUrls: ['./input-box.component.scss'],
})
export class InputBoxComponent implements OnInit {
  sendmess = '';
  device;
  widgetKey = '';
  placeholder = '请输入内容';

  constructor(
    private deviceService:DeviceService,
    private modalCtrl: ModalController
  ) { }

  ngOnInit() {}

  clear() {
  }

  close() {
    this.modalCtrl.dismiss();
  }

  send() {
    if (this.sendmess == null) return;

    const value = String(this.sendmess);
    const payload = this.widgetKey
      ? JSON.stringify({ [this.widgetKey]: value })
      : value;
    this.deviceService.sendData(this.device, payload);
    this.sendmess = '';
  }

}
