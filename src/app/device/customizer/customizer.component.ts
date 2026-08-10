import { Component, OnInit, ViewChild, ElementRef, Input, Renderer2 } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { BlinkerDevice } from 'src/app/core/model/device.model';
import { CloudStorageService } from 'src/app/core/services/cloudStorage.service';
import { DeviceService } from 'src/app/core/services/device.service';

@Component({
  selector: 'blinker-customizer',
  templateUrl: './customizer.component.html',
  styleUrls: ['./customizer.component.scss'],
})
export class Customizer implements OnInit {

  id;
  url;
  loaded = false;
  isFailed = false;
  headerHeight;
  deviceSubject;
  el: any;
  private customizerOrigin = '*';
  @Input() device: BlinkerDevice;
  @Input() customizerUrl;
  @ViewChild('iframeBox', { read: ElementRef, static: false }) iframeBox: ElementRef;

  constructor(
    private render: Renderer2,
    private deviceService: DeviceService,
    private sanitizer: DomSanitizer,
    private cloudStorageService: CloudStorageService
  ) { }

  ngOnInit() {
    try {
      const parsed = new URL(String(this.customizerUrl || ''), window.location.href);
      if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.origin || parsed.origin === 'null') {
        throw new Error('unsupported customizer URL');
      }
      this.customizerOrigin = parsed.origin;
      this.url = this.sanitizer.bypassSecurityTrustResourceUrl(parsed.toString());
    } catch (_error) {
      this.url = null;
      this.customizerOrigin = '';
      this.isFailed = true;
      this.showLoading = false;
    }
  }

  ngAfterViewInit() {
    this.init()
  }

  ngOnDestroy() {
    clearTimeout(this.failTimer);
    this.deviceSubject?.unsubscribe();
    if (typeof this.unlistenMessage === 'function') this.unlistenMessage();
  }

  unlistenMessage: Function;
  failTimer;

  init() {
    this.deviceSubject = this.device.subject.subscribe(() => {
      this.sendDeviceData()
    })
    this.failTimer = setTimeout(() => {
      this.isFailed = true;
    }, 10000);
    this.unlistenMessage = this.render.listen(window, "message", e => {
      const iframeWindow = this.iframeBox?.nativeElement?.contentWindow;
      if (!iframeWindow || e.source !== iframeWindow) return;
      if (this.customizerOrigin !== '*' && e.origin !== this.customizerOrigin) return;
      let message = e.data;
      let messageString = JSON.stringify(e.data);
      // 初次加载
      if (messageString == '{}') {
        this.sendHeaderHeight()
        this.hideLoading();
      } else
        // 获取历史数据
        if (message && typeof message === 'object' && typeof message.get != 'undefined') {
          if (message.get == "history") {
            this.getDataFromCloud(message.key, message.quickCode)
          }
        } else
          // 转发数据到设备
          this.send2device(e.data)
    })

    // 这个没啥用
    // this.iframeBox.nativeElement.onload = (e) => {
    //   console.log('iframe loaded');
    // }
  }

  sendHeaderHeight() {
    let headerlist = document.querySelectorAll('ion-header')
    this.el = headerlist[headerlist.length - 1];
    if (this.el) {
      this.send2iframe({ headerHeight: this.el.offsetTop + this.el.offsetHeight })
    }
  }

  send2device(data) {
    this.deviceService.sendData(this.device, typeof data == 'string' ? data : JSON.stringify(data))
  }

  send2iframe(data) {
    const contentWindow = this.iframeBox?.nativeElement?.contentWindow;
    if (!contentWindow || !this.customizerOrigin) return;
    contentWindow.postMessage(data, this.customizerOrigin)
  }

  sendDeviceData() {
    this.send2iframe({ deviceData: this.device.data })
  }

  showLoading = true;
  hideLoading() {
    if (this.loaded == true) return
    clearTimeout(this.failTimer)
    this.loaded = true;
    setTimeout(() => {
      this.showLoading = false
    }, 1000);
  }

  data = [];
  getDataFromCloud(selectedKey: string, quickCode: string) {
    if (typeof selectedKey != 'undefined')
      return this.cloudStorageService.getTimeSeriesData(this.device, selectedKey, quickCode)
        .then(result => {
          const records = result
            ? (this.device?.data?.['history']?.[selectedKey]?.[quickCode] || [])
            : [];
          this.data = records.map(element => ({
            date: new Date(element.date * 1000),
            value: element.value
          }));
          this.send2iframe(this.data)
          return this.data
        });
  }
}
