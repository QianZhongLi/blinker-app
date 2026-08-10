import { Component, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { DevcenterService } from '../../devcenter.service';
import { Observable } from 'rxjs';
import { Device } from 'src/app/core/model/device.model';
import { LayouterService } from 'src/app/device/layouter.service';
import { Mode } from 'src/app/device/layouter2/layouter2-mode';
import { NoticeService } from 'src/app/core/services/notice.service';

@Component({
  selector: 'prodevice-editlayouter',
  templateUrl: './editlayouter.page.html',
  styleUrls: ['./editlayouter.page.scss'],
})
export class EditlayouterPage implements OnInit {
  deviceType = '';
  device = new Device;
  editMode = false;

  showLayouter = false;
  layouterData;

  constructor(
    private devcenterService: DevcenterService,
    private activatedRoute: ActivatedRoute,
    private LayouterService: LayouterService,
    private noticeService: NoticeService
  ) { }

  ngOnInit() {
    this.deviceType = this.activatedRoute.snapshot.params['deviceType'];
    this.device.deviceName = '????????????????????????'
    this.device.deviceType = this.deviceType;
    this.device.config = {
      broker: 'local',
      mode: 'test',
      layouter: null
    }
    this.device.data = {

    }
    this.devcenterService.getProDeviceLayouter(this.deviceType)
      .then(data => {
        // this.device.config.layouter = data;
        this.layouterData = data;
        this.showLayouter = true;
      })


  }

  lock() {
    this.LayouterService.changeMode(Mode.Default)
    this.editMode = false;
    this.saveLayouterData();
  }

  saveLayouterData(): Promise<boolean> {
    let data = JSON.stringify(this.device.data['layouterData']);
    let layouterConfig = {
      "layouter": data
    }
    return this.devcenterService.setProDeviceConfig(this.deviceType, layouterConfig)
      .then(result => {
        if (result) this.editMode = false;
        return !!result;
      });
  }

  unlock() {
    this.LayouterService.changeMode(Mode.Edit)
    this.editMode = true;
  }

  editBackground() {
    this.LayouterService.changeMode(Mode.EditBackground)
  }

  async cleanWidgets() {
    this.LayouterService.cleanWidgets()
  }

  canDeactivate(): Observable<boolean> | Promise<boolean> | boolean {
    if (!this.editMode) return true;
    return this.confirm();
  }

  confirm(message?: string): Observable<boolean> | Promise<boolean> {
    return this.noticeService.confirmUnsavedChanges(() => this.saveLayouterData());
  };

  gotoIeConfig() {

  }

}
