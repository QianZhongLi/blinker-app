import { Component, OnInit } from '@angular/core';
import { widgetList } from '../widgets/config';
import { ActivatedRoute } from '@angular/router';
import { DataService } from 'src/app/core/services/data.service';
import { LayouterService } from '../../layouter.service';

@Component({
  selector: 'widget-listbar',
  templateUrl: './widget-listbar.component.html',
  styleUrls: ['./widget-listbar.component.scss']
})
export class WidgetListbarComponent implements OnInit {

  id;
  device;
  draggingList = false;
  private dragStartX = 0;
  private dragStartScrollLeft = 0;
  private dragMoved = false;

  get widgetList() {
    return widgetList
  }

  constructor(
    private activatedRoute: ActivatedRoute,
    private dataService: DataService,
    private LayouterService: LayouterService
  ) { }

  ngOnInit(): void {
    this.id = this.activatedRoute.snapshot.params['id'];
    this.device = this.dataService.device.dict[this.id]
  }

  addWidget(type) {
    if (this.dragMoved) {
      return;
    }
    this.LayouterService.addWidget(type)
  }

  onBarWheel(event: WheelEvent) {
    const bar = event.currentTarget as HTMLElement;
    if (!bar || bar.scrollWidth <= bar.clientWidth) {
      return;
    }

    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    const before = bar.scrollLeft;
    bar.scrollLeft += delta;

    if (bar.scrollLeft !== before) {
      event.preventDefault();
    }
  }

  onBarMouseDown(event: MouseEvent) {
    if (event.button !== 0) {
      return;
    }

    const bar = event.currentTarget as HTMLElement;
    this.draggingList = true;
    this.dragMoved = false;
    this.dragStartX = event.clientX;
    this.dragStartScrollLeft = bar.scrollLeft;
  }

  onBarMouseMove(event: MouseEvent) {
    if (!this.draggingList) {
      return;
    }

    const bar = event.currentTarget as HTMLElement;
    const deltaX = event.clientX - this.dragStartX;
    if (Math.abs(deltaX) > 4) {
      this.dragMoved = true;
    }

    bar.scrollLeft = this.dragStartScrollLeft - deltaX;
    if (this.dragMoved) {
      event.preventDefault();
    }
  }

  onBarMouseUp() {
    if (this.draggingList && this.dragMoved) {
      setTimeout(() => this.dragMoved = false, 0);
    }
    this.draggingList = false;
  }

}
