import { DOCUMENT } from '@angular/common';
import { Component, Input, ElementRef, ViewChild, Renderer2, Inject } from '@angular/core';
import { Layouter2Widget } from '../config';
import { NativeService } from 'src/app/core/services/native.service';
import { LayouterService } from '../../../layouter.service';
import { Router } from '@angular/router';
import { deviceName12 } from 'src/app/core/functions/func';
import { Ios261GlassTuningService } from 'src/app/core/services/ios261-glass-tuning.service';
import {
  canStartToggleDrag,
  isExplicitToggleDragReversal,
  resolveToggleLandingState,
  resolveToggleReleaseAction
} from './toggle-interaction-policy';



@Component({
  selector: 'widget-button',
  templateUrl: 'widget-button.html',
  styleUrls: ['widget-button.scss']
})
export class WidgetButtonComponent implements Layouter2Widget {

  private static pendingToggleAnimations: {
    [key: string]: {
      from: string;
      target: string;
      startedAt: number;
      expiresAt: number;
    }
  } = {};

  @Input() device;
  @Input() widget;

  get key() {
    return this.widget.key;
  }

  get t0() {
    return this.getValue(['tex', 't0', 'text'])
  }

  get ico() {
    return this.getValue(['ico', 'icon'])
  }

  get color() {
    return this.getValue(['clr', 'col', 'color'])
  }

  get state() {
    return this.normalizeState(this.readStateValue())
  }

  get mode() {
    return this.getValue(['mode'])
  }

  get custom() {
    return this.getValue(['cus', 'custom'])
  }

  get special() {
    return this.widget?.special || '';
  }

  getValue(valueKeys: string[]): any {
    for (let valueKey of valueKeys) {
      if (typeof this.device.data[this.key] != 'undefined')
        if (typeof this.device.data[this.key][valueKey] != 'undefined')
          return this.device.data[this.key][valueKey]
      if (typeof this.widget[valueKey] != 'undefined')
        return this.widget[valueKey]
    };
    return
  }

  readStateValue(): any {
    const deviceData = this.device && this.device.data ? this.device.data[this.key] : undefined;
    if (typeof deviceData == 'string' || typeof deviceData == 'number' || typeof deviceData == 'boolean') {
      return deviceData;
    }

    if (deviceData && typeof deviceData == 'object') {
      for (let valueKey of ['swi', 'switch', 'state', 'value', 'val']) {
        if (typeof deviceData[valueKey] != 'undefined') {
          return deviceData[valueKey];
        }
      }
    }

    for (let valueKey of ['swi', 'switch', 'state']) {
      if (typeof this.widget[valueKey] != 'undefined') {
        return this.widget[valueKey];
      }
    }

    return undefined;
  }

  normalizeState(value: any): string {
    if (typeof value == 'boolean') {
      return value ? 'on' : 'off';
    }

    if (typeof value == 'number') {
      return value == 1 ? 'on' : 'off';
    }

    if (typeof value == 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized == 'on' || normalized == 'true' || normalized == '1') return 'on';
      if (normalized == 'off' || normalized == 'false' || normalized == '0') return 'off';
      return normalized;
    }

    return 'off';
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

  pressed = false;
  private lastHammerTapAt = 0;
  private lastNativeClickAt = 0;
  private lastTogglePointerCommandAt = 0;
  private readonly duplicateActivationWindowMs = 700;

  toggleUiState = 'off';
  toggleDotState = 'off';
  toggleVisualPhase: 'idle' | 'outbound' | 'awaiting' | 'returning' | 'landing' | 'dragging' | 'drag-returning' = 'idle';
  toggleVisualFrom = 'off';
  toggleVisualTo = 'off';
  toggleDragTranslate = 0;

  private observedToggleState = '';
  private toggleVisualStartedAt = 0;
  private toggleCommandCommittedAt = 0;
  private toggleVisualSequence = 0;
  private toggleFeedbackConfirmed = false;
  private toggleFeedbackState: string | null = null;
  private toggleCommandAwaitingFeedback = false;
  private toggleLandingTarget = 'off';
  private toggleCorrectionAfterLanding: string | null = null;
  private togglePhaseTimer: any;
  private toggleFeedbackTimer: any;
  private toggleDeviceSubjectSubscription: any;
  private readonly toggleFeedbackDeadlineMs = 10000;
  private readonly toggleDecisionPauseMs = 90;
  private readonly toggleMinimumFeedbackCheckMs = 240;
  private readonly baseToggleOutboundMs = 900;
  private readonly baseToggleLandingMs = 760;
  private readonly baseToggleDragReturnMs = 420;
  private readonly classicToggleOutboundMs = 55;
  private readonly classicToggleLandingMs = 90;
  private readonly classicToggleDragReturnMs = 110;
  private readonly classicToggleDecisionPauseMs = 15;
  private readonly classicToggleMinimumFeedbackCheckMs = 70;
  private readonly toggleDragCommitEdge = 0.9;
  private toggleInteractionActive = false;
  private toggleInteractionMoved = false;
  private toggleInteractionFrom = 'off';
  private toggleDragCommitted = false;
  private toggleDragProgress = 0;
  private toggleDragTravel = 0;
  private toggleDragScreenScale = 1;
  private controlSizeObserver: ResizeObserver;
  private togglePointerId: number | null = null;
  private togglePointerStartX = 0;
  private togglePointerStartY = 0;
  private togglePointerStartedAt = 0;
  private toggleDragMaxForwardProgress = 0;
  private toggleDragReversed = false;
  private togglePointerElement: HTMLElement | null = null;

  @ViewChild("button", { read: ElementRef, static: true }) button: ElementRef;

  constructor(
    public render: Renderer2,
    private nativeService: NativeService,
    private LayouterService: LayouterService,
    private router: Router,
    private glassTuningService: Ios261GlassTuningService,
    @Inject(DOCUMENT) private document: Document
  ) { }

  private get toggleOutboundMs(): number {
    return this.isIos261()
      ? this.glassTuningService.getAnimationDuration('outbound', this.baseToggleOutboundMs)
      : this.classicToggleOutboundMs;
  }

  private get toggleLandingMs(): number {
    return this.isIos261()
      ? this.glassTuningService.getAnimationDuration('landing', this.baseToggleLandingMs)
      : this.classicToggleLandingMs;
  }

  private get toggleDragReturnMs(): number {
    return this.isIos261()
      ? this.glassTuningService.getAnimationDuration('dragReturn', this.baseToggleDragReturnMs)
      : this.classicToggleDragReturnMs;
  }

  ngOnInit() {
    const initialState = this.getToggleState();
    this.observedToggleState = initialState;
    this.toggleUiState = initialState;
    this.toggleDotState = initialState;
    this.toggleVisualFrom = initialState;
    this.toggleVisualTo = initialState;
    this.restorePendingToggleAnimation(initialState);
    this.toggleDeviceSubjectSubscription = this.device?.subject?.subscribe((event: any) => {
      if (!Array.isArray(event?.dataKeys) || event.dataKeys.indexOf(this.key) < 0) return;
      const feedbackState = this.getToggleState();
      const previousState = this.observedToggleState || feedbackState;
      this.observedToggleState = feedbackState;
      this.confirmToggleState(previousState, feedbackState);
    });
  }

  ngDoCheck() {
    const currentState = this.getToggleState();
    if (!this.observedToggleState) {
      this.observedToggleState = currentState;
      this.toggleUiState = currentState;
      this.toggleDotState = currentState;
      return;
    }

    if (currentState != this.observedToggleState) {
      const previousState = this.observedToggleState;
      this.observedToggleState = currentState;
      this.confirmToggleState(previousState, currentState);
    }
  }

  ngAfterViewInit() {
    this.listenGesture();
    const element = this.button.nativeElement as HTMLElement;
    const resize = () => {
      const size = Math.min(element.clientWidth, element.clientHeight);
      if (size > 0) element.style.setProperty('--widget-control-scale', String(Math.max(0.62, Math.min(1, size / 100))));
    };
    resize();
    if (typeof ResizeObserver !== 'undefined') {
      this.controlSizeObserver = new ResizeObserver(resize);
      this.controlSizeObserver.observe(element);
    }
  }

  ngOnDestroy() {
    this.controlSizeObserver?.disconnect();
    this.releaseTogglePointer();
    this.unlistenGesture();
    this.clearToggleTimers();
    this.toggleDeviceSubjectSubscription?.unsubscribe?.();
  }

  mouseupEvent;
  touchendEvent;
  listenGesture() {
    // 修复手指移动后无法触发pressup的问题
    this.mouseupEvent = this.render.listen(this.button.nativeElement, 'mouseup', e => this.pressup(e));
    this.touchendEvent = this.render.listen(this.button.nativeElement, 'touchend', e => this.pressup(e));
  }

  unlistenGesture() {
    this.mouseupEvent();
    this.touchendEvent();
  }

  press(event) {
    if (this.special === 'timer' || this.special === 'refresh') return;
    this.pressed = true;
    let data = `{"${this.key}":"press"}\n`;
    this.LayouterService.send(data + '\n')
  }

  pressup(event) {
    if (this.special === 'timer' || this.special === 'refresh') return;
    if (this.pressed) {
      this.pressed = false;
      let data = `{"${this.key}":"pressup"}\n`;
      this.LayouterService.send(data + '\n')
    }
  }

  tap(event) {
    const now = Date.now();
    if (now - this.lastTogglePointerCommandAt < this.duplicateActivationWindowMs) return;
    // Hammer and the browser can report the same physical activation in either
    // order after Gridster is rebuilt. Suppress only the companion event; a
    // later real tap still has its own Hammer event and remains responsive.
    if (now - this.lastNativeClickAt < this.duplicateActivationWindowMs) return;
    this.lastHammerTapAt = now;
    this.sendTapCommand();
  }

  click(event) {
    const now = Date.now();
    if (now - this.lastTogglePointerCommandAt < this.duplicateActivationWindowMs) return;
    if (now - this.lastHammerTapAt < this.duplicateActivationWindowMs) return;
    this.lastNativeClickAt = now;
    this.sendTapCommand();
  }

  beginToggleInteraction(event) {
    if (this.mode != 1 || (this.lstyle != 1 && this.lstyle != 3)) return;
    if (!this.isIos261()) {
      event.preventDefault();
      event.stopPropagation();
      if (this.toggleVisualPhase != 'idle' || this.toggleCommandAwaitingFeedback) return;

      const element = event.currentTarget as HTMLElement;
      this.toggleInteractionActive = true;
      this.toggleInteractionFrom = this.getToggleState();
      this.togglePointerId = typeof event.pointerId == 'number' ? event.pointerId : null;
      this.togglePointerElement = element;
      try {
        if (this.togglePointerId !== null && element.setPointerCapture) {
          element.setPointerCapture(this.togglePointerId);
        }
      } catch (_error) { }
      this.startToggleOutbound(this.toggleInteractionFrom);
      this.lastTogglePointerCommandAt = Date.now();
      this.sendToggleCommand(this.oppositeToggleState(this.toggleInteractionFrom));
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    if (this.toggleVisualPhase != 'idle' || this.toggleCommandAwaitingFeedback) return;

    const element = event.currentTarget as HTMLElement;
    this.toggleInteractionActive = true;
    this.toggleInteractionMoved = false;
    this.toggleInteractionFrom = this.getToggleState();
    this.toggleDragCommitted = false;
    this.toggleDragMaxForwardProgress = 0;
    this.toggleDragReversed = false;
    this.toggleDragProgress = this.toggleInteractionFrom == 'on' ? 1 : 0;
    this.toggleDragTravel = this.readToggleTravel(element);
    this.toggleDragScreenScale = element.offsetWidth > 0 ? element.getBoundingClientRect().width / element.offsetWidth : 1;
    if (!(this.toggleDragScreenScale > 0)) this.toggleDragScreenScale = 1;
    this.toggleDragTranslate = this.toggleDragProgress * this.toggleDragTravel;
    this.togglePointerStartX = Number(event.clientX) || 0;
    this.togglePointerStartY = Number(event.clientY) || 0;
    this.togglePointerStartedAt = Date.now();
    this.togglePointerId = typeof event.pointerId == 'number' ? event.pointerId : null;
    this.togglePointerElement = element;
    try {
      if (this.togglePointerId !== null && element.setPointerCapture) {
        element.setPointerCapture(this.togglePointerId);
      }
    } catch (_error) { }
    this.startTogglePressPreview(this.toggleInteractionFrom);
  }

  moveToggleInteraction(event) {
    if (!this.toggleInteractionActive || !this.isMatchingTogglePointer(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!this.isIos261()) return;

    const deltaX = (Number(event.clientX) || 0) - this.togglePointerStartX;
    const deltaY = (Number(event.clientY) || 0) - this.togglePointerStartY;
    const heldMs = Date.now() - this.togglePointerStartedAt;
    const dragDirection = this.toggleInteractionFrom == 'off' ? 1 : -1;
    const directionalDistance = deltaX * dragDirection;
    if (!this.toggleInteractionMoved && !canStartToggleDrag(heldMs, directionalDistance)) return;

    if (!this.toggleInteractionMoved) {
      this.clearToggleTimers();
      this.toggleVisualSequence += 1;
      this.toggleInteractionMoved = true;
      this.toggleVisualFrom = this.toggleInteractionFrom;
      this.toggleVisualTo = this.oppositeToggleState(this.toggleInteractionFrom);
      this.toggleUiState = this.toggleInteractionFrom;
      this.toggleDotState = this.toggleInteractionFrom;
      this.toggleFeedbackConfirmed = false;
      this.toggleFeedbackState = null;
      this.toggleCommandAwaitingFeedback = false;
      this.toggleVisualPhase = 'dragging';
    }

    const startProgress = this.toggleInteractionFrom == 'on' ? 1 : 0;
    this.toggleDragProgress = this.clamp(startProgress + (deltaX / this.toggleDragScreenScale / this.toggleDragTravel), 0, 1);
    this.toggleDragTranslate = this.toggleDragProgress * this.toggleDragTravel;
    const forwardProgress = this.toggleInteractionFrom == 'off'
      ? this.toggleDragProgress
      : 1 - this.toggleDragProgress;
    this.toggleDragMaxForwardProgress = Math.max(this.toggleDragMaxForwardProgress, forwardProgress);
    this.toggleDragReversed = this.toggleDragReversed || isExplicitToggleDragReversal(
      this.toggleDragMaxForwardProgress,
      forwardProgress
    );
    this.toggleDragCommitted = this.toggleInteractionFrom == 'off'
      ? this.toggleDragProgress >= this.toggleDragCommitEdge
      : this.toggleDragProgress <= (1 - this.toggleDragCommitEdge);
    this.toggleUiState = this.toggleDragCommitted
      ? this.oppositeToggleState(this.toggleInteractionFrom)
      : this.toggleInteractionFrom;
  }

  endToggleInteraction(event, cancelled = false) {
    if (!this.toggleInteractionActive || !this.isMatchingTogglePointer(event)) return;
    event.preventDefault();
    event.stopPropagation();

    const fromState = this.toggleInteractionFrom;
    const targetState = this.oppositeToggleState(fromState);
    if (!this.isIos261()) {
      this.releaseTogglePointer();
      return;
    }

    const releaseAction = resolveToggleReleaseAction(
      this.toggleInteractionMoved,
      this.toggleDragCommitted,
      this.toggleDragReversed
    );
    this.releaseTogglePointer();

    if (cancelled) {
      if (releaseAction != 'click') this.startToggleDragReturn(fromState);
      else this.startToggleReturn(this.toggleVisualSequence);
      return;
    }

    if (releaseAction == 'click') {
      if (this.toggleVisualPhase == 'dragging') {
        this.startToggleOutbound(fromState, true);
      } else {
        this.commitTogglePressPreview(fromState, targetState);
      }
      this.lastTogglePointerCommandAt = Date.now();
      this.sendToggleCommand(targetState);
      return;
    }

    if (releaseAction == 'cancel-drag') {
      this.startToggleDragReturn(fromState);
      return;
    }

    this.startToggleAwaitingAfterDrag(fromState, targetState);
    this.lastTogglePointerCommandAt = Date.now();
    this.sendToggleCommand(targetState);
  }

  consumeToggleClick(event) {
    event.preventDefault();
    event.stopPropagation();
  }

  private sendTapCommand() {
    if (this.special === 'timer') {
      if (this.device?.config?.mode !== 'test') {
        this.router.navigate(['timer', deviceName12(this.device.deviceName)]);
      }
      return;
    }
    let data;
    if (this.mode == 0) {
      data = `{"${this.key}":"tap"}`;
    } else if (this.mode == 1) {
      if (this.isIos261() && this.toggleCommandAwaitingFeedback) return;
      if (this.toggleVisualPhase == 'idle') {
        this.startToggleOutbound(this.getToggleState(), this.isIos261());
      }
      data = (this.state == 'on') ? `{"${this.key}":"off"}` : `{"${this.key}":"on"}`;
    } else if (this.mode == 2) {
      data = `{"${this.key}":"${this.custom}"}`;
    }
    this.LayouterService.send(data + '\n')
    // this.nativeService.vibrate();
  }

  private getToggleState(): string {
    return this.state == 'on' ? 'on' : 'off';
  }

  private oppositeToggleState(state: string): string {
    return state == 'on' ? 'off' : 'on';
  }

  private sendToggleCommand(targetState: string) {
    this.LayouterService.send(`{"${this.key}":"${targetState}"}\n`);
  }

  private startToggleOutbound(fromState: string, optimisticTrack = false) {
    this.clearToggleTimers();
    this.toggleVisualSequence += 1;
    this.toggleVisualFrom = fromState;
    this.toggleVisualTo = this.oppositeToggleState(fromState);
    this.toggleUiState = optimisticTrack ? this.toggleVisualTo : fromState;
    this.toggleDotState = fromState;
    this.toggleVisualPhase = 'outbound';
    this.toggleFeedbackConfirmed = false;
    this.toggleFeedbackState = null;
    this.toggleCommandAwaitingFeedback = true;
    this.toggleCommandCommittedAt = Date.now();
    this.toggleCorrectionAfterLanding = null;
    this.toggleVisualStartedAt = Date.now();
    const sequence = this.toggleVisualSequence;
    this.rememberPendingToggle(fromState, this.toggleVisualTo, this.toggleVisualStartedAt);
    this.scheduleToggleCheckpoint(sequence, this.toggleOutboundMs);
    this.armToggleFeedbackDeadline(sequence);
  }

  private startTogglePressPreview(fromState: string) {
    this.clearToggleTimers();
    this.toggleVisualSequence += 1;
    this.toggleVisualFrom = fromState;
    this.toggleVisualTo = this.oppositeToggleState(fromState);
    this.toggleUiState = this.toggleVisualTo;
    this.toggleDotState = fromState;
    this.toggleVisualPhase = 'outbound';
    this.toggleFeedbackConfirmed = false;
    this.toggleFeedbackState = null;
    this.toggleCommandAwaitingFeedback = false;
    this.toggleCorrectionAfterLanding = null;
    this.toggleVisualStartedAt = Date.now();
    const sequence = this.toggleVisualSequence;
    this.scheduleTogglePhase(() => {
      if (this.toggleVisualPhase == 'outbound') this.toggleVisualPhase = 'awaiting';
    }, this.toggleOutboundMs, sequence);
  }

  private commitTogglePressPreview(fromState: string, targetState: string) {
    const now = Date.now();
    this.toggleVisualFrom = fromState;
    this.toggleVisualTo = targetState;
    this.toggleCommandAwaitingFeedback = true;
    this.toggleCommandCommittedAt = now;
    this.toggleFeedbackConfirmed = false;
    this.toggleFeedbackState = null;
    this.toggleCorrectionAfterLanding = null;
    this.rememberPendingToggle(fromState, targetState, this.toggleVisualStartedAt, now);
    const sequence = this.toggleVisualSequence;
    const outboundRemaining = Math.max(0, this.toggleOutboundMs - (now - this.toggleVisualStartedAt));
    this.scheduleToggleCheckpoint(sequence, outboundRemaining);
    this.armToggleFeedbackDeadline(sequence);
  }

  private startToggleAwaitingAfterDrag(fromState: string, targetState: string) {
    this.clearToggleTimers();
    this.toggleVisualSequence += 1;
    this.toggleVisualFrom = fromState;
    this.toggleVisualTo = targetState;
    this.toggleUiState = targetState;
    this.toggleDotState = targetState;
    this.toggleVisualPhase = 'awaiting';
    this.toggleFeedbackConfirmed = false;
    this.toggleFeedbackState = null;
    this.toggleCommandAwaitingFeedback = true;
    this.toggleCommandCommittedAt = Date.now();
    this.toggleCorrectionAfterLanding = null;
    this.toggleVisualStartedAt = Date.now();
    const sequence = this.toggleVisualSequence;
    this.rememberPendingToggle(fromState, targetState, this.toggleVisualStartedAt);
    this.scheduleToggleCheckpoint(sequence, 0);
    this.armToggleFeedbackDeadline(sequence);
  }

  private startToggleDragReturn(fromState: string) {
    this.clearToggleTimers();
    this.toggleVisualSequence += 1;
    this.toggleVisualFrom = fromState;
    this.toggleVisualTo = fromState;
    this.toggleUiState = fromState;
    this.toggleDotState = fromState;
    this.toggleVisualPhase = 'drag-returning';
    this.toggleFeedbackConfirmed = false;
    this.toggleFeedbackState = null;
    this.toggleCommandAwaitingFeedback = false;
    this.toggleCorrectionAfterLanding = null;
    const sequence = this.toggleVisualSequence;
    this.scheduleTogglePhase(
      () => this.finishToggleAnimation(fromState, sequence),
      this.toggleDragReturnMs,
      sequence
    );
  }

  private resetToggleInteraction(state: string) {
    this.toggleUiState = state;
    this.toggleDotState = state;
    this.toggleVisualFrom = state;
    this.toggleVisualTo = state;
    this.toggleVisualPhase = 'idle';
  }

  private confirmToggleState(_previousState: string, targetState: string) {
    targetState = targetState == 'on' ? 'on' : 'off';
    if (this.toggleFeedbackTimer) {
      clearTimeout(this.toggleFeedbackTimer);
      this.toggleFeedbackTimer = undefined;
    }
    this.toggleFeedbackState = targetState;
    this.toggleFeedbackConfirmed = true;
    const pending = WidgetButtonComponent.pendingToggleAnimations[this.getToggleAnimationKey()];
    if (pending) pending.target = targetState;

    if (this.toggleCommandAwaitingFeedback || pending) {
      this.toggleCommandAwaitingFeedback = true;
      if (this.toggleVisualPhase == 'outbound' || this.toggleVisualPhase == 'awaiting') return;
      if (this.toggleVisualPhase == 'landing') {
        if (this.toggleLandingTarget != targetState) this.toggleCorrectionAfterLanding = targetState;
        return;
      }
      if (this.toggleVisualPhase == 'returning' || this.toggleVisualPhase == 'drag-returning') {
        if (this.toggleVisualFrom != targetState) this.toggleCorrectionAfterLanding = targetState;
        return;
      }
      if (this.toggleVisualPhase == 'dragging') return;
      if (this.toggleUiState != targetState) {
        this.startToggleCorrection(this.toggleUiState, targetState, true);
      } else {
        this.completeTogglePending();
      }
      return;
    }

    if (this.toggleInteractionActive) return;
    if (this.toggleVisualPhase == 'idle') {
      if (this.toggleUiState != targetState) this.startToggleCorrection(this.toggleUiState, targetState, false);
    } else if (this.toggleVisualTo != targetState) {
      this.toggleCorrectionAfterLanding = targetState;
    }
  }

  private scheduleToggleCheckpoint(sequence: number, outboundRemaining: number) {
    this.scheduleTogglePhase(() => {
      if (this.toggleVisualPhase == 'outbound') this.toggleVisualPhase = 'awaiting';
      const minimumFeedbackCheckMs = this.isIos261()
        ? this.toggleMinimumFeedbackCheckMs
        : this.classicToggleMinimumFeedbackCheckMs;
      const decisionPauseMs = this.isIos261()
        ? this.toggleDecisionPauseMs
        : this.classicToggleDecisionPauseMs;
      const feedbackWaitRemaining = this.toggleCommandCommittedAt > 0
        ? Math.max(0, minimumFeedbackCheckMs - (Date.now() - this.toggleCommandCommittedAt))
        : 0;
      this.scheduleTogglePhase(
        () => this.resolveToggleCheckpoint(sequence),
        Math.max(decisionPauseMs, feedbackWaitRemaining),
        sequence
      );
    }, Math.max(0, outboundRemaining), sequence);
  }

  private resolveToggleCheckpoint(sequence: number) {
    if (sequence != this.toggleVisualSequence || !this.toggleCommandAwaitingFeedback) return;
    const intendedState = this.toggleVisualTo;
    const landingState = resolveToggleLandingState(intendedState, this.toggleFeedbackState);
    if (this.toggleFeedbackConfirmed && landingState == this.toggleVisualFrom && landingState != intendedState) {
      this.startToggleReturn(sequence, true);
      return;
    }
    this.startToggleLanding(landingState, sequence);
  }

  private startToggleLanding(targetState: string, sequence: number) {
    if (sequence != this.toggleVisualSequence) return;
    this.toggleLandingTarget = targetState;
    this.toggleUiState = targetState;
    this.toggleDotState = targetState;
    this.toggleVisualTo = targetState;
    this.toggleVisualPhase = 'landing';
    this.scheduleTogglePhase(
      () => this.finishToggleAnimation(targetState, sequence),
      this.toggleLandingMs,
      sequence
    );
  }

  private startToggleReturn(sequence: number, settledByFeedback = false) {
    if (sequence != this.toggleVisualSequence) return;
    if (!settledByFeedback) {
      this.toggleFeedbackConfirmed = false;
      this.toggleFeedbackState = null;
      this.toggleCommandAwaitingFeedback = false;
    }
    this.toggleLandingTarget = this.toggleVisualFrom;
    this.toggleUiState = this.toggleVisualFrom;
    this.toggleDotState = this.toggleVisualFrom;
    this.toggleVisualPhase = 'returning';
    this.scheduleTogglePhase(
      () => this.finishToggleAnimation(this.toggleVisualFrom, sequence),
      this.toggleLandingMs,
      sequence
    );
  }

  private finishToggleAnimation(finalState: string, sequence: number) {
    if (sequence != this.toggleVisualSequence) return;
    this.toggleUiState = finalState;
    this.toggleDotState = finalState;
    this.toggleVisualPhase = 'idle';
    this.toggleVisualFrom = finalState;
    this.toggleVisualTo = finalState;
    this.toggleDragProgress = finalState == 'on' ? 1 : 0;
    this.toggleDragTranslate = this.toggleDragProgress * this.toggleDragTravel;

    const correctionState = this.toggleCorrectionAfterLanding;
    this.toggleCorrectionAfterLanding = null;
    if (correctionState && correctionState != finalState) {
      this.startToggleCorrection(finalState, correctionState, this.toggleCommandAwaitingFeedback);
      return;
    }

    if (this.toggleCommandAwaitingFeedback && !this.toggleFeedbackConfirmed) return;
    this.completeTogglePending();
  }

  private startToggleCorrection(fromState: string, targetState: string, settlesPending: boolean) {
    if (fromState == targetState) {
      this.toggleUiState = targetState;
      this.toggleDotState = targetState;
      if (settlesPending) this.completeTogglePending();
      return;
    }

    this.clearToggleTimers();
    this.toggleVisualSequence += 1;
    this.toggleVisualFrom = fromState;
    this.toggleVisualTo = targetState;
    this.toggleUiState = targetState;
    this.toggleDotState = fromState;
    this.toggleVisualPhase = 'outbound';
    this.toggleFeedbackConfirmed = settlesPending;
    this.toggleFeedbackState = targetState;
    this.toggleCommandAwaitingFeedback = settlesPending;
    this.toggleCorrectionAfterLanding = null;
    this.toggleVisualStartedAt = Date.now();
    const sequence = this.toggleVisualSequence;
    this.scheduleTogglePhase(() => {
      if (this.toggleVisualPhase == 'outbound') this.toggleVisualPhase = 'awaiting';
      this.scheduleTogglePhase(
        () => this.startToggleLanding(targetState, sequence),
        this.toggleDecisionPauseMs,
        sequence
      );
    }, this.toggleOutboundMs, sequence);
  }

  private rememberPendingToggle(fromState: string, targetState: string, startedAt: number, deadlineStartedAt = Date.now()) {
    WidgetButtonComponent.pendingToggleAnimations[this.getToggleAnimationKey()] = {
      from: fromState,
      target: targetState,
      startedAt,
      expiresAt: deadlineStartedAt + this.toggleFeedbackDeadlineMs
    };
  }

  private armToggleFeedbackDeadline(sequence: number, delay = this.toggleFeedbackDeadlineMs) {
    if (this.toggleFeedbackTimer) clearTimeout(this.toggleFeedbackTimer);
    this.toggleFeedbackTimer = setTimeout(() => {
      this.toggleFeedbackTimer = undefined;
      if (sequence != this.toggleVisualSequence || !this.toggleCommandAwaitingFeedback || this.toggleFeedbackConfirmed) return;
      const fallbackState = this.observedToggleState == 'on' ? 'on' : 'off';
      this.toggleFeedbackConfirmed = true;
      this.toggleFeedbackState = fallbackState;
      if (this.toggleVisualPhase == 'landing') {
        if (this.toggleLandingTarget != fallbackState) this.toggleCorrectionAfterLanding = fallbackState;
        return;
      }
      if (this.toggleVisualPhase == 'idle') {
        if (this.toggleUiState != fallbackState) {
          this.startToggleCorrection(this.toggleUiState, fallbackState, true);
        } else {
          this.completeTogglePending();
        }
        return;
      }
      if (this.toggleVisualPhase == 'outbound' || this.toggleVisualPhase == 'awaiting') {
        this.resolveToggleCheckpoint(sequence);
      }
    }, Math.max(0, delay));
  }

  private completeTogglePending() {
    if (this.toggleFeedbackTimer) clearTimeout(this.toggleFeedbackTimer);
    this.toggleFeedbackTimer = undefined;
    this.toggleCommandAwaitingFeedback = false;
    this.toggleFeedbackConfirmed = false;
    this.toggleFeedbackState = null;
    this.toggleCorrectionAfterLanding = null;
    this.toggleCommandCommittedAt = 0;

    const key = this.getToggleAnimationKey();
    delete WidgetButtonComponent.pendingToggleAnimations[key];
  }

  private restorePendingToggleAnimation(currentState: string) {
    const key = this.getToggleAnimationKey();
    const pending = WidgetButtonComponent.pendingToggleAnimations[key];
    if (!pending) return;

    if (Date.now() > pending.expiresAt + this.toggleLandingMs) {
      delete WidgetButtonComponent.pendingToggleAnimations[key];
      return;
    }

    if (currentState != pending.from) {
      delete WidgetButtonComponent.pendingToggleAnimations[key];
      this.startToggleCorrection(pending.from, currentState, false);
      return;
    }

    this.clearToggleTimers();
    this.toggleVisualSequence += 1;
    this.toggleVisualFrom = pending.from;
    this.toggleVisualTo = pending.target;
    this.toggleUiState = pending.from;
    this.toggleDotState = pending.from;
    this.toggleFeedbackConfirmed = false;
    this.toggleFeedbackState = null;
    this.toggleCommandAwaitingFeedback = true;
    this.toggleCorrectionAfterLanding = null;
    this.toggleVisualStartedAt = pending.startedAt;

    const sequence = this.toggleVisualSequence;
    const now = Date.now();
    const outboundEndsAt = pending.startedAt + this.toggleOutboundMs;
    if (now < outboundEndsAt) {
      this.toggleVisualPhase = 'outbound';
      this.scheduleToggleCheckpoint(sequence, outboundEndsAt - now);
    } else if (now < pending.expiresAt) {
      this.toggleUiState = pending.target;
      this.toggleDotState = pending.target;
      this.toggleVisualFrom = pending.target;
      this.toggleVisualTo = pending.target;
      this.toggleVisualPhase = 'idle';
    } else {
      this.toggleCommandAwaitingFeedback = false;
      delete WidgetButtonComponent.pendingToggleAnimations[key];
      return;
    }

    const remaining = Math.max(0, pending.expiresAt - now);
    this.armToggleFeedbackDeadline(sequence, remaining);
  }

  private getToggleAnimationKey(): string {
    const deviceId = this.device && (this.device.deviceName || this.device.name || this.device.id);
    return `${deviceId || 'device'}:${this.key}`;
  }

  private isIos261(): boolean {
    return this.document.documentElement.getAttribute('data-blinker-variant') == 'ios26.1';
  }

  private readToggleTravel(element: HTMLElement): number {
    const rootStyle = this.document.defaultView
      ? this.document.defaultView.getComputedStyle(this.document.documentElement)
      : null;
    const configured = rootStyle
      ? parseFloat(rootStyle.getPropertyValue('--ios261-toggle-travel'))
      : NaN;
    if (Number.isFinite(configured) && configured > 0) return configured;
    return Math.max(1, (element.offsetWidth || element.getBoundingClientRect().width) * 0.36);
  }

  private isMatchingTogglePointer(event: any): boolean {
    return this.togglePointerId === null || event.pointerId === this.togglePointerId;
  }

  private releaseTogglePointer() {
    if (this.togglePointerElement && this.togglePointerId !== null) {
      try {
        if (this.togglePointerElement.hasPointerCapture && this.togglePointerElement.hasPointerCapture(this.togglePointerId)) {
          this.togglePointerElement.releasePointerCapture(this.togglePointerId);
        }
      } catch (_error) { }
    }
    this.toggleInteractionActive = false;
    this.toggleInteractionMoved = false;
    this.toggleDragCommitted = false;
    this.togglePointerId = null;
    this.togglePointerElement = null;
  }

  private clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
  }

  private scheduleTogglePhase(callback: () => void, delay: number, sequence: number) {
    if (this.togglePhaseTimer) clearTimeout(this.togglePhaseTimer);
    this.togglePhaseTimer = setTimeout(() => {
      this.togglePhaseTimer = undefined;
      if (sequence == this.toggleVisualSequence) callback();
    }, delay);
  }

  private clearToggleTimers() {
    if (this.togglePhaseTimer) clearTimeout(this.togglePhaseTimer);
    if (this.toggleFeedbackTimer) clearTimeout(this.toggleFeedbackTimer);
    this.togglePhaseTimer = undefined;
    this.toggleFeedbackTimer = undefined;
  }

}
