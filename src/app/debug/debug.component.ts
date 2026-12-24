import { Component, Input, ViewChild, ElementRef, ChangeDetectorRef, Renderer2 } from '@angular/core';
import { ModalController } from '@ionic/angular';
import { DebugService } from './debug.service';
import { DeviceService } from '../core/services/device.service';
import { NativeService } from '../core/services/native.service';
import { TrafficStatisticsComponent } from './traffic-statistics.component';

@Component({
  selector: 'app-debug',
  templateUrl: './debug.component.html',
  styleUrls: ['./debug.component.scss'],
})
export class DebugComponent {

  @Input() device;
  @Input() mode;

  sendmess = '';
  listenKeyboardShow;
  listenKeyboardHide;
  boxHeight = '';

  oldDataLength = 0;
  debugServiceSubject;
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
    if (typeof this.device == 'undefined')
      return
    if (this.device.data.switch == 'on')
      return true
    else
      return false
  }

  @ViewChild("scrollContainer", { read: ElementRef, static: true }) scrollContainer: ElementRef;
  @ViewChild('box', { read: ElementRef, static: true }) box: ElementRef;
  @ViewChild('myInput', { read: ElementRef, static: true }) myInput: ElementRef;

  constructor(
    public changeDetectorRef: ChangeDetectorRef,
    public renderer: Renderer2,
    public modalCtrl: ModalController,
    public debugService: DebugService,
    private deviceService: DeviceService
  ) { }

  ngAfterViewInit() {
    this.debugService.setAutoScroll(true);
    this.listenKeyboard();
    this.installScrollHandlers();
    this.debugServiceSubject = this.debugService.state.subscribe((event: any) => {
      if (event?.deviceName && event.deviceName !== this.device?.deviceName) return;
      if (this.autoScroll) {
        setTimeout(() => {
          if (this.destroyed) return;
          this.scrollToBottom();
        }, 10);
      }
    })
    setTimeout(() => {
      this.myInput.nativeElement.focus();
    }, 300);
  }

  ngOnDestroy() {
    this.destroyed = true;
    this.debugServiceSubject?.unsubscribe();
    this.removeScrollHandlers();
    this.unlistenKeyboard();
  }

  scrollToBottom() {
    this.scrollContainer.nativeElement.scrollTop = this.scrollContainer.nativeElement.scrollHeight;
  }

  clear(event?: Event) {
    event?.stopPropagation();
    this.debugService.clean(this.device)
  }

  close(event?: Event) {
    event?.stopPropagation();
    this.modalCtrl.dismiss();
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
      console.warn('copy debug text failed', error);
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

  send() {
    this.deviceService.sendData(this.device, this.sendmess);
    this.sendmess = '';
    // this.nativeService.vibrate();
    this.scrollToBottom();
  }

  tapSwitch(event?: Event) {
    event?.stopPropagation();
    if (this.device.config.mode != "mqtt") return;
    let message;
    if (this.device.data.switch == "on") {
      message = `{"switch":"off"}`;
    } else {
      message = `{"switch":"on"}`;
    }
    this.deviceService.pubMessage(this.device, message);
  }

  sync(event?: Event) {
    event?.stopPropagation();
    this.deviceService.queryDevice(this.device, 'control');
  }

  async openTrafficStatistics(event?: Event) {
    event?.stopPropagation();
    const modal = await this.modalCtrl.create({
      component: TrafficStatisticsComponent
    });
    await modal.present();
  }

  listenKeyboard() {
    this.listenKeyboardShow = this.renderer.listen('window', 'native.keyboardshow', e => {
      this.boxHeight = `calc( 100vh - ${e.keyboardHeight + 70}px )`;
    });
    this.listenKeyboardHide = this.renderer.listen('window', 'native.keyboardhide', e => {
    });
  }

  unlistenKeyboard() {
    if (typeof (this.listenKeyboardShow) === 'function') this.listenKeyboardShow();
    if (typeof (this.listenKeyboardHide) === 'function') this.listenKeyboardHide();
  }


}
