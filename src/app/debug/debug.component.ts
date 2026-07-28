import { Component, Input, ViewChild, ElementRef, ChangeDetectorRef, Renderer2 } from '@angular/core';
import { ModalController } from '@ionic/angular';
import { DebugService } from './debug.service';
import { DeviceService } from '../core/services/device.service';
import { NativeService } from '../core/services/native.service';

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
  get data() {
    return this.debugService.dataList[this.device.deviceName]
  }

  get autoScroll() {
    return this.debugService.autoScroll;
  }

  get showTimestamp() {
    return this.debugService.showTimestamp;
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
    this.listenKeyboard();
    this.debugServiceSubject = this.debugService.state.subscribe(() => {
      if (this.autoScroll) {
        setTimeout(() => {
          this.scrollToBottom();
        }, 10);
      }
    })
    setTimeout(() => {
      this.myInput.nativeElement.focus();
    }, 300);
  }

  ngOnDestroy() {
    this.debugServiceSubject.unsubscribe();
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

  tapSwitch() {
    if (this.device.config.mode != "mqtt") return;
    let message;
    if (this.device.data.switch == "on") {
      message = `{"switch":"off"}`;
    } else {
      message = `{"switch":"on"}`;
    }
    this.deviceService.pubMessage(this.device, message);
  }

  sync() {
    this.sendmess = `{"get":"state"}`;
    this.send()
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
