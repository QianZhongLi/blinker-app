import { Component, Input, ViewChild, ElementRef, ChangeDetectorRef, Renderer2 } from '@angular/core';
import { Layouter2Widget } from '../config';
import { ModalController } from '@ionic/angular';
import { DebugComponent } from 'src/app/debug/debug.component';
import { DebugService } from 'src/app/debug/debug.service';
import { DeviceService } from 'src/app/core/services/device.service';

@Component({
  selector: 'widget-debug',
  templateUrl: 'widget-debug.html',
  styleUrls: ['widget-debug.scss']
})
export class WidgetDebugComponent implements Layouter2Widget {
  debugServiceSubject;
  @Input() device;
  @Input() widget;
  @Input() lstyle = 0;
  @Input() key;
  @Input() mode = 0;

  oldDataLength = 0;

  get data() {
    return this.debugService.dataList[this.device.deviceName]
  }

  get autoScroll() {
    return this.debugService.autoScroll;
  }

  get showTimestamp() {
    return this.debugService.showTimestamp;
  }

  @ViewChild("scrollContainer", { read: ElementRef, static: true }) scrollContainer: ElementRef;

  constructor(
    public changeDetectorRef: ChangeDetectorRef,
    public renderer: Renderer2,
    public debugService: DebugService,
    private modalCtrl: ModalController,
    private deviceService: DeviceService
  ) { }

  ngAfterViewInit() {
    this.debugServiceSubject = this.debugService.state.subscribe(() => {
      if (this.autoScroll) {
        setTimeout(() => {
          this.scrollToBottom();
        }, 50);
      }
    })
  }

  ngOnDestroy() {
    this.debugServiceSubject.unsubscribe();
  }

  scrollToBottom() {
    this.scrollContainer.nativeElement.scrollTop = this.scrollContainer.nativeElement.scrollHeight;
  }

  sync(event?: Event) {
    event?.stopPropagation();
    this.deviceService.sendData(this.device, `{"get":"state"}`);
  }

  clear(event?: Event) {
    event?.stopPropagation();
    this.debugService.clean(this.device);
  }

  toggleAutoScroll(event?: Event) {
    event?.stopPropagation();
    this.debugService.setAutoScroll(!this.autoScroll);
    if (this.autoScroll) {
      setTimeout(() => this.scrollToBottom(), 0);
    }
  }

  toggleTimestamp(event?: Event) {
    event?.stopPropagation();
    this.debugService.setShowTimestamp(!this.showTimestamp);
  }

  onScroll() {
    const element = this.scrollContainer.nativeElement;
    if (this.isNearBottom(element)) {
      this.debugService.setAutoScroll(true);
    } else if (this.autoScroll) {
      this.debugService.setAutoScroll(false);
    }
  }

  onWheel(event: WheelEvent) {
    const element = this.scrollContainer.nativeElement;
    if (element.scrollHeight <= element.clientHeight) return;

    const before = element.scrollTop;
    element.scrollTop += event.deltaY;
    if (element.scrollTop != before) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  stopScrollEvent(event: Event) {
    event.stopPropagation();
  }

  private isNearBottom(element: HTMLElement): boolean {
    return element.scrollHeight - element.scrollTop - element.clientHeight < 12;
  }

  async openDebugModal(event?: Event) {
    event?.stopPropagation();
    const modal = await this.modalCtrl.create({
      component: DebugComponent,
      componentProps: {
        'device': this.device,
        'mode': this.mode
      }
    });
    modal.present();
  }

  async copy(event?: Event) {
    event?.stopPropagation();
    const text = this.debugService.getPlainText(this.device, this.showTimestamp);
    if (!text) return;

    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return;
      }
    } catch (error) {
      console.warn('copy monitor text failed', error);
    }

    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'readonly');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
  }

}
