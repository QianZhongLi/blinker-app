import {
  Component,
  ViewChild,
  ElementRef,
  Renderer2,
  Input,
  Output,
  EventEmitter
} from '@angular/core';
import { Ios261GlassTuningService } from '../../services/ios261-glass-tuning.service';

@Component({
  selector: 'b-range',
  templateUrl: 'b-range.html',
  styleUrls: ['b-range.scss']
})
export class BRangeComponent {

  @ViewChild("bar", { read: ElementRef, static: true }) bar: ElementRef;
  @ViewChild("barActive", { read: ElementRef, static: true }) activeBar: ElementRef;
  @ViewChild("barActive2", { read: ElementRef, static: true }) activeBar2: ElementRef;
  @ViewChild("knob", { read: ElementRef, static: true }) knob: ElementRef;

  @Input() min = 0;
  @Input() max = 255;
  @Input() direction = 'x';
  // 左侧遮挡
  @Input() activebar = true;
  // 右侧遮挡，实现彩色活动条效果
  @Input() activebar2 = false;

  @Input()
  get length() {
    if (this.direction == 'x') {
      return this.bar.nativeElement.clientWidth;
    }
  }
  moveX;

  isMoving = false;
  isSettling = false;
  dragDirection = 0;
  lensScale = 1;
  private lastMovePosition: number = null;
  private lastMoveTime = 0;
  private speedDecayTimer;
  private settleTimer;

  oldInputValue;
  _value;
  @Input()
  set value(value) {
    if (value > this.max) value = this.max;
    if (value < this.min) value = this.min;
    this._value = value;
  };

  get value() {
    return this._value;
  }

  @Output() valueChange = new EventEmitter();

  _disabled = false;
  @Input()
  set disabled(disabled) {
    this._disabled = disabled;
  }
  get disabled() {
    return this._disabled;
  }

  _barColor = '#389BEE'
  @Input()
  set barcolor(color) {
    if (color[0] != '#' && color[0] != 'r' && color[0] != 'l') color = '#' + color;
    this.renderer.setStyle(this.bar.nativeElement, 'background', color);
    this._barColor = color;
  }
  get barcolor() {
    return this._barColor;
  }

  _activebarColor = '#389BEE'
  @Input()
  set activecolor(color) {
    if (color[0] != '#' && color[0] != 'r') color = '#' + color;
    if (this.activebar)
      this.renderer.setStyle(this.activeBar.nativeElement, 'background', color);
    if (this.activebar2)
      this.renderer.setStyle(this.activeBar2.nativeElement, 'background', color);
    this._activebarColor = color;
  }
  get activecolor() {
    return this._activebarColor;
  }

  @Output() sendData = new EventEmitter();

  constructor(
    private renderer: Renderer2,
    private glassTuningService: Ios261GlassTuningService,
  ) { }

  timer;
  ngAfterViewInit() {
    this.timer = setInterval(() => {
      if (!this.isMoving) {
        this.processValue();
      }
    }, 1000)
  }

  ngOnDestroy() {
    clearInterval(this.timer);
    clearTimeout(this.speedDecayTimer);
    clearTimeout(this.settleTimer);
  }

  processValue() {
    if (this.oldInputValue != this.value) {
      let x = (this.value - this.min) / (this.max - this.min) * this.length;
      this.renderer.setStyle(this.knob.nativeElement, 'transition', `left 0.5s`);
      if (this.activebar)
        this.renderer.setStyle(this.activeBar.nativeElement, 'transition', `width 0.5s`);
      if (this.activebar2)
        this.renderer.setStyle(this.activeBar2.nativeElement, 'transition', `width 0.5s`);
      this.moveSlider(x);
      setTimeout(() => {
        this.renderer.removeStyle(this.knob.nativeElement, 'transition');
        if (this.activebar)
          this.renderer.removeStyle(this.activeBar.nativeElement, 'transition');
        if (this.activebar2)
          this.renderer.removeStyle(this.activeBar2.nativeElement, 'transition');
      }, 500);
      this.oldInputValue = this.value;
    }
  }

  moveSlider(move) {
    this.moveX = move;
    let barActiveScale = (move / this.length * 100);
    const knobWidth = this.knob.nativeElement.offsetWidth || 20;
    let knobScale = (move / (this.length + knobWidth) * 100);
    if (this.direction == 'x') {
      this.renderer.setStyle(this.knob.nativeElement, 'left', `${knobScale.toString()}%`);
      if (this.activebar)
        this.renderer.setStyle(this.activeBar.nativeElement, 'width', `${barActiveScale.toString()}%`);
      if (this.activebar2)
        this.renderer.setStyle(this.activeBar2.nativeElement, 'width', `${(100 - barActiveScale).toString()}%`);
    }
    this.value = Math.round(move / this.length * (this.max - this.min) + this.min);
  }

  tapEvent(e) {
    this.renderer.removeStyle(this.knob.nativeElement, 'transition');
    if (this.activebar)
      this.renderer.removeStyle(this.activeBar.nativeElement, 'transition');
    if (this.activebar2)
      this.renderer.removeStyle(this.activeBar2.nativeElement, 'transition');
    let move;
    if (this.direction == 'x') {
      let p = e.target.getBoundingClientRect().left;
      move = e.center.x - p - this.getKnobHalfWidth();
    }
    move = this.checkLimit(move);
    const previousMove = typeof this.moveX === 'number' ? this.moveX : move;
    this.dragDirection = move === previousMove ? 0 : (move > previousMove ? 1 : -1);
    this.beginSettle();
    this.moveSlider(move);
    this.pick('tap');
  }

  panstartEvent(e) {
    this.renderer.removeStyle(this.knob.nativeElement, 'transition');
    if (this.activebar)
      this.renderer.removeStyle(this.activeBar.nativeElement, 'transition');
    if (this.activebar2)
      this.renderer.removeStyle(this.activeBar2.nativeElement, 'transition');
    this.stopSettle();
    this.isMoving = true;
    let move;
    if (this.direction == 'x') {
      let p = e.target.getBoundingClientRect().left;
      move = e.center.x - p - this.getKnobHalfWidth();
    }
    move = this.checkLimit(move);
    this.lastMovePosition = move;
    this.lastMoveTime = Date.now();
    this.dragDirection = 0;
    this.lensScale = 1;
    this.moveSlider(move);
  }

  lastSendTime = 0;
  panmoveEvent(e) {
    let move;
    if (this.direction == 'x') {
      let p = e.target.getBoundingClientRect().left;
      move = e.center.x - p - this.getKnobHalfWidth();
    }
    move = this.checkLimit(move);
    this.updateDragDirection(move);
    this.moveSlider(move);
    this.pick();
  }

  panendEvent(e) {
    this.isMoving = false;
    this.lastMovePosition = null;
    this.lastMoveTime = 0;
    this.lensScale = 1;
    clearTimeout(this.speedDecayTimer);
    this.beginSettle();
    this.pick('end');
  }

  private updateDragDirection(move: number) {
    const now = Date.now();
    if (this.lastMovePosition !== null && move !== this.lastMovePosition) {
      this.dragDirection = move > this.lastMovePosition ? 1 : -1;
      const elapsed = Math.max(8, now - this.lastMoveTime);
      const pixelsPerMs = Math.abs(move - this.lastMovePosition) / elapsed;
      const normalizedSpeed = Math.min(1, pixelsPerMs / 0.85);
      const targetScale = 1 + normalizedSpeed * 0.1;
      this.lensScale += (targetScale - this.lensScale) * 0.55;
    }
    this.lastMovePosition = move;
    this.lastMoveTime = now;

    clearTimeout(this.speedDecayTimer);
    this.speedDecayTimer = setTimeout(() => {
      this.lensScale = 1;
    }, 80);
  }

  private getKnobHalfWidth(): number {
    return (this.knob.nativeElement.offsetWidth || 20) / 2;
  }

  private beginSettle() {
    clearTimeout(this.settleTimer);
    this.isSettling = true;
    this.settleTimer = setTimeout(() => {
      this.isSettling = false;
      this.dragDirection = 0;
    }, this.glassTuningService.getAnimationDuration('slider', 420));
  }

  private stopSettle() {
    clearTimeout(this.settleTimer);
    clearTimeout(this.speedDecayTimer);
    this.isSettling = false;
    this.lensScale = 1;
  }

  oldValue: number;
  pick(state = 'move') {
    if (this.value != this.oldValue) {
      this.oldValue = this.value;
      this.valueChange.emit(this.value);
    }
    if (state == 'end' || state == 'tap') {
      this.sendData.emit(this.value);
    }
  }

  checkLimit(move) {
    if (move > this.length) {
      move = this.length;
    } else if (move < 0) {
      move = 0;
    }
    return move;
  }


}
