import { Component, ViewChild } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Observable, of, Subscription } from 'rxjs';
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
  private loaderSub: Subscription;
  @ViewChild(IeconfigComponent) ieconfigComponent: IeconfigComponent;

  constructor(
    private activatedRoute: ActivatedRoute,
    private dataService: DataService,
    public deviceService: DeviceService
  ) { }

  ngOnInit(): void {
    this.id = this.activatedRoute.snapshot.params['id'];
    this.loaderSub = this.dataService.userDataLoader.subscribe(loaded => {
      if (loaded) this.bindDevice();
    });
    this.bindDevice();
  }

  ngOnDestroy(): void {
    if (this.loaderSub) this.loaderSub.unsubscribe();
  }

  canDeactivate(): Observable<boolean> | Promise<boolean> | boolean {
    if (!this.ieconfigComponent?.isChanged) return true;
    const shouldSave = window.confirm('是否保存？');
    if (shouldSave) return this.ieconfigComponent.importData(true);
    return of(window.confirm('确认丢弃未保存的修改？'));
  }

  private bindDevice() {
    const device = this.dataService.device.dict[this.id];
    if (device) this.device = device;
  }

}
