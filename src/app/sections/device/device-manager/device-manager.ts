import { Component } from '@angular/core';
import { DataService } from 'src/app/core/services/data.service';
import { DeviceService } from 'src/app/core/services/device.service';


@Component({
  selector: 'page-device-manager',
  templateUrl: 'device-manager.html',
  styleUrls: ['device-manager.scss']
})
export class DeviceManagerPage {

  loaded = false;

  get deviceDataList() {
    return this.dataService.device.list
  }

  get deviceDataDict() {
    return this.dataService.device.dict
  }

  constructor(
    private dataService: DataService,
    public deviceService: DeviceService,
  ) { }


  ngOnInit(): void {
    this.dataService.userDataLoader.subscribe(loaded => {
      if (loaded) this.loaded = loaded
    })
  }
}
