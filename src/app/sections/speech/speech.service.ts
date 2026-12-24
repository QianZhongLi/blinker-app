import { Injectable, NgZone } from '@angular/core';
import { Platform } from '@ionic/angular';
import { Storage } from '@ionic/storage';
import { BehaviorSubject, Subject } from 'rxjs';
import { BlinkerDevice } from 'src/app/core/model/device.model';
import { DataService } from 'src/app/core/services/data.service';
import { DeviceActionConfigService } from 'src/app/core/services/device-action-config.service';
import { DeviceConfigService } from 'src/app/core/services/device-config.service';
import { DeviceService } from 'src/app/core/services/device.service';
import { UserService } from 'src/app/core/services/user.service';
import { VoiceAssistantService } from 'src/app/core/services/voice-assistant.service';
import {
  XiaozhiBridgeEvent,
  XiaozhiBridgeService,
  XiaozhiMcpTool
} from 'src/app/core/services/xiaozhi-bridge.service';
import { parseLayouterConfigText } from 'src/app/core/functions/layouter-config-codec';

declare var cordova;

interface SpeechCommandEntry {
  act: string;
  device: BlinkerDevice;
}

interface XiaozhiDeviceActionTool {
  device: BlinkerDevice;
  displayName: string;
  actions: { [command: string]: SpeechCommandEntry };
  actionTexts: string[];
}

interface XiaozhiHistoryMeta {
  version: 2;
  chunkCount: number;
  messageCount: number;
}

export interface XiaozhiTranscript {
  role: 'user' | 'assistant' | 'system';
  text: string;
  timestamp?: number;
  emotion?: XiaozhiEmotion;
}

export interface XiaozhiEmotion {
  name: string;
  glyph: string;
}

export interface SpeechCommandGroup {
  devices: string[];
  commands: string[];
  online: boolean;
}

@Injectable({ providedIn: 'root' })
export class SpeechService {
  playAudio = new Subject<string>();
  content = new Subject<string>();
  action = new Subject<string>();
  xiaozhiTranscript = new Subject<XiaozhiTranscript>();
  xiaozhiEmotion = new BehaviorSubject<XiaozhiEmotion>({ name: 'neutral', glyph: '🙂' });

  audio = {
    Begin: ['Begin'],
    End: ['End'],
    CannotControl: ['CannotControl'],
    ChoseDevice: ['ChoseDevice'],
    Unsupport: ['Unsupport'],
    Help: ['Help'],
    DevMode: ['DevMode'],
    Boot: ['Boot'],
    NetError: ['NetError'],
    Wait: ['Wait1', 'Wait2', 'Doing'],
    Opening: ['Opening1', 'Opening2'],
    Opened: ['Opened1', 'Opened2'],
    Opened2: ['Opened2'],
    Closing: ['Closing1', 'Closing2'],
    Closed: ['Closed1', 'Closed2'],
    Closed2: ['Closed2'],
    DeviceOpened: ['DeviceOpened'],
    DeviceClosed: ['DeviceClosed'],
    Doing: ['Doing'],
    Done: ['Done'],
    Error: ['Error1', 'Error2', 'Error3'],
    NotFound: ['NotFound1', 'NotFound2'],
    Get: ['Get1', 'Get2', 'Get3', 'Get4']
  };

  result = '';
  speechCmdList: { [command: string]: SpeechCommandEntry } = {};
  speechTextList: string[] = [];

  private webRecognizer: any = null;
  private recognitionTimer: number = null;
  private nativeListenerRegistered = false;
  private nativeRecognitionActive = false;
  private readonly xiaozhiOfflineToolName = 'blinker_report_offline_device';
  private readonly xiaozhiListToolName = 'blinker_list_local_actions';
  private readonly xiaozhiHistoryStoragePrefix = 'xiaozhiChatHistoryV2';
  private readonly xiaozhiLegacyHistoryStoragePrefix = 'xiaozhiChatHistoryV1';
  private readonly xiaozhiHistoryAccountHintKey = 'xiaozhiChatHistoryV2:lastAccount';
  private readonly xiaozhiHistoryChunkSize = 200;
  private readonly xiaozhiHistoryPreviewSize = 200;
  private xiaozhiDeviceActionTools: { [toolName: string]: XiaozhiDeviceActionTool } = {};
  private xiaozhiOfflineDeviceNames: string[] = [];
  private xiaozhiHistory: XiaozhiTranscript[] = [];
  private xiaozhiHistoryKey = '';
  private xiaozhiHistoryHydrated = false;
  private xiaozhiHistoryLoadPromise: Promise<void> = null;
  private xiaozhiHistoryPersistQueue: Promise<void> = Promise.resolve();
  private xiaozhiHistoryPersistTimer: number = null;
  private xiaozhiHistoryDirtyFrom: number = null;
  private xiaozhiHistoryStoredChunkCount = 0;
  private xiaozhiLifecycleEpoch = 0;
  private xiaozhiListeningIntent = 0;

  get deviceDataList() {
    return this.dataService.device.list;
  }

  get deviceDataDict() {
    return this.dataService.device.dict;
  }

  get roomDataList() {
    return this.dataService.room.list;
  }

  get roomDataDict() {
    return this.dataService.room.dict;
  }

  get isXiaozhi(): boolean {
    return this.voiceAssistant.isXiaozhi;
  }

  get assistantLabel(): string {
    return this.isXiaozhi ? '小智' : '点灯语音';
  }

  get xiaozhiConnected(): boolean {
    return this.xiaozhiBridge.isReady;
  }

  getLocalCommandGroups(): SpeechCommandGroup[] {
    const groups = new Map<string, SpeechCommandGroup>();
    const stable = (value: any): string => JSON.stringify(value, (_key, item) => {
      if (!item || Array.isArray(item) || typeof item !== 'object') return item;
      return Object.keys(item).sort().reduce((sorted, key) => { sorted[key] = item[key]; return sorted; }, {});
    });
    for (const id of this.deviceDataList || []) {
      const device = this.deviceDataDict?.[id];
      if (!device) continue;
      const name = this.getDeviceDisplayName(device) || '未命名设备';
      const online = this.deviceService.isDeviceOnlineForControl(device);
      let config = device.data?.layouterData;
      if (!config && device.config?.layouter) {
        try { config = parseLayouterConfigText(device.config.layouter).data; } catch (_) { }
      }
      if (!config) config = this.deviceConfigService.getDeviceConfig(device);
      let actions = this.readActions(config?.actions);
      if (!actions.length && config?.dashboard) actions = this.deviceActionConfigService.generateActions(config);
      const validActions = actions.filter(action => typeof action?.text === 'string' && action.cmd !== undefined);
      const commands = Array.from(new Set(validActions.map(action => action.text.replace(/(?:\?|？)name/g, '设备名')))) as string[];
      const key = !online ? 'offline' : stable({ dashboard: config?.dashboard || null,
        actions: validActions.map(action => ({text: action.text, cmd: action.cmd})) });
      if (!groups.has(key)) groups.set(key, { devices: [], commands: online ? commands : [], online });
      groups.get(key).devices.push(name);
    }
    return Array.from(groups.values());
  }

  async loadLocalCommandGroups(): Promise<SpeechCommandGroup[]> {
    await this.ensureXiaozhiActionConfigs();
    return this.getLocalCommandGroups();
  }

  get xiaozhiStateChanges() {
    return this.xiaozhiBridge.state.asObservable();
  }

  disconnectXiaozhi(): void {
    ++this.xiaozhiListeningIntent;
    ++this.xiaozhiLifecycleEpoch;
    this.xiaozhiBridge.disconnect();
  }

  constructor(
    public deviceService: DeviceService,
    public userService: UserService,
    private dataService: DataService,
    public plt: Platform,
    private deviceConfigService: DeviceConfigService,
    private deviceActionConfigService: DeviceActionConfigService,
    private ngzone: NgZone,
    private voiceAssistant: VoiceAssistantService,
    private xiaozhiBridge: XiaozhiBridgeService,
    private storage: Storage
  ) {
    this.xiaozhiBridge.events.subscribe(event => this.handleXiaozhiEvent(event));
    this.xiaozhiTranscript.subscribe(entry => this.rememberXiaozhiTranscript(entry));
    window.addEventListener('pagehide', () => this.flushXiaozhiHistoryNow());
  }

  recognize(): void {
    this.ensureNativeListener();
  }

  getXiaozhiHistory(): XiaozhiTranscript[] {
    this.ensureXiaozhiHistoryLoaded();
    return this.xiaozhiHistory.map(entry => ({ ...entry }));
  }

  async getCompleteXiaozhiHistory(): Promise<XiaozhiTranscript[]> {
    this.ensureXiaozhiHistoryLoaded();
    await this.ensureResolvedXiaozhiHistoryLoaded();
    await this.hydrateXiaozhiHistory();
    return this.xiaozhiHistory.map(entry => ({ ...entry }));
  }

  flushXiaozhiHistoryNow(): void {
    if (this.xiaozhiHistoryPersistTimer != null) {
      window.clearTimeout(this.xiaozhiHistoryPersistTimer);
      this.xiaozhiHistoryPersistTimer = null;
    }
    if (this.xiaozhiHistoryHydrated) {
      this.flushXiaozhiHistory();
      return;
    }
    void this.hydrateXiaozhiHistory().then(() => this.flushXiaozhiHistory());
  }

  async start(): Promise<boolean> {
    if (this.isXiaozhi) return this.startXiaozhi();
    if (this.plt.is('cordova')) return this.startNativeRecognition();
    return this.startWebRecognition();
  }

  end(): void {
    ++this.xiaozhiListeningIntent;
    this.clearRecognitionTimer();
    if (this.nativeRecognitionActive && this.hasNativeRecognizer()) {
      this.nativeRecognitionActive = false;
      try { cordova.plugins.bdasr.cancelSpeechRecognize(); } catch (_error) { }
    }
    this.endWebRecognition();
    if (this.xiaozhiBridge.state.value !== 'idle') this.xiaozhiBridge.stopListening();
  }

  pauseXiaozhiListening(): boolean {
    if (!this.isXiaozhi) return false;
    ++this.xiaozhiListeningIntent;
    return this.xiaozhiBridge.pauseListening();
  }

  async sendXiaozhiText(text: string): Promise<boolean> {
    if (!this.isXiaozhi) return false;
    const content = String(text || '').trim();
    if (!content) return false;
    if (!this.requireXiaozhiConnection()) return false;

    // Online state may change while the speech modal stays open. Refresh the
    // local action index before every typed request and notify the MCP client.
    this.getSpeechCmd();
    try {
      await this.xiaozhiBridge.connect(this.buildXiaozhiTools());
    } catch (_error) {
      return false;
    }

    const localAction = this.findXiaozhiLocalAction(content);
    if (localAction) {
      this.xiaozhiTranscript.next({ role: 'user', text: content });
      const actionLabel = `${localAction.displayName}：${localAction.actionText}`;
      this.xiaozhiTranscript.next({ role: 'system', text: `正在执行：${actionLabel}` });
      let success = false;
      try {
        success = await this.executeSpeechCommand(localAction.entry);
      } catch (_error) {
        success = false;
      }
      const resultText = success ? `已执行：${actionLabel}` : `执行失败：${actionLabel}`;
      this.content.next(resultText);
      this.xiaozhiTranscript.next({ role: 'system', text: resultText });
      return true;
    }

    const offlineDevice = this.findMentionedOfflineDevice(content);
    if (offlineDevice && this.hasDeviceControlIntent(content)) {
      const resultText = `设备不在线：${offlineDevice}`;
      this.xiaozhiTranscript.next({ role: 'user', text: content });
      this.xiaozhiTranscript.next({ role: 'system', text: resultText });
      this.content.next(resultText);
      return true;
    }

    return this.sendConnectedXiaozhiText(content);
  }

  async askXiaozhiHelp(): Promise<boolean> {
    if (!this.isXiaozhi || !this.requireXiaozhiConnection()) return false;
    const epoch = this.xiaozhiLifecycleEpoch;
    await this.ensureXiaozhiActionConfigs();
    if (epoch !== this.xiaozhiLifecycleEpoch || !this.requireXiaozhiConnection()) return false;
    this.getSpeechCmd();
    try {
      await this.xiaozhiBridge.connect(this.buildXiaozhiTools());
      return this.sendConnectedXiaozhiText('目前可以使用哪些智能家居控制指令？请根据当前在线设备的本地动作配置介绍。');
    } catch (error) {
      this.content.next(error instanceof Error ? error.message : '小智尚未连接');
      return false;
    }
  }

  private requireXiaozhiConnection(): boolean {
    if (this.xiaozhiBridge.isReady) return true;
    this.content.next('小智尚未连接，请等待连接完成，或点击话筒重新连接');
    return false;
  }

  private sendConnectedXiaozhiText(text: string): boolean {
    if (this.xiaozhiBridge.sendText(text)) return true;
    this.content.next('消息未发送：小智连接已断开，请重新连接');
    return false;
  }

  async process(value: any): Promise<boolean> {
    const command = this.normalizeCommand(value);
    const speechCommand = this.speechCmdList[command];
    if (!command || !speechCommand) {
      this.action.next('NotFound');
      return false;
    }

    return this.executeSpeechCommand(speechCommand);
  }

  private async executeSpeechCommand(speechCommand: SpeechCommandEntry): Promise<boolean> {
    if (speechCommand.device.config.mode === 'mqtt') {
      if (!this.deviceService.isDeviceCommandTransportReady(speechCommand.device)) {
        this.deviceService.ensureMqttConnectedFromUserAction();
        this.action.next('CannotControl');
        return false;
      }
      const accepted = this.deviceService.sendData(speechCommand.device, speechCommand.act);
      this.action.next(accepted ? 'Sent' : 'CannotControl');
      return accepted;
    }

    this.action.next('Wait');
    const connected = await this.deviceService.connectDevice(speechCommand.device, 'hide');
    if (connected) {
      window.setTimeout(() => {
        this.deviceService.sendData(speechCommand.device, speechCommand.act);
      }, 500);
      this.action.next('Done');
      window.setTimeout(() => this.deviceService.disconnectDevice(speechCommand.device), 1000);
      return true;
    }

    this.action.next('CannotControl');
    this.deviceService.disconnectDevice(speechCommand.device);
    return false;
  }

  getSpeechCmd(): void {
    this.speechCmdList = {};
    this.speechTextList = [];
    this.xiaozhiDeviceActionTools = {};
    this.xiaozhiOfflineDeviceNames = [];
    for (const deviceId of this.deviceDataList || []) {
      const device = this.deviceDataDict?.[deviceId];
      if (!device) continue;
      if (!this.deviceService.isDeviceOnlineForControl(device)) {
        const name = this.getDeviceDisplayName(device);
        if (name && this.xiaozhiOfflineDeviceNames.indexOf(name) === -1) {
          this.xiaozhiOfflineDeviceNames.push(name);
        }
        continue;
      }
      const previousCount = Object.keys(this.speechCmdList).length;
      this.getDiyDeviceSpeechCmd(device);
      if (Object.keys(this.speechCmdList).length === previousCount) {
        this.getProDeviceSpeechCmd(device);
      }
    }
  }

  getDiyDeviceSpeechCmd(device: BlinkerDevice): void {
    const cachedConfig = device?.data?.layouterData;
    let deviceConfig = cachedConfig && typeof cachedConfig === 'object' ? cachedConfig : null;
    if (!deviceConfig) {
      const rawLayouter = device?.config?.layouter;
      if (typeof rawLayouter !== 'string' || !rawLayouter.trim()) return;
      try {
        deviceConfig = parseLayouterConfigText(rawLayouter).data;
      } catch (_error) {
        return;
      }
    }
    const actions = this.readActions(deviceConfig?.actions);
    this.registerActions(
      device,
      actions.length > 0 ? actions : this.deviceActionConfigService.generateActions(deviceConfig)
    );
  }

  getProDeviceSpeechCmd(device: BlinkerDevice): void {
    const deviceConfig = this.deviceConfigService.getDeviceConfig(device);
    if (typeof deviceConfig === 'undefined') return;
    this.registerActions(device, this.readActions(deviceConfig.actions));
  }

  processCmd(device: BlinkerDevice, actionCommand: any): string[] {
    const command = String(actionCommand || '');
    const commands = [command.replace(/(?:\?|？)name/g, device.config.customName)];
    if (/(?:\?|？)name/.test(command)) {
      for (const roomName of this.findRooms(device)) {
        commands.push(command.replace(/(?:\?|？)name/g, `${roomName}的${device.config.customName}`));
      }
    }
    return commands;
  }

  findRooms(device: BlinkerDevice): string[] {
    const rooms = [];
    for (const roomName of this.roomDataList || []) {
      if (this.roomDataDict[roomName]?.indexOf(device.id) > -1) rooms.push(roomName);
    }
    return rooms;
  }

  private ensureNativeListener(): boolean {
    if (this.nativeListenerRegistered) return true;
    if (!this.hasNativeRecognizer()) return false;

    cordova.plugins.bdasr.addEventListener((response: any) => {
      this.ngzone.run(() => this.handleNativeEvent(response));
    }, () => {
      this.ngzone.run(() => {
        if (!this.nativeRecognitionActive) return;
        this.nativeRecognitionActive = false;
        this.clearRecognitionTimer();
        this.action.next('Error');
      });
    });
    this.nativeListenerRegistered = true;
    return true;
  }

  private handleNativeEvent(response: any): void {
    if (!response || (!this.nativeRecognitionActive && response.type !== 'asrCancel')) return;
    switch (response.type) {
      case 'asrText':
        this.result = this.readNativeResult(response);
        if (this.result) this.content.next(this.result);
        break;
      case 'asrFinish': {
        if (!this.nativeRecognitionActive) return;
        this.nativeRecognitionActive = false;
        this.clearRecognitionTimer();
        const result = this.result;
        this.result = '';
        if (result) void this.process(result);
        else this.action.next('NotFound');
        break;
      }
      case 'asrCancel':
        this.nativeRecognitionActive = false;
        this.clearRecognitionTimer();
        break;
      default:
        break;
    }
  }

  private readNativeResult(response: any): string {
    try {
      if (this.plt.is('android')) {
        const message = typeof response.message === 'string'
          ? JSON.parse(response.message)
          : response.message;
        return String(message?.best_result || '');
      }
      return String(
        response?.message?.origin_result?.result?.word?.[0]
        || response?.message?.results_recognition?.[0]
        || ''
      );
    } catch (_error) {
      return '';
    }
  }

  private startNativeRecognition(): boolean {
    if (this.nativeRecognitionActive) return true;
    if (!this.ensureNativeListener()) {
      this.action.next('Unsupport');
      return false;
    }
    this.result = '';
    this.nativeRecognitionActive = true;
    try {
      cordova.plugins.bdasr.startSpeechRecognize();
      this.armRecognitionTimeout(() => {
        if (!this.nativeRecognitionActive) return;
        this.nativeRecognitionActive = false;
        try { cordova.plugins.bdasr.cancelSpeechRecognize(); } catch (_error) { }
        this.action.next('NotFound');
      });
      return true;
    } catch (_error) {
      this.nativeRecognitionActive = false;
      this.action.next('Error');
      return false;
    }
  }

  private startWebRecognition(): boolean {
    const Recognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!Recognition) {
      this.action.next('Unsupport');
      return false;
    }

    this.endWebRecognition();
    const recognizer = new Recognition();
    this.webRecognizer = recognizer;
    recognizer.lang = 'zh-CN';
    recognizer.continuous = false;
    recognizer.interimResults = false;
    recognizer.maxAlternatives = 1;
    recognizer.onresult = (event: any) => {
      const text = String(event?.results?.[0]?.[0]?.transcript || '');
      this.ngzone.run(() => {
        this.result = text;
        if (text) this.content.next(text);
      });
    };
    recognizer.onerror = (event: any) => {
      if (event?.error === 'aborted') return;
      this.ngzone.run(() => this.action.next(event?.error === 'no-speech' ? 'NotFound' : 'Error'));
    };
    recognizer.onend = () => {
      if (this.webRecognizer !== recognizer) return;
      this.webRecognizer = null;
      this.clearRecognitionTimer();
      const result = this.result;
      this.result = '';
      if (result) this.ngzone.run(() => void this.process(result));
    };
    this.result = '';
    try {
      recognizer.start();
      this.armRecognitionTimeout(() => {
        if (this.webRecognizer !== recognizer) return;
        this.endWebRecognition();
        this.action.next('NotFound');
      });
      return true;
    } catch (_error) {
      this.webRecognizer = null;
      this.action.next('Error');
      return false;
    }
  }

  async prepareXiaozhi(): Promise<boolean> {
    const epoch = this.xiaozhiLifecycleEpoch;
    this.xiaozhiEmotion.next({ name: 'neutral', glyph: '🙂' });
    this.content.next('正在连接小智');
    try {
      await this.ensureXiaozhiActionConfigs();
      if (epoch !== this.xiaozhiLifecycleEpoch) return false;
      this.getSpeechCmd();
      await this.xiaozhiBridge.connect(this.buildXiaozhiTools());
      return epoch === this.xiaozhiLifecycleEpoch;
    } catch (error) {
      if (epoch !== this.xiaozhiLifecycleEpoch) return false;
      this.content.next(error instanceof Error ? error.message : '小智连接失败');
      this.action.next('Error');
      return false;
    }
  }

  private async ensureXiaozhiActionConfigs(): Promise<void> {
    const epoch = this.xiaozhiLifecycleEpoch;
    const pending = (this.deviceDataList || []).map(id => this.deviceDataDict?.[id])
      .filter(device => device && this.deviceService.isDeviceOnlineForControl(device)
        && !device.data?.layouterData && !device.config?.layouter);
    // Device lists omit dashboard payloads. Use the same cache/load path as the
    // device page, bounded to four requests, without sending hardware commands.
    let index = 0;
    const load = async () => {
      while (epoch === this.xiaozhiLifecycleEpoch && index < pending.length) {
        const device = pending[index++];
        try { await this.deviceService.loadDeviceConfig(device); } catch (_error) { }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, pending.length) }, () => load()));
  }

  private async startXiaozhi(): Promise<boolean> {
    const epoch = this.xiaozhiLifecycleEpoch;
    const intent = ++this.xiaozhiListeningIntent;
    if (!await this.prepareXiaozhi()) return false;
    if (epoch !== this.xiaozhiLifecycleEpoch || intent !== this.xiaozhiListeningIntent) return false;
    try {
      const started = await this.xiaozhiBridge.startListening();
      if (epoch !== this.xiaozhiLifecycleEpoch || intent !== this.xiaozhiListeningIntent) return false;
      if (started) return true;
      this.content.next('麦克风未启动，请检查录音权限和小智连接');
    } catch (error) {
      if (epoch !== this.xiaozhiLifecycleEpoch || intent !== this.xiaozhiListeningIntent) return false;
      this.content.next(error instanceof Error ? error.message : '麦克风未启动，请检查录音权限');
    }
    this.action.next('Error');
    return false;
  }

  private buildXiaozhiTools(): XiaozhiMcpTool[] {
    const offlineDevices = this.xiaozhiOfflineDeviceNames.slice(0, 256);
    const tools: XiaozhiMcpTool[] = [];
    tools.push({
      name: this.xiaozhiListToolName,
      description: '查询当前在线设备及其 APP 本地可用控制指令。用户询问帮助、有哪些设备或能执行哪些指令时先调用此工具，只介绍返回的动作，不要编造能力。此工具只读，不操作设备。',
      inputSchema: { type: 'object', properties: {}, required: [] }
    });

    for (const toolName of Object.keys(this.xiaozhiDeviceActionTools)) {
      const deviceTool = this.xiaozhiDeviceActionTools[toolName];
      const actions = deviceTool.actionTexts.slice(0, 256);
      if (actions.length === 0) continue;
      tools.push({
        name: toolName,
        description: `控制当前在线的 Blinker 设备“${deviceTool.displayName}”。只能执行该设备 APP 问号帮助页中的本地动作。`,
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              description: `要在“${deviceTool.displayName}”上执行的本地动作`,
              enum: actions
            }
          },
          required: ['action']
        }
      });
    }

    if (offlineDevices.length > 0) {
      tools.push({
        name: this.xiaozhiOfflineToolName,
        description: '当用户要求控制当前离线设备时调用。不要尝试控制，直接告诉用户“设备不在线”。',
        inputSchema: {
          type: 'object',
          properties: {
            device: {
              type: 'string',
              description: '用户要求控制、但当前离线的设备',
              enum: offlineDevices
            }
          },
          required: ['device']
        }
      });
    }

    return tools;
  }

  private handleXiaozhiEvent(event: XiaozhiBridgeEvent): void {
    this.ngzone.run(() => {
      switch (event.type) {
        case 'ready':
          this.content.next('小智已连接');
          break;
        case 'status':
          if (event.state === 'connecting') this.content.next('正在连接小智');
          if (event.state === 'online') this.content.next(event.text || '小智已连接');
          if (event.state === 'listening') this.content.next('小智正在聆听');
          if (event.state === 'speaking') this.content.next(event.text || '小智正在回答');
          if (event.state === 'error') this.content.next(event.text || '小智连接已断开，请点击话筒重新连接');
          break;
        case 'activation':
          this.content.next(`小智激活码：${event.code || ''}`);
          break;
        case 'stt':
          if (event.text) {
            const text = String(event.text);
            this.content.next('小智正在思考');
            if (event.source !== 'typed_echo') this.xiaozhiTranscript.next({ role: 'user', text });
          }
          break;
        case 'text_sent':
          if (event.text) {
            const text = String(event.text);
            this.content.next('小智正在思考');
            this.xiaozhiTranscript.next({ role: 'user', text });
          }
          break;
        case 'tts':
          if (event.text) {
            const text = String(event.text);
            this.content.next(event.state === 'sentence_start' ? '小智正在回答' : text);
            this.xiaozhiTranscript.next({ role: 'assistant', text, emotion: this.xiaozhiEmotion.value });
          }
          break;
        case 'llm':
          this.xiaozhiEmotion.next(this.resolveXiaozhiEmotion(event));
          break;
        case 'tool_call':
          void this.handleXiaozhiToolCall(event);
          break;
        case 'alert': {
          const message = String(event.message || '小智服务返回告警');
          this.content.next(message);
          this.xiaozhiEmotion.next(this.resolveXiaozhiEmotion(event));
          this.xiaozhiTranscript.next({ role: 'assistant', text: message, emotion: this.xiaozhiEmotion.value });
          break;
        }
        case 'standby':
          this.content.next(event.message || '小智已由另一个 APP 页面接管');
          break;
        case 'response_timeout':
          this.content.next(event.message || '小智云端暂未返回回复，请重试');
          this.xiaozhiTranscript.next({ role: 'system', text: event.message || '小智云端回复超时' });
          break;
        case 'input_error':
        case 'error':
          this.content.next(event.message || '小智连接失败');
          this.xiaozhiTranscript.next({ role: 'system', text: event.message || '小智连接失败' });
          this.action.next('Error');
          break;
        default:
          break;
      }
    });
  }

  private resolveXiaozhiEmotion(event: XiaozhiBridgeEvent): XiaozhiEmotion {
    const name = String(event.emotion || 'neutral').trim().toLowerCase() || 'neutral';
    const serverGlyph = String(event.text || '').trim();
    const glyphs: { [name: string]: string } = {
      neutral: '🙂', happy: '😊', laughing: '😄', funny: '😆', sad: '😔',
      angry: '😠', crying: '😢', loving: '🥰', embarrassed: '😳', surprised: '😮',
      shocked: '😱', thinking: '🤔', winking: '😉', cool: '😎', relaxed: '😌',
      delicious: '😋', kissy: '😘', confident: '😏', sleepy: '😴', silly: '🤪',
      confused: '😕'
    };
    const looksLikeGlyph = !!serverGlyph
      && serverGlyph.length <= 8
      && !/^[a-z0-9_ -]+$/i.test(serverGlyph);
    return { name, glyph: looksLikeGlyph ? serverGlyph : (glyphs[name] || glyphs.neutral) };
  }

  private async handleXiaozhiToolCall(event: XiaozhiBridgeEvent): Promise<void> {
    const toolName = String(event.name || '');
    const args = this.readToolArguments(event.arguments);
    if (toolName === this.xiaozhiListToolName) {
      const devices = Object.keys(this.xiaozhiDeviceActionTools)
        .map(key => this.xiaozhiDeviceActionTools[key])
        .filter(device => device.actionTexts.length > 0 && this.deviceService.isDeviceOnlineForControl(device.device))
        .map(device => ({ device: device.displayName, actions: device.actionTexts.slice(0, 256) }));
      this.xiaozhiBridge.sendToolResult(event.callId, true, JSON.stringify({
        devices,
        offlineDevices: this.xiaozhiOfflineDeviceNames,
        message: devices.length ? '仅支持以上本地动作' : '当前没有在线且配置了本地动作的设备，不要推测设备能力'
      }));
      return;
    }
    if (toolName === this.xiaozhiOfflineToolName) {
      const deviceName = String(args.device || '').trim();
      const isKnownOfflineDevice = this.xiaozhiOfflineDeviceNames.indexOf(deviceName) >= 0;
      const resultText = isKnownOfflineDevice ? `设备不在线：${deviceName}` : '设备不在线';
      this.xiaozhiTranscript.next({ role: 'system', text: resultText });
      this.xiaozhiBridge.sendToolResult(event.callId, true, resultText);
      return;
    }

    const deviceTool = this.xiaozhiDeviceActionTools[toolName];
    if (!deviceTool) {
      this.xiaozhiBridge.sendToolResult(event.callId, false, 'APP 中不存在该设备动作');
      return;
    }

    const actionText = String(args.action || '').trim();
    const actionEntry = deviceTool.actions[this.normalizeCommand(actionText)];
    if (!actionText || !actionEntry) {
      this.xiaozhiBridge.sendToolResult(event.callId, false, '该动作不在 APP 本地动作配置中');
      return;
    }

    if (!this.deviceService.isDeviceOnlineForControl(actionEntry.device)) {
      const deviceName = this.getDeviceDisplayName(actionEntry.device);
      const resultText = deviceName ? `设备不在线：${deviceName}` : '设备不在线';
      this.xiaozhiTranscript.next({ role: 'system', text: resultText });
      this.xiaozhiBridge.sendToolResult(event.callId, true, resultText);
      return;
    }

    const actionLabel = `${deviceTool.displayName}：${actionText}`;
    this.xiaozhiTranscript.next({ role: 'system', text: `正在执行：${actionLabel}` });
    let success = false;
    try {
      success = await this.executeSpeechCommand(actionEntry);
    } catch (_error) {
      success = false;
    }
    const resultText = success ? `已执行：${actionLabel}` : `执行失败：${actionLabel}`;
    this.xiaozhiTranscript.next({ role: 'system', text: resultText });
    this.xiaozhiBridge.sendToolResult(
      event.callId,
      success,
      resultText
    );
  }

  private readToolArguments(value: any): { [key: string]: any } {
    if (value && typeof value === 'object') return value;
    if (typeof value !== 'string' || !value.trim()) return {};
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_error) {
      return {};
    }
  }

  private findXiaozhiLocalAction(text: string): {
    entry: SpeechCommandEntry;
    displayName: string;
    actionText: string;
  } | null {
    const query = this.normalizeXiaozhiActionQuery(text);
    if (!query) return null;

    for (const toolName of Object.keys(this.xiaozhiDeviceActionTools)) {
      const deviceTool = this.xiaozhiDeviceActionTools[toolName];
      for (const actionText of deviceTool.actionTexts) {
        const command = this.normalizeCommand(actionText);
        const entry = deviceTool.actions[command];
        if (!entry) continue;
        const candidates = [
          actionText,
          this.qualifyXiaozhiAction(deviceTool.device, actionText)
        ];
        if (candidates.some(candidate => this.normalizeXiaozhiActionQuery(candidate) === query)) {
          return { entry, displayName: deviceTool.displayName, actionText };
        }
      }
    }

    return null;
  }

  private findMentionedOfflineDevice(text: string): string {
    const query = this.normalizeXiaozhiActionQuery(text);
    return this.xiaozhiOfflineDeviceNames.find(deviceName =>
      query.indexOf(this.normalizeXiaozhiActionQuery(deviceName)) >= 0
    ) || '';
  }

  private hasDeviceControlIntent(text: string): boolean {
    return /(打开|开启|启动|关闭|关掉|停止|设置|调到|调整|执行|运行|切换|控制|在线|状态)/.test(text);
  }

  private normalizeXiaozhiActionQuery(value: any): string {
    return this.normalizeCommand(value)
      .replace(/^(?:请|麻烦|劳驾)*(?:帮我|替我)?/, '')
      .replace(/(?:一下|一下吧|吧)$/g, '')
      .replace(/开启/g, '打开')
      .replace(/(?:关掉|关上)/g, '关闭')
      .replace(/[\s，,。！？?!：:]+/g, '');
  }

  private registerActions(device: BlinkerDevice, actions: any[]): void {
    const deviceTool = this.ensureXiaozhiDeviceActionTool(device);
    actions.forEach(action => {
      if (!action || typeof action.text !== 'string' || typeof action.cmd === 'undefined') return;
      for (const text of this.processCmd(device, action.text)) {
        const command = this.normalizeCommand(text);
        if (!command) continue;
        const entry = {
          act: typeof action.cmd === 'string' ? action.cmd : JSON.stringify(action.cmd),
          device
        };
        this.speechCmdList[command] = entry;
        if (this.speechTextList.indexOf(text) === -1) this.speechTextList.push(text);

        const xiaozhiText = this.qualifyXiaozhiAction(device, text);
        const xiaozhiCommand = this.normalizeCommand(xiaozhiText);
        this.speechCmdList[xiaozhiCommand] = entry;
        deviceTool.actions[command] = entry;
        if (deviceTool.actionTexts.indexOf(text) === -1) {
          deviceTool.actionTexts.push(text);
        }
      }
    });
  }

  private ensureXiaozhiDeviceActionTool(device: BlinkerDevice): XiaozhiDeviceActionTool {
    for (const toolName of Object.keys(this.xiaozhiDeviceActionTools)) {
      const existing = this.xiaozhiDeviceActionTools[toolName];
      if (existing.device === device) return existing;
    }

    const toolName = `blinker_control_device_${Object.keys(this.xiaozhiDeviceActionTools).length + 1}`;
    const created: XiaozhiDeviceActionTool = {
      device,
      displayName: this.getDeviceDisplayName(device) || '未命名设备',
      actions: {},
      actionTexts: []
    };
    this.xiaozhiDeviceActionTools[toolName] = created;
    return created;
  }

  private qualifyXiaozhiAction(device: BlinkerDevice, text: string): string {
    const deviceName = this.getDeviceDisplayName(device);
    if (!deviceName || text.indexOf(deviceName) >= 0) return text;
    const match = /^(打开|关闭|设置)(.+)$/.exec(text);
    return match ? `${match[1]}${deviceName}的${match[2]}` : `${deviceName}：${text}`;
  }

  private getDeviceDisplayName(device: BlinkerDevice): string {
    return String(device?.config?.customName || device?.deviceName || '').trim();
  }

  private readActions(value: any): any[] {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string' || !value.trim()) return [];
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_error) {
      return [];
    }
  }

  private normalizeCommand(value: any): string {
    return String(value == null ? '' : value)
      .trim()
      .replace(/[。！？?!]+$/g, '')
      .replace(/\s+/g, ' ')
      .toLowerCase();
  }

  private ensureXiaozhiHistoryLoaded(): void {
    const account = this.getSynchronousXiaozhiHistoryAccount();
    const storageKey = `${this.xiaozhiHistoryStoragePrefix}:${account}`;
    if (this.xiaozhiHistoryKey === storageKey) return;

    if (this.xiaozhiHistoryPersistTimer != null) {
      window.clearTimeout(this.xiaozhiHistoryPersistTimer);
      this.xiaozhiHistoryPersistTimer = null;
    }
    this.xiaozhiHistoryKey = storageKey;
    this.xiaozhiHistory = [];
    this.xiaozhiHistoryHydrated = false;
    this.xiaozhiHistoryLoadPromise = null;
    this.xiaozhiHistoryDirtyFrom = null;
    this.xiaozhiHistoryStoredChunkCount = 0;
    try {
      const raw = window.localStorage.getItem(this.getXiaozhiLegacyHistoryKey(account));
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return;
      this.xiaozhiHistory = this.normalizeXiaozhiHistory(parsed);
    } catch (_error) {
      this.xiaozhiHistory = [];
    }
  }

  private async ensureResolvedXiaozhiHistoryLoaded(): Promise<void> {
    await this.storage.ready();
    const storedAuth = await this.storage.get('auth');
    const account = String(this.userService.uuid || storedAuth?.uuid || 'local-user');
    const desiredKey = `${this.xiaozhiHistoryStoragePrefix}:${account}`;
    if (desiredKey === this.xiaozhiHistoryKey) return;

    const previousKey = this.xiaozhiHistoryKey;
    const migrateTemporaryHistory = this.getXiaozhiHistoryAccountFromKey(previousKey) === 'local-user';
    const liveHistory = migrateTemporaryHistory ? this.xiaozhiHistory.slice() : [];
    if (this.xiaozhiHistoryPersistTimer != null) {
      window.clearTimeout(this.xiaozhiHistoryPersistTimer);
      this.xiaozhiHistoryPersistTimer = null;
    }

    const temporaryHistory = migrateTemporaryHistory
      ? await this.loadXiaozhiHistoryChunks(previousKey)
      : [];
    const storedHistory = await this.loadXiaozhiHistoryChunks(desiredKey);
    const mergedTemporaryHistory = this.mergeXiaozhiHistories(temporaryHistory, liveHistory);

    this.xiaozhiHistoryKey = desiredKey;
    this.xiaozhiHistory = migrateTemporaryHistory
      ? this.mergeXiaozhiHistories(storedHistory, mergedTemporaryHistory)
      : storedHistory;
    this.xiaozhiHistoryHydrated = true;
    this.xiaozhiHistoryLoadPromise = null;
    this.xiaozhiHistoryDirtyFrom = null;
    this.xiaozhiHistoryStoredChunkCount = Math.ceil(storedHistory.length / this.xiaozhiHistoryChunkSize);
    this.persistXiaozhiHistoryPreview();

    if (migrateTemporaryHistory && mergedTemporaryHistory.length) {
      this.markXiaozhiHistoryDirty(0);
      this.scheduleXiaozhiHistoryPersist();
    }
  }

  private async hydrateXiaozhiHistory(): Promise<void> {
    if (this.xiaozhiHistoryHydrated) return;
    if (this.xiaozhiHistoryLoadPromise) return this.xiaozhiHistoryLoadPromise;

    const historyKey = this.xiaozhiHistoryKey;
    this.xiaozhiHistoryLoadPromise = this.loadXiaozhiHistoryChunks(historyKey)
      .then(storedHistory => {
        if (historyKey !== this.xiaozhiHistoryKey) return;
        const liveHistory = this.xiaozhiHistory.slice();
        this.xiaozhiHistory = this.mergeXiaozhiHistories(storedHistory, liveHistory);
        this.xiaozhiHistoryHydrated = true;
        if (!storedHistory.length || this.xiaozhiHistory.length !== storedHistory.length) {
          this.markXiaozhiHistoryDirty(0);
          this.scheduleXiaozhiHistoryPersist();
        }
      })
      .catch(() => {
        if (historyKey === this.xiaozhiHistoryKey) this.xiaozhiHistoryHydrated = true;
      })
      .then(() => {
        if (historyKey === this.xiaozhiHistoryKey) this.xiaozhiHistoryLoadPromise = null;
      });

    return this.xiaozhiHistoryLoadPromise;
  }

  private async loadXiaozhiHistoryChunks(historyKey: string): Promise<XiaozhiTranscript[]> {
    await this.storage.ready();
    const meta = await this.storage.get(this.getXiaozhiHistoryMetaKey(historyKey)) as XiaozhiHistoryMeta;
    if (!meta || meta.version !== 2 || !Number.isFinite(meta.chunkCount) || meta.chunkCount < 1) {
      this.xiaozhiHistoryStoredChunkCount = 0;
      return [];
    }

    const chunks = await Promise.all(
      Array.from({ length: Math.floor(meta.chunkCount) }, (_value, index) =>
        this.storage.get(this.getXiaozhiHistoryChunkKey(historyKey, index))
      )
    );
    if (historyKey === this.xiaozhiHistoryKey) {
      this.xiaozhiHistoryStoredChunkCount = Math.floor(meta.chunkCount);
    }
    return this.normalizeXiaozhiHistory(
      chunks.reduce((all: any[], chunk) => all.concat(Array.isArray(chunk) ? chunk : []), [])
    );
  }

  private rememberXiaozhiTranscript(entry: XiaozhiTranscript): void {
    const text = String(entry?.text || '').trim();
    if (!text) return;
    this.ensureXiaozhiHistoryLoaded();

    const normalized: XiaozhiTranscript = {
      role: entry.role,
      text: text.slice(0, 2000),
      timestamp: Number(entry.timestamp) || Date.now(),
      emotion: this.normalizeHistoryEmotion(entry.emotion)
    };
    const last = this.xiaozhiHistory[this.xiaozhiHistory.length - 1];
    let changedIndex = this.xiaozhiHistory.length;
    if (last && last.role === normalized.role) {
      if (last.text === normalized.text) return;
      const isAssistantContinuation = normalized.role === 'assistant'
        && Math.abs(normalized.timestamp - Number(last.timestamp || 0)) <= 30000;
      if (isAssistantContinuation && normalized.text.indexOf(last.text) === 0) {
        Object.assign(last, normalized);
        changedIndex = this.xiaozhiHistory.length - 1;
      } else if (isAssistantContinuation && last.text.indexOf(normalized.text) >= 0) {
        return;
      } else if (isAssistantContinuation) {
        last.text = this.joinXiaozhiTranscriptText(last.text, normalized.text).slice(0, 2000);
        last.timestamp = normalized.timestamp;
        last.emotion = normalized.emotion || last.emotion;
        changedIndex = this.xiaozhiHistory.length - 1;
      } else {
        this.xiaozhiHistory.push(normalized);
      }
    } else {
      this.xiaozhiHistory.push(normalized);
    }

    this.persistXiaozhiHistory(changedIndex);
  }

  private persistXiaozhiHistory(changedIndex: number): void {
    if (!this.xiaozhiHistoryKey) return;
    this.persistXiaozhiHistoryPreview();
    this.markXiaozhiHistoryDirty(changedIndex);
    void this.hydrateXiaozhiHistory().then(() => this.scheduleXiaozhiHistoryPersist());
  }

  private persistXiaozhiHistoryPreview(): void {
    try {
      const account = this.getXiaozhiHistoryAccountFromKey(this.xiaozhiHistoryKey);
      const preview = this.xiaozhiHistory.slice(-this.xiaozhiHistoryPreviewSize);
      window.localStorage.setItem(this.getXiaozhiLegacyHistoryKey(account), JSON.stringify(preview));
      if (account !== 'local-user') {
        window.localStorage.setItem(this.xiaozhiHistoryAccountHintKey, account);
      }
    } catch (_ignored) { }
  }

  private markXiaozhiHistoryDirty(index: number): void {
    const normalizedIndex = Math.max(0, Number(index) || 0);
    this.xiaozhiHistoryDirtyFrom = this.xiaozhiHistoryDirtyFrom == null
      ? normalizedIndex
      : Math.min(this.xiaozhiHistoryDirtyFrom, normalizedIndex);
  }

  private scheduleXiaozhiHistoryPersist(): void {
    if (!this.xiaozhiHistoryHydrated || this.xiaozhiHistoryPersistTimer != null) return;
    this.xiaozhiHistoryPersistTimer = window.setTimeout(() => {
      this.xiaozhiHistoryPersistTimer = null;
      this.flushXiaozhiHistory();
    }, 240);
  }

  private flushXiaozhiHistory(): void {
    if (this.xiaozhiHistoryDirtyFrom == null || !this.xiaozhiHistoryKey) return;
    const historyKey = this.xiaozhiHistoryKey;
    const dirtyFrom = this.xiaozhiHistoryDirtyFrom;
    const snapshot = this.xiaozhiHistory.map(entry => ({ ...entry }));
    const previousChunkCount = this.xiaozhiHistoryStoredChunkCount;
    this.xiaozhiHistoryDirtyFrom = null;

    this.xiaozhiHistoryPersistQueue = this.xiaozhiHistoryPersistQueue
      .then(async () => {
        await this.storage.ready();
        const chunkCount = Math.ceil(snapshot.length / this.xiaozhiHistoryChunkSize);
        const firstDirtyChunk = Math.floor(dirtyFrom / this.xiaozhiHistoryChunkSize);
        for (let index = firstDirtyChunk; index < chunkCount; index++) {
          const start = index * this.xiaozhiHistoryChunkSize;
          await this.storage.set(
            this.getXiaozhiHistoryChunkKey(historyKey, index),
            snapshot.slice(start, start + this.xiaozhiHistoryChunkSize)
          );
        }
        for (let index = chunkCount; index < previousChunkCount; index++) {
          await this.storage.remove(this.getXiaozhiHistoryChunkKey(historyKey, index));
        }
        await this.storage.set(this.getXiaozhiHistoryMetaKey(historyKey), {
          version: 2,
          chunkCount,
          messageCount: snapshot.length
        } as XiaozhiHistoryMeta);
        if (historyKey === this.xiaozhiHistoryKey) this.xiaozhiHistoryStoredChunkCount = chunkCount;
      })
      .catch(() => {
        if (historyKey !== this.xiaozhiHistoryKey) return;
        this.markXiaozhiHistoryDirty(dirtyFrom);
      });
  }

  private normalizeXiaozhiHistory(value: any[]): XiaozhiTranscript[] {
    return value
      .filter(entry => entry && ['user', 'assistant', 'system'].indexOf(entry.role) >= 0)
      .map(entry => ({
        role: entry.role as XiaozhiTranscript['role'],
        text: String(entry.text || '').trim().slice(0, 2000),
        timestamp: Number(entry.timestamp) || Date.now(),
        emotion: this.normalizeHistoryEmotion(entry.emotion)
      }))
      .filter(entry => !!entry.text);
  }

  private normalizeHistoryEmotion(value: any): XiaozhiEmotion | undefined {
    if (!value || typeof value.glyph !== 'string' || !value.glyph || value.glyph.length > 8) return undefined;
    return { name: String(value.name || 'neutral').slice(0, 32), glyph: value.glyph };
  }

  private mergeXiaozhiHistories(
    storedHistory: XiaozhiTranscript[],
    liveHistory: XiaozhiTranscript[]
  ): XiaozhiTranscript[] {
    const merged = storedHistory.map(entry => ({ ...entry }));
    const known = new Set(merged.map(entry => this.xiaozhiHistoryFingerprint(entry)));
    for (const entry of liveHistory) {
      const fingerprint = this.xiaozhiHistoryFingerprint(entry);
      if (known.has(fingerprint)) continue;

      const last = merged[merged.length - 1];
      const isAssistantContinuation = last
        && last.role === 'assistant'
        && entry.role === 'assistant'
        && Math.abs(Number(entry.timestamp || 0) - Number(last.timestamp || 0)) <= 30000;
      if (isAssistantContinuation && entry.text.indexOf(last.text) === 0) {
        Object.assign(last, entry);
        continue;
      }
      if (isAssistantContinuation && last.text.indexOf(entry.text) >= 0) continue;
      if (isAssistantContinuation) {
        last.text = this.joinXiaozhiTranscriptText(last.text, entry.text).slice(0, 2000);
        last.timestamp = Math.max(Number(last.timestamp || 0), Number(entry.timestamp || 0));
        last.emotion = entry.emotion || last.emotion;
        continue;
      }

      merged.push({ ...entry });
      known.add(fingerprint);
    }
    merged.sort((left, right) => Number(left.timestamp || 0) - Number(right.timestamp || 0));
    return merged;
  }

  private xiaozhiHistoryFingerprint(entry: XiaozhiTranscript): string {
    return `${entry.role}|${Number(entry.timestamp) || 0}|${entry.text}`;
  }

  private getXiaozhiLegacyHistoryKey(account: string): string {
    return `${this.xiaozhiLegacyHistoryStoragePrefix}:${account}`;
  }

  private getSynchronousXiaozhiHistoryAccount(): string {
    const currentAccount = String(this.userService.uuid || '').trim();
    if (currentAccount) return currentAccount;
    try {
      return window.localStorage.getItem(this.xiaozhiHistoryAccountHintKey) || 'local-user';
    } catch (_error) {
      return 'local-user';
    }
  }

  private getXiaozhiHistoryAccountFromKey(historyKey: string): string {
    const prefix = `${this.xiaozhiHistoryStoragePrefix}:`;
    return historyKey.indexOf(prefix) === 0 ? historyKey.slice(prefix.length) : 'local-user';
  }

  private getXiaozhiHistoryMetaKey(historyKey: string): string {
    return `${historyKey}:meta`;
  }

  private getXiaozhiHistoryChunkKey(historyKey: string, index: number): string {
    return `${historyKey}:chunk:${index}`;
  }

  private joinXiaozhiTranscriptText(left: string, right: string): string {
    const needsSpace = /[a-z0-9]$/i.test(left) && /^[a-z0-9]/i.test(right);
    return `${left}${needsSpace ? ' ' : ''}${right}`;
  }

  private hasNativeRecognizer(): boolean {
    try {
      return !!cordova?.plugins?.bdasr;
    } catch (_error) {
      return false;
    }
  }

  private armRecognitionTimeout(callback: () => void): void {
    this.clearRecognitionTimer();
    this.recognitionTimer = window.setTimeout(callback, 25000);
  }

  private clearRecognitionTimer(): void {
    if (this.recognitionTimer != null) window.clearTimeout(this.recognitionTimer);
    this.recognitionTimer = null;
  }

  private endWebRecognition(): void {
    const recognizer = this.webRecognizer;
    this.webRecognizer = null;
    if (!recognizer) return;
    recognizer.onresult = null;
    recognizer.onerror = null;
    recognizer.onend = null;
    try { recognizer.abort(); } catch (_error) { }
  }
}
