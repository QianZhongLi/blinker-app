import { Component, ViewChild } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Observable, Subscription } from 'rxjs';
import { DataService } from 'src/app/core/services/data.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { NoticeService } from 'src/app/core/services/notice.service';
import { IeconfigComponent } from 'src/app/device/layouter2/ieconfig/ieconfig.component';


@Component({
  selector: 'page-device-ieconfig',
  templateUrl: 'device-ieconfig.html',
  styleUrls: ['device-ieconfig.scss']
})
export class DeviceIeconfigPage {
  id;
  device;
  activeSection: 'transfer' | 'recommended' | 'ai' = 'transfer';
  private loaderSub: Subscription;
  private querySub: Subscription;
  @ViewChild(IeconfigComponent) ieconfigComponent: IeconfigComponent;

  constructor(
    private activatedRoute: ActivatedRoute,
    private dataService: DataService,
    public deviceService: DeviceService,
    private noticeService: NoticeService
  ) { }

  ngOnInit(): void {
    this.id = this.activatedRoute.snapshot.params['id'];
    this.querySub = this.activatedRoute.queryParamMap.subscribe(params => {
      const section = params.get('section');
      if (section === 'recommended' || section === 'ai' || section === 'transfer') {
        this.activeSection = section;
      }
    });
    this.loaderSub = this.dataService.userDataLoader.subscribe(loaded => {
      if (loaded) void this.bindDevice();
    });
    void this.bindDevice();
  }

  ngOnDestroy(): void {
    if (this.loaderSub) this.loaderSub.unsubscribe();
    if (this.querySub) this.querySub.unsubscribe();
  }

  async changeSection(section: 'transfer' | 'recommended' | 'ai') {
    if (section === this.activeSection) return;
    if (this.activeSection === 'transfer' && this.ieconfigComponent?.isChanged) {
      const mayLeave = await this.noticeService.confirmUnsavedChanges(
        () => this.ieconfigComponent.importData(true)
      );
      if (!mayLeave) return;
    }
    this.activeSection = section;
  }

  canDeactivate(): Observable<boolean> | Promise<boolean> | boolean {
    if (!this.ieconfigComponent?.isChanged) return true;
    return this.noticeService.confirmUnsavedChanges(() => this.ieconfigComponent.importData(true));
  }

  private async bindDevice() {
    const device = this.dataService.device?.dict?.[this.id];
    if (!device) return;
    const loadedConfig = await this.deviceService.loadDeviceConfig(device);
    if (loadedConfig && typeof loadedConfig === 'object') {
      Object.assign(device.config, loadedConfig);
    }
    this.device = device;
  }

}
