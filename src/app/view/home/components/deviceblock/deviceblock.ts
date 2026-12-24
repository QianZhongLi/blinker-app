import {
  Component,
  Input,
  ChangeDetectorRef,
  NgZone,
  ElementRef,
  AfterViewInit,
  OnChanges,
  OnDestroy,
  SimpleChanges
} from '@angular/core';
import { DeviceService } from 'src/app/core/services/device.service';
import { UserService } from 'src/app/core/services/user.service';
import { Router } from '@angular/router';
import { BlinkerDevice } from 'src/app/core/model/device.model';
import { AudioService } from 'src/app/core/services/audio.service';

@Component({
  selector: 'deviceblock',
  templateUrl: 'deviceblock.html',
  styleUrls: ['deviceblock.scss']
})
export class Deviceblock implements OnChanges, OnDestroy, AfterViewInit {

  @Input() public device: BlinkerDevice;
  @Input() public embedded = false;
  @Input() public navigationEnabled = true;
  @Input() public switchEnabled = true;

  get switch() {
    return this.deviceService.getDeviceSwitchValue(this.device) === 'on';
  }

  get hasSwitch() {
    return this.deviceService.hasDeviceSwitch(this.device);
  }

  get enable() {
    if (this.device.config.mode == 'mqtt')
      return this.deviceService.isDeviceAvailable(this.device)
    if (this.device.config.mode == 'ble' && this.deviceService.islocalDevice(this.device))
      return true
  }

  get statusText() {
    if (typeof this.device == 'undefined')
      return ''
    return this.deviceService.getDeviceStatusText(this.device)
  }

  constructor(
    public router: Router,
    public deviceService: DeviceService,
    public userService: UserService,
    private audio: AudioService,
    private cd: ChangeDetectorRef,
    private zone: NgZone,
    private host: ElementRef<HTMLElement>
  ) { }

  private deviceStateSubscription: any;
  private destroyed = false;
  private sizeObserver: ResizeObserver;

  ngAfterViewInit() {
    const element = this.host.nativeElement;
    const resize = () => {
      const width = element.clientWidth;
      if (!width) return;
      const bounded = (ratio: number, min: number, max: number) => Math.max(min, Math.min(max, width * ratio));
      element.style.setProperty('--card-icon-size', bounded(0.32, 32, 72) + 'px');
      element.style.setProperty('--card-switch-size', bounded(0.22, 28, 48) + 'px');
      element.style.setProperty('--card-power-size', bounded(0.095, 14, 22) + 'px');
      element.style.setProperty('--card-dot-size', bounded(0.048, 7, 11) + 'px');
    };
    this.zone.runOutsideAngular(() => {
      resize();
      if (typeof ResizeObserver !== 'undefined') {
        this.sizeObserver = new ResizeObserver(resize);
        this.sizeObserver.observe(element);
      }
    });
  }
  switchWaiting = false;
  private pendingSwitchValue = '';
  private switchWaitTimer: any;

  ngOnChanges(_changes: SimpleChanges) {
    this.bindDeviceState();
  }

  ngOnDestroy() {
    this.sizeObserver?.disconnect();
    this.destroyed = true;
    this.deviceStateSubscription?.unsubscribe?.();
    clearTimeout(this.switchWaitTimer);
  }

  private bindDeviceState() {
    this.deviceStateSubscription?.unsubscribe?.();
    this.deviceStateSubscription = null;
    if (!this.device?.subject?.subscribe) return;

    // MQTT callbacks can run outside Angular's change-detection turn. Each
    // card listens only to its own device so a reply updates one card instead
    // of forcing the complete home grid to render again.
    this.deviceStateSubscription = this.device.subject.subscribe(() => {
      this.zone.run(() => {
        if (this.switchWaiting
          && this.deviceService.getDeviceSwitchValue(this.device) === this.pendingSwitchValue) {
          this.switchWaiting = false;
          this.pendingSwitchValue = '';
          clearTimeout(this.switchWaitTimer);
          this.audio.switch(this.device.data.switch);
        }
        Promise.resolve().then(() => {
          if (!this.destroyed) this.cd.detectChanges();
        });
      });
    });
  }

  gotoDashboard() {
    if (!this.navigationEnabled) return;
    this.router.navigate(['device/' + this.device.id])
  }

  tapSwitch(e) {
    e.stopPropagation();
    if (!this.switchEnabled) return;
    if (this.device.config.mode != "mqtt") return;
    let message;
    const current = this.deviceService.getDeviceSwitchValue(this.device) || 'off';
    if (current == "off") {
      message = `{"switch":"on"}`;
    } else if (current == "on") {
      message = `{"switch":"off"}`;
    } else {
      return;
    }
    // A local reply can arrive synchronously while publishing.
    this.waiting(message.indexOf('"on"') >= 0 ? 'on' : 'off');
    this.deviceService.pubMessage(this.device, message);
  }

  waiting(target: 'on' | 'off') {
    // 等待反馈只是一层 UI 状态，绝不能覆盖设备最后确认的真实开关值。
    this.switchWaiting = true;
    this.pendingSwitchValue = target;
    clearTimeout(this.switchWaitTimer);
    this.switchWaitTimer = window.setTimeout(() => {
      this.switchWaiting = false;
      this.pendingSwitchValue = '';
      if (!this.destroyed) this.cd.detectChanges();
    }, 10000);
  }
}
