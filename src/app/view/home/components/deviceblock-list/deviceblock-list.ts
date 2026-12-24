import {
  Component,
  Input,
  Output,
  EventEmitter,
  ViewChildren,
  QueryList,
  ElementRef,
} from '@angular/core';
import { UserService } from 'src/app/core/services/user.service';
import { Router } from '@angular/router';
import Sortable from 'sortablejs';
import { DataService } from 'src/app/core/services/data.service';

@Component({
  selector: 'deviceblock-list',
  templateUrl: 'deviceblock-list.html',
  styleUrls: ['deviceblock-list.scss'],
})
export class DeviceblockListComponent {

  @Input() sortableMode = false;
  @Output() swipeEnabled: EventEmitter<boolean> = new EventEmitter();
  @Output() refresherEnabled: EventEmitter<boolean> = new EventEmitter();

  @Input() roomName;

  get deviceDataList() {
    if (typeof this.roomName == 'undefined')
      return this.dataService.device.list;
    return this.dataService.room.dict[this.roomName]
  }

  set deviceDataList(list) {
    if (typeof this.roomName == 'undefined')
      this.dataService.device.list = list;
    else
      this.dataService.room.dict[this.roomName] = list;
  }

  get deviceDataDict() {
    return this.dataService.device.dict
  }

  @ViewChildren("sortbox") sortbox: QueryList<ElementRef>;

  options = {
    delay: 500,
    delayOnTouchOnly: true,
    supportPointer: false,
    forceFallback: true,
    animation: 200,
    touchStartThreshold: 5,
    fallbackTolerance: 4,
    ghostClass: "sghost",
    chosenClass: "schosen",
    dragClass: "sdrag",
    draggable: ".deviceblock",
    filter: '.device-space',
    dataIdAttr: 'data-device-id',
    onChoose: (event: any) => {
      this.swipeEnabled.emit(false);
      this.waitSaveDeviceList();
    },
    onEnd: (event: any) => {
      this.swipeEnabled.emit(true);
      this.saveDeviceList(event);
    },
  }

  constructor(
    private userService: UserService,
    private router: Router,
    private dataService: DataService
  ) {
  }

  ngAfterViewInit() {
    setTimeout(() => {
      this.initSortable();
    }, 1000);
  }

  ngOnDestroy() {
    window.clearTimeout(this.saveDeviceListTimer);
    this.destroySortable();
  }

  sortable;
  initSortable() {
    let box = this.sortbox.first;
    // let box = this.content.getNativeElement()
    if (typeof box == 'undefined') return;
    this.destroySortable();
    // console.log("init Sortablejs");
    this.sortable = new Sortable(box.nativeElement, this.options);
  }

  destroySortable() {
    if (typeof this.sortable == 'undefined') return
    this.sortable.destroy();
    this.sortable = undefined;
  }

  saveDeviceListTimer;
  waitSaveDeviceList() {
    window.clearTimeout(this.saveDeviceListTimer);
  }

  saveDeviceList(event: any) {
    const currentOrder = [...(this.deviceDataList || [])];
    const oldIndex = Number.isInteger(event?.oldDraggableIndex)
      ? event.oldDraggableIndex
      : event?.oldIndex;
    const newIndex = Number.isInteger(event?.newDraggableIndex)
      ? event.newDraggableIndex
      : event?.newIndex;
    if (!Number.isInteger(oldIndex) || !Number.isInteger(newIndex)
      || oldIndex < 0 || oldIndex >= currentOrder.length
      || newIndex < 0 || newIndex >= currentOrder.length) return;

    const nextOrder = currentOrder.slice();
    const movedDevice = nextOrder.splice(oldIndex, 1)[0];
    nextOrder.splice(newIndex, 0, movedDevice);
    this.deviceDataList = nextOrder;
    let userConfig;
    if (typeof this.roomName == 'undefined') {
      userConfig = {
        "deviceList": this.deviceDataList
      }
    } else {
      userConfig = {
        "roomList": this.dataService.room
      }
    }
    this.saveDeviceListTimer = window.setTimeout(() => {
      this.userService.saveUserConfig(userConfig);
    }, 3000)
  }

  gotoDeviceDashboard(deviceId) {
    if (this.sortableMode) return
    this.router.navigate(['/device', deviceId])
  }

  isScrollTop(event) {
    if (event.srcElement.scrollTop == 0) {
      this.refresherEnabled.emit(true)
    } else {
      this.refresherEnabled.emit(false)
    }
  }
}
