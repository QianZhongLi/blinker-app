import { Component, Input, ViewChild, ElementRef } from '@angular/core';
import { Layouter2Widget } from '../config';

@Component({
  selector: 'widget-video',
  templateUrl: 'widget-video.html',
  styleUrls: ['widget-video.scss']
})
export class WidgetVideoComponent implements Layouter2Widget {

  @Input() device;
  @Input() widget;
  @Input() key;
  @Input() isDemo = false;

  videoPlayer: HTMLVideoElement;
  @ViewChild('video', { read: ElementRef }) video: ElementRef;
  playerState = "load"; //play,pause
  showVideo = false;

  hls;
  private hlsLoadGeneration = 0;
  private destroyed = false;

  get url() {
    return this.getValue('url')
  }

  get playMode() {
    return this.getValue('mode')
  }

  get streamType() {
    return this.getValue('str')
  }

  getValue(valueKey) {
    if (typeof this.device.data[this.key] != 'undefined')
      if (typeof this.device.data[this.key][valueKey] != 'undefined')
        return this.device.data[this.key][valueKey]
    if (typeof this.widget[valueKey] != 'undefined')
      return this.widget[valueKey]
    return ''
  }

  _lstyle
  @Input()
  set lstyle(lstyle) {
    this._lstyle = lstyle
  }
  get lstyle() {
    if (typeof this._lstyle != 'undefined')
      return this._lstyle
    if (typeof this.widget.lstyle != 'undefined')
      return this.widget.lstyle
    return 0;
  }

  constructor() { }

  ngAfterViewInit() {
    if (this.isDemo) return;
    if (this.streamType == 'hls')
      void this.initHls();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.hlsLoadGeneration++;
    this.destroyHls();
  }

  async initHls() {
    if (this.url == '') return
    const generation = ++this.hlsLoadGeneration;
    this.destroyHls();
    this.showVideo = false;
    this.playerState = 'load';
    this.videoPlayer = this.video.nativeElement;

    try {
      const hlsModule = await import('hls.js');
      if (this.destroyed || generation !== this.hlsLoadGeneration) return;

      const Hls = hlsModule.default;
      const instance = new Hls();
      this.hls = instance;
      instance.loadSource(this.url);
      instance.attachMedia(this.videoPlayer);
      instance.on(Hls.Events.MANIFEST_PARSED, () => {
        if (this.destroyed || generation !== this.hlsLoadGeneration || this.hls !== instance) return;
        this.showVideo = true;
        this.playerState = 'pause';
        if (this.playMode === 0) this.play()
      });
    } catch (error) {
      if (!this.destroyed && generation === this.hlsLoadGeneration) {
        console.error('HLS player load failed', error);
      }
    }
  }

  private destroyHls() {
    if (typeof this.hls == 'undefined') return;
    this.hls.destroy();
    this.hls = undefined;
  }

  switch() {
    if (this.url == '') return
    if (this.playerState == 'pause') {
      this.play();
    } else {
      this.pause()
    }
  }

  play() {
    this.videoPlayer.play();
    this.playerState = 'play';
  }

  pause() {
    this.videoPlayer.pause();
    this.playerState = 'pause';
  }

  refresh() {
    if (this.streamType == 'hls')
      void this.initHls();
  }

}
