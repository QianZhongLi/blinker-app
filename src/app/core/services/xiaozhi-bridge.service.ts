import { Injectable } from '@angular/core';
import { BehaviorSubject, Subject } from 'rxjs';
import { VoiceAssistantService } from './voice-assistant.service';

export type XiaozhiBridgeState = 'idle' | 'connecting' | 'online' | 'listening' | 'speaking' | 'standby' | 'error';

export interface XiaozhiMcpTool {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: { [key: string]: any };
    required: string[];
  };
}

export interface XiaozhiBridgeEvent {
  type: string;
  [key: string]: any;
}

@Injectable({ providedIn: 'root' })
export class XiaozhiBridgeService {
  readonly state = new BehaviorSubject<XiaozhiBridgeState>('idle');
  readonly events = new Subject<XiaozhiBridgeEvent>();

  private socket: WebSocket = null;
  private connectPromise: Promise<void> = null;
  private connectResolve: () => void = null;
  private connectReject: (error: Error) => void = null;
  private connectTimer: number = null;
  private tools: XiaozhiMcpTool[] = [];
  private intentionalClose = false;
  private upstreamReady = false;
  private connectionWanted = false;
  private connectionGeneration = 0;
  private activeBridgeUrl = '';
  private readonly inputSampleRate = 16000;
  private readonly inputFrameSamples = 960;
  private readonly outputSampleRate = 24000;
  private mobileStream: MediaStream = null;
  private captureContext: AudioContext = null;
  private captureSource: MediaStreamAudioSourceNode = null;
  private captureProcessor: ScriptProcessorNode = null;
  private captureMute: GainNode = null;
  private capturePcm = new Int16Array(32768);
  private capturePcmLength = 0;
  private mobileCaptureActive = false;
  private captureGeneration = 0;
  private playbackContext: AudioContext = null;
  private playbackCursor = 0;
  private continuousListening = false;
  private listeningGeneration = 0;
  private resumeTimer: number = null;
  private nativeEpoch = 0;

  get listeningEnabled(): boolean { return this.continuousListening; }

  constructor(private voiceAssistant: VoiceAssistantService) {
    if (typeof window !== 'undefined') {
      window.addEventListener('blinker-xiaozhi-discovery', () => {
        if (this.voiceAssistant.nativeXiaozhi) return;
        if (!this.connectionWanted) return;
        const discovered = this.voiceAssistant.discoveredBridgeUrl;
        if (!this.activeBridgeUrl && this.connectPromise) return;
        if (discovered && discovered === this.activeBridgeUrl) return;
        this.disconnect(false);
        if (discovered) {
          this.connect(this.tools).catch(() => { });
        } else {
          this.state.next('error');
          this.events.next({ type: 'error', message: '小智桥接器已离线，正在重新发现' });
        }
      });
      window.addEventListener('blinker-xiaozhi-native', (message: CustomEvent) => {
        if (!this.voiceAssistant.nativeXiaozhi || !this.connectionWanted || message.detail?.epoch !== this.nativeEpoch) return;
        const event = message.detail;
        if (event.type === 'activation') {
          this.clearConnectTimer();
          this.connectTimer = window.setTimeout(() => this.failConnect('小智激活等待超时，请重新连接'), 310000);
        } else if (event.type === 'reconnecting') {
          this.upstreamReady = false;
          this.disableContinuousListening();
          this.state.next('connecting');
          this.events.next(event);
          return;
        } else if (event.type === 'listening') {
          this.continuousListening = event.enabled === true;
          return;
        } else if (event.type === 'input_error') {
          this.disableContinuousListening();
          this.events.next(event);
          return;
        }
        this.handleMessage(event);
      });
    }
  }

  get isReady(): boolean {
    return this.upstreamReady && (this.voiceAssistant.nativeXiaozhi || this.socket?.readyState === WebSocket.OPEN);
  }

  async connect(tools: XiaozhiMcpTool[]): Promise<void> {
    this.tools = Array.isArray(tools) ? tools : [];
    this.connectionWanted = true;
    if (this.isReady) {
      this.send({ type: 'configure', tools: this.tools });
      return;
    }
    if (this.connectPromise) return this.connectPromise;

    this.disconnect(false);
    const generation = this.connectionGeneration;
    this.intentionalClose = false;
    this.state.next('connecting');
    this.connectPromise = new Promise<void>((resolve, reject) => {
      this.connectResolve = resolve;
      this.connectReject = reject;
    });
    const pendingConnection = this.connectPromise;
    // A cancellation can arrive while discovery/probing is still awaited.
    pendingConnection.catch(() => { });

    try {
      if (this.voiceAssistant.nativeXiaozhi) {
        // Each native connection carries an epoch so a previous page cannot update this one.
        this.nativeEpoch = Math.max(Date.now(), this.nativeEpoch + 1);
        this.connectTimer = window.setTimeout(() => this.failConnect('小智原生连接超时，请检查网络后重试'), 35000);
        if (!this.send({ type: 'connect', tools: this.tools })) this.failConnect('小智原生模块不可用，请重启 APP');
        return pendingConnection;
      }
      await this.voiceAssistant.waitForDiscovery();
      if (generation !== this.connectionGeneration) return pendingConnection;
      const bridgeUrl = await this.resolveReachableBridgeUrl(1800);
      if (generation !== this.connectionGeneration) return pendingConnection;
      if (!bridgeUrl) {
        this.failConnect('未检测到小智桥接器，请确认手机与电脑在同一网络');
        return pendingConnection;
      }
      const socket = new WebSocket(bridgeUrl);
      this.socket = socket;
      this.activeBridgeUrl = bridgeUrl;
      socket.binaryType = 'arraybuffer';
      socket.onopen = () => {
        if (this.socket !== socket) return;
        this.clearConnectTimer();
        // The browser has only reached the local bridge at this point. The
        // upstream Xiaozhi hello event is the authority for the online state.
        this.state.next('connecting');
        this.send({ type: 'configure', tools: this.tools });
        this.send({ type: 'connect' });
        this.connectTimer = window.setTimeout(() => this.failConnect('小智服务器握手超时，请检查网络后重试'), 18000);
      };
      socket.onmessage = event => {
        if (this.socket === socket) this.handleMessage(event.data);
      };
      socket.onerror = () => {
        if (this.socket !== socket) return;
        this.failConnect('小智桥接连接失败');
      };
      socket.onclose = () => {
        if (this.socket !== socket) return;
        this.disableContinuousListening();
        this.stopMobileCapture();
        this.upstreamReady = false;
        this.socket = null;
        if (this.connectPromise) {
          this.failConnect('小智桥接连接已关闭');
          return;
        }
        if (!this.intentionalClose) {
          this.state.next('error');
          this.events.next({ type: 'error', message: '小智桥接连接已关闭' });
        } else {
          this.state.next('idle');
        }
      };
      this.connectTimer = window.setTimeout(() => this.failConnect('小智桥接连接超时'), 6000);
    } catch (error) {
      if (generation === this.connectionGeneration) {
        this.failConnect(error instanceof Error ? error.message : '小智桥接连接失败');
      }
    }

    return pendingConnection;
  }

  async startListening(): Promise<boolean> {
    if (!this.isReady) return false;
    const intent = ++this.listeningGeneration;
    this.continuousListening = true;
    this.clearResumeTimer();
    try {
      const started = this.voiceAssistant.nativeXiaozhi
        ? this.send({ type: 'listen', state: 'start' })
        : !this.shouldUseMobileAudio()
        ? this.send({ type: 'listen', state: 'start', source: 'bridge_microphone' })
        : this.mobileCaptureActive ? this.sendPhoneListenStart() : await this.startMobileCapture();
      if (intent !== this.listeningGeneration) return false;
      if (!started) this.disableContinuousListening();
      return started;
    } catch (error) {
      if (intent !== this.listeningGeneration) return false;
      this.disableContinuousListening();
      this.stopMobileCapture();
      throw error;
    }
  }

  stopListening(): boolean {
    this.disableContinuousListening();
    this.stopMobileCapture();
    return this.send({ type: 'listen', state: 'stop' });
  }

  pauseListening(): boolean {
    this.disableContinuousListening();
    this.stopMobileCapture();
    return this.send({ type: 'listen', state: 'pause' });
  }

  sendText(text: string): boolean {
    const content = String(text || '').trim();
    if (!content || !this.isReady) return false;
    this.clearResumeTimer();
    this.capturePcmLength = 0;
    this.state.next('online');
    return this.send({ type: 'text', text: content.slice(0, 500) });
  }

  sendToolResult(callId: string | number, success: boolean, message: string): boolean {
    return this.send({ type: 'tool_result', callId, success, message });
  }

  disconnect(intentional = true): void {
    if (this.voiceAssistant.nativeXiaozhi) this.send({ type: 'disconnect' });
    ++this.nativeEpoch;
    this.disableContinuousListening();
    ++this.connectionGeneration;
    this.upstreamReady = false;
    this.activeBridgeUrl = '';
    if (intentional) this.connectionWanted = false;
    this.intentionalClose = intentional;
    this.clearConnectTimer();
    this.stopMobileCapture();
    this.closePlayback();
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try { socket.close(); } catch (_error) { }
    }
    if (this.connectPromise) {
      this.connectReject?.(new Error('小智桥接连接已取消'));
      this.resetConnectPromise();
    }
    if (intentional) this.state.next('idle');
  }

  async probe(): Promise<{ ok: boolean; message: string }> {
    if (this.voiceAssistant.nativeXiaozhi) {
      return { ok: true, message: this.isReady ? '小智已通过手机直连' : '原生客户端已就绪，请进入小智完成激活与连接' };
    }
    await this.voiceAssistant.waitForDiscovery();
    for (const bridgeUrl of this.voiceAssistant.bridgeCandidates) {
      const attempt = await this.probeBridgeUrl(bridgeUrl, 12000, true);
      if (!attempt.reachable) continue;
      if (attempt.result.ok) this.voiceAssistant.setBridgeUrl(bridgeUrl);
      return attempt.result;
    }
    return { ok: false, message: '未检测到小智桥接器，请确认手机与电脑在同一网络' };
  }

  private healthUrl(bridgeUrl: string, inspectCloud = false): string {
    const url = new URL(bridgeUrl);
    url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
    const endpoint = inspectCloud ? '/probe' : '/health';
    url.pathname = /\/app\/?$/.test(url.pathname)
      ? url.pathname.replace(/\/app\/?$/, endpoint)
      : endpoint;
    url.search = '';
    url.hash = '';
    return url.toString();
  }

  private async resolveReachableBridgeUrl(timeoutMs: number): Promise<string> {
    for (const bridgeUrl of this.voiceAssistant.bridgeCandidates) {
      const attempt = await this.probeBridgeUrl(bridgeUrl, timeoutMs);
      if (!attempt.reachable) continue;
      this.voiceAssistant.setBridgeUrl(bridgeUrl);
      return bridgeUrl;
    }
    return '';
  }

  private async probeBridgeUrl(
    bridgeUrl: string,
    timeoutMs: number,
    inspectCloud = false
  ): Promise<{ reachable: boolean; result: { ok: boolean; message: string } }> {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = window.setTimeout(() => controller?.abort(), timeoutMs);
    try {
      const response = await fetch(this.healthUrl(bridgeUrl, inspectCloud), {
        cache: 'no-store',
        signal: controller?.signal
      });
      if (!response.ok) {
        return {
          reachable: false,
          result: { ok: false, message: `桥接服务返回 HTTP ${response.status}` }
        };
      }
      const body = await response.json();
      if (body?.service !== 'blinker-xiaozhi' || body?.protocolVersion !== 1) {
        return { reachable: false, result: { ok: false, message: '该地址不是兼容的小智桥接器' } };
      }
      if (body?.ok !== true) {
        return {
          reachable: true,
          result: { ok: false, message: body?.lastError || '小智桥接检测失败' }
        };
      }
      if (body?.activation) {
        const code = String(body.activation.code || '').trim();
        return {
          reachable: true,
          result: {
            ok: true,
            message: code
              ? `桥接器在线，请在 xiaozhi.me 输入激活码 ${code}`
              : '桥接器在线，等待小智激活'
          }
        };
      }
      if (body?.audioAvailable === false && body?.codecAvailable === false) {
        return {
          reachable: true,
          result: {
            ok: false,
            message: `桥接器在线，但本机音频不可用：${body.audioError || '请运行 setup.ps1'}`
          }
        };
      }
      return {
        reachable: true,
        result: {
          ok: true,
          message: body?.upstreamConnected
            ? '桥接器与小智均已连接'
            : '桥接器在线，等待启动小智会话'
        }
      };
    } catch (_error) {
      return {
        reachable: false,
        result: { ok: false, message: '未检测到小智桥接器' }
      };
    } finally {
      window.clearTimeout(timer);
    }
  }

  private send(payload: any): boolean {
    if (this.voiceAssistant.nativeXiaozhi) {
      try {
        (window as any).BlinkerXiaozhiNative.postMessage(JSON.stringify({ ...payload, epoch: this.nativeEpoch }));
        return true;
      } catch (_error) { return false; }
    }
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    try {
      this.socket.send(JSON.stringify(payload));
      return true;
    } catch (_error) {
      return false;
    }
  }

  private handleMessage(raw: any): void {
    if (raw instanceof ArrayBuffer) {
      this.playRemotePcm(raw);
      return;
    }
    if (typeof Blob !== 'undefined' && raw instanceof Blob) {
      raw.arrayBuffer().then(buffer => this.playRemotePcm(buffer)).catch(() => { });
      return;
    }

    let event: XiaozhiBridgeEvent;
    try {
      event = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (_error) {
      return;
    }
    if (!event || typeof event.type !== 'string') return;

    if (event.type === 'ready' && event.upstreamConnected === true) {
      this.upstreamReady = true;
      this.clearConnectTimer();
      this.state.next('online');
      this.connectResolve?.();
      this.resetConnectPromise();
    } else if (event.type === 'status') {
      const next = event.state as XiaozhiBridgeState;
      if (['idle', 'connecting', 'online', 'listening', 'speaking', 'standby', 'error'].indexOf(next) >= 0) {
        const unconfirmedOnline = next === 'online' && !this.upstreamReady;
        this.state.next(unconfirmedOnline ? (this.connectPromise ? 'connecting' : 'error') : next);
      }
      if (next === 'speaking') {
        this.clearResumeTimer();
        this.capturePcmLength = 0;
      }
      if ((next === 'speaking' && !this.continuousListening) || next === 'error' || next === 'standby' || next === 'idle') {
        this.stopMobileCapture();
      }
      if (next === 'error' || next === 'standby' || next === 'idle') this.disableContinuousListening();
      if (next === 'error' || next === 'standby' || next === 'idle') this.upstreamReady = false;
      if (next === 'error' && this.connectPromise) {
        this.failConnect(event.text || '小智服务器连接失败');
        return;
      }
    } else if (event.type === 'standby') {
      this.disableContinuousListening();
      this.upstreamReady = false;
      this.stopMobileCapture();
      this.state.next('standby');
    } else if (event.type === 'error' || event.type === 'response_timeout') {
      this.disableContinuousListening();
      this.upstreamReady = false;
      this.stopMobileCapture();
      this.state.next('error');
      if (this.connectPromise) {
        this.failConnect(event.message || '小智服务器连接失败');
        return;
      }
    }
    if (event.type === 'tts' && event.state === 'start') this.clearResumeTimer();
    if (event.type === 'tts' && event.state === 'stop') this.resumeAfterPlayback(event.outputDelayMs);
    this.events.next(event);
  }

  private clearResumeTimer(): void {
    if (this.resumeTimer != null) window.clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
  }

  private disableContinuousListening(): void {
    ++this.listeningGeneration;
    this.continuousListening = false;
    this.clearResumeTimer();
  }

  private resumeAfterPlayback(bridgeDelayMs: number): void {
    if (this.voiceAssistant.nativeXiaozhi) return; // Native playback completion owns microphone resumption.
    this.clearResumeTimer();
    if (!this.continuousListening || !this.isReady) return;
    const generation = this.connectionGeneration;
    const queuedSeconds = this.playbackContext ? Math.max(0, this.playbackCursor - this.playbackContext.currentTime) : 0;
    const delay = Math.min(10000, Math.max(queuedSeconds * 1000, Number(bridgeDelayMs) || 0)) + 150;
    this.resumeTimer = window.setTimeout(() => {
      this.resumeTimer = null;
      if (!this.continuousListening || !this.isReady || generation !== this.connectionGeneration) return;
      this.startListening().catch(error => {
        this.disableContinuousListening();
        this.stopMobileCapture();
        this.state.next('error');
        this.events.next({ type: 'error', message: error instanceof Error ? error.message : '恢复聆听失败' });
      });
    }, delay);
  }

  private failConnect(message: string): void {
    if (this.voiceAssistant.nativeXiaozhi) this.send({ type: 'disconnect' });
    ++this.nativeEpoch;
    this.disableContinuousListening();
    ++this.connectionGeneration;
    this.upstreamReady = false;
    this.clearConnectTimer();
    this.stopMobileCapture();
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try { socket.close(); } catch (_error) { }
    }
    this.state.next('error');
    this.connectReject?.(new Error(message));
    this.resetConnectPromise();
    this.events.next({ type: 'error', message });
  }

  private clearConnectTimer(): void {
    if (this.connectTimer != null) window.clearTimeout(this.connectTimer);
    this.connectTimer = null;
  }

  private resetConnectPromise(): void {
    this.connectPromise = null;
    this.connectResolve = null;
    this.connectReject = null;
  }

  private shouldUseMobileAudio(): boolean {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
    const query = new URLSearchParams(window.location.search || '');
    if (query.get('xiaozhiAudio') === 'bridge') return false;
    if (query.get('xiaozhiAudio') === 'phone') return true;
    const userAgent = String(navigator.userAgent || '');
    const ipadDesktopMode = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    return /Android|iPhone|iPad|iPod|Mobile/i.test(userAgent) || ipadDesktopMode;
  }

  private async startMobileCapture(): Promise<boolean> {
    this.stopMobileCapture();
    const generation = this.captureGeneration;
    const getUserMedia = this.resolveGetUserMedia();
    if (!getUserMedia) {
      throw new Error('当前浏览器未提供麦克风接口，请检查浏览器麦克风权限');
    }

    const AudioContextCtor = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextCtor) throw new Error('当前手机浏览器不支持实时音频');

    this.ensurePlaybackContext(AudioContextCtor);
    const stream = await getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      },
      video: false
    });
    if (generation !== this.captureGeneration || !this.isReady) {
      stream.getTracks().forEach(track => track.stop());
      return false;
    }

    const context: AudioContext = new AudioContextCtor();
    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(4096, 1, 1);
    const mute = context.createGain();
    mute.gain.value = 0;

    this.mobileStream = stream;
    this.captureContext = context;
    this.captureSource = source;
    this.captureProcessor = processor;
    this.captureMute = mute;
    this.capturePcmLength = 0;
    this.mobileCaptureActive = true;

    if (!this.sendPhoneListenStart()) {
      this.stopMobileCapture();
      return false;
    }

    processor.onaudioprocess = event => {
      if (!this.mobileCaptureActive || !this.continuousListening || this.state.value !== 'listening') return;
      const samples = event.inputBuffer.getChannelData(0);
      this.appendCapturePcm(this.resampleToInt16(samples, context.sampleRate));
    };
    source.connect(processor);
    processor.connect(mute);
    mute.connect(context.destination);
    if (context.state === 'suspended') await context.resume();
    return true;
  }

  private sendPhoneListenStart(): boolean {
    this.capturePcmLength = 0;
    return this.send({ type: 'listen', state: 'start', source: 'app_pcm_s16le',
      sampleRate: this.inputSampleRate, frameDuration: 60 });
  }

  private resolveGetUserMedia(): ((constraints: MediaStreamConstraints) => Promise<MediaStream>) | null {
    const mediaDevices = navigator.mediaDevices;
    if (mediaDevices && typeof mediaDevices.getUserMedia === 'function') {
      return constraints => mediaDevices.getUserMedia(constraints);
    }

    const legacyNavigator = navigator as any;
    const legacyGetUserMedia = legacyNavigator.getUserMedia
      || legacyNavigator.webkitGetUserMedia
      || legacyNavigator.mozGetUserMedia
      || legacyNavigator.msGetUserMedia;
    if (typeof legacyGetUserMedia !== 'function') return null;

    return constraints => new Promise<MediaStream>((resolve, reject) => {
      legacyGetUserMedia.call(legacyNavigator, constraints, resolve, reject);
    });
  }

  private stopMobileCapture(): void {
    ++this.captureGeneration;
    this.mobileCaptureActive = false;
    this.capturePcmLength = 0;
    if (this.captureProcessor) {
      this.captureProcessor.onaudioprocess = null;
      try { this.captureProcessor.disconnect(); } catch (_error) { }
    }
    if (this.captureSource) {
      try { this.captureSource.disconnect(); } catch (_error) { }
    }
    if (this.captureMute) {
      try { this.captureMute.disconnect(); } catch (_error) { }
    }
    if (this.mobileStream) {
      this.mobileStream.getTracks().forEach(track => track.stop());
    }
    const context = this.captureContext;
    this.mobileStream = null;
    this.captureContext = null;
    this.captureSource = null;
    this.captureProcessor = null;
    this.captureMute = null;
    if (context && context.state !== 'closed') void context.close().catch(() => { });
  }

  private appendCapturePcm(samples: Int16Array): void {
    if (!samples.length || !this.mobileCaptureActive) return;
    if (samples.length > this.capturePcm.length - this.capturePcmLength) {
      const required = this.capturePcmLength + samples.length;
      const grown = new Int16Array(Math.max(required, this.capturePcm.length * 2));
      grown.set(this.capturePcm.subarray(0, this.capturePcmLength));
      this.capturePcm = grown;
    }
    this.capturePcm.set(samples, this.capturePcmLength);
    this.capturePcmLength += samples.length;

    while (this.capturePcmLength >= this.inputFrameSamples) {
      if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
        this.stopMobileCapture();
        return;
      }
      if (this.socket.bufferedAmount < 256 * 1024) {
        const frame = this.capturePcm.slice(0, this.inputFrameSamples);
        this.socket.send(frame.buffer);
      }
      this.capturePcm.copyWithin(0, this.inputFrameSamples, this.capturePcmLength);
      this.capturePcmLength -= this.inputFrameSamples;
    }
  }

  private resampleToInt16(input: Float32Array, sourceRate: number): Int16Array {
    if (!input.length) return new Int16Array(0);
    const outputLength = Math.max(1, Math.round(input.length * this.inputSampleRate / sourceRate));
    const output = new Int16Array(outputLength);
    const ratio = sourceRate / this.inputSampleRate;

    for (let index = 0; index < outputLength; index++) {
      const start = index * ratio;
      const end = Math.min(input.length, (index + 1) * ratio);
      let sample = 0;
      if (ratio > 1) {
        const first = Math.floor(start);
        const last = Math.max(first + 1, Math.ceil(end));
        let total = 0;
        let count = 0;
        for (let sourceIndex = first; sourceIndex < last && sourceIndex < input.length; sourceIndex++) {
          total += input[sourceIndex];
          count++;
        }
        sample = count ? total / count : 0;
      } else {
        const left = Math.min(input.length - 1, Math.floor(start));
        const right = Math.min(input.length - 1, left + 1);
        const mix = start - left;
        sample = input[left] * (1 - mix) + input[right] * mix;
      }
      const clipped = Math.max(-1, Math.min(1, sample));
      output[index] = clipped < 0 ? clipped * 32768 : clipped * 32767;
    }
    return output;
  }

  private ensurePlaybackContext(AudioContextCtor?: any): AudioContext {
    if (this.playbackContext && this.playbackContext.state !== 'closed') return this.playbackContext;
    const Context = AudioContextCtor || (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Context) return null;
    this.playbackContext = new Context();
    this.playbackCursor = 0;
    if (this.playbackContext.state === 'suspended') {
      void this.playbackContext.resume().catch(() => { });
    }
    return this.playbackContext;
  }

  private playRemotePcm(raw: ArrayBuffer): void {
    if (!raw || raw.byteLength < 2) return;
    const context = this.ensurePlaybackContext();
    if (!context) return;
    const bytes = raw.byteLength - raw.byteLength % 2;
    const view = new DataView(raw, 0, bytes);
    const frameCount = bytes / 2;
    const buffer = context.createBuffer(1, frameCount, this.outputSampleRate);
    const channel = buffer.getChannelData(0);
    for (let index = 0; index < frameCount; index++) {
      channel[index] = view.getInt16(index * 2, true) / 32768;
    }

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const now = context.currentTime;
    if (this.playbackCursor < now || this.playbackCursor - now > 1) {
      this.playbackCursor = now + 0.04;
    }
    source.start(this.playbackCursor);
    this.playbackCursor += buffer.duration;
    if (context.state === 'suspended') void context.resume().catch(() => { });
  }

  private closePlayback(): void {
    const context = this.playbackContext;
    this.playbackContext = null;
    this.playbackCursor = 0;
    if (context && context.state !== 'closed') void context.close().catch(() => { });
  }
}
