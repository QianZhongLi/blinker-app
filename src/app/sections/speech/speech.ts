import {
  Component,
  ChangeDetectorRef,
  ElementRef,
  HostListener,
  ViewChild
} from '@angular/core';
import {
  NavController,
} from '@ionic/angular';
import { SpeechService, XiaozhiTranscript, SpeechCommandGroup } from './speech.service';
import { randomNum } from 'src/app/core/functions/func';
import { AudioService } from 'src/app/core/services/audio.service';
import { DataService } from 'src/app/core/services/data.service';


@Component({
  selector: 'page-speech',
  templateUrl: 'speech.html',
  styleUrls: ['speech.scss']
})
export class SpeechPage {

  private static readonly xiaozhiConnectionOwners = new WeakMap<SpeechService, object>();
  private readonly xiaozhiConnectionOwner = {};
  private xiaozhiConnectionReleased = false;

  get speechTextList() {
    return this.speechService.speechTextList
  }

  speechContent = "等待语音指令";
  speechMessages: XiaozhiTranscript[] = [];
  speechEmotion = '🙂';
  speechEmotionName = 'neutral';
  xiaozhiTextInput = '';
  pageHidden = document.hidden;
  xiaozhiState = 'idle';
  xiaozhiStarting = false;
  xiaozhiRequestPending = false;
  private xiaozhiVoiceSession = false;
  private xiaozhiVoiceRecorded = false;
  private failedUserAvatar = '';
  commandGroups: SpeechCommandGroup[] = [];
  commandGroupsLoading = false;

  get xiaozhiVoiceEnabled(): boolean { return this.xiaozhiVoiceSession; }

  get userAvatar(): string {
    const avatar = this.dataService.user?.avatar || 'assets/img/avatar.png';
    return avatar === this.failedUserAvatar ? 'assets/img/avatar.png' : avatar;
  }

  onUserAvatarError(event: Event): void {
    const image = event.target as HTMLImageElement;
    if (image.getAttribute('src') === 'assets/img/avatar.png') {
      image.style.visibility = 'hidden';
      return;
    }
    this.failedUserAvatar = this.dataService.user?.avatar || '';
    image.src = 'assets/img/avatar.png';
  }

  get xiaozhiGlowActive(): boolean {
    return this.isSpeechViewActive && this.xiaozhiVoiceSession && this.xiaozhiVoiceRecorded
      && ['listening', 'thinking', 'speaking'].indexOf(this.xiaozhiState) >= 0;
  }

  @HostListener('document:visibilitychange')
  onVisibilityChange(): void {
    this.pageHidden = document.hidden;
    if (this.pageHidden && this.isXiaozhi && this.isSpeechViewActive) {
      this.clearXiaozhiVoiceSession();
      this.speechService.pauseXiaozhiListening();
    }
  }

  get assistantLabel() {
    return this.speechService.assistantLabel;
  }

  get isXiaozhi() {
    return this.speechService.isXiaozhi;
  }

  private startTimer: number = null;
  private destroyed = false;
  private xiaozhiStoredHistory: XiaozhiTranscript[] = [];
  private xiaozhiVisibleHistoryStart = 0;
  private readonly xiaozhiInitialHistoryCount = 200;
  private readonly xiaozhiHistoryPageSize = 100;

  showSpeechCmdList;
  closeAnimate;

  contentSubject;
  actionSubject;
  transcriptSubject;
  emotionSubject;
  stateSubject;

  @ViewChild('xiaozhiTranscript', { static: false })
  xiaozhiTranscriptElement: ElementRef;

  constructor(
    private speechService: SpeechService,
    private navCtrl: NavController,
    private changeDetectorRef: ChangeDetectorRef,
    private elementRef: ElementRef<HTMLElement>,
    private audio: AudioService,
    private dataService: DataService
  ) {
  }

  ngOnInit(): void {
    this.destroyed = false;
    this.showSpeechCmdList = false;
    this.closeAnimate = false;
    if (this.isXiaozhi) {
      SpeechPage.xiaozhiConnectionOwners.set(this.speechService, this.xiaozhiConnectionOwner);
    }
    this.xiaozhiStoredHistory = this.isXiaozhi ? this.speechService.getXiaozhiHistory() : [];
    this.xiaozhiVisibleHistoryStart = Math.max(
      0,
      this.xiaozhiStoredHistory.length - this.xiaozhiInitialHistoryCount
    );
    this.speechMessages = this.xiaozhiStoredHistory.slice(this.xiaozhiVisibleHistoryStart);
    if (this.isXiaozhi) void this.loadCompleteXiaozhiHistory();
  }

  ngAfterViewInit(): void {
    this.contentSubject = this.speechService.action.subscribe(message => {
      if (!this.isSpeechViewActive) return;
      if (this.isXiaozhi) {
        if (message === 'Error' || message === 'NetError') this.clearXiaozhiVoiceSession();
        if (message === 'Sent' || message === 'Done') this.speechContent = '设备动作已执行';
        if (message === 'CannotControl') this.speechContent = '设备暂时无法控制';
        if (message === 'NotFound') this.speechContent = '没有匹配到设备动作';
        this.changeDetectorRef.detectChanges();
        return;
      }
      if (message == 'Sent') {
        //成功控制设备
        if (this.speechContent == '打开设备') {
          this.play("DeviceOpened");
        } else if (this.speechContent == '关闭设备') {
          this.play("DeviceClosed");
        } else if (this.speechContent.indexOf('打开') != -1) {
          this.play("Opened");
        } else if (this.speechContent.indexOf('关闭') != -1) {
          this.play("Closed");
        } else {
          this.play("Get");
        }
        this.close();
      } else if (message == 'Wait') {
        if (this.speechContent.indexOf('打开') != -1) {
          this.play("Opening");
        } else if (this.speechContent.indexOf('关闭') != -1) {
          this.play("Closing");
        } else {
          this.play("Wait");
        }
      } else if (message == 'Done') {
        if (this.speechContent.indexOf('打开') != -1) {
          this.play("Opened2");
        } else if (this.speechContent.indexOf('关闭') != -1) {
          this.play("Closed2");
        } else {
          this.play("Done");
        }
        this.close();
      }
      else {
        this.play(message);
      }
    });
    //获取识别到的内容，并显示
    this.actionSubject = this.speechService.content.subscribe((content: string) => {
      if (!this.isSpeechViewActive) return;
      this.speechContent = content.replace('。', '');
      this.changeDetectorRef.detectChanges();
    });
    this.transcriptSubject = this.speechService.xiaozhiTranscript.subscribe(entry => {
      if (!this.isSpeechViewActive) return;
      const shouldFollowLatest = this.isXiaozhiTranscriptNearBottom();
      this.appendXiaozhiMessage(entry);
      this.changeDetectorRef.detectChanges();
      if (shouldFollowLatest) this.scrollXiaozhiTranscriptToBottom();
    });
    this.emotionSubject = this.speechService.xiaozhiEmotion.subscribe(emotion => {
      if (!this.isSpeechViewActive) return;
      this.speechEmotion = emotion.glyph;
      this.speechEmotionName = emotion.name;
      this.changeDetectorRef.detectChanges();
    });
    if (this.isXiaozhi) {
      this.stateSubject = this.speechService.xiaozhiStateChanges.subscribe(state => {
        if (!this.isSpeechViewActive) return;
        this.xiaozhiState = state;
        if (state === 'listening' && this.xiaozhiVoiceSession) this.xiaozhiVoiceRecorded = true;
        if (state === 'idle' || state === 'standby' || state === 'error') {
          this.clearXiaozhiVoiceSession();
        }
        this.changeDetectorRef.detectChanges();
      });
      void this.startXiaozhiVoice();
    } else {
      this.start();
    }
    this.scrollXiaozhiTranscriptToBottom();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.clearXiaozhiVoiceSession();
    this.clearStartTimer();
    if (this.isXiaozhi) this.speechService.flushXiaozhiHistoryNow();
    this.contentSubject?.unsubscribe();
    this.actionSubject?.unsubscribe();
    this.transcriptSubject?.unsubscribe();
    this.emotionSubject?.unsubscribe();
    this.stateSubject?.unsubscribe();
    if (this.isXiaozhi) this.releaseXiaozhiConnection();
    else this.speechService.end();
  }

  start() {
    if (this.isXiaozhi) {
      void this.startXiaozhiVoice();
      return;
    }
    this.clearStartTimer();
    this.play("Begin");
    this.speechContent = '等待语音指令';
    this.showSpeechCmdList = false;
    this.speechService.end();
    this.startTimer = window.setTimeout(() => {
      this.startTimer = null;
      if (this.destroyed) return;
      this.speechService.getSpeechCmd();
      void this.speechService.start();
    }, 350);
  }

  close() {
    this.closeView();
  }

  async closeView() {
    if (!this.isSpeechViewActive) return;
    this.closeAnimate = true;
    this.clearXiaozhiVoiceSession();
    this.clearStartTimer();
    if (this.isXiaozhi) this.releaseXiaozhiConnection();
    else this.speechService.end();
    const modal = this.elementRef.nativeElement.closest('ion-modal') as HTMLIonModalElement;
    if (modal) {
      await modal.dismiss();
    } else {
      this.navCtrl.pop();
    }
  }

  play(action) {
    if (this.isXiaozhi) return;
    const choices = this.speechService.audio[action];
    if (!choices?.length) return;
    let audioName = choices[randomNum(0, choices.length - 1)];
    this.audio.play(audioName)
  }

  async help() {
    if (this.isXiaozhi) {
      if (!this.isSpeechViewActive) return;
      this.showSpeechCmdList = !this.showSpeechCmdList;
      if (!this.showSpeechCmdList) return;
      this.commandGroups = this.speechService.getLocalCommandGroups();
      this.commandGroupsLoading = true;
      try {
        const groups = await this.speechService.loadLocalCommandGroups();
        if (this.isSpeechViewActive) this.commandGroups = groups;
      } catch (_) {
        // Cached groups remain useful when the network is unavailable.
      } finally {
        this.commandGroupsLoading = false;
        if (this.isSpeechViewActive) this.changeDetectorRef.detectChanges();
      }
      return;
    }
    this.clearStartTimer();
    this.speechService.end();
    this.showSpeechCmdList = true;
    this.changeDetectorRef.detectChanges();
    this.play("Help");
  }

  runCommand(command: string) {
    this.clearStartTimer();
    this.speechService.end();
    this.speechContent = command;
    this.showSpeechCmdList = false;
    this.changeDetectorRef.detectChanges();
    void this.speechService.process(command);
  }

  onXiaozhiTextInput(event: Event) {
    this.xiaozhiTextInput = String((event.target as HTMLInputElement)?.value || '').slice(0, 500);
  }

  focusXiaozhiTextInput() {
    // Text focus does not silently disable the user's continuous voice session.
  }

  async sendXiaozhiText(event?: Event) {
    event?.preventDefault();
    if (this.xiaozhiRequestPending || this.xiaozhiStarting || !this.isSpeechViewActive) return;
    const draft = this.xiaozhiTextInput;
    const text = this.xiaozhiTextInput.trim();
    if (!text) return;
    this.xiaozhiRequestPending = true;
    const previousContent = this.speechContent;
    try {
      const accepted = await this.speechService.sendXiaozhiText(text);
      if (accepted && this.xiaozhiTextInput === draft) this.xiaozhiTextInput = '';
    } catch (error) {
      this.showXiaozhiRequestError(error, previousContent);
    } finally {
      this.xiaozhiRequestPending = false;
      if (this.isSpeechViewActive) this.changeDetectorRef.detectChanges();
    }
  }

  private async startXiaozhiVoice(): Promise<void> {
    if (!this.isSpeechViewActive) return;
    if (this.xiaozhiVoiceSession) {
      this.clearXiaozhiVoiceSession();
      this.speechService.pauseXiaozhiListening();
      return;
    }
    if (this.xiaozhiStarting || this.xiaozhiRequestPending) return;
    this.xiaozhiStarting = true;
    this.xiaozhiVoiceSession = true;
    this.xiaozhiVoiceRecorded = false;
    const previousContent = this.speechContent;
    try {
      const started = await this.speechService.start();
      if (!started) this.clearXiaozhiVoiceSession();
      else if (!this.xiaozhiVoiceSession && this.isSpeechViewActive) {
        this.speechService.end();
      }
    } catch (error) {
      this.clearXiaozhiVoiceSession();
      this.showXiaozhiRequestError(error, previousContent);
    } finally {
      this.xiaozhiStarting = false;
      if (!this.isSpeechViewActive) {
        this.clearXiaozhiVoiceSession();
        this.releaseXiaozhiConnection();
      }
      else this.changeDetectorRef.detectChanges();
    }
  }

  private get ownsXiaozhiConnection(): boolean {
    return SpeechPage.xiaozhiConnectionOwners.get(this.speechService) === this.xiaozhiConnectionOwner;
  }

  private get isSpeechViewActive(): boolean {
    return !this.destroyed && !this.closeAnimate && (!this.isXiaozhi || this.ownsXiaozhiConnection);
  }

  private releaseXiaozhiConnection(): void {
    // A late close/prepare/start from an older modal must not disconnect its successor.
    if (this.xiaozhiConnectionReleased || !this.ownsXiaozhiConnection) return;
    this.xiaozhiConnectionReleased = true;
    this.speechService.disconnectXiaozhi();
  }

  private clearXiaozhiVoiceSession(): void {
    this.xiaozhiVoiceSession = false;
    this.xiaozhiVoiceRecorded = false;
  }

  private showXiaozhiRequestError(error: unknown, previousContent: string): void {
    if (!this.isSpeechViewActive || this.speechContent !== previousContent) return;
    this.speechContent = error instanceof Error ? error.message : '小智请求失败，请重试';
  }

  trackSpeechMessage(_index: number, message: XiaozhiTranscript) {
    return message;
  }

  onXiaozhiTranscriptScroll(event: Event): void {
    const element = event.target as HTMLElement;
    if (!element || element.scrollTop > 8 || this.xiaozhiVisibleHistoryStart <= 0) return;

    const previousHeight = element.scrollHeight;
    const nextStart = Math.max(0, this.xiaozhiVisibleHistoryStart - this.xiaozhiHistoryPageSize);
    const olderMessages = this.xiaozhiStoredHistory.slice(nextStart, this.xiaozhiVisibleHistoryStart);
    this.xiaozhiVisibleHistoryStart = nextStart;
    this.speechMessages = olderMessages.concat(this.speechMessages);
    this.changeDetectorRef.detectChanges();
    window.requestAnimationFrame(() => {
      element.scrollTop = element.scrollHeight - previousHeight;
    });
  }

  private appendXiaozhiMessage(entry: XiaozhiTranscript): void {
    this.mergeXiaozhiMessage(this.xiaozhiStoredHistory, entry);
    this.mergeXiaozhiMessage(this.speechMessages, entry);
  }

  private mergeXiaozhiMessage(messages: XiaozhiTranscript[], entry: XiaozhiTranscript): void {
    const text = String(entry?.text || '').trim();
    if (!text) return;
    const role = entry.role;
    const timestamp = Number(entry.timestamp) || Date.now();
    const last = messages[messages.length - 1];

    if (last && last.role === role) {
      if (last.text === text) {
        if (role === 'assistant' && entry.emotion) last.emotion = { ...entry.emotion };
        return;
      }
      const isAssistantContinuation = role === 'assistant'
        && Math.abs(timestamp - Number(last.timestamp || 0)) <= 30000;
      if (isAssistantContinuation && entry.emotion) last.emotion = { ...entry.emotion };
      if (isAssistantContinuation && text.indexOf(last.text) === 0) {
        last.text = text;
        last.timestamp = timestamp;
        return;
      }
      if (isAssistantContinuation && last.text.indexOf(text) >= 0) return;
      if (isAssistantContinuation) {
        last.text = this.joinTranscriptText(last.text, text);
        last.timestamp = timestamp;
        return;
      }
    }

    messages.push({ role, text, timestamp, ...(entry.emotion ? { emotion: { ...entry.emotion } } : {}) });
  }

  private async loadCompleteXiaozhiHistory(): Promise<void> {
    const history = await this.speechService.getCompleteXiaozhiHistory();
    if (this.destroyed || !this.isXiaozhi) return;
    this.xiaozhiStoredHistory = history;
    this.xiaozhiVisibleHistoryStart = Math.max(
      0,
      history.length - this.xiaozhiInitialHistoryCount
    );
    this.speechMessages = history.slice(this.xiaozhiVisibleHistoryStart);
    this.changeDetectorRef.detectChanges();
    this.scrollXiaozhiTranscriptToBottom();
  }

  private joinTranscriptText(left: string, right: string): string {
    const needsSpace = /[a-z0-9]$/i.test(left) && /^[a-z0-9]/i.test(right);
    return `${left}${needsSpace ? ' ' : ''}${right}`;
  }

  private scrollXiaozhiTranscriptToBottom(): void {
    window.requestAnimationFrame(() => {
      const element = this.xiaozhiTranscriptElement?.nativeElement as HTMLElement;
      if (element) element.scrollTop = element.scrollHeight;
    });
  }

  private isXiaozhiTranscriptNearBottom(): boolean {
    const element = this.xiaozhiTranscriptElement?.nativeElement as HTMLElement;
    if (!element) return true;
    return element.scrollHeight - element.scrollTop - element.clientHeight <= 48;
  }

  private clearStartTimer(): void {
    if (this.startTimer != null) window.clearTimeout(this.startTimer);
    this.startTimer = null;
  }

}
