import { Component, Input, ViewChild, ElementRef, ChangeDetectorRef, Renderer2 } from '@angular/core';
import { Layouter2Widget } from '../config';
import { ModalController } from '@ionic/angular';
import { DebugComponent } from 'src/app/debug/debug.component';
import { DebugService } from 'src/app/debug/debug.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { TrafficStatisticsComponent } from 'src/app/debug/traffic-statistics.component';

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
  private wheelListener: (event: WheelEvent) => void;
  private touchListener: (event: TouchEvent) => void;
  private destroyed = false;

  get data() {
    return this.debugService.dataList[this.device.deviceName]
  }

  get autoScroll() {
    return this.debugService.autoScroll;
  }

  get showTimestamp() {
    return this.debugService.showTimestamp;
  }

  get showLatency() {
    return this.debugService.showLatency;
  }

  get switch() {
    return this.device?.data?.switch == 'on';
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
    this.debugService.setAutoScroll(true);
    this.installScrollHandlers();
    this.debugServiceSubject = this.debugService.state.subscribe((event: any) => {
      if (event?.deviceName && event.deviceName !== this.device?.deviceName) return;
      if (this.autoScroll) {
        setTimeout(() => {
          if (this.destroyed) return;
          this.scrollToBottom();
        }, 50);
      }
    })
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.debugServiceSubject?.unsubscribe();
    this.removeScrollHandlers();
  }

  scrollToBottom() {
    this.scrollContainer.nativeElement.scrollTop = this.scrollContainer.nativeElement.scrollHeight;
  }

  sync(event?: Event) {
    event?.stopPropagation();
    this.deviceService.queryDevice(this.device, 'control');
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

  toggleLatency(event?: Event) {
    event?.stopPropagation();
    this.debugService.setShowLatency(!this.showLatency);
  }

  onScroll() {
    const element = this.scrollContainer.nativeElement;
    if (this.isNearBottom(element)) {
      this.debugService.setAutoScroll(true);
    } else if (this.autoScroll) {
      this.debugService.setAutoScroll(false);
    }
  }

  private isNearBottom(element: HTMLElement): boolean {
    return element.scrollHeight - element.scrollTop - element.clientHeight < 12;
  }

  private installScrollHandlers() {
    const element = this.scrollContainer?.nativeElement as HTMLElement;
    if (!element) return;
    this.wheelListener = (event: WheelEvent) => {
      if (element.scrollHeight <= element.clientHeight) return;
      const before = element.scrollTop;
      element.scrollTop += event.deltaY;
      if (element.scrollTop !== before) {
        event.stopImmediatePropagation();
        event.preventDefault();
      }
    };
    this.touchListener = (event: TouchEvent) => event.stopImmediatePropagation();
    element.addEventListener('wheel', this.wheelListener, { passive: false });
    element.addEventListener('touchstart', this.touchListener, { passive: true });
    element.addEventListener('touchmove', this.touchListener, { passive: true });
  }

  private removeScrollHandlers() {
    const element = this.scrollContainer?.nativeElement as HTMLElement;
    if (!element) return;
    if (this.wheelListener) element.removeEventListener('wheel', this.wheelListener);
    if (this.touchListener) {
      element.removeEventListener('touchstart', this.touchListener);
      element.removeEventListener('touchmove', this.touchListener);
    }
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

  async openTrafficStatistics(event?: Event) {
    event?.stopPropagation();
    const modal = await this.modalCtrl.create({
      component: TrafficStatisticsComponent
    });
    await modal.present();
  }

  tapSwitch(event?: Event) {
    event?.stopPropagation();
    if (this.device?.config?.mode != 'mqtt') return;
    const next = this.device?.data?.switch == 'on' ? 'off' : 'on';
    this.deviceService.pubMessage(this.device, JSON.stringify({ switch: next }));
  }

  async copy(event?: Event) {
    event?.stopPropagation();
    const text = this.debugService.getPlainText(this.device, this.showTimestamp, this.showLatency);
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
