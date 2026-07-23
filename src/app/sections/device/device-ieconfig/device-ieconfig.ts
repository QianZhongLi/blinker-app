import { Component, ViewChild } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Observable, of } from 'rxjs';
import { DataService } from 'src/app/core/services/data.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { IeconfigComponent } from 'src/app/device/layouter2/ieconfig/ieconfig.component';


@Component({
  selector: 'page-device-ieconfig',
  templateUrl: 'device-ieconfig.html',
  styleUrls: ['device-ieconfig.scss']
})
export class DeviceIeconfigPage {
  id;
  device;
  @ViewChild(IeconfigComponent) ieconfigComponent: IeconfigComponent;

  constructor(
    private activatedRoute: ActivatedRoute,
    private dataService: DataService,
    public deviceService: DeviceService
  ) { }

  ngOnInit(): void {
    this.id = this.activatedRoute.snapshot.params['id'];
    this.device = this.dataService.device.dict[this.id]
  }

  canDeactivate(): Observable<boolean> | Promise<boolean> | boolean {
    if (!this.ieconfigComponent?.isChanged) return true;
    const shouldSave = window.confirm('界面配置尚未保存，是否保存？\n确定保存并退出，取消放弃保存并退出。');
    if (!shouldSave) return of(true);
    return this.ieconfigComponent.importData(true);
  }

}
