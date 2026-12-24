import { Injectable } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

export type VoiceAssistantId = 'blinker' | 'xiaozhi';

export interface VoiceAssistantOption {
  id: VoiceAssistantId;
  label: string;
  description: string;
}

@Injectable({ providedIn: 'root' })
export class VoiceAssistantService {
  readonly assistants: VoiceAssistantOption[] = [
    {
      id: 'blinker',
      label: '点灯语音',
      description: '使用 APP 内置语音识别并直接执行设备动作'
    },
    {
      id: 'xiaozhi',
      label: '小智',
      description: '通过局域网桥接器接入小智语音与 MCP 设备控制'
    }
  ];

  private readonly assistantStorageKey = 'blinker.voice.assistant';
  private readonly bridgeStorageKey = 'blinker.voice.xiaozhi.bridgeUrl';
  private readonly assistantSubject = new BehaviorSubject<VoiceAssistantId>(this.readAssistant());

  readonly changes = this.assistantSubject.asObservable();

  get assistant(): VoiceAssistantId {
    return this.assistantSubject.value;
  }

  get isXiaozhi(): boolean {
    return this.assistant === 'xiaozhi';
  }

  get nativeXiaozhi(): boolean {
    return typeof window !== 'undefined' && (window as any).__BLINKER_ANDROID_DEMO__?.nativeXiaozhi === true
      && typeof (window as any).BlinkerXiaozhiNative?.postMessage === 'function';
  }

  get bridgeUrl(): string {
    const discovered = this.discoveredBridgeUrl;
    if (discovered) return discovered;
    const stored = this.normalizeBridgeUrl(this.readStorage(this.bridgeStorageKey));
    if (!stored) return this.defaultBridgeUrl();

    const repaired = this.repairLocalBridgeUrl(stored);
    if (repaired !== stored) this.writeStorage(this.bridgeStorageKey, repaired);
    return repaired;
  }

  get pageBridgeUrl(): string {
    return this.defaultBridgeUrl();
  }

  get bridgeCandidates(): string[] {
    // A native discovery session must not silently reuse a stale PC address.
    if (this.nativeDiscovery) return this.discoveredBridgeUrl ? [this.discoveredBridgeUrl] : [];
    const candidates = [this.bridgeUrl, this.pageBridgeUrl];
    return candidates.filter((value, index) => !!value && candidates.indexOf(value) === index);
  }

  private get nativeDiscovery(): any {
    return typeof window === 'undefined' ? null : (window as any).__BLINKER_XIAOZHI_DISCOVERY__;
  }

  get discoveredBridgeUrl(): string {
    const discovery = this.nativeDiscovery;
    return discovery?.state === 'found' ? this.normalizeBridgeUrl(discovery.bridgeUrl) : '';
  }

  async waitForDiscovery(timeoutMs = 5000): Promise<void> {
    if (!this.nativeDiscovery || this.discoveredBridgeUrl) return;
    await new Promise<void>(resolve => {
      const finish = () => {
        window.clearTimeout(timer);
        window.removeEventListener('blinker-xiaozhi-discovery', changed);
        resolve();
      };
      const changed = () => {
        if (this.discoveredBridgeUrl || this.nativeDiscovery?.state === 'unavailable') finish();
      };
      const timer = window.setTimeout(finish, timeoutMs);
      window.addEventListener('blinker-xiaozhi-discovery', changed);
    });
  }

  setAssistant(value: VoiceAssistantId): void {
    const next: VoiceAssistantId = value === 'xiaozhi' ? 'xiaozhi' : 'blinker';
    this.writeStorage(this.assistantStorageKey, next);
    if (this.assistantSubject.value !== next) this.assistantSubject.next(next);
  }

  setBridgeUrl(value: string): boolean {
    const normalized = this.normalizeBridgeUrl(value);
    if (!normalized) return false;
    this.writeStorage(this.bridgeStorageKey, normalized);
    return true;
  }

  normalizeBridgeUrl(value: string): string {
    let source = String(value || '').trim();
    if (!source) return '';
    if (!/^[a-z]+:\/\//i.test(source)) source = `ws://${source}`;
    source = source.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');

    try {
      const url = new URL(source);
      if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return '';
      if (!url.pathname || url.pathname === '/') url.pathname = '/app';
      return url.toString().replace(/\/$/, '');
    } catch (_error) {
      return '';
    }
  }

  private readAssistant(): VoiceAssistantId {
    return this.readStorage(this.assistantStorageKey) === 'xiaozhi' ? 'xiaozhi' : 'blinker';
  }

  private defaultBridgeUrl(): string {
    const location = typeof window !== 'undefined' ? window.location : null;
    const secure = location?.protocol === 'https:';
    const host = location?.host || '127.0.0.1:8080';
    return `${secure ? 'wss' : 'ws'}://${host}/__xiaozhi/app`;
  }

  private repairLocalBridgeUrl(value: string): string {
    if (typeof window === 'undefined') return value;
    const currentHost = String(window.location?.hostname || '').trim();
    if (!currentHost || this.isLoopbackHost(currentHost)) return value;

    try {
      const url = new URL(value);
      const host = url.hostname.toLowerCase();
      const staleLocalHost = this.isLoopbackHost(host) || host === '192.168.137.1';
      const samePageHost = host === currentHost.toLowerCase();
      const directLocalBridge = url.port === '8094' && (samePageHost || staleLocalHost);
      const staleProxyBridge = url.pathname.startsWith('/__xiaozhi/') && (samePageHost || staleLocalHost);
      if (directLocalBridge || staleProxyBridge) return this.defaultBridgeUrl();
      if (!staleLocalHost) return value;
      url.hostname = currentHost;
      if (!url.port) url.port = '8094';
      if (!url.pathname || url.pathname === '/') url.pathname = '/app';
      return url.toString().replace(/\/$/, '');
    } catch (_error) {
      return this.defaultBridgeUrl();
    }
  }

  private isLoopbackHost(value: string): boolean {
    const host = String(value || '').replace(/^\[|\]$/g, '').toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  }

  private readStorage(key: string): string {
    try {
      return typeof localStorage === 'undefined' ? '' : localStorage.getItem(key) || '';
    } catch (_error) {
      return '';
    }
  }

  private writeStorage(key: string, value: string): void {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
    } catch (_error) { }
  }
}
