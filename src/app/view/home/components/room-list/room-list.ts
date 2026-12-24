import { Component, EventEmitter, Output, Input, ViewChild, ElementRef, OnDestroy } from '@angular/core';
import { DataService } from 'src/app/core/services/data.service';
import { Subscription } from 'rxjs';


@Component({
  selector: 'room-list',
  templateUrl: 'room-list.html',
  styleUrls: ['room-list.scss']
})
export class RoomListComponent implements OnDestroy {

  _roomid = -1;
  @Input()
  set roomid(roomid) {
    this._roomid = roomid
  };
  get roomid() {
    return this._roomid;
  }

  get roomDataList() {
    return this.dataService.room.list
  }

  loaded = false;
  private initSubscription?: Subscription;

  @Output() roomidChange: EventEmitter<number> = new EventEmitter<number>();
  // @Output() refresherEnabled: EventEmitter<boolean> = new EventEmitter<boolean>();

  @ViewChild('roombox',{ read: ElementRef, static: true }) roombox: ElementRef;

  constructor(
    private dataService: DataService
  ) {
  }

  ngOnInit(): void {
    this.initSubscription = this.dataService.initCompleted.subscribe(loaded => {
      if (loaded) {
        this.loaded = loaded
      }
    })
  }

  ngOnDestroy(): void {
    this.initSubscription?.unsubscribe();
  }

  selectRoom(index) {
    this.roomid = index;
    this.roomidChange.emit(index);
  }

}
