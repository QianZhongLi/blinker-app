import { Injectable } from '@angular/core';
import { DemoDeviceService } from './demo-device.service';
import { timeout } from 'rxjs/operators';
import { AuthKeyConflictNoticeGate } from './auth-key-conflict-notice';
import { Platform } from '@ionic/angular';
import { Zeroconf } from '@awesome-cordova-plugins/zeroconf/ngx';
import { BLE } from '@awesome-cordova-plugins/ble/ngx';
import {
  transcoding,
  str2ab,
  Uint8Array2hex,
  isJson,
  isNumber,
  mac2name,
  isNewerVersion,
  deviceName2id
} from '../functions/func';
import { DataService } from './data.service';
import { HttpClient } from '@angular/common/http';
import { API, API_BASE } from 'src/app/configs/api.config';
import { BlinkerBroker } from '../model/broker.model';
import { PermissionService } from './permission.service';
import { BehaviorSubject, Subject } from 'rxjs';
import { DebugService } from 'src/app/debug/debug.service';
import { BlinkerDevice } from '../model/device.model';
import { NativeService } from './native.service';
import { NoticeService } from './notice.service';
import { ToastService } from './toast.service';
import {
  AccountSnapshotResult,
  DeviceProtocolService,
  DecodedIncomingPayload,
  DeviceSchema
} from './device-protocol.service';
import { Storage } from '@ionic/storage';
import { TrafficStatisticsService } from './traffic-statistics.service';
import { WebAdapterService } from './web-adapter.service';
import { LeadingTrailingMergeWindow } from './leading-trailing-merge-window';
import {
  canRetryDeviceProbe,
  getAdaptiveProbeIntervalMs,
  getEffectiveRecentDataWindowMs,
  isBusinessDevicePayload,
  isPendingProbeGraceActive,
  isSameProbePending,
  shouldQueryBrokerAfterProbeTimeout
} from './adaptive-online-probe';
import {
  parseLayouterConfigText,
  prepareDeviceConfigForWire,
  restoreDeviceConfigFromWire
} from '../functions/layouter-config-codec';
import {
  KeyedSerialTaskQueue,
  LatestRequestGuard
} from './keyed-request-coordinator';
import {
  getDeviceConfigCacheKey,
  getLegacyDeviceConfigCacheKey,
  resolveRevisionedDeviceConfig
} from './revisioned-device-config';
import {
  classifyCommandSequenceFeedback,
  nextCommandSequence,
  normalizeCommandSequence
} from './command-sequence';

declare var mqtt;

type DeviceQueryScope = 'home' | 'control';
type DeviceMessageTransport = 'auto' | 'mqtt';
type CommandFeedbackDisposition = 'accepted' | 'legacy' | 'stale' | 'duplicate' | 'untracked' | 'none';
interface DeviceSendOptions {
  realtime?: boolean;
}
interface DevicePublishOptions {
  trackFeedback?: boolean;
  monitorType?: 'send' | 'retry';
  monitorLabel?: string;
  onPublished?: (payloadBytes: number) => void;
  commandSequence?: number | null;
}
interface DeviceDataRequestState {
  scope: DeviceQueryScope;
  attempt: number;
  requestAt: number;
}
interface PendingMqttDeviceQuery {
  device: BlinkerDevice;
  scope: DeviceQueryScope;
  homeBatchStartedAt: number;
  requestAttempt: number;
  queuedAt: number;
}
export interface LocalTlvHistoryRange {
  fromSec?: number;
  toSec?: number;
  dataKey?: string;
}
type TlvHistorySource = 'local' | 'cloud';
interface TlvHistoryRequest {
  limit: number;
  fromSec: number;
  toSec: number;
  dataKey: string;
  promise: Promise<boolean>;
}
interface MqttReconnectState {
  attempt: number;
  timer: any;
}
interface PendingAliasedMqttMessage {
  broker: BlinkerBroker;
  topic: string;
  message: Uint8Array;
  packet: any;
  queuedAt: number;
}

interface DeviceHomeStateCacheEntry {
  hasSwitch: boolean;
  switchValue?: 'on' | 'off';
  lastDataAt?: number;
  updatedAt: number;
}

@Injectable({
  providedIn: 'root'
})
export class DeviceService {

  readonly appMqttState = new BehaviorSubject<'connecting' | 'online' | 'offline' | 'reconnecting' | 'error'>('offline');
  readonly appForegroundState = new BehaviorSubject<boolean>(
    typeof document === 'undefined' || document.visibilityState !== 'hidden'
  );

  get uuid() {
    return this.dataService.auth.uuid
  }

  get token() {
    return this.dataService.auth.token
  }

  get brokerDataDict() {
    return this.dataService.brokers.dict
  }

  get brokerDataList() {
    if (typeof this.dataService.brokers != 'undefined')
      return this.dataService.brokers.list
    return []
  }

  private findBrokerKey(value: any): string | null {
    const requested = String(value || '').trim();
    if (!requested) return null;

    const brokers = this.brokerDataDict || {};
    if (brokers[requested]) return requested;

    return this.brokerDataList.find(key => {
      const broker: BlinkerBroker = brokers[key];
      if (!broker) return false;
      return [
        key,
        broker.vender,
        broker.options?.clientId,
        broker.options?.username,
        broker.dataTemplate?.fromDevice
      ].some(candidate => String(candidate || '') === requested);
    }) || null;
  }

  private normalizeDeviceConfigBrokerValue(config: any, fallbackBroker?: any): any {
    const normalized = { ...(config || {}) };
    const brokerKey = this.findBrokerKey(normalized.broker)
      || this.findBrokerKey(fallbackBroker);
    if (brokerKey) normalized.broker = brokerKey;
    return normalized;
  }

  private mergeDeviceConfigFromServer(device: any, incoming: any): any {
    if (!device) return this.normalizeDeviceConfigBrokerValue(incoming);
    device.config = device.config || {};
    const normalized = this.normalizeDeviceConfigBrokerValue(incoming, device.config.broker);
    Object.assign(device.config, normalized);
    return device.config;
  }

  private resolveDeviceBroker(device: any): BlinkerBroker | null {
    if (!device) return null;

    let brokerKey = this.findBrokerKey(device?.config?.broker);
    if (!brokerKey) {
      const connectedKeys = this.brokerDataList.filter(key => {
        const broker: BlinkerBroker = this.brokerDataDict[key];
        return !!broker?.connected?.value && !!broker?.client?.connected;
      });
      if (connectedKeys.length === 1) {
        brokerKey = connectedKeys[0];
      } else if (this.brokerDataList.length === 1) {
        brokerKey = this.brokerDataList[0];
      }
    }

    const broker = brokerKey ? this.brokerDataDict[brokerKey] : null;
    if (broker && device.config && device.config.broker !== brokerKey) {
      device.config.broker = brokerKey;
    }
    return broker || null;
  }

  get deviceDataDict() {
    return this.dataService.device?.dict || {}
  }

  get deviceDataList() {
    return Array.isArray(this.dataService.device?.list)
      ? this.dataService.device.list
      : []
  }

  oneDeviceName: string;
  _device;
  get device() {
    if (typeof this.deviceDataDict[this.oneDeviceName] == 'undefined')
      return 'undefined'
    else
      return this.deviceDataDict[this.oneDeviceName]
  }

  lanDeviceList = {};
  bleDeviceList = {};

  wsClient;
  timer = [];
  userUrl: string;

  newDeviceSubject = new Subject;
  private readonly deviceConfigLoads = new Map<string, Promise<any>>();
  private readonly deviceConfigSaveQueue = new KeyedSerialTaskQueue();
  private readonly deviceConfigLoadGuard = new LatestRequestGuard();
  private readonly deviceConfigWriteGuard = new LatestRequestGuard();
  private readonly authKeyConflictNoticeGate = new AuthKeyConflictNoticeGate();

  constructor(
    private http: HttpClient,
    private zeroconf: Zeroconf,
    private plt: Platform,
    private ble: BLE,
    private dataService: DataService,
    private permissionService: PermissionService,
    private debugService: DebugService,
    private nativeService: NativeService,
    private noticeService: NoticeService,
    private toastService: ToastService,
    private webAdapter: WebAdapterService,
    private deviceProtocolService: DeviceProtocolService,
    private trafficStatistics: TrafficStatisticsService,
    private storage: Storage,
    private demo: DemoDeviceService,
  ) { }

  private pushAppDebug(level: string, source: string, message: string, data?: any) {
    try {
      const push = (window as any).__blinkerDebugPush;
      if (typeof push === 'function') {
        push({ level, source, message, data });
      }
    } catch (error) {
      // The external debug console must never affect device control.
    }
  }

  traceDeviceProbe(source: string, device: BlinkerDevice, data?: any) {
    this.pushAppDebug('info', source, device?.deviceName || '', {
      deviceName: device?.deviceName || null,
      ...(data || {})
    });
  }

  private readonly defaultProbeIntervalMs = 30000;
  private readonly defaultReplyTimeoutMs = 20000;
  private readonly defaultRecentDataWindowMs = 40000;
  private readonly statusDisplayKey = 'deviceStatusDisplayMode';
  private readonly deviceCardDisplayKey = 'deviceCardDisplayMode';
  private readonly deviceHomeStateStorageKey = 'blinker.deviceHomeState.v1';
  private readonly deviceHomeStateMaxAgeMs = 30 * 24 * 60 * 60 * 1000;
  private deviceHomeStateCache: { [deviceName: string]: DeviceHomeStateCacheEntry } | null = null;
  private homeStateHydratedDevices = new WeakSet<object>();
  private localHistoryRequests: { [deviceName: string]: TlvHistoryRequest } = {};
  private cloudHistoryRequests: { [deviceName: string]: TlvHistoryRequest } = {};
  private chartStorageSyncInFlight: {
    [deviceName: string]: Promise<boolean>;
  } = {};
  private chartStoragePendingKeys: {
    [deviceName: string]: Set<string>;
  } = {};
  private chartStorageConfigHydrated = new Set<string>();
  private dataRequestTimers = {};
  private dataRequestStates: { [deviceName: string]: DeviceDataRequestState } = {};
  private activeDeviceProbeIntervals: { [deviceName: string]: number } = {};
  private activeHomeProbeIntervalMs = 0;
  private readonly cloudMqttSendIntervalMs = 1500;
  private readonly cloudMqttSendWindow = new LeadingTrailingMergeWindow<Record<string, any>>(
    this.cloudMqttSendIntervalMs,
    (current, incoming) => Object.assign({}, current, incoming)
  );
  private readonly feedbackTimeoutMs = 10000;
  private readonly feedbackRetryDelaysMs = [1500, 2500];
  private readonly feedbackOrderTtlMs = 3000;
  private readonly feedbackReplayStepMs = 333;
  private feedbackOrderSeq = 0;
  private pendingFeedbackTimers = {};
  private pendingFeedbackOrder = {};
  private issuedCommandSequences: { [deviceName: string]: number } = {};
  private acknowledgedCommandSequences: { [deviceName: string]: number } = {};
  private lastControlQueryAt = {};
  private lastHomeQueryAt = {};
  private pendingMqttDeviceQueries: { [deviceName: string]: PendingMqttDeviceQuery } = {};
  private readonly pendingMqttDeviceQueryTtlMs = 60000;
  private lastAccountSnapshotRequestAt = 0;
  private lastAccountSnapshotBatchStartedAt = 0;
  private readonly accountSnapshotKnownVersionSignatures = new Map<string, string>();
  private accountAliasManifest: { version: number; deviceCount: number } | null = null;
  private accountAliasChunks: {
    version: number;
    chunkCount: number;
    chunks: { [index: number]: Array<{ alias: number; deviceName: string }> };
  } | null = null;
  private pendingAccountSnapshotResult: AccountSnapshotResult | null = null;
  private pendingAliasedMqttMessages: PendingAliasedMqttMessage[] = [];
  private readonly pendingAliasedMqttTtlMs = 5000;
  private readonly pendingAliasedMqttLimit = 64;
  private readonly accountAliasStoragePrefix = 'blinker.accountAlias.v1.';
  private realtimeMqttDataList = {};
  private realtimeSendTimerList = {};
  private mqttReconnectStates: { [brokerKey: string]: MqttReconnectState } = {};
  private mqttConnectInFlight = new Set<string>();
  private intentionalMqttDisconnects = new Set<string>();
  private readonly mqttReconnectBaseMs = 1000;
  private readonly mqttReconnectMaxMs = 30000;
  private readonly mqttAuthRefreshCooldownMs = 60000;
  private lastMqttAuthRefreshAt = 0;
  private mqttCredentialRefreshInFlight: Promise<boolean> | null = null;
  private lastUserReconnectAt = 0;
  private mqttLifecycleRecoveryBound = false;
  private mqttBackgroundSuspended = false;
  private mqttBackgroundSuspendPromise: Promise<void> | null = null;

  private ensureOnlineStatus(device: any) {
    if (!device) {
      return {
        status: 0,
        mode: null,
        lastActiveAt: null,
        updatedAt: null,
        httpAuthed: false,
        httpAuthFresh: false,
        httpAuthAt: null,
        mqttOnline: false,
        mqttConnectedAt: null,
        mqttLastSeenAt: null,
        lastDataAt: null,
        lastRequestAt: null,
        lastRequestResult: 'idle',
        pendingGreenUntil: null
      };
    }

    device.data = device.data || {};
    this.restoreDeviceHomeState(device);
    const current = device.data['onlineStatus'] || {};
    device.data['onlineStatus'] = {
      status: current.status === 1 ? 1 : 0,
      mode: current.mode || null,
      lastActiveAt: current.lastActiveAt || current.last_active_at || null,
      updatedAt: current.updatedAt || current.updated_at || null,
      httpAuthed: current.httpAuthed === true || current.http_authed === 1 || false,
      httpAuthFresh: current.httpAuthFresh === true || current.http_auth_fresh === 1 || false,
      httpAuthAt: current.httpAuthAt || current.http_auth_at || null,
      mqttOnline: current.mqttOnline === true || current.mqtt_online === 1 || false,
      mqttConnectedAt: current.mqttConnectedAt || current.mqtt_connected_at || null,
      mqttLastSeenAt: current.mqttLastSeenAt || current.mqtt_last_seen_at || null,
      lastDataAt: typeof current.lastDataAt === 'number' ? current.lastDataAt : null,
      lastRequestAt: typeof current.lastRequestAt === 'number' ? current.lastRequestAt : null,
      lastRequestResult: current.lastRequestResult || 'idle',
      pendingGreenUntil: typeof current.pendingGreenUntil === 'number'
        ? current.pendingGreenUntil
        : null
    };

    return device.data['onlineStatus'];
  }

  private loadDeviceHomeStateCache() {
    if (this.deviceHomeStateCache) return this.deviceHomeStateCache;
    this.deviceHomeStateCache = {};
    try {
      const raw = localStorage.getItem(this.deviceHomeStateStorageKey);
      const parsed = raw ? JSON.parse(raw) : null;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return this.deviceHomeStateCache;
      }
      const now = Date.now();
      Object.keys(parsed).forEach(deviceName => {
        const entry = parsed[deviceName];
        if (!entry || typeof entry !== 'object') return;
        const updatedAt = Number(entry.updatedAt || 0);
        if (!updatedAt || now - updatedAt > this.deviceHomeStateMaxAgeMs) return;
        this.deviceHomeStateCache[deviceName] = {
          hasSwitch: entry.hasSwitch === true,
          switchValue: entry.switchValue === 'on' || entry.switchValue === 'off'
            ? entry.switchValue
            : undefined,
          lastDataAt: Number.isFinite(Number(entry.lastDataAt))
            ? Number(entry.lastDataAt)
            : undefined,
          updatedAt
        };
      });
    } catch (_error) {
      this.deviceHomeStateCache = {};
    }
    return this.deviceHomeStateCache;
  }

  private saveDeviceHomeStateCache() {
    try {
      localStorage.setItem(
        this.deviceHomeStateStorageKey,
        JSON.stringify(this.loadDeviceHomeStateCache())
      );
    } catch (_error) {
      // A full browser storage quota must not affect device control.
    }
  }

  private restoreDeviceHomeState(device: BlinkerDevice) {
    if (this.demo.enabled) return;
    if (!device || this.homeStateHydratedDevices.has(device as any)) return;
    this.homeStateHydratedDevices.add(device as any);
    const entry = this.loadDeviceHomeStateCache()[device.deviceName];
    if (!entry) return;

    device.data = device.data || {};
    if (
      entry.hasSwitch
      && entry.switchValue
      && device.data.switch !== 'on'
      && device.data.switch !== 'off'
    ) {
      device.data.switch = entry.switchValue;
    }
    const currentStatus = device.data.onlineStatus && typeof device.data.onlineStatus === 'object'
      ? device.data.onlineStatus
      : {};
    if (
      typeof currentStatus.lastDataAt !== 'number'
      && typeof entry.lastDataAt === 'number'
    ) {
      device.data.onlineStatus = {
        ...currentStatus,
        lastDataAt: entry.lastDataAt,
        lastRequestResult: currentStatus.lastRequestResult || 'success'
      };
    }
  }

  private normalizeSwitchValue(value: any): 'on' | 'off' | undefined {
    if (value === 'on' || value === 'off') return value;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const nested = value.swi ?? value.switch ?? value.value;
    return nested === 'on' || nested === 'off' ? nested : undefined;
  }

  private schemaHasBuiltInSwitch(device: BlinkerDevice): boolean {
    const schema = this.deviceProtocolService.getCachedSchema(device);
    const properties = Array.isArray(schema?.properties) ? schema.properties : [];
    return properties.some((property: any) => {
      const widgetKey = String(property?.widgetKey || property?.name || '').split('.')[0];
      const propKey = String(property?.propKey || '').toLowerCase();
      return widgetKey === 'switch' || propKey === 'switch';
    });
  }

  hasDeviceSwitch(device: BlinkerDevice): boolean {
    if (!device) return false;
    const direct = this.normalizeSwitchValue(device.data?.switch);
    if (direct) return true;

    const cached = this.loadDeviceHomeStateCache()[device.deviceName];
    if (cached?.hasSwitch) {
      if (cached.switchValue) {
        device.data = device.data || {};
        device.data.switch = cached.switchValue;
      }
      return true;
    }

    if (this.schemaHasBuiltInSwitch(device)) return true;

    // The classic Blinker MQTT protocol always exposes the built-in `switch`
    // control, even when user code does not register a widget callback for it.
    // Keep it visible before the first snapshot/schema arrives; the confirmed
    // on/off value is still updated only by a device reply.
    return device.config?.mode === 'mqtt';
  }

  getDeviceSwitchValue(device: BlinkerDevice): 'on' | 'off' | undefined {
    if (!device) return undefined;
    const direct = this.normalizeSwitchValue(device.data?.switch);
    if (direct) return direct;

    const cached = this.loadDeviceHomeStateCache()[device.deviceName];
    if (!cached?.hasSwitch || !cached.switchValue) return undefined;
    device.data = device.data || {};
    device.data.switch = cached.switchValue;
    return cached.switchValue;
  }

  private persistDeviceHomeState(device: BlinkerDevice, incoming?: any) {
    if (this.demo.enabled) return;
    if (!device?.deviceName) return;
    const cache = this.loadDeviceHomeStateCache();
    const previous = cache[device.deviceName];
    const incomingHasSwitch = !!(
      incoming
      && typeof incoming === 'object'
      && !Array.isArray(incoming)
      && Object.prototype.hasOwnProperty.call(incoming, 'switch')
    );
    if (!incomingHasSwitch && !previous?.hasSwitch) return;

    const now = Date.now();
    const incomingSwitch = incomingHasSwitch
      ? this.normalizeSwitchValue(incoming.switch)
      : undefined;
    const currentSwitch = incomingSwitch
      || this.normalizeSwitchValue(device.data?.switch)
      || previous?.switchValue;
    const switchChanged = !!currentSwitch && currentSwitch !== previous?.switchValue;
    const firstSwitchConfirmation = incomingHasSwitch && !previous?.hasSwitch;
    const checkpointDue = !previous || now - previous.updatedAt >= 30000;
    if (!firstSwitchConfirmation && !switchChanged && !checkpointDue) return;

    cache[device.deviceName] = {
      hasSwitch: true,
      switchValue: currentSwitch,
      lastDataAt: typeof device.data?.onlineStatus?.lastDataAt === 'number'
        ? device.data.onlineStatus.lastDataAt
        : previous?.lastDataAt,
      updatedAt: now
    };
    this.saveDeviceHomeStateCache();
  }

  private hasRecentData(device: any) {
    const status = this.ensureOnlineStatus(device);
    return typeof status.lastDataAt === 'number'
      && Date.now() - status.lastDataAt < this.getRecentDataWindowMs(device);
  }

  private hasPendingProbeGrace(device: BlinkerDevice, status?: any): boolean {
    const current = status || this.ensureOnlineStatus(device);
    return current.mqttOnline === true && isPendingProbeGraceActive(current);
  }

  private getConfiguredDeviceProbeIntervalMs(device: BlinkerDevice): number {
    return this.readOnlinePolicySeconds(
      device,
      'probeIntervalSec',
      10,
      300,
      this.defaultProbeIntervalMs / 1000
    ) * 1000;
  }

  private getActiveDeviceProbeIntervalMs(device: BlinkerDevice): number {
    const deviceInterval = Number(this.activeDeviceProbeIntervals[device?.deviceName] || 0);
    if (deviceInterval > 0) return deviceInterval;
    if (this.activeHomeProbeIntervalMs > 0) return this.activeHomeProbeIntervalMs;
    return this.getConfiguredDeviceProbeIntervalMs(device);
  }

  private getRecentDataWindowMs(device: BlinkerDevice): number {
    if (!device) return this.defaultRecentDataWindowMs;
    const lowPowerIntervalMs = this.getLowPowerExpectedIntervalMs(device);
    const configuredProbeIntervalMs = this.getConfiguredDeviceProbeIntervalMs(device);
    const configuredWindowMs = this.readOnlinePolicySeconds(
      device,
      'messageValidSec',
      10,
      600,
      this.defaultRecentDataWindowMs / 1000
    ) * 1000;
    const adaptiveWindowMs = getEffectiveRecentDataWindowMs(
      configuredWindowMs,
      configuredProbeIntervalMs,
      this.getActiveDeviceProbeIntervalMs(device),
      this.getDeviceReplyTimeoutMs(device)
    );
    return Math.max(
      adaptiveWindowMs,
      lowPowerIntervalMs > 0
        ? lowPowerIntervalMs * 2 + this.getDeviceReplyTimeoutMs(device)
        : 0
    );
  }

  private readOnlinePolicySeconds(
    device: BlinkerDevice,
    key: 'probeIntervalSec' | 'replyTimeoutSec' | 'messageValidSec',
    minimum: number,
    maximum: number,
    fallback: number
  ): number {
    const value = Number(device?.config?.onlinePolicy?.[key]);
    return Math.max(minimum, Math.min(maximum, Number.isFinite(value) && value > 0 ? value : fallback));
  }

  private getLowPowerExpectedIntervalMs(device: BlinkerDevice): number {
    const policy = device?.config?.onlinePolicy;
    if (policy?.mode !== 'lowPower') return 0;
    const minutes = Math.max(1, Math.min(1440, Number(policy.expectedIntervalMinutes) || 10));
    return Math.round(minutes * 60000);
  }

  private isLocalTransportConnected(device: any) {
    return this.isLocalWebSocketWritable(device);
  }

  private isLocalWebSocketWritable(device: any): boolean {
    if (!device) return false;
    const lan = this.lanDeviceList[device.deviceName];
    const client = lan?.client;
    return !!lan
      && lan.state === 'connected'
      && !!client
      && client.readyState === WebSocket.OPEN;
  }

  private syncDeviceAvailability(device: any, emit: boolean = false) {
    if (this.demo.markOnline(device, emit)) return;
    if (!device || device.config?.mode === 'ble') return;

    device.data = device.data || {};
    const status = this.ensureOnlineStatus(device);
    const online = this.isLocalTransportConnected(device) || status.mqttOnline || this.hasRecentData(device);

    device.data.enable = online;
    device.state = online ? 'online' : 'offline';
    device.data.state = online ? 'online' : 'offline';

    if (emit && device.subject) {
      device.subject.next({ key: 'loaded' });
    }
  }

  private trackDeviceDataReceived(device: any) {
    const status = this.ensureOnlineStatus(device);
    const now = Date.now();
    status.lastDataAt = now;
    status.lastRequestResult = 'success';
    status.pendingGreenUntil = null;

    // 真实设备消息到达后，页面展示的不再是服务器缓存内容
    const meta = device?.data?.tlvMeta;
    if (meta?.cached) {
      device.data['tlvMeta'] = { ...meta, cached: false };
    }

    // Any real device payload proves both the MQTT path and business loop are
    // alive. Button/slider/telemetry feedback therefore postpones the next
    // get=state probe for the full configured poll interval (30s by default).
    this.postponeDeviceStateProbe(device, now);

    this.clearDeviceDataRequestTracking(device);

    this.syncDeviceAvailability(device);
  }

  private postponeDeviceStateProbe(device: any, at: number = Date.now()) {
    const key = device?.deviceName;
    if (!key) return;
    this.lastControlQueryAt[key] = at;
  }

  private clearDeviceDataRequestTracking(device: any) {
    const key = device?.deviceName;
    if (!key) return;
    if (this.dataRequestTimers[key]) {
      clearTimeout(this.dataRequestTimers[key]);
      delete this.dataRequestTimers[key];
    }
    delete this.dataRequestStates[key];
  }

  cancelDeviceDataRequest(device: BlinkerDevice, scope?: DeviceQueryScope): void {
    const key = device?.deviceName;
    if (!key) return;
    const request = this.dataRequestStates[key];
    if (scope && request?.scope !== scope) return;

    this.clearDeviceDataRequestTracking(device);
    const status = this.ensureOnlineStatus(device);
    if (status.lastRequestResult === 'pending') {
      status.lastRequestResult = this.hasRecentData(device) ? 'success' : 'idle';
      status.pendingGreenUntil = null;
    }
  }

  cancelHomeDataRequests(): void {
    Object.keys(this.dataRequestStates).forEach(deviceName => {
      const request = this.dataRequestStates[deviceName];
      if (request?.scope !== 'home') return;
      const device = this.resolveDevice(deviceName);
      if (device) {
        this.cancelDeviceDataRequest(device, 'home');
        return;
      }

      if (this.dataRequestTimers[deviceName]) {
        clearTimeout(this.dataRequestTimers[deviceName]);
        delete this.dataRequestTimers[deviceName];
      }
      delete this.dataRequestStates[deviceName];
    });
  }

  private retryDeviceDataRequest(device: BlinkerDevice, scope: DeviceQueryScope): boolean {
    if (!device || !this.isAppForeground()) return false;
    // The normal home refresh remains one alias-0 account query. If only one
    // online device misses its business reply, retry that alias directly so a
    // single QoS0 loss never causes another account-wide fan-out.
    return this.queryDevice(device, scope, 0, 1);
  }

  private beginDeviceDataRequest(
    device: any,
    scope: DeviceQueryScope = 'control',
    attempt: number = 0
  ) {
    if (!device) return 0;

    const keepGreenWhileWaiting = this.hasRecentData(device);
    const status = this.ensureOnlineStatus(device);
    const requestAt = Date.now();
    const replyTimeoutMs = this.getDeviceReplyTimeoutMs(device);
    status.lastRequestAt = requestAt;
    status.lastRequestResult = 'pending';
    status.pendingGreenUntil = keepGreenWhileWaiting
      ? requestAt + replyTimeoutMs
      : null;

    if (this.dataRequestTimers[device.deviceName]) {
      clearTimeout(this.dataRequestTimers[device.deviceName]);
    }
    this.dataRequestStates[device.deviceName] = { scope, attempt, requestAt };

    this.dataRequestTimers[device.deviceName] = setTimeout(() => {
      delete this.dataRequestTimers[device.deviceName];
      const liveStatus = this.ensureOnlineStatus(device);
      if (liveStatus.lastRequestAt === requestAt && liveStatus.lastRequestResult === 'pending') {
        const liveRequest = this.dataRequestStates[device.deviceName];
        if (!this.isAppForeground()) {
          this.cancelDeviceDataRequest(device, scope);
          return;
        }
        if (canRetryDeviceProbe(attempt)
          && liveRequest?.requestAt === requestAt
          && this.retryDeviceDataRequest(device, scope)) {
          this.pushAppDebug('info', 'device-state-probe-retry', device.deviceName, {
            deviceName: device.deviceName,
            scope,
            replyTimeoutMs
          });
          return;
        }
        delete this.dataRequestStates[device.deviceName];
        liveStatus.lastRequestResult = 'timeout';
        liveStatus.pendingGreenUntil = null;
        this.syncDeviceAvailability(device, true);
        // One normal request plus one bounded QoS0 retry have both expired.
        // Ask Broker for its transport-level MQTT state without forwarding a
        // third business request to the device. The status control must never
        // count as device data or turn an unresponsive device green.
        if (shouldQueryBrokerAfterProbeTimeout(attempt, this.isLowPowerDevice(device))) {
          this.queryDeviceOnlineStatus(device);
        }
      }
    }, replyTimeoutMs);

    this.syncDeviceAvailability(device, true);
    return requestAt;
  }

  isLowPowerDevice(device: BlinkerDevice): boolean {
    return device?.config?.onlinePolicy?.mode === 'lowPower';
  }

  // 低功耗设备只有用户明确启用后，Broker 才保存单份最新状态；
  // 未启用时 APP 不做任何主动业务查询，仅依靠 MQTT 在线位与被动上报
  private isLatestStateCacheEnabled(device: BlinkerDevice): boolean {
    return this.isLowPowerDevice(device)
      && device?.config?.onlinePolicy?.cacheLatestState === true;
  }

  private buildDeviceStateRequest(scope: DeviceQueryScope = 'control', device?: BlinkerDevice) {
    // get will 只由 Broker 读取单份缓存应答，绝不转发唤醒低功耗设备
    if (device && this.isLowPowerDevice(device)) {
      return `{"get":"will"}`;
    }
    return scope === 'home' ? `{"get":"snapshot"}` : `{"get":"state"}`;
  }

  private scheduleQueuedMqttSend(device: any) {
    const key = device?.deviceName;
    if (!key) return;

    if (typeof this.sendTimerList[key] != 'undefined') window.clearTimeout(this.sendTimerList[key]);
    this.sendTimerList[key] = setTimeout(() => {
      this.flushQueuedMqttSend(device);
    }, 100);
  }

  private flushQueuedMqttSend(device: any) {
    const key = device?.deviceName;
    if (!key) return;

    const data = this.fullMqttDateList[key];
    this.fullMqttDateList[key] = '';
    delete this.sendTimerList[key];
    if (!data) return;

    this.pubMessage(device, data);
  }

  private scheduleRealtimeMqttSend(device: any) {
    const key = device?.deviceName;
    if (!key || typeof this.realtimeSendTimerList[key] != 'undefined') return;
    const intervalMs = this.getRealtimeSendIntervalMs(device);
    this.realtimeSendTimerList[key] = setTimeout(() => {
      const data = this.realtimeMqttDataList[key];
      this.realtimeMqttDataList[key] = '';
      delete this.realtimeSendTimerList[key];
      if (data) {
        this.pubMessage(device, data);
      }
    }, intervalMs);
  }

  private getRealtimeSendIntervalMs(device: BlinkerDevice): number {
    const seconds = Number(
      this.deviceProtocolService.buildDataIntervalConfig(device)?.realtimeSec
    );
    return Math.max(100, Math.min(1000, Math.round((seconds || 0.1) * 1000)));
  }

  getDevicePollingIntervalMs(device: BlinkerDevice, foregroundDurationMs: number = 0): number {
    const configuredMs = this.getConfiguredDeviceProbeIntervalMs(device);
    // 低功耗设备的自动查询只读取 Broker 单份缓存、不触碰设备，
    // 节奏与常规设备一致并随挂机时长退避；在线语义由预计上报间隔窗口表达
    return getAdaptiveProbeIntervalMs(configuredMs, foregroundDurationMs);
  }

  updateDeviceProbeCadence(device: BlinkerDevice, foregroundDurationMs: number): number {
    const intervalMs = this.getDevicePollingIntervalMs(device, foregroundDurationMs);
    if (device?.deviceName) {
      this.activeDeviceProbeIntervals[device.deviceName] = intervalMs;
    }
    return intervalMs;
  }

  clearDeviceProbeCadence(device?: BlinkerDevice): void {
    if (device?.deviceName) {
      delete this.activeDeviceProbeIntervals[device.deviceName];
    }
  }

  getDeviceRecentDataWindowMs(device: BlinkerDevice): number {
    return this.getRecentDataWindowMs(device);
  }

  getDeviceReplyTimeoutMs(device?: BlinkerDevice): number {
    return this.readOnlinePolicySeconds(
      device,
      'replyTimeoutSec',
      5,
      60,
      this.defaultReplyTimeoutMs / 1000
    ) * 1000;
  }

  getDeviceStatusDetails(device: BlinkerDevice): any {
    const status = this.ensureOnlineStatus(device);
    return {
      ...status,
      appMqttState: this.appMqttState.value,
      appMqttText: this.getAppMqttStatusText(),
      tone: this.getDeviceStatusTone(device),
      summary: this.getDeviceStatusText(device),
      recentData: this.hasRecentData(device),
      localTransport: this.isLocalTransportConnected(device),
      pollIntervalMs: this.getDevicePollingIntervalMs(device),
      replyTimeoutMs: this.getDeviceReplyTimeoutMs(device),
      recentWindowMs: this.getRecentDataWindowMs(device)
    };
  }

  queryDeviceOnlineStatus(device: BlinkerDevice): boolean {
    if (!device || !this.isAppForeground()) return false;
    const broker = this.resolveDeviceBroker(device);
    const brokerKey = this.findBrokerKey(device?.config?.broker);
    const mqttConnected = !!broker?.connected?.value && !!broker?.client?.connected;
    this.pushAppDebug('info', 'online-status-query', device.deviceName, {
      deviceName: device.deviceName,
      alias: Number(device?.config?.alias) || null,
      brokerKey,
      brokerFound: !!broker,
      brokerConnected: !!broker?.connected?.value && !!broker?.client?.connected,
      accountMqttConnected: mqttConnected
    });
    if (!mqttConnected) {
      this.ensureMqttConnectedFromUserAction();
      return false;
    }
    this.pubMessage(device, JSON.stringify({ get: 'status' }), 'mqtt');
    return true;
  }

  getHomeStateProbeIntervalMs(device: BlinkerDevice): number {
    return this.getDevicePollingIntervalMs(device);
  }

  getHomeAccountProbeIntervalMs(foregroundDurationMs: number = 0): number {
    const intervals = this.deviceDataList
      .map(deviceId => this.deviceDataDict[deviceId])
      .filter(device => !!device && device.config?.mode === 'mqtt')
      .map(device => this.getDevicePollingIntervalMs(device, foregroundDurationMs));
    return intervals.length > 0
      ? Math.max(5000, Math.min(...intervals))
      : getAdaptiveProbeIntervalMs(this.defaultProbeIntervalMs, foregroundDurationMs);
  }

  updateHomeProbeCadence(foregroundDurationMs: number): number {
    this.activeHomeProbeIntervalMs = this.getHomeAccountProbeIntervalMs(foregroundDurationMs);
    return this.activeHomeProbeIntervalMs;
  }

  clearHomeProbeCadence(): void {
    this.activeHomeProbeIntervalMs = 0;
  }

  queryDeviceIfDue(device: BlinkerDevice, foregroundDurationMs: number = 0): boolean {
    if (!device || !this.isAppForeground()) return false;
    const probeIntervalMs = this.updateDeviceProbeCadence(device, foregroundDurationMs);
    const lastAt = Number(this.lastControlQueryAt[device.deviceName] || 0);
    if (lastAt > 0 && Date.now() - lastAt < probeIntervalMs) {
      return false;
    }
    this.traceDeviceProbe('device-state-probe-due', device, {
      foregroundDurationMs,
      probeIntervalMs,
      elapsedSinceLastMs: lastAt > 0 ? Date.now() - lastAt : null
    });
    return this.queryDevice(device, 'control');
  }

  queryHomeDevicesIfDue(): number {
    return this.queryAccountSnapshot() ? 0 : 1;
  }

  private allocateCommandSequence(device: BlinkerDevice): number | null {
    const deviceName = device?.deviceName;
    if (!deviceName || !this.deviceProtocolService.supportsCommandSequence(device)) return null;

    const next = nextCommandSequence(this.issuedCommandSequences[deviceName]);
    this.issuedCommandSequences[deviceName] = next;
    return next;
  }

  private markCommandAwaitingFeedback(
    device: any,
    message: any,
    commandSequence: number | null = null
  ) {
    if (!device || !this.shouldTrackFeedback(message)) return;
    const key = device.deviceName;
    if (!key) return;

    const feedbackKeys = this.extractFeedbackKeys(message);
    if (feedbackKeys.length === 0) return;

    const existing = this.pendingFeedbackTimers[key];
    if (existing?.timer) {
      clearTimeout(existing.timer);
    }
    if (existing?.retryTimer) {
      clearTimeout(existing.retryTimer);
    }

    const sameCommand = !!existing && existing.commandSequence === commandSequence;
    const pendingKeys = Array.from(new Set([
      ...(sameCommand ? (existing?.keys || []) : []),
      ...feedbackKeys
    ]));
    const retryValues = Object.assign({}, sameCommand ? (existing?.retryValues || {}) : {});
    feedbackKeys.forEach(feedbackKey => delete retryValues[feedbackKey]);
    Object.assign(retryValues, this.extractRetryableFeedbackValues(device, message));
    const display = this.formatMonitorCommand(message);
    this.recordFeedbackOrder(device, message);
    const entry: any = {
      keys: pendingKeys,
      display,
      retryValues,
      commandSequence,
      retryAttempts: 0,
      retryTimer: null
    };
    entry.timer = setTimeout(() => {
      delete this.pendingFeedbackTimers[key];
      if (entry.retryTimer) clearTimeout(entry.retryTimer);
      const keyText = entry.keys?.length ? `(${entry.keys.join(',')}) ` : '';
      this.send2debug(device, 'unknown', `[未反馈] ${keyText}${entry.display}`);
    }, this.feedbackTimeoutMs);
    this.pendingFeedbackTimers[key] = entry;
    this.scheduleCommandFeedbackRetry(device, entry);
  }

  private scheduleCommandFeedbackRetry(device: any, entry: any) {
    const key = device?.deviceName;
    if (!key || !entry || entry.retryAttempts >= this.feedbackRetryDelaysMs.length) return;

    const hasRetryableValue = (entry.keys || []).some(
      feedbackKey => Object.prototype.hasOwnProperty.call(entry.retryValues || {}, feedbackKey)
    );
    if (!hasRetryableValue) return;

    if (entry.retryTimer) clearTimeout(entry.retryTimer);
    const delayMs = this.feedbackRetryDelaysMs[entry.retryAttempts];
    entry.retryTimer = setTimeout(() => {
      if (this.pendingFeedbackTimers[key] !== entry) return;

      const retryPayload = {};
      (entry.keys || []).forEach(feedbackKey => {
        if (Object.prototype.hasOwnProperty.call(entry.retryValues || {}, feedbackKey)) {
          retryPayload[feedbackKey] = entry.retryValues[feedbackKey];
        }
      });
      if (Object.keys(retryPayload).length === 0) return;

      entry.retryAttempts += 1;
      const attempt = entry.retryAttempts;
      this.pushAppDebug('warn', 'mqtt-command-retry', key, {
        deviceName: key,
        attempt,
        maxAttempts: this.feedbackRetryDelaysMs.length,
        keys: Object.keys(retryPayload)
      });
      this.pubMessage(device, JSON.stringify(retryPayload), 'mqtt', {
        trackFeedback: false,
        monitorType: 'retry',
        monitorLabel: `[自动重试 ${attempt}/${this.feedbackRetryDelaysMs.length}]`,
        commandSequence: entry.commandSequence
      });
      this.scheduleCommandFeedbackRetry(device, entry);
    }, delayMs);
  }

  private mergePendingRetryIntoNextCommand(device: BlinkerDevice, message: any): any {
    const deviceName = device?.deviceName;
    const entry = deviceName ? this.pendingFeedbackTimers[deviceName] : null;
    if (!entry || !this.shouldTrackFeedback(message)) return message;

    let payload = message;
    if (typeof message === 'string') {
      try {
        payload = JSON.parse(message);
      } catch (error) {
        return message;
      }
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return message;

    const pendingPayload = {};
    (entry.keys || []).forEach((feedbackKey: string) => {
      if (Object.prototype.hasOwnProperty.call(entry.retryValues || {}, feedbackKey)) {
        pendingPayload[feedbackKey] = entry.retryValues[feedbackKey];
      }
    });
    const mergedKeys = Object.keys(pendingPayload)
      .filter(key => !Object.prototype.hasOwnProperty.call(payload, key));
    if (Object.keys(pendingPayload).length === 0) return message;

    // The current user action wins when it updates the same key. Move the
    // fallback timer behind the send window so the merged packet is not raced
    // by an older standalone retry while waiting for the trailing flush.
    if (entry.retryTimer) clearTimeout(entry.retryTimer);
    entry.retryTimer = null;
    this.scheduleCommandFeedbackRetry(device, entry);

    const merged = Object.assign({}, pendingPayload, payload);
    this.pushAppDebug('info', 'mqtt-command-retry-merged', deviceName, {
      deviceName,
      mergedKeys,
      supersededKeys: Object.keys(pendingPayload).filter(
        key => Object.prototype.hasOwnProperty.call(payload, key)
      ),
      outgoingKeys: Object.keys(merged)
    });
    return typeof message === 'string' ? JSON.stringify(merged) : merged;
  }

  private clearFeedbackEntry(deviceName: string, entry: any): void {
    if (entry?.timer) clearTimeout(entry.timer);
    if (entry?.retryTimer) clearTimeout(entry.retryTimer);
    delete this.pendingFeedbackTimers[deviceName];
  }

  private feedbackValueSignature(value: any): string {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const primaryKeys = ['swi', 'switch', 'val', 'value', 'raw'];
      const primaryKey = primaryKeys.find(key => typeof value[key] !== 'undefined');
      if (primaryKey) return this.feedbackValueSignature(value[primaryKey]);
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized === 'on' || normalized === 'true' || normalized === '1') return 'bool:1';
      if (normalized === 'off' || normalized === 'false' || normalized === '0') return 'bool:0';
      return `string:${normalized}`;
    }
    if (typeof value === 'boolean') return value ? 'bool:1' : 'bool:0';
    if (typeof value === 'number') {
      if (value === 0 || value === 1) return `bool:${value}`;
      return `number:${Number.isFinite(value) ? value : String(value)}`;
    }
    try {
      return `json:${JSON.stringify(value)}`;
    } catch (_error) {
      return `value:${String(value)}`;
    }
  }

  private clearCommandFeedback(
    device: any,
    data?: any,
    commandSequence?: number
  ): CommandFeedbackDisposition {
    const key = device?.deviceName;
    if (!key) return 'none';

    if (commandSequence != null) {
      const normalizedSequence = normalizeCommandSequence(commandSequence);
      const entry = this.pendingFeedbackTimers[key];
      const disposition = classifyCommandSequenceFeedback(normalizedSequence, {
        hasPending: !!entry,
        pending: entry?.commandSequence,
        issued: this.issuedCommandSequences[key],
        acknowledged: this.acknowledgedCommandSequences[key]
      });
      if (disposition === 'accepted') {
        if (entry) {
          this.clearFeedbackEntry(key, entry);
        }
        this.acknowledgedCommandSequences[key] = normalizedSequence;
        return 'accepted';
      }
      return disposition;
    }

    if (!this.pendingFeedbackTimers[key]) return 'none';
    const entry = this.pendingFeedbackTimers[key];
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      this.clearFeedbackEntry(key, entry);
      return 'legacy';
    }

    const receivedKeys = Object.keys(data);
    const confirmedKeys = receivedKeys.filter(receivedKey => {
      if (!Object.prototype.hasOwnProperty.call(entry.retryValues || {}, receivedKey)) return true;
      return this.feedbackValueSignature(entry.retryValues[receivedKey])
        === this.feedbackValueSignature(data[receivedKey]);
    });
    const conflictingKeys = receivedKeys.filter(receivedKey => (
      Object.prototype.hasOwnProperty.call(entry.retryValues || {}, receivedKey)
      && confirmedKeys.indexOf(receivedKey) < 0
    ));
    entry.keys = (entry.keys || []).filter((item: string) => confirmedKeys.indexOf(item) < 0);
    confirmedKeys.forEach(confirmedKey => {
      if (entry.retryValues) delete entry.retryValues[confirmedKey];
    });
    if (entry.keys.length === 0) {
      this.clearFeedbackEntry(key, entry);
    } else if (!(entry.keys || []).some(
      feedbackKey => Object.prototype.hasOwnProperty.call(entry.retryValues || {}, feedbackKey)
    ) && entry.retryTimer) {
      clearTimeout(entry.retryTimer);
      entry.retryTimer = null;
    }
    if (conflictingKeys.length > 0) return 'stale';
    return confirmedKeys.length > 0 ? 'legacy' : 'none';
  }

  private shouldTrackFeedback(message: any) {
    return this.extractFeedbackKeys(message).length > 0;
  }

  private extractFeedbackKeys(message: any): string[] {
    let payload = message;
    if (typeof message === 'string') {
      try {
        payload = JSON.parse(message);
      } catch (error) {
        return ['message'];
      }
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return ['message'];
    const keys = Object.keys(payload);
    if (keys.length === 0) return [];
    return keys.filter(key => key !== 'get' && key !== 'rt' && key !== 'tlv' && key !== 'c');
  }

  private extractRetryableFeedbackValues(device: BlinkerDevice, message: any): Record<string, any> {
    let payload = message;
    if (typeof message === 'string') {
      try {
        payload = JSON.parse(message);
      } catch (error) {
        return {};
      }
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};

    const result = {};
    this.extractFeedbackKeys(payload).forEach(key => {
      if (this.isSafeFeedbackRetryValue(device, key, payload[key])) {
        result[key] = payload[key];
      }
    });
    return result;
  }

  private isSafeFeedbackRetryValue(device: BlinkerDevice, key: string, value: any): boolean {
    if (typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value);

    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      return normalized === 'on' || normalized === 'off';
    }

    if (Array.isArray(value)) {
      const schema = this.deviceProtocolService.getCachedSchema(device);
      const properties = Array.isArray(schema?.properties) ? schema.properties : [];
      return properties.some((property: any) => {
        const widgetKey = String(property?.widgetKey || property?.name || '').split('.')[0];
        const widgetType = String(property?.widgetType || '').trim().toLowerCase();
        return widgetKey === key && (
          widgetType === 'c'
          || widgetType === 'rgb'
          || widgetType === 'color'
        );
      });
    }

    if (value && typeof value === 'object') {
      const primaryKeys = ['swi', 'switch', 'val', 'value'];
      const primaryKey = primaryKeys.find(candidate => typeof value[candidate] !== 'undefined');
      return !!primaryKey && this.isSafeFeedbackRetryValue(device, key, value[primaryKey]);
    }

    return false;
  }

  private recordFeedbackOrder(device: any, message: any) {
    const deviceName = device?.deviceName;
    if (!deviceName) return;

    const orderedKeys = this.extractOrderedButtonFeedbackKeys(device, message);
    if (orderedKeys.length < 2) return;

    const now = Date.now();
    const book = this.pendingFeedbackOrder[deviceName] || {};
    orderedKeys.forEach(key => {
      book[key] = {
        order: this.feedbackOrderSeq++,
        expiresAt: now + this.feedbackOrderTtlMs
      };
    });
    this.pendingFeedbackOrder[deviceName] = book;
  }

  private extractOrderedButtonFeedbackKeys(device: BlinkerDevice, message: any): string[] {
    let payload = message;
    if (typeof message === 'string') {
      try {
        payload = JSON.parse(message);
      } catch (error) {
        return [];
      }
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
    return Object.keys(payload)
      .filter(key => key !== 'get' && key !== 'rt' && key !== 'tlv' && key !== 'c')
      .filter(key => this.isRegisteredButtonControl(device, key, payload[key]));
  }

  private isRegisteredButtonControl(device: BlinkerDevice, key: string, value: any): boolean {
    const schema = this.deviceProtocolService.getCachedSchema(device);
    const properties = Array.isArray(schema?.properties)
      ? schema.properties.filter((property: any) => {
        const widgetKey = String(property?.widgetKey || property?.name || '').split('.')[0];
        return widgetKey === key;
      })
      : [];

    if (properties.length > 0) {
      return properties.some((property: any) => {
        const widgetType = String(property?.widgetType || '').toLowerCase();
        const propKey = String(property?.propKey || '').toLowerCase();
        return widgetType === 'b'
          || widgetType === 'btn'
          || widgetType === 'button'
          || widgetType === 'switch'
          || widgetType === 'swi'
          || propKey === 'swi'
          || propKey === 'switch';
      }) && this.isButtonControlValue(value);
    }

    // Legacy JSON devices have no schema, so retain the original value-based
    // button detection instead of withholding visual feedback ordering.
    return !schema?.properties?.length && this.isButtonControlValue(value);
  }

  private isButtonControlValue(value: any): boolean {
    if (typeof value === 'string') {
      return this.isButtonControlState(value);
    }

    if (typeof value === 'number') {
      return value >= 0 && value <= 4 && Math.round(value) === value;
    }

    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (typeof value.swi !== 'undefined') return this.isButtonControlState(value.swi);
      if (typeof value.switch !== 'undefined') return this.isButtonControlState(value.switch);
    }

    return false;
  }

  private isButtonControlState(value: any): boolean {
    const state = String(value).trim().toLowerCase();
    return state === 'off'
      || state === 'on'
      || state === 'tap'
      || state === 'press'
      || state === 'pressup';
  }

  private splitOrderedFeedbackData(device: any, data: any): any {
    const deviceName = device?.deviceName;
    if (!deviceName || !data || typeof data !== 'object' || Array.isArray(data)) return null;

    const book = this.pendingFeedbackOrder[deviceName];
    if (!book) return null;

    const now = Date.now();
    Object.keys(book).forEach(key => {
      if (!book[key] || book[key].expiresAt <= now) {
        delete book[key];
      }
    });

    const orderedKeys = Object.keys(data)
      .filter(key => !!book[key])
      .sort((a, b) => book[a].order - book[b].order);

    orderedKeys.forEach(key => delete book[key]);
    if (Object.keys(book).length === 0) {
      delete this.pendingFeedbackOrder[deviceName];
    }

    if (orderedKeys.length < 2) return null;

    const orderedSet = new Set(orderedKeys);
    const immediateData = {};
    Object.keys(data).forEach(key => {
      if (!orderedSet.has(key)) {
        immediateData[key] = data[key];
      }
    });

    return {
      orderedKeys,
      immediateData: Object.keys(immediateData).length > 0 ? immediateData : null
    };
  }

  private applyIncomingDataFields(device: BlinkerDevice, data: any): boolean {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;

    let applied = false;
    for (let key in data) {
      if (key == "config" || key == "deviceName" || key == "deviceType") continue;
      if (key == "notice" || key == "notify") {
        if (localStorage.getItem('blinker.allowNotice') === '1') {
          this.webAdapter.showNotification(
            device?.config?.customName || device?.deviceName || '点灯通知',
            { body: String(data[key]) }
          );
        }
        this.toastService.show({
          device: device,
          message: String(data[key])
        });
      }
      device.data[key] = this.deviceProtocolService.mergeIncomingValue(device.data[key], data[key]);
      if (key == "vibrate")
        this.nativeService.vibrate(data[key])
      applied = true;
    }

    if (applied) this.persistDeviceHomeState(device, data);

    return applied;
  }

  private scheduleOrderedFeedbackReplay(device: BlinkerDevice, data: any, orderedKeys: string[]) {
    orderedKeys.forEach((key, index) => {
      window.setTimeout(() => {
        if (!device || !device.data) return;
        this.applyIncomingDataFields(device, { [key]: data[key] });
        device.subject?.next({ key: 'loaded', dataKeys: [key] });
      }, Math.round(index * this.feedbackReplayStepMs));
    });
  }

  private getBrokerConnected(device: any) {
    const broker = this.resolveDeviceBroker(device);
    return !!broker?.connected?.value;
  }

  isDeviceAvailable(device: any) {
    if (this.demo.enabled) return this.demo.markOnline(device);
    if (!device) return false;
    if (device.config?.mode === 'ble') {
      return this.islocalDevice(device);
    }

    this.syncDeviceAvailability(device);
    return !!device.data?.enable;
  }

  getDeviceStatusTone(device: any) {
    if (this.demo.enabled && device) return 'green';
    if (!device) return 'red';
    if (device.config?.mode === 'ble') {
      return this.islocalDevice(device) || device.data?.state === 'connected' || device.data?.state === 'waiting'
        ? 'blue'
        : 'red';
    }

    if (this.isLocalTransportConnected(device)) {
      return 'blue';
    }

    const status = this.ensureOnlineStatus(device);
    if (!this.isAppMqttConnected()) {
      return status.httpAuthed ? 'orange' : 'red';
    }
    if (this.hasPendingProbeGrace(device, status)) {
      return 'green';
    }
    if (status.lastRequestResult === 'timeout') {
      if (status.mqttOnline || this.hasRecentData(device)) return 'yellow';
      if (status.httpAuthed) return 'orange';
      return 'red';
    }

    if (this.hasRecentData(device)) {
      return 'green';
    }

    if (status.mqttOnline) {
      return 'yellow';
    }

    if (status.httpAuthed) {
      return 'orange';
    }

    return 'red';
  }

  getDeviceStatusShortText(device: any) {
    if (this.demo.enabled && device) return this.demo.onlineText;
    const tone = this.getDeviceStatusTone(device);
    if (tone === 'blue') return '本地';
    if (tone === 'green') return '在线';
    if (tone === 'yellow') return '未响应';
    if (tone === 'orange') return 'MQTT断开';
    return '离网';
  }

  getDeviceStatusDisplayMode() {
    try {
      const mode = localStorage.getItem(this.statusDisplayKey);
      if (mode === 'both' || mode === 'dot' || mode === 'text' || mode === 'off') return mode;
    } catch (_error) {
      return 'text';
    }
    return 'text';
  }

  setDeviceStatusDisplayMode(mode: string) {
    if (mode === 'both' || mode === 'text' || mode === 'off' || mode === 'dot') {
      try {
        localStorage.setItem(this.statusDisplayKey, mode);
      } catch (_error) {
        return;
      }
    }
  }

  shouldShowDeviceStatusDot() {
    const mode = this.getDeviceStatusDisplayMode();
    return mode === 'dot' || mode === 'both';
  }

  shouldShowDeviceStatusText() {
    const mode = this.getDeviceStatusDisplayMode();
    return mode === 'text' || mode === 'both';
  }

  getDeviceCardDisplayMode() {
    try {
      const mode = localStorage.getItem(this.deviceCardDisplayKey);
      return mode === 'compact' ? 'compact' : 'detail';
    } catch (_error) {
      return 'detail';
    }
  }

  setDeviceCardDisplayMode(mode: string) {
    if (mode !== 'compact' && mode !== 'detail') return;
    try {
      localStorage.setItem(this.deviceCardDisplayKey, mode);
    } catch (_error) {
      return;
    }
  }

  shouldShowDetailedDeviceCards() {
    return this.getDeviceCardDisplayMode() === 'detail';
  }

  getDeviceCardStatusText(device: any) {
    return this.shouldShowDetailedDeviceCards()
      ? this.getDeviceStatusDetailText(device)
      : this.getDeviceStatusShortText(device);
  }

  getDeviceCardStatusLines(device: any) {
    if (this.demo.enabled && device) return [{ text: this.demo.onlineText, tone: 'green' }];
    if (!device) return [];
    if (!this.shouldShowDetailedDeviceCards() || !this.shouldShowDeviceStatusText()) {
      return [{
        text: this.getDeviceStatusShortText(device),
        tone: this.getDeviceStatusTone(device)
      }];
    }

    if (device.config?.mode === 'ble' || this.isLocalTransportConnected(device)) {
      const connected = this.isLocalTransportConnected(device)
        || device.data?.state === 'connected'
        || device.data?.state === 'waiting';
      return [
        { text: connected ? '本地连接OK' : '本地未连接', tone: connected ? 'blue' : 'red' },
        { text: device.config?.mode === 'ble' ? '蓝牙链路' : '局域网链路', tone: connected ? 'blue' : 'red' },
        {
          text: this.hasRecentData(device) ? '响应指令OK' : '尚未响应指令',
          tone: this.hasRecentData(device) ? 'green' : 'yellow'
        }
      ];
    }

    const status = this.ensureOnlineStatus(device);
    const recentData = this.hasRecentData(device);
    const pendingGrace = this.hasPendingProbeGrace(device, status);
    const responseText = recentData
      ? '响应指令OK'
      : status.lastRequestResult === 'timeout'
        ? '响应指令超时'
        : status.lastRequestResult === 'pending'
          ? '等待响应指令'
          : status.lastRequestResult === 'cached'
            ? '显示服务器缓存'
            : '尚未响应指令';
    const responseTone = recentData || pendingGrace
      ? 'green'
      : status.mqttOnline
        ? 'yellow'
        : status.httpAuthed
          ? 'orange'
          : 'red';

    return [
      { text: status.httpAuthed ? '有鉴权过' : '还未鉴权', tone: status.httpAuthed ? 'green' : 'red' },
      {
        text: status.mqttOnline ? 'MQTT连接OK' : 'MQTT未连接',
        tone: status.mqttOnline ? 'green' : status.httpAuthed ? 'orange' : 'red'
      },
      { text: responseText, tone: responseTone }
    ];
  }

  getDeviceStatusDetailText(device: any) {
    if (this.demo.enabled && device) return this.demo.screenshot ? this.demo.onlineText : '模拟在线 · 本地回显';
    if (!device) return '';
    if (device.config?.mode === 'ble' || this.isLocalTransportConnected(device)) {
      return `本地连接OK\n响应指令${this.hasRecentData(device) ? 'OK' : '等待'}`;
    }

    const status = this.ensureOnlineStatus(device);
    const reply = this.hasRecentData(device)
      ? '响应指令OK'
      : status.lastRequestResult === 'timeout'
        ? '响应指令超时'
        : status.lastRequestResult === 'pending'
          ? '等待响应指令'
          : status.lastRequestResult === 'cached'
            ? '显示服务器缓存'
            : '尚未响应指令';
    return `${status.httpAuthed ? '有鉴权过' : '还未鉴权'}\n${status.mqttOnline ? 'MQTT连接OK' : 'MQTT未连接'}\n${reply}`;
  }

  getDeviceStatusIcon(device: any) {
    if (device?.config?.mode === 'ble' || this.isLocalTransportConnected(device)) {
      return 'fal fa-exchange';
    }
    return 'fal fa-cloud';
  }

  getDeviceStatusText(device: any) {
    if (this.demo.enabled && device) return this.demo.onlineText;
    if (!device) return '';
    if (device.config?.mode === 'ble') {
      if (device.data?.state === 'connected') return '\u672c\u5730\u84dd\u7259\u5728\u7ebf';
      if (device.data?.state === 'waiting') return '\u6b63\u5728\u8fde\u63a5\u84dd\u7259';
      return '\u84dd\u7259\u672a\u8fde\u63a5';
    }

    const status = this.ensureOnlineStatus(device);
    const recentData = this.hasRecentData(device);
    const localOnline = this.isLocalTransportConnected(device);

    if (localOnline) {
      if (status.lastRequestResult === 'pending') return '\u672c\u5730\u76f4\u8fde\u5728\u7ebf\uff0c\u6b63\u5728\u8bf7\u6c42\u6570\u636e';
      if (status.lastRequestResult === 'timeout') return '\u672c\u5730\u76f4\u8fde\u5728\u7ebf\uff0c\u6570\u636e\u8bf7\u6c42\u5931\u8d25';
      if (status.lastRequestResult === 'success' || recentData) return '\u672c\u5730\u76f4\u8fde\u5728\u7ebf\uff0c\u6570\u636e\u8bf7\u6c42\u6210\u529f';
      return '\u672c\u5730\u76f4\u8fde\u5728\u7ebf';
    }

    if (!this.isAppMqttConnected()) {
      return status.httpAuthed
        ? 'APP 与服务器断开，设备有鉴权过'
        : 'APP 与服务器断开，设备还未鉴权';
    }

    if (!status.httpAuthed && !status.mqttOnline && !recentData) {
      return '还未鉴权';
    }

    if (!status.mqttOnline && !recentData) {
      return '有鉴权过，MQTT断开';
    }

    const recentSeconds = Math.round(this.getRecentDataWindowMs(device) / 1000);
    const prefix = recentData ? `\u6700\u8fd1${recentSeconds}\u79d2\u6536\u5230\u6570\u636e` : 'MQTT\u5728\u7ebf';
    if (status.lastRequestResult === 'cached') return `${prefix}，显示服务器缓存`;
    if (status.lastRequestResult === 'pending') return `${prefix}\uff0c\u6b63\u5728\u8bf7\u6c42\u6570\u636e`;
    if (status.lastRequestResult === 'timeout') return `${prefix}\uff0c\u6570\u636e\u8bf7\u6c42\u5931\u8d25`;
    if (status.lastRequestResult === 'success') return `${prefix}\uff0c\u6570\u636e\u8bf7\u6c42\u6210\u529f`;
    return status.mqttOnline ? `${prefix}\uff0c\u7b49\u5f85\u6570\u636e\u56de\u590d` : prefix;
  }

  getDeviceCacheText(device: any) {
    // 只有当前展示内容确实来自 Broker 单份缓存时才标注；
    // 真实设备消息到达后 trackDeviceDataReceived 会清除该标记
    const meta = device?.data?.tlvMeta || {};
    if (meta.cached !== true) return '';

    const status = this.ensureOnlineStatus(device);
    const timestamp = this.readTimestamp(meta.serverTime)
      || this.readTimestamp(meta.updatedAt)
      || this.readTimestamp(status.lastDataAt);

    if (!timestamp) return '';
    return `当前页面由服务器缓存，发布时间：${this.formatStatusTime(timestamp)}`;
  }

  private readTimestamp(value: any): number | null {
    if (typeof value === 'number' && isFinite(value) && value > 0) {
      return value < 100000000000 ? value * 1000 : value;
    }
    if (typeof value === 'string') {
      const parsed = Number(value);
      if (isFinite(parsed) && parsed > 0) {
        return parsed < 100000000000 ? parsed * 1000 : parsed;
      }
    }
    return null;
  }

  private formatStatusTime(timestamp: number) {
    const date = new Date(timestamp);
    if (isNaN(date.getTime())) return String(timestamp);
    return date.toLocaleString('zh-CN', { hour12: false });
  }

  private findDeviceByBrokerKey(brokerKey: string): BlinkerDevice | null {
    if (!brokerKey) return null;

    for (const deviceId of this.deviceDataList) {
      const device = this.deviceDataDict[deviceId];
      if (!device || !device.config) continue;
      if (device.config.broker === brokerKey || device.config.clientId === brokerKey || device.deviceName === brokerKey) {
        return device;
      }
    }

    return null;
  }

  private findDeviceByAlias(alias: number): BlinkerDevice | null {
    if (!Number.isFinite(alias) || alias <= 0) return null;
    for (const deviceId of this.deviceDataList) {
      const device = this.deviceDataDict[deviceId];
      if (Number(device?.config?.alias) === alias) return device;
    }
    return null;
  }

  private parseMqttJson(message: any): any | null {
    try {
      const text = typeof message === 'string' ? message : message?.toString?.();
      if (!text || text.charAt(0) !== '{') return null;
      return JSON.parse(text);
    } catch (_error) {
      return null;
    }
  }

  private applyAccountAliasControl(message: any): boolean {
    const parsed = this.parseMqttJson(message);
    const control = parsed?.c || parsed?.data?.c;
    if (!control || control.t !== 'a' || control.scope !== 'account' || !Array.isArray(control.items)) {
      return false;
    }

    control.items.forEach(item => {
      if (!Array.isArray(item) || item.length < 4 || item[1] !== 'd') return;
      const alias = Number(item[0]);
      const deviceName = String(item[3] || item[2] || '');
      const device = this.deviceDataDict[deviceName2id(deviceName)] || this.deviceDataDict[deviceName];
      if (!device || alias <= 0 || alias > 255) return;
      device.config = device.config || {};
      device.data = device.data || {};
      device.config.alias = alias;
      device.data['tlvAlias'] = {
        ...control,
        self: alias,
        did: deviceName,
        online: Number(item[4]) === 1
      };
      const status = this.ensureOnlineStatus(device);
      status.mqttOnline = Number(item[4]) === 1;
      status.mqttLastSeenAt = control.ts || status.mqttLastSeenAt;
      this.syncDeviceAvailability(device, true);
    });
    this.pushAppDebug('info', 'mqtt-account-alias', '账号设备 alias 已更新', {
      accountId: control.aid,
      items: control.items.length
    });
    void this.replayPendingAliasedMqttMessages();
    return true;
  }

  private getBrokerAccountId(broker: BlinkerBroker): string {
    const templateAccountId = String((broker as any)?.dataTemplate?.fromDevice || '').trim();
    if (templateAccountId && !templateAccountId.startsWith('appu-')) return templateAccountId;
    const clientId = String(broker?.options?.clientId || '');
    const match = clientId.match(/^appu-(.+)-[0-9a-fA-F]{8}$/);
    return match?.[1] || this.uuid || 'localuser';
  }

  private accountAliasStorageKey(broker: BlinkerBroker): string {
    return `${this.accountAliasStoragePrefix}${encodeURIComponent(this.getBrokerAccountId(broker))}`;
  }

  private loadPersistedAccountAliases(
    broker: BlinkerBroker,
    version: number,
    deviceCount: number
  ): Array<{ alias: number; deviceName: string }> | null {
    try {
      const raw = localStorage.getItem(this.accountAliasStorageKey(broker));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (
        Number(parsed?.version) !== version
        || !Array.isArray(parsed?.items)
        || parsed.items.length !== deviceCount
      ) {
        return null;
      }
      const items = parsed.items.map(item => ({
        alias: Number(item?.alias),
        deviceName: String(item?.deviceName || '')
      }));
      const aliases = new Set<number>();
      const names = new Set<string>();
      for (const item of items) {
        if (
          !Number.isInteger(item.alias)
          || item.alias <= 0
          || item.alias > 255
          || !item.deviceName
          || aliases.has(item.alias)
          || names.has(item.deviceName)
        ) {
          return null;
        }
        aliases.add(item.alias);
        names.add(item.deviceName);
      }
      return items;
    } catch (_error) {
      return null;
    }
  }

  private persistAccountAliases(
    broker: BlinkerBroker,
    version: number,
    items: Array<{ alias: number; deviceName: string }>
  ): void {
    try {
      localStorage.setItem(this.accountAliasStorageKey(broker), JSON.stringify({
        version,
        items
      }));
    } catch (_error) {
      // Storage pressure must not interrupt MQTT routing.
    }
  }

  private applyAccountAliasItems(
    items: Array<{ alias: number; deviceName: string }>,
    version: number
  ): void {
    const mappedNames = new Set(items.map(item => item.deviceName));
    for (const deviceId of this.deviceDataList) {
      const device = this.deviceDataDict[deviceId];
      if (!device?.config || mappedNames.has(device.deviceName)) continue;
      delete device.config.alias;
    }

    items.forEach(item => {
      const device = this.deviceDataDict[deviceName2id(item.deviceName)]
        || this.deviceDataDict[item.deviceName];
      if (!device) return;
      device.config = device.config || {};
      device.data = device.data || {};
      device.config.alias = item.alias;
      device.data['tlvAlias'] = {
        t: 'a',
        v: 1,
        scope: 'account',
        mv: version,
        self: item.alias,
        did: item.deviceName
      };
    });

    if (this.pendingAccountSnapshotResult) {
      const pending = this.pendingAccountSnapshotResult;
      this.pendingAccountSnapshotResult = null;
      this.applyAccountSnapshotState(pending);
    }

    void this.replayPendingAliasedMqttMessages();
  }

  private applyAccountAliasManifest(broker: BlinkerBroker, message: any): boolean {
    const manifest = this.deviceProtocolService.decodeAccountAliasManifest(message);
    if (!manifest) return false;
    this.accountAliasManifest = manifest;

    const cached = this.loadPersistedAccountAliases(
      broker,
      manifest.version,
      manifest.deviceCount
    );
    if (cached) {
      this.accountAliasChunks = null;
      this.applyAccountAliasItems(cached, manifest.version);
      this.pushAppDebug('info', 'mqtt-account-alias-cache', '账号 alias 版本命中', {
        version: manifest.version,
        devices: cached.length
      });
      return true;
    }

    this.accountAliasChunks = {
      version: manifest.version,
      chunkCount: 0,
      chunks: {}
    };
    const request = this.deviceProtocolService.buildAccountAliasMapRequest(manifest.version);
    broker.client.publish(broker.topic.send, request, { qos: 0 });
    this.trafficStatistics.recordMqttPublish({
      direction: 'tx',
      topic: broker.topic.send,
      payload: request,
      protocol: 'tlv',
      restoredJson: null,
      equivalentJson: null,
      category: 'alias',
      secure: this.isSecureMqttBroker(broker)
    });
    this.pushAppDebug('info', 'mqtt-account-alias-request', '请求账号 alias 差异', {
      version: manifest.version,
      devices: manifest.deviceCount,
      bytes: request.length
    });
    return true;
  }

  private applyAccountAliasChunk(broker: BlinkerBroker, message: any): boolean {
    const chunk = this.deviceProtocolService.decodeAccountAliasMapChunk(message);
    if (!chunk) return false;
    if (!this.accountAliasManifest || chunk.version !== this.accountAliasManifest.version) {
      return true;
    }
    if (
      !this.accountAliasChunks
      || this.accountAliasChunks.version !== chunk.version
      || (this.accountAliasChunks.chunkCount > 0
        && this.accountAliasChunks.chunkCount !== chunk.chunkCount)
    ) {
      this.accountAliasChunks = {
        version: chunk.version,
        chunkCount: chunk.chunkCount,
        chunks: {}
      };
    }
    this.accountAliasChunks.chunkCount = chunk.chunkCount;
    this.accountAliasChunks.chunks[chunk.chunkIndex] = chunk.items;
    const received = Object.keys(this.accountAliasChunks.chunks).length;
    if (received < chunk.chunkCount) return true;

    const items: Array<{ alias: number; deviceName: string }> = [];
    for (let index = 0; index < chunk.chunkCount; index++) {
      const part = this.accountAliasChunks.chunks[index];
      if (!part) return true;
      items.push(...part);
    }
    if (items.length !== this.accountAliasManifest.deviceCount) {
      this.accountAliasChunks = null;
      return true;
    }
    this.persistAccountAliases(broker, chunk.version, items);
    this.applyAccountAliasItems(items, chunk.version);
    this.accountAliasChunks = null;
    this.pushAppDebug('info', 'mqtt-account-alias-map', '账号 alias 差异已应用', {
      version: chunk.version,
      devices: items.length,
      chunks: chunk.chunkCount
    });
    return true;
  }

  private applyAccountSnapshotResult(message: any): boolean {
    const result = this.deviceProtocolService.decodeAccountSnapshotResult(message);
    if (!result) return false;

    const mapped = this.deviceDataList.some(deviceId => {
      const alias = Number(this.deviceDataDict[deviceId]?.config?.alias);
      return Number.isInteger(alias) && alias > 0 && alias <= 255;
    });
    if (!mapped && this.deviceDataList.length > 0) {
      this.pendingAccountSnapshotResult = result;
      return true;
    }
    this.applyAccountSnapshotState(result);
    return true;
  }

  private applyAccountSnapshotState(result: AccountSnapshotResult): void {

    const online = new Set(result.onlineAliases);
    const forwarded = new Set(result.forwardedAliases);
    const authed = new Set(result.authedAliases || []);
    const brokerOnlySnapshot = result.version >= 3;
    const requestAt = this.lastAccountSnapshotRequestAt || Date.now();
    for (const deviceName in this.deviceDataDict) {
      const device = this.deviceDataDict[deviceName];
      const alias = Number(device?.config?.alias);
      if (!device || !Number.isInteger(alias) || alias <= 0 || alias > 255) continue;

      const status = this.ensureOnlineStatus(device);
      if (result.version >= 2) {
        status.httpAuthed = authed.has(alias);
      }
      status.mqttOnline = online.has(alias);
      status.mqttLastSeenAt = Date.now();
      if (!status.mqttOnline) {
        this.clearDeviceDataRequestTracking(device);
        status.lastRequestAt = requestAt;
        status.lastRequestResult = 'offline';
        status.pendingGreenUntil = null;
      } else if (brokerOnlySnapshot) {
        // v3 is an online bitmap read from the Broker connection table. It
        // deliberately does not poll devices, so keep the last data result and
        // cached widget values untouched.
        if (status.lastRequestResult === 'offline' || status.lastRequestResult === 'unavailable') {
          status.lastRequestResult = this.hasRecentData(device) ? 'success' : 'idle';
        }
      } else if (forwarded.has(alias)) {
        if (!(typeof status.lastDataAt === 'number' && status.lastDataAt >= requestAt)) {
          const pendingRequest = this.dataRequestStates[device.deviceName];
          const attempt = pendingRequest?.scope === 'home' ? pendingRequest.attempt : 0;
          this.beginDeviceDataRequest(device, 'home', attempt);
        }
      } else {
        status.lastRequestAt = requestAt;
        status.lastRequestResult = 'unavailable';
        status.pendingGreenUntil = null;
      }
      this.syncDeviceAvailability(device, true);
    }

    this.pushAppDebug('info', 'mqtt-account-snapshot', '账号设备轻量查询结果', {
      online: result.onlineAliases.length,
      forwarded: result.forwardedAliases.length,
      brokerOnly: brokerOnlySnapshot
    });
  }

  private resolveMqttPayloadDevice(broker: BlinkerBroker, message: any): BlinkerDevice | null {
    const historyRequest = this.deviceProtocolService.getHistoryBatchRequest(message);
    if (historyRequest) {
      const historyKey = historyRequest.kind === 'cloud' ? 'cloudTlvHistory' : 'localTlvHistory';
      for (const deviceId of this.deviceDataList) {
        const candidate = this.deviceDataDict[deviceId];
        const history = candidate?.data?.[historyKey];
        if (!history?.loading || !history.requestId) continue;
        const expectedToken = Number(
          history.requestToken
          ?? this.deviceProtocolService.getLocalHistoryRequestToken(history.requestId)
        ) >>> 0;
        if (expectedToken === historyRequest.requestToken) {
          return candidate;
        }
      }
    }

    if (message instanceof Uint8Array && message.length >= 4 && message[0] === 0xaa) {
      const byAlias = this.findDeviceByAlias(Number(message[2]));
      if (byAlias) return byAlias;
    }

    const parsed = this.parseMqttJson(message);
    if (parsed) {
      const control = parsed.c || parsed.data?.c || null;
      const tlvControl = parsed.tlv || parsed.data?.tlv || null;
      const deviceName = parsed.fromDevice
        || control?.did
        || control?.deviceId
        || control?.targetDeviceId
        || tlvControl?.did
        || tlvControl?.deviceId
        || tlvControl?.targetDeviceId
        || tlvControl?.schema?.did
        || tlvControl?.schema?.deviceId
        || parsed.schema?.did
        || parsed.schema?.deviceId
        || parsed.tlvSchema?.did
        || parsed.tlvSchema?.deviceId;
      if (deviceName) {
        const byName = this.deviceDataDict[deviceName2id(String(deviceName))]
          || this.deviceDataDict[String(deviceName)];
        if (byName) return byName;
      }
    }

    return this.findDeviceByBrokerKey(
      broker.options?.clientId || broker.topic?.receive?.split('/')[2] || ''
    );
  }

  private resolveDevice(deviceOrName: any): BlinkerDevice | null {
    if (!deviceOrName) return null;
    if (typeof deviceOrName === 'object') return deviceOrName as BlinkerDevice;
    return this.deviceDataDict[deviceOrName] || this.deviceDataDict[deviceName2id(deviceOrName)] || null;
  }

  private applyProtocolPayload(device: BlinkerDevice, payload: DecodedIncomingPayload) {
    if (!device || !payload) return;

    if (payload.protocol === 'tlv' && payload.schema) {
      device.data = device.data || {};
      device.data['tlvSchema'] = payload.schema;
      this.ensureChartLocalStorage(device).catch(error => {
        console.warn('chart local storage sync failed', error);
      });
    }

    if (payload.control) {
      device.data = device.data || {};
      if (payload.schema) {
        device.data['tlvSchema'] = payload.schema;
        this.ensureChartLocalStorage(device).catch(error => {
          console.warn('chart local storage sync failed', error);
        });
      }
      if (payload.data?.c?.t === 'o' || payload.data?.c?.type === 'onlineStatus') {
        this.syncDeviceAvailability(device);
      }
      if (payload.data?.c?.t === 'k') {
        this.applyAuthKeyConflictControl(device, payload.data.c);
      }
      device.subject?.next({ key: 'loaded' });
      return;
    }

    if (payload.cached) {
      this.applyCachedProtocolPayload(device, payload);
      return;
    }

    // Alias/schema decoding has already resolved the exact device object.
    // Re-resolving it through the legacy 12-character key can select stale
    // data after a device-list refresh, so apply the payload directly.
    this.message2Device(device, payload.data, false, payload.commandSequence);
  }

  private applyAuthKeyConflictControl(device: BlinkerDevice, control: any) {
    const detectedAt = Number(control?.ts) || Date.now();
    const conflictCount = Math.max(1, Number(control?.n) || 1);
    device.data.authKeyConflict = {
      code: 'AUTHKEY_CONFLICT',
      role: 'owner',
      conflictCount,
      detectedAt
    };

    // This is a broker security notice, not physical-device data. It must not
    // refresh lastDataAt or turn the device status green.
    const deviceKey = device.deviceName || device.id || 'unknown';
    const now = Date.now();
    if (!this.authKeyConflictNoticeGate.shouldPresent(deviceKey, now)) return;

    const message = '检测到其他设备正在使用此授权码，请在设备管理中检查并更换授权码';
    this.noticeService.showToast(message, 8000);
    if (localStorage.getItem('blinker.allowNotice') === '1') {
      this.webAdapter.showNotification('点灯设备安全提醒', {
        body: message
      });
    }
    this.send2debug(device, 'unknown', `[授权码冲突] ${message}`);
  }

  private applyCachedProtocolPayload(device: BlinkerDevice, payload: DecodedIncomingPayload) {
    if (!device) return;

    device.data = device.data || {};
    const status = this.ensureOnlineStatus(device);
    // 低功耗设备的 get will 缓存应答是正常结果，不是请求超时或设备离线；
    // 缓存内容不计作设备本次真实回复，也不能把黄色直接改绿
    const lowPower = this.isLowPowerDevice(device);
    status.lastRequestResult = lowPower ? 'cached' : 'timeout';
    status.pendingGreenUntil = null;

    this.clearDeviceDataRequestTracking(device);

    const publishedAt = payload.publishedAt || Date.now();
    device.data['tlvMeta'] = {
      ...(device.data['tlvMeta'] || {}),
      alias: payload.alias,
      mode: payload.mode,
      schemaId: payload.schemaId,
      serverTime: publishedAt,
      updatedAt: publishedAt,
      cached: true
    };

    const data = payload.data;
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      Object.keys(data).forEach(key => {
        if (key == 'config' || key == 'deviceName' || key == 'deviceType') return;
        device.data[key] = this.deviceProtocolService.mergeIncomingValue(device.data[key], data[key]);
      });
    }

    if (!lowPower) {
      device.data.state = 'offline';
    }
    this.syncDeviceAvailability(device, true);
    this.send2debug(device, 'receive', JSON.stringify({
      ...(data && typeof data === 'object' && !Array.isArray(data) ? data : { value: data }),
      cached: true,
      publishedAt
    }));
  }

  private resolvePayloadDevice(fallbackDevice: BlinkerDevice | null, payload: DecodedIncomingPayload) {
    const sourceDeviceName = payload?.sourceDeviceName || payload?.schema?.deviceId || null;
    if (sourceDeviceName) {
      const resolved = this.deviceDataDict[deviceName2id(sourceDeviceName)] || this.deviceDataDict[sourceDeviceName];
      if (resolved) {
        return resolved;
      }
    }

    return fallbackDevice;
  }

  private getAliasedMqttMessageAlias(message: any): number | null {
    if (!(message instanceof Uint8Array) || message.length < 4 || message[0] !== 0xaa) {
      return null;
    }
    const alias = Number(message[2]);
    return Number.isInteger(alias) && alias > 0 && alias <= 255 ? alias : null;
  }

  private queuePendingAliasedMqttMessage(
    broker: BlinkerBroker,
    topic: string,
    message: Uint8Array,
    packet: any
  ): void {
    const now = Date.now();
    const oldestAllowed = now - this.pendingAliasedMqttTtlMs;
    this.pendingAliasedMqttMessages = this.pendingAliasedMqttMessages
      .filter(item => item.queuedAt >= oldestAllowed);
    while (this.pendingAliasedMqttMessages.length >= this.pendingAliasedMqttLimit) {
      this.pendingAliasedMqttMessages.shift();
    }

    this.pendingAliasedMqttMessages.push({
      broker,
      topic,
      message: new Uint8Array(message),
      packet,
      queuedAt: now
    });
    this.pushAppDebug('info', 'mqtt-rx-alias-pending', '设备消息等待账号 alias', {
      alias: this.getAliasedMqttMessageAlias(message),
      bytes: message.length,
      pending: this.pendingAliasedMqttMessages.length
    });
  }

  private async replayPendingAliasedMqttMessages(): Promise<void> {
    if (this.pendingAliasedMqttMessages.length === 0) return;

    const now = Date.now();
    const queued = this.pendingAliasedMqttMessages;
    this.pendingAliasedMqttMessages = [];
    let replayed = 0;

    for (const item of queued) {
      if (now - item.queuedAt > this.pendingAliasedMqttTtlMs) continue;
      const alias = this.getAliasedMqttMessageAlias(item.message);
      if (alias === null || !this.findDeviceByAlias(alias)) {
        this.pendingAliasedMqttMessages.push(item);
        continue;
      }
      await this.handleMqttDevicePayload(
        item.broker,
        item.topic,
        item.message,
        item.packet,
        true
      );
      replayed++;
    }

    if (replayed > 0) {
      this.pushAppDebug('info', 'mqtt-rx-alias-replay', '账号 alias 就绪，重放设备消息', {
        replayed,
        pending: this.pendingAliasedMqttMessages.length
      });
    }
  }

  private async handleMqttDevicePayload(
    broker: BlinkerBroker,
    topic: string,
    message: any,
    packet: any,
    replayed: boolean = false
  ): Promise<void> {
    const rawJson = this.parseMqttJson(message);
    const device = this.resolveMqttPayloadDevice(broker, message);
    this.pushAppDebug('info', 'mqtt-rx-raw', topic, {
      topic,
      deviceName: device?.deviceName || null,
      replayed,
      bytes: message instanceof Uint8Array ? message.length : undefined,
      text: typeof message === 'string'
        ? message
        : (message instanceof Uint8Array
          ? `${Uint8Array2hex(message.subarray(0, 256))}${message.length > 256 ? '...<truncated>' : ''}`
          : String(message))
    });

    if (!device) {
      const alias = this.getAliasedMqttMessageAlias(message);
      if (!replayed && alias !== null) {
        this.queuePendingAliasedMqttMessage(broker, topic, message, packet);
        return;
      }
      this.trafficStatistics.recordMqttPublish({
        direction: 'rx',
        topic,
        payload: message,
        protocol: rawJson ? 'json' : 'unknown',
        restoredJson: rawJson,
        equivalentJson: rawJson || message,
        category: this.trafficStatistics.classifyPayload(rawJson, rawJson ? 'json' : 'unknown'),
        secure: this.isSecureMqttBroker(broker),
        packet
      });
      return;
    }

    let trafficRecorded = false;
    try {
      const payload = await this.deviceProtocolService.decodeIncomingMessage(device, message);
      if (!payload) {
        const schemaRefreshPayload = broker?.client && broker?.topic?.send
          ? this.deviceProtocolService.buildPendingSchemaRefreshRequest(device)
          : null;
        if (schemaRefreshPayload) {
          try {
            this.trafficStatistics.recordMqttPublish({
              direction: 'tx',
              topic: broker.topic.send,
              payload: schemaRefreshPayload,
              protocol: 'tlv',
              restoredJson: { get: 'schema', alias: Number(device?.config?.alias) },
              equivalentJson: { get: 'schema', alias: Number(device?.config?.alias) },
              category: 'schema',
              deviceName: device.deviceName,
              secure: this.isSecureMqttBroker(broker)
            });
            broker.client.publish(broker.topic.send, schemaRefreshPayload, { qos: 0 });
            this.pushAppDebug('info', 'mqtt-schema-refresh-required', device.deviceName, {
              deviceName: device.deviceName,
              alias: Number(device?.config?.alias),
              reason: device.data?.tlvMeta?.schemaRejectReason,
              receivedSchemaId: device.data?.tlvMeta?.schemaId,
              expectedSchemaId: device.data?.tlvMeta?.expectedSchemaId
            });
          } catch (error) {
            this.pushAppDebug('error', 'mqtt-schema-refresh-failed', device.deviceName, error);
          }
        }
        this.trafficStatistics.recordMqttPublish({
          direction: 'rx',
          topic,
          payload: message,
          protocol: rawJson ? 'json' : 'unknown',
          restoredJson: rawJson,
          equivalentJson: rawJson || message,
          category: this.trafficStatistics.classifyPayload(rawJson, rawJson ? 'json' : 'unknown'),
          deviceName: device.deviceName,
          secure: this.isSecureMqttBroker(broker),
          packet
        });
        return;
      }
      const targetDevice = this.resolvePayloadDevice(device, payload);
      if (!targetDevice) return;
      const equivalentJson = payload.control && rawJson
        ? rawJson
        : this.buildLegacyIncomingMqttPayload(targetDevice, broker, payload.data);
      this.trafficStatistics.recordMqttPublish({
        direction: 'rx',
        topic,
        payload: message,
        protocol: payload.protocol,
        restoredJson: payload.data,
        equivalentJson,
        category: this.trafficStatistics.classifyPayload(payload.data, payload.protocol, payload.control),
        deviceName: targetDevice.deviceName,
        secure: this.isSecureMqttBroker(broker),
        packet
      });
      trafficRecorded = true;
      this.pushAppDebug('info', `mqtt-rx-${payload.protocol}`, targetDevice.deviceName, {
        deviceName: targetDevice.deviceName,
        protocol: payload.protocol,
        schemaId: payload.schemaId,
        mode: payload.mode,
        alias: payload.alias,
        replayed,
        data: payload.data
      });
      this.traceProtocolPayload(targetDevice, 'receive', payload);
      this.applyProtocolPayload(targetDevice, payload);
    } catch (error) {
      console.error('mqtt payload parse error', error);
      if (!trafficRecorded) {
        this.trafficStatistics.recordMqttPublish({
          direction: 'rx',
          topic,
          payload: message,
          protocol: rawJson ? 'json' : 'unknown',
          restoredJson: rawJson,
          equivalentJson: rawJson || message,
          category: 'unknown',
          deviceName: device?.deviceName || null,
          secure: this.isSecureMqttBroker(broker),
          packet
        });
      }
      this.pushAppDebug('error', 'mqtt-rx-error', 'mqtt payload parse error', error);
    }
  }

  init() {
    if (this.demo.enabled) {
      this.dataService.userDataLoader.subscribe(loaded => {
        if (loaded) this.queryAccountSnapshot();
      });
      return;
    }
    this.bindMqttLifecycleRecovery();
    this.dataService.initCompleted.subscribe(loaded => {
      if (loaded) {
        // console.log('鍚姩鍔犺浇');
        this.connectMqttBrokers();
        this.searchLocalDevice();
      }
    })
    this.dataService.authDataExpire.subscribe(state => {
      if (state) {
        this.disconnectMqttBrokers()
      }
    })
  }

  connectMqttBrokers() {
    if (this.demo.enabled) return;
    if (!this.isAppForeground()) return;
    for (let verder of this.brokerDataList) {
      const broker = this.brokerDataDict[verder];
      if (!broker) continue;

      if (typeof broker.client == 'undefined') {
        this.connectMqttBroker(broker);
        continue;
      }

      // initCompleted can be emitted again while pages refresh their data.
      // Reconnecting an already live account client closes its subscription and
      // makes every device appear offline even though publishing still works.
      if (broker.client.connected || broker.client.reconnecting) continue;
      this.reconnectMqttBroker(broker);
    }
  }

  connectMqttBroker(broker: BlinkerBroker) {
    if (this.demo.enabled) return;
    if (!this.isAppForeground()) return;
    const reconnectKey = this.getMqttReconnectKey(broker);
    if (this.mqttConnectInFlight.has(reconnectKey)) return;
    this.mqttConnectInFlight.add(reconnectKey);
    try {
      this.intentionalMqttDisconnects.delete(reconnectKey);
      console.log('connectMqttBroker:' + broker.vender);
      this.appMqttState.next('connecting');
      this.trafficStatistics.setMqttConnectionState('connecting', broker.options?.clientId || null);
      let mqttClient = mqtt.connect(broker.host, broker.options)
      broker.client = mqttClient;
      mqttClient.on('packetsend', packet => {
        this.trafficStatistics.recordMqttControlPacket(
          'tx',
          packet,
          this.isSecureMqttBroker(broker)
        );
      });
      mqttClient.on('packetreceive', packet => {
        this.trafficStatistics.recordMqttControlPacket(
          'rx',
          packet,
          this.isSecureMqttBroker(broker)
        );
      });
      // console.log(broker);
      mqttClient.on('connect', () => {
        console.log('mqtt connect:' + broker.vender);
        this.pushAppDebug('info', 'mqtt-connect', broker.vender, {
          host: broker.host,
          receiveTopic: broker.topic?.receive,
          sendTopic: broker.topic?.send,
          clientId: broker.options?.clientId
        });
        // clean=true discards subscriptions whenever the WebSocket drops. The
        // client may reconnect and still be able to publish, but without this
        // SUBSCRIBE every device reply is silently lost and all cards turn red.
        // Only expose "online" after the broker acknowledges the subscription.
        mqttClient.subscribe(broker.topic.receive, { qos: 0 }, error => {
          if (broker.client !== mqttClient || !mqttClient.connected) return;
          if (error) {
            console.error('mqtt subscribe error:' + error);
            this.trafficStatistics.setMqttConnectionState('error', broker.options?.clientId || null);
            this.appMqttState.next('error');
            broker.connected.next(false);
            this.pushAppDebug('error', 'mqtt-subscribe-error', broker.vender, {
              topic: broker.topic?.receive,
              error: String(error)
            });
            try {
              mqttClient.end(true);
            } catch (_closeError) {
              this.scheduleMqttReconnect(broker);
            }
            return;
          }

          this.pushAppDebug('info', 'mqtt-subscribe', broker.vender, {
            topic: broker.topic?.receive,
            clientId: broker.options?.clientId
          });
          this.mqttConnectInFlight.delete(reconnectKey);
          this.trafficStatistics.setMqttConnectionState('connected', broker.options?.clientId || null);
          this.resetMqttReconnect(broker);
          this.accountSnapshotKnownVersionSignatures.delete(reconnectKey);
          // appMqttState subscribers may synchronously query a device, so both
          // MQTT.js and the broker subject must already report connected.
          broker.connected.next(true);
          this.appMqttState.next('online');
          // Page listeners normally issue their own immediate probe on reconnect.
          // Give that probe one event-loop turn to consume a queued manual query;
          // otherwise replay the latest queued query exactly once.
          setTimeout(() => this.flushPendingMqttDeviceQueries(broker), 25);
        });
      });
      mqttClient.on('message', async (topic, message: any, packet) => {
        const rawJson = this.parseMqttJson(message);
        if (this.applyAccountAliasManifest(broker, message)
          || this.applyAccountAliasChunk(broker, message)) {
          this.trafficStatistics.recordMqttPublish({
            direction: 'rx',
            topic,
            payload: message,
            protocol: 'tlv',
            restoredJson: null,
            equivalentJson: null,
            category: 'alias',
            secure: this.isSecureMqttBroker(broker),
            packet
          });
          return;
        }
        if (this.applyAccountSnapshotResult(message)) {
          this.trafficStatistics.recordMqttPublish({
            direction: 'rx',
            topic,
            payload: message,
            protocol: 'tlv',
            restoredJson: { get: 'snapshot', result: 'account-online-bitmap' },
            equivalentJson: { get: 'snapshot', result: 'account-online-bitmap' },
            category: 'online',
            secure: this.isSecureMqttBroker(broker),
            packet
          });
          return;
        }
        if (this.applyAccountAliasControl(message)) {
          this.trafficStatistics.recordMqttPublish({
            direction: 'rx',
            topic,
            payload: message,
            protocol: 'json',
            restoredJson: rawJson,
            equivalentJson: rawJson,
            category: 'alias',
            secure: this.isSecureMqttBroker(broker),
            packet
          });
          return;
        }
        await this.handleMqttDevicePayload(broker, topic, message, packet);
      });
      mqttClient.on('reconnect', () => {
        this.mqttConnectInFlight.add(reconnectKey);
        console.log('mqtt reconnect:' + broker.vender);
        this.trafficStatistics.setMqttConnectionState('reconnecting', broker.options?.clientId || null);
        this.appMqttState.next('reconnecting');
        this.pushAppDebug('warn', 'mqtt-reconnect', broker.vender);
        // if(broker.vender=='blinker'){
        // console.log(broker);
        // }
      });
      mqttClient.on('error', err => {
        console.error('mqtt error:' + err);
        this.trafficStatistics.setMqttConnectionState('error', broker.options?.clientId || null);
        this.appMqttState.next('error');
        this.pushAppDebug('error', 'mqtt-error', broker.vender, err);
        if (/not authorized|bad user|bad password|connack.*5/i.test(String(err || ''))) {
          void this.refreshAccountMqttCredential(broker, 'mqtt-auth-error');
        }
      });
      mqttClient.on('close', () => {
        this.mqttConnectInFlight.delete(reconnectKey);
        console.log('mqtt close');
        this.trafficStatistics.setMqttConnectionState('closed', broker.options?.clientId || null);
        this.appMqttState.next('offline');
        this.pushAppDebug('warn', 'mqtt-close', broker.vender);
        broker.connected.next(false);
        this.scheduleMqttReconnect(broker);
      });
      mqttClient.on('offline', () => {
        console.log('mqtt offline');
        this.trafficStatistics.setMqttConnectionState('offline', broker.options?.clientId || null);
        this.appMqttState.next('offline');
        this.pushAppDebug('warn', 'mqtt-offline', broker.vender);
        broker.connected.next(false);
      });
    } catch (error) {
      this.mqttConnectInFlight.delete(reconnectKey);
      console.log(error);

    }
  }

  reconnectMqttBroker(broker: BlinkerBroker) {
    if (this.demo.enabled) return;
    if (!this.isAppForeground()) return;
    if (!broker?.client) {
      this.connectMqttBroker(broker);
      return;
    }
    if (broker.client.connected || broker.client.reconnecting) return;
    const reconnectKey = this.getMqttReconnectKey(broker);
    if (this.mqttConnectInFlight.has(reconnectKey)
      || this.mqttReconnectStates[reconnectKey]?.timer) return;
    this.mqttConnectInFlight.add(reconnectKey);
    this.intentionalMqttDisconnects.delete(reconnectKey);
    this.clearMqttReconnectTimer(reconnectKey);
    try {
      broker.client.reconnect();
    } catch (error) {
      this.mqttConnectInFlight.delete(reconnectKey);
      throw error;
    }
  }

  isAppMqttConnected(): boolean {
    return this.brokerDataList.some(key => {
      const broker = this.brokerDataDict[key];
      return !!broker?.connected?.value && !!broker?.client?.connected;
    });
  }

  isDeviceMqttReady(device: BlinkerDevice): boolean {
    const broker = this.resolveDeviceBroker(device);
    return this.isMqttPublishReady(broker);
  }

  isDeviceCommandTransportReady(device: BlinkerDevice): boolean {
    if (this.demo.enabled) return !!device && !device.config?.disabled;
    return this.isLocalWebSocketWritable(device) || this.isDeviceMqttReady(device);
  }

  isDeviceOnlineForControl(device: BlinkerDevice): boolean {
    if (this.demo.enabled) return !!device && !device.config?.disabled;
    if (!device || device.config?.disabled) return false;
    if (device.config?.mode === 'ble') {
      return device.data?.state === 'connected' || device.data?.state === 'waiting';
    }
    if (this.isLocalTransportConnected(device)) return true;
    return this.ensureOnlineStatus(device).mqttOnline === true;
  }

  isAppForeground(): boolean {
    return this.appForegroundState.value;
  }

  getAppMqttStatusText(): string {
    if (this.demo.enabled) return this.demo.screenshot ? this.demo.onlineText : '演示模式 · 设备模拟在线';
    const state = this.appMqttState.value;
    if (state === 'online') return '在线';
    if (state === 'connecting') return '连接中';
    if (state === 'reconnecting') return '重连中';
    if (state === 'error') return '连接错误';
    return '离线';
  }

  ensureMqttConnectedFromUserAction(): void {
    if (this.demo.enabled) return;
    if (!this.isAppForeground()) {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      this.appForegroundState.next(true);
      this.pushAppDebug('info', 'mqtt-app-resume', 'user-action', {
        state: this.appMqttState.value,
        backgroundSuspended: this.mqttBackgroundSuspended
      });
      if (this.mqttBackgroundSuspendPromise) return;
      this.mqttBackgroundSuspended = false;
    }
    if (this.isAppMqttConnected()) return;
    const currentState = this.appMqttState.value;
    if ((currentState === 'connecting' || currentState === 'reconnecting')
      && this.hasActiveMqttConnectAttempt()) return;
    const now = Date.now();
    if (now - this.lastUserReconnectAt < 2000) return;
    this.lastUserReconnectAt = now;
    this.appMqttState.next('reconnecting');
    for (const key of this.brokerDataList) {
      const broker = this.brokerDataDict[key];
      if (!broker || broker.client?.connected) continue;
      try {
        if (!broker.client) this.connectMqttBroker(broker);
        else this.reconnectMqttBroker(broker);
      } catch (error) {
        this.pushAppDebug('warn', 'mqtt-user-reconnect-error', key, error);
      }
    }
  }

  private queueDeviceQueryAfterMqttReconnect(
    device: BlinkerDevice,
    scope: DeviceQueryScope,
    homeBatchStartedAt: number,
    requestAttempt: number
  ): void {
    if (!device?.deviceName) return;
    this.pendingMqttDeviceQueries[device.deviceName] = {
      device,
      scope,
      homeBatchStartedAt,
      requestAttempt,
      queuedAt: Date.now()
    };
    this.pushAppDebug('info', 'mqtt-device-query-queued', device.deviceName, {
      deviceName: device.deviceName,
      scope
    });
    this.ensureMqttConnectedFromUserAction();
  }

  private flushPendingMqttDeviceQueries(broker: BlinkerBroker): void {
    const now = Date.now();
    Object.keys(this.pendingMqttDeviceQueries).forEach(deviceName => {
      const pending = this.pendingMqttDeviceQueries[deviceName];
      if (!pending) return;
      if (now - pending.queuedAt > this.pendingMqttDeviceQueryTtlMs) {
        delete this.pendingMqttDeviceQueries[deviceName];
        return;
      }
      if (this.resolveDeviceBroker(pending.device) !== broker) return;

      delete this.pendingMqttDeviceQueries[deviceName];
      this.pushAppDebug('info', 'mqtt-device-query-flush', deviceName, {
        deviceName,
        scope: pending.scope
      });
      this.queryDevice(
        pending.device,
        pending.scope,
        pending.homeBatchStartedAt,
        pending.requestAttempt
      );
    });
  }

  private bindMqttLifecycleRecovery(): void {
    if (this.mqttLifecycleRecoveryBound
      || typeof window === 'undefined'
      || typeof document === 'undefined') return;
    this.mqttLifecycleRecoveryBound = true;
    const suspend = (reason: string, force = false) => {
      if (!force && document.visibilityState !== 'hidden') return;
      if (this.appForegroundState.value) {
        this.appForegroundState.next(false);
      }
      this.pushAppDebug('info', 'mqtt-app-background', reason, {
        connected: this.isAppMqttConnected()
      });
      if (this.mqttBackgroundSuspended || this.mqttBackgroundSuspendPromise) return;
      this.mqttBackgroundSuspended = true;
      this.pushAppDebug('info', 'mqtt-app-background-disconnect', reason);
      const task = this.disconnectMqttBrokers()
        .then(() => undefined)
        .finally(() => {
          if (this.mqttBackgroundSuspendPromise === task) {
            this.mqttBackgroundSuspendPromise = null;
          }
          if (this.isAppForeground()) {
            this.mqttBackgroundSuspended = false;
            this.ensureMqttConnectedFromUserAction();
          }
        });
      this.mqttBackgroundSuspendPromise = task;
    };
    const recover = (reason: string, force = false) => {
      if (!force && document.visibilityState === 'hidden') return;
      if (!this.appForegroundState.value) {
        this.appForegroundState.next(true);
      }
      this.pushAppDebug('info', 'mqtt-app-resume', reason, {
        state: this.appMqttState.value,
        backgroundSuspended: this.mqttBackgroundSuspended
      });
      if (this.mqttBackgroundSuspendPromise) return;
      this.mqttBackgroundSuspended = false;
      this.ensureMqttConnectedFromUserAction();
    };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') suspend('visibilitychange');
      else recover('visibilitychange');
    });
    document.addEventListener('freeze', () => suspend('freeze', true));
    document.addEventListener('resume', () => recover('resume', true));
    window.addEventListener('pagehide', () => suspend('pagehide', true));
    window.addEventListener('pageshow', () => recover('pageshow'));
    window.addEventListener('online', () => recover('online'));
    if (document.visibilityState === 'hidden') suspend('initial-hidden');
  }

  private hasActiveMqttConnectAttempt(): boolean {
    return this.brokerDataList.some(key => {
      const broker = this.brokerDataDict[key];
      if (!broker) return false;
      const reconnectKey = this.getMqttReconnectKey(broker);
      return !!broker.client?.reconnecting
        || this.mqttConnectInFlight.has(reconnectKey)
        || !!this.mqttReconnectStates[reconnectKey]?.timer;
    });
  }

  async disconnectMqttBrokers() {
    if (typeof this.brokerDataList != 'undefined')
      for (const verder of this.brokerDataList)
        await this.disconnectMqttBroker(this.brokerDataDict[verder])
  }

  disconnectMqttBroker(broker: BlinkerBroker): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      const reconnectKey = this.getMqttReconnectKey(broker);
      this.intentionalMqttDisconnects.add(reconnectKey);
      this.clearMqttReconnectTimer(reconnectKey);
      if (!broker?.client) {
        broker.connected?.next(false);
        resolve(false);
        return;
      }
      broker.client.end(false, {}, () => {
        // broker.client = null;
        broker.connected.next(false);
        resolve(false)
      });
    })
  }

  private getMqttReconnectKey(broker: BlinkerBroker): string {
    return String(
      broker?.options?.clientId
      || (broker as any)?.deviceName
      || broker?.vender
      || 'mqtt'
    );
  }

  private clearMqttReconnectTimer(reconnectKey: string) {
    const state = this.mqttReconnectStates[reconnectKey];
    if (state?.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
  }

  private resetMqttReconnect(broker: BlinkerBroker) {
    const reconnectKey = this.getMqttReconnectKey(broker);
    this.clearMqttReconnectTimer(reconnectKey);
    delete this.mqttReconnectStates[reconnectKey];
    this.intentionalMqttDisconnects.delete(reconnectKey);
  }

  private scheduleMqttReconnect(broker: BlinkerBroker) {
    const reconnectKey = this.getMqttReconnectKey(broker);
    if (!this.isAppForeground()
      || this.intentionalMqttDisconnects.has(reconnectKey)
      || broker?.client?.connected) {
      return;
    }

    const state = this.mqttReconnectStates[reconnectKey] || {
      attempt: 0,
      timer: null
    };
    if (state.timer) return;

    state.attempt++;
    const exponentialDelay = Math.min(
      this.mqttReconnectMaxMs,
      this.mqttReconnectBaseMs * Math.pow(2, Math.min(10, state.attempt - 1))
    );
    const delayMs = Math.min(
      this.mqttReconnectMaxMs,
      Math.max(
        this.mqttReconnectBaseMs,
        Math.round(exponentialDelay * (0.85 + Math.random() * 0.3))
      )
    );
    state.timer = setTimeout(() => {
      state.timer = null;
      if (this.intentionalMqttDisconnects.has(reconnectKey)
        || broker?.client?.connected) {
        return;
      }

      this.pushAppDebug('info', 'mqtt-reconnect-attempt', broker.vender, {
        clientId: broker?.options?.clientId,
        attempt: state.attempt,
        delayMs
      });
      try {
        this.appMqttState.next('reconnecting');
        this.mqttConnectInFlight.add(reconnectKey);
        broker.client.reconnect();
      } catch (error) {
        this.mqttConnectInFlight.delete(reconnectKey);
        this.pushAppDebug('warn', 'mqtt-reconnect-error', broker.vender, error);
        this.scheduleMqttReconnect(broker);
      }
    }, delayMs);
    this.mqttReconnectStates[reconnectKey] = state;

    if (state.attempt >= 3
      && Date.now() - this.lastMqttAuthRefreshAt >= this.mqttAuthRefreshCooldownMs) {
      this.lastMqttAuthRefreshAt = Date.now();
      void this.refreshAccountMqttCredential(broker, 'reconnect-rejected');
    }
  }

  private refreshAccountMqttCredential(broker: BlinkerBroker, reason: string): Promise<boolean> {
    const currentClientId = String(broker?.options?.clientId || '');
    if (!/^appu-.+-[0-9a-fA-F]{8}$/.test(currentClientId)) {
      return Promise.resolve(false);
    }
    if (this.mqttCredentialRefreshInFlight) return this.mqttCredentialRefreshInFlight;

    this.mqttCredentialRefreshInFlight = this.http.get<any>(
      `${API_BASE}/user/device/connections`,
      { params: { clientId: currentClientId, mode: 'account-v1' } }
    ).toPromise().then(response => {
      const connection = response?.detail?.connection;
      if (response?.message !== 1000
        || connection?.clientId !== currentClientId
        || !connection?.username
        || !connection?.password) {
        throw new Error('account MQTT credential response mismatch');
      }

      broker.options.username = connection.username;
      broker.options.password = connection.password;
      if (broker.client?.options) {
        broker.client.options.username = connection.username;
        broker.client.options.password = connection.password;
      }
      this.pushAppDebug('info', 'mqtt-credential-refreshed', reason, {
        clientId: currentClientId,
        expiresIn: connection.expiresIn || null,
        credentialProfile: connection.credentialProfile || null
      });
      this.resetMqttReconnect(broker);
      if (this.isAppForeground() && !broker.client?.connected) {
        this.reconnectMqttBroker(broker);
      }
      return true;
    }).catch(error => {
      this.pushAppDebug('error', 'mqtt-credential-refresh-error', reason, error);
      return false;
    }).finally(() => {
      this.mqttCredentialRefreshInFlight = null;
    });
    return this.mqttCredentialRefreshInFlight;
  }

  private isSecureMqttBroker(broker: BlinkerBroker): boolean {
    const host = String(broker?.host || '').toLowerCase();
    return host.startsWith('wss://') || host.startsWith('mqtts://') || host.startsWith('ssl://');
  }

  private buildLegacyOutgoingMqttPayload(device: any, broker: BlinkerBroker, message: any): any {
    const mqttJson = JSON.parse(JSON.stringify(broker?.dataTemplate || {}));
    mqttJson.toDevice = device?.deviceName;
    mqttJson.deviceType = (
      device?.deviceType == 'DiyArduino' || device?.deviceType == 'DiyLinux'
    ) ? device.deviceType : 'ProDevice';
    try {
      mqttJson.data = typeof message === 'string' ? JSON.parse(message) : message;
    } catch (_error) {
      mqttJson.data = message;
    }
    return mqttJson;
  }

  private buildLegacyIncomingMqttPayload(
    device: BlinkerDevice,
    broker: BlinkerBroker,
    data: any
  ): any {
    return {
      data,
      fromDevice: device?.deviceName,
      toDevice: broker?.options?.clientId || this.uuid || null,
      deviceType: 'OwnApp'
    };
  }

  private isMqttPublishReady(broker: BlinkerBroker): boolean {
    return !!broker?.client?.connected && !!broker?.topic?.send;
  }

  private rejectMqttPublish(device: BlinkerDevice, message: any, reason: string): void {
    const display = this.formatMonitorCommand(message);
    this.send2debug(device, 'unknown', `[未发送] APP MQTT 未连接 ${display}`);
    this.pushAppDebug('warn', 'mqtt-publish-rejected', device?.deviceName || '', {
      deviceName: device?.deviceName || null,
      reason,
      sourceMessage: message
    });
    this.ensureMqttConnectedFromUserAction();
  }

  pubMessage(
    device,
    message: string,
    transport: DeviceMessageTransport = 'auto',
    publishOptions: DevicePublishOptions = {}
  ) {
    if (this.demo.enabled) {
      this.echoDemoCommand(device, message);
      return;
    }
    const monitorType = publishOptions.monitorType || 'send';
    const monitorLabel = publishOptions.monitorLabel || '[手机发送]';
    if (typeof publishOptions.commandSequence === 'undefined') {
      publishOptions.commandSequence = publishOptions.trackFeedback !== false
        && this.shouldTrackFeedback(message)
        ? this.allocateCommandSequence(device)
        : null;
    }
    const commandSequence = publishOptions.commandSequence == null
      ? null
      : normalizeCommandSequence(publishOptions.commandSequence);
    const recordPublishedCommand = (transmittedSequence: number | null = null) => {
      this.send2debug(device, monitorType, `${monitorLabel} ${this.formatMonitorCommand(message)}`);
      if (publishOptions.trackFeedback !== false) {
        this.markCommandAwaitingFeedback(device, message, transmittedSequence);
      }
    };

    if (transport !== 'mqtt' && this.islocalDevice(device)) {
      if (this.isLocalWebSocketWritable(device)) {
        this.deviceProtocolService.buildOutgoingPayload(device, message, commandSequence)
          .then(tlvPayload => {
            const client = this.lanDeviceList[device.deviceName]?.client;
            if (!client || client.readyState !== WebSocket.OPEN) {
              this.pushAppDebug('warn', 'local-ws-tx-fallback-mqtt', device.deviceName, {
                deviceName: device.deviceName,
                reason: 'socket-closed-during-encode',
                sourceMessage: message
              });
              this.pubMessage(device, message, 'mqtt', publishOptions);
              return;
            }
            const outgoing: any = tlvPayload || (
              typeof message === 'object' ? JSON.stringify(message) : message
            );
            client.send(outgoing);
            publishOptions.onPublished?.(
              typeof outgoing === 'string' ? new TextEncoder().encode(outgoing).length : outgoing.length
            );
            this.pushAppDebug('info', tlvPayload ? 'local-ws-tx-tlv' : 'local-ws-tx-json', device.deviceName, {
              deviceName: device.deviceName,
              bytes: tlvPayload?.length,
              sourceMessage: message
            });
            recordPublishedCommand(tlvPayload ? commandSequence : null);
          })
          .catch(error => {
            console.error('local websocket payload encode error', error);
          });
        return;
      }

      const lan = this.lanDeviceList[device.deviceName];
      this.pushAppDebug('warn', 'local-ws-tx-fallback-mqtt', device.deviceName, {
        deviceName: device.deviceName,
        reason: 'socket-not-writable',
        lanState: lan?.state || null,
        socketState: typeof lan?.client?.readyState === 'number' ? lan.client.readyState : null,
        sourceMessage: message
      });
      if (lan?.state === 'disconnected') {
        this.connectLocalDevice(device).catch(() => false);
      }
    }
    const broker = this.resolveDeviceBroker(device);
    if (!broker) {
      this.pushAppDebug('error', 'mqtt-broker-unresolved', device?.deviceName || '', {
        deviceName: device?.deviceName || null,
        configuredBroker: device?.config?.broker || null,
        availableBrokers: this.brokerDataList
      });
      return;
    }
    if (!this.isMqttPublishReady(broker)) {
      this.rejectMqttPublish(device, message, 'broker-not-connected');
      return;
    }
    const legacyMqttJson = this.buildLegacyOutgoingMqttPayload(device, broker, message);
    this.deviceProtocolService.buildOutgoingPayload(device, message, commandSequence)
      .then(tlvPayload => {
        // Encoding can outlive a WebSocket close. Recheck at the actual publish
        // boundary so a dropped QoS0 command is never shown as successfully sent.
        if (!this.isMqttPublishReady(broker)) {
          this.rejectMqttPublish(device, message, 'broker-disconnected-during-encode');
          return;
        }
        if (tlvPayload) {
          this.pushAppDebug('info', 'mqtt-tx-tlv', device.deviceName, {
            deviceName: device.deviceName,
            topic: broker.topic?.send,
            bytes: tlvPayload.length,
            hex: Uint8Array2hex(tlvPayload),
            sourceMessage: message
          });
          this.trafficStatistics.recordMqttPublish({
            direction: 'tx',
            topic: broker.topic.send,
            payload: tlvPayload,
            protocol: 'tlv',
            restoredJson: legacyMqttJson.data,
            equivalentJson: legacyMqttJson,
            category: this.trafficStatistics.classifyPayload(legacyMqttJson.data, 'tlv'),
            deviceName: device.deviceName,
            secure: this.isSecureMqttBroker(broker)
          });
          broker.client.publish(broker.topic.send, tlvPayload, { qos: 0 })
          publishOptions.onPublished?.(tlvPayload.length);
          recordPublishedCommand(commandSequence);
          return;
        }

        const mqttJson = legacyMqttJson;
        const mqttJsonText = JSON.stringify(mqttJson);

        this.pushAppDebug('info', 'mqtt-tx-json', device.deviceName, {
          deviceName: device.deviceName,
          topic: broker.topic?.send,
          payload: mqttJson
        });
        this.trafficStatistics.recordMqttPublish({
          direction: 'tx',
          topic: broker.topic.send,
          payload: mqttJsonText,
          protocol: 'json',
          restoredJson: mqttJson.data,
          equivalentJson: mqttJson,
          category: this.trafficStatistics.classifyPayload(mqttJson.data, 'json'),
          deviceName: device.deviceName,
          secure: this.isSecureMqttBroker(broker)
        });
        broker.client.publish(broker.topic.send, mqttJsonText, { qos: 0 })
        publishOptions.onPublished?.(new TextEncoder().encode(mqttJsonText).length);
        recordPublishedCommand(null);
      })
      .catch(error => {
        console.error('mqtt payload encode error', error);
      });
  }

  queryAccountSnapshot(batchStartedAt: number = 0): boolean {
    if (this.demo.enabled) {
      this.deviceDataList.forEach(id => this.demo.markOnline(this.deviceDataDict[id], true));
      return true;
    }
    if (!this.isAppForeground()) return false;
    const now = Date.now();
    // MQTT reconnect and the hydrated home device list can request the same
    // bitmap a few seconds apart. One Broker reply already contains the
    // complete online state; cached version ids can ride on the next cadence.
    if (now - this.lastAccountSnapshotRequestAt < 5000) return true;
    if (batchStartedAt > 0) {
      const retryPending = Object.keys(this.dataRequestStates).some(deviceName => {
        const request = this.dataRequestStates[deviceName];
        return request?.scope === 'home' && request.attempt > 0;
      });
      if (retryPending) return true;
      if (this.lastAccountSnapshotBatchStartedAt === batchStartedAt) return true;
    }

    const broker = this.brokerDataList
      .map(key => this.brokerDataDict[key])
      .find(item => item?.connected?.value && item?.client?.connected);
    if (!broker) return false;

    const knownVersions = this.deviceDataList
      .map(deviceId => this.deviceDataDict[deviceId])
      .map(device => {
        const alias = Number(device?.config?.alias);
        const schema = device ? this.deviceProtocolService.getCachedSchema(device) : null;
        if (!Number.isInteger(alias) || alias <= 0 || alias > 255 || !schema?.schemaId) return null;
        return {
          alias,
          schemaId: Number(schema.schemaId),
          controlVersion: this.deviceProtocolService.getCachedControlVersion(device)
        };
      })
      .filter(item => !!item) as Array<{ alias: number; schemaId: number; controlVersion: number }>;
    knownVersions.sort((left, right) => left.alias - right.alias);
    const reconnectKey = this.getMqttReconnectKey(broker);
    const knownVersionSignature = knownVersions
      .map(item => `${item.alias}:${item.schemaId}:${item.controlVersion >>> 0}`)
      .join('|');
    const includeKnownVersions = this.accountSnapshotKnownVersionSignatures.get(reconnectKey)
      !== knownVersionSignature;
    const payload = this.deviceProtocolService.buildAccountSnapshotPayload(
      includeKnownVersions ? knownVersions : []
    );
    this.lastAccountSnapshotRequestAt = now;
    this.lastAccountSnapshotBatchStartedAt = batchStartedAt;
    this.pushAppDebug('info', 'mqtt-account-snapshot-tx', '主页账号级轻量查询', {
      topic: broker.topic?.send,
      bytes: payload.length,
      includedKnownVersions: includeKnownVersions ? knownVersions.length : 0
    });
    this.trafficStatistics.recordMqttPublish({
      direction: 'tx',
      topic: broker.topic.send,
      payload,
      protocol: 'tlv',
      restoredJson: { get: 'snapshot' },
      equivalentJson: { get: 'snapshot' },
      category: 'online',
      secure: this.isSecureMqttBroker(broker)
    });
    broker.client.publish(broker.topic.send, payload, { qos: 0 });
    this.accountSnapshotKnownVersionSignatures.set(reconnectKey, knownVersionSignature);
    return true;
  }

  sendTlvControl(device: BlinkerDevice, control: any) {
    const message = JSON.stringify({ tlv: control });
    this.pushAppDebug('info', 'tlv-control-save', device?.deviceName, {
      deviceName: device?.deviceName,
      bytes: message.length,
      control
    });
    this.pubMessage(device, message, 'mqtt');
  }

  async ensureChartLocalStorage(device: BlinkerDevice, dataKeys?: string[]): Promise<boolean> {
    if (this.demo.enabled) return false;
    if (!device) return false;
    const deviceName = device.deviceName || device.id || '';
    if (!deviceName) return false;
    if (!this.chartStorageConfigHydrated.has(deviceName)) {
      this.chartStorageConfigHydrated.add(deviceName);
      const cached = await this.readCachedDeviceConfig(device);
      if (cached && typeof cached === 'object') {
        const current = device.config || {} as any;
        device.config = {
          ...cached,
          ...current,
          dataSchemaConfig: current.dataSchemaConfig ?? cached.dataSchemaConfig,
          tlvControl: current.tlvControl ?? cached.tlvControl,
          layouter: current.layouter ?? cached.layouter
        } as any;
      }
    }
    const requestedKeys = Array.isArray(dataKeys) && dataKeys.length > 0
      ? dataKeys
      : this.getChartDataKeys(device);
    if (requestedKeys.length === 0) return false;

    const pending = this.chartStoragePendingKeys[deviceName] || new Set<string>();
    requestedKeys.forEach(key => {
      const normalized = String(key || '').trim();
      if (normalized) pending.add(normalized);
    });
    this.chartStoragePendingKeys[deviceName] = pending;

    if (this.chartStorageSyncInFlight[deviceName]) {
      return this.chartStorageSyncInFlight[deviceName];
    }

    const promise = this.drainChartLocalStorageSync(device, deviceName)
      .finally(() => {
        delete this.chartStorageSyncInFlight[deviceName];
        delete this.chartStoragePendingKeys[deviceName];
      });
    this.chartStorageSyncInFlight[deviceName] = promise;
    return promise;
  }

  async setChartStorageTarget(
    device: BlinkerDevice,
    dataKey: string,
    storageTarget: 'local' | 'cloud' | 'both'
  ): Promise<boolean> {
    if (this.demo.enabled) return false;
    if (!device || !dataKey) return false;
    const rows = this.deviceProtocolService.buildDataConfigRows(device);
    const availableFields = new Set(rows.map(row => row.name));
    const fieldName = this.deviceProtocolService.resolveHistoryFieldName(device, dataKey);
    if (!fieldName || !availableFields.has(fieldName)) return false;

    const config = this.deviceProtocolService.getDataSchemaConfig(device);
    const fields = { ...(config?.fields || {}) };
    const current = fields[fieldName] || {};
    fields[fieldName] = {
      ...current,
      mode: 'storage',
      realtime: false,
      storage: true,
      storageTarget
    };

    const nextConfig: any = {
      ...config,
      updatedAt: Date.now(),
      fields
    };
    const tlvControl = this.deviceProtocolService.buildTlvControlOverride(nextConfig);
    const saved = await this.saveDeviceConfigLocal(device, {
      dataSchemaConfig: nextConfig,
      tlvControl
    });
    if (!saved) return false;

    device.config.dataSchemaConfig = nextConfig;
    device.config.tlvControl = tlvControl;
    device.data = device.data || {};
    device.data.tlvControl = {
      ...(device.data.tlvControl || {}),
      ...tlvControl
    };
    this.sendTlvControl(
      device,
      this.deviceProtocolService.buildCompactTlvControlOverride(tlvControl)
    );
    this.pushAppDebug('info', 'chart-storage-target-enabled', device.deviceName, {
      deviceName: device.deviceName,
      field: fieldName,
      storageTarget
    });
    device.subject?.next({ key: 'dataSchemaConfig' });
    return true;
  }

  private async drainChartLocalStorageSync(
    device: BlinkerDevice,
    deviceName: string
  ): Promise<boolean> {
    let synchronized = false;
    while (true) {
      const pending = this.chartStoragePendingKeys[deviceName];
      const batch = pending ? Array.from(pending) : [];
      pending?.clear();
      if (batch.length === 0) {
        await Promise.resolve();
        if (!this.chartStoragePendingKeys[deviceName]?.size) break;
        continue;
      }
      synchronized = (await this.performChartLocalStorageSync(device, batch)) || synchronized;
    }
    return synchronized;
  }

  private async performChartLocalStorageSync(
    device: BlinkerDevice,
    dataKeys?: string[]
  ): Promise<boolean> {
    const deviceName = device.deviceName || device.id || '';
    const chartKeys = Array.isArray(dataKeys) && dataKeys.length > 0
      ? dataKeys
      : this.getChartDataKeys(device);
    if (chartKeys.length === 0) return false;

    const rows = this.deviceProtocolService.buildDataConfigRows(device);
    if (rows.length === 0) return false;
    const availableFields = new Set(rows.map(row => row.name));
    const requestedFields = Array.from(new Set(
      chartKeys
        .map(key => this.deviceProtocolService.resolveHistoryFieldName(device, key))
        .filter(key => !!key && availableFields.has(key))
    ));
    if (requestedFields.length === 0) return false;

    const config = this.deviceProtocolService.getDataSchemaConfig(device);
    const fields = { ...(config?.fields || {}) };
    let changed = false;

    requestedFields.forEach(name => {
      const current = fields[name] || {};
      const currentTarget = String(current.storageTarget || '').toLowerCase();
      if (current.mode === 'storage'
        && (currentTarget === 'local' || currentTarget === 'both' || currentTarget === 'local+cloud')) {
        return;
      }

      fields[name] = {
        ...current,
        mode: 'storage',
        realtime: false,
        storage: true,
        storageTarget: currentTarget === 'cloud' ? 'both' : 'local'
      };
      changed = true;
    });

    if (!changed) return true;

    const nextConfig: any = {
      ...config,
      updatedAt: Date.now(),
      fields
    };
    const tlvControl = this.deviceProtocolService.buildTlvControlOverride(nextConfig);
    const saved = await this.saveDeviceConfigLocal(device, {
      dataSchemaConfig: nextConfig,
      tlvControl
    });
    if (!saved) return false;

    device.config.dataSchemaConfig = nextConfig;
    device.config.tlvControl = tlvControl;
    device.data = device.data || {};
    device.data.tlvControl = {
      ...(device.data.tlvControl || {}),
      ...tlvControl
    };
    this.sendTlvControl(
      device,
      this.deviceProtocolService.buildCompactTlvControlOverride(tlvControl)
    );
    this.pushAppDebug('info', 'chart-local-storage-enabled', deviceName, {
      deviceName,
      fields: requestedFields
    });
    device.subject?.next({ key: 'dataSchemaConfig' });
    return true;
  }

  private getChartDataKeys(device: BlinkerDevice): string[] {
    let dashboard = device?.data?.layouterData?.dashboard;
    if (!Array.isArray(dashboard)) {
      const rawLayouter = device?.config?.layouter;
      if (typeof rawLayouter === 'string' && rawLayouter.length > 0) {
        try {
          dashboard = JSON.parse(rawLayouter)?.dashboard;
        } catch (error) {
          dashboard = null;
        }
      } else if (rawLayouter && typeof rawLayouter === 'object') {
        dashboard = (rawLayouter as any).dashboard;
      }
    }
    if (!Array.isArray(dashboard)) return [];

    const keys: string[] = [];
    dashboard.forEach(widget => {
      if (!widget || widget.type !== 'cha') return;
      [widget.key0, widget.key1, widget.key2].forEach(key => {
        const value = String(key || '').trim();
        if (value) keys.push(value);
      });
    });
    return Array.from(new Set(keys));
  }

  private getUnregisteredLayouterKeys(device: BlinkerDevice, data: any): string[] {
    const schema = this.deviceProtocolService.getCachedSchema(device);
    if (!schema?.properties?.length) return [];

    let payload = data;
    if (typeof data === 'string') {
      try {
        payload = JSON.parse(data);
      } catch (error) {
        return [];
      }
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];

    let dashboard = device?.data?.layouterData?.dashboard;
    if (!Array.isArray(dashboard)) {
      const rawLayouter = device?.config?.layouter;
      if (typeof rawLayouter === 'string' && rawLayouter.length > 0) {
        try {
          dashboard = JSON.parse(rawLayouter)?.dashboard;
        } catch (error) {
          dashboard = null;
        }
      } else if (rawLayouter && typeof rawLayouter === 'object') {
        dashboard = (rawLayouter as any).dashboard;
      }
    }
    if (!Array.isArray(dashboard)) return [];

    const layouterKeys = new Set<string>();
    dashboard.forEach(widget => {
      const key = String(widget?.key || '').trim();
      if (key) layouterKeys.add(key);
    });

    const outgoingWidgetKeys = Object.keys(payload).filter(key => layouterKeys.has(key));
    return this.deviceProtocolService.getUnregisteredWidgetKeys(device, outgoingWidgetKeys);
  }

  islocalDevice(device) {
    if (typeof this.lanDeviceList[device.deviceName] != 'undefined') {
      return true
    }
    if (typeof this.bleDeviceList[deviceName2id(device.deviceName)] != 'undefined') {
      return true
    }
    return false;
  }


  connectLocalDevice(device) {
    if (this.demo.enabled) return Promise.resolve(this.demo.markOnline(device, true));
    return new Promise<boolean>((resolve, reject) => {
      let settled = false;
      const finish = (connected: boolean) => {
        if (settled) return;
        settled = true;
        resolve(connected);
      };
      // if (this.lanDeviceList[device.deviceName].state == 'connected') resolve(true);
      try {
        this.lanDeviceList[device.deviceName].client = new WebSocket("ws://" + this.lanDeviceList[device.deviceName].ip + ":81");
        this.lanDeviceList[device.deviceName].client.binaryType = 'arraybuffer';
      } catch (error) {
        console.log(error);
        finish(false);
        return;
      }
      // this.lanDeviceList[device.deviceName].client = new WebSocket("ws://" + this.lanDeviceList[device.deviceName].ip + ":81");
      this.lanDeviceList[device.deviceName].client.onmessage = async (event) => {
        let data: any = event.data;
        if (typeof data === 'string' && data.indexOf(`{"state":"connected"}`) > -1) {
          this.lanDeviceList[device.deviceName].state = 'connected';
          this.syncDeviceAvailability(device, true);
          return;
        }

        try {
          if (typeof Blob !== 'undefined' && data instanceof Blob) {
            data = await data.arrayBuffer();
          }
          const payload = await this.deviceProtocolService.decodeIncomingMessage(device, data);
          if (!payload) return;
          const targetDevice = this.resolvePayloadDevice(device, payload);
          if (!targetDevice) return;
          this.pushAppDebug('info', `local-ws-rx-${payload.protocol}`, targetDevice.deviceName, {
            deviceName: targetDevice.deviceName,
            protocol: payload.protocol,
            schemaId: payload.schemaId,
            mode: payload.mode,
            alias: payload.alias,
            data: payload.data
          });
          this.traceProtocolPayload(targetDevice, 'receive', payload);
          this.applyProtocolPayload(targetDevice, payload);
        } catch (error) {
          console.error('local websocket payload parse error', error);
        }
      }
      this.lanDeviceList[device.deviceName].client.onopen = (event) => {
        // console.log(`mqtt device ${device.deviceName} ws open`);
        finish(true);
      };
      this.lanDeviceList[device.deviceName].client.onerror = (event) => {
        // console.log(`mqtt device ${device.deviceName} ws error`);
        this.removeLocalDevice(device)
        finish(false);
      }
      this.lanDeviceList[device.deviceName].client.onclose = (event) => {
        // console.log(`mqtt device ${device.deviceName} ws close`);
        this.removeLocalDevice(device)
        finish(false);
      }
    })
  }

  removeLocalDevice(device) {
    delete this.lanDeviceList[device.deviceName];
    this.queryDevice(device);
  }

  // 灏嗘秷鎭垎鍙戝埌璁惧瀵瑰簲鐨勬湰鍦板瓨鍌ㄤ笂
  processMessage(message, writeDebug: boolean = true) {
    // window.clearTimeout(this.timer[message.fromDevice]);
    // console.log('灏嗘秷鎭垎鍙戝埌缁勪欢:' + message.fromDevice)
    // 濡傛灉璇romDevice锛屼笉鍦ㄧ幇鏈夎澶囧垪琛ㄤ腑锛屽垯鍙兘鏄垰娣诲姞鐨勬柊璁惧
    // if (this.deviceList.indexOf(message.fromDevice) > -1) {

    if (JSON.stringify(message.data) == '{"message":"Registration successful"}') {
      this.newDeviceSubject.next(deviceName2id(message.fromDevice))
      return
    }
    const targetDevice = this.deviceDataDict[deviceName2id(message.fromDevice)];
    if (!targetDevice) return;
    this.message2Device(targetDevice, message.data, writeDebug);
  }

  private isDeviceActivityPayload(data: any) {
    return isBusinessDevicePayload(data);
  }

  private isProtocolErrorPayload(data: any) {
    return !!(data && typeof data === 'object' && !Array.isArray(data) && data.error && typeof data.error === 'object');
  }

  private handleProtocolErrorPayload(device: BlinkerDevice, error: any) {
    const status = this.ensureOnlineStatus(device);
    if (error?.code === 'TARGET_OFFLINE') {
      status.lastRequestResult = 'timeout';
      status.pendingGreenUntil = null;
      this.clearDeviceDataRequestTracking(device);
      this.syncDeviceAvailability(device, true);
      return;
    }

    // Broker 对 get will 的否定应答（未启用/已过期/暂无缓存）也是缓存查询的
    // 正常结算：请求已得到服务器答复，但不能算作设备真实回复
    if (String(error?.code || '').startsWith('LATEST_STATE_')) {
      status.lastRequestResult = 'cached';
      status.pendingGreenUntil = null;
      this.clearDeviceDataRequestTracking(device);
      device.data = device.data || {};
      device.data['lastProtocolError'] = {
        code: error?.code || 'UNKNOWN',
        message: error?.message || '',
        timestamp: error?.timestamp || Date.now()
      };
      this.syncDeviceAvailability(device, true);
      return;
    }

    device.data = device.data || {};
    device.data['lastProtocolError'] = {
      code: error?.code || 'UNKNOWN',
      message: error?.message || '',
      timestamp: error?.timestamp || Date.now()
    };
    device.subject?.next({ key: 'loaded' });
  }

  message2Device(
    device: BlinkerDevice,
    data,
    writeDebug: boolean = true,
    commandSequence?: number
  ) {
    if (!device) return;
    if (this.isProtocolErrorPayload(data)) {
      this.handleProtocolErrorPayload(device, data.error);
      return;
    }

    let feedbackDisposition = commandSequence != null
      ? this.clearCommandFeedback(device, data, commandSequence)
      : 'none';

    const countsAsActivity = this.isDeviceActivityPayload(data);
    if (countsAsActivity) {
      if (commandSequence == null) {
        feedbackDisposition = this.clearCommandFeedback(device, data);
      }
    }
    if (feedbackDisposition === 'stale' || feedbackDisposition === 'duplicate') {
      this.pushAppDebug('info', `mqtt-command-${feedbackDisposition}`, device.deviceName, {
        deviceName: device.deviceName,
        commandSequence,
        data
      });
      return;
    }
    if (countsAsActivity) {
      this.trackDeviceDataReceived(device);
    }
    // 杩欐槸瀵规病鏈夋帴鏀跺埌蹇冭烦鍖呯殑琛ユ晳鏂瑰紡锛屽鏋滄帴鏀跺埌鏁版嵁锛屽垯灏嗚澶囪缃负鍦ㄧ嚎鎴栧凡杩炴帴
    if (countsAsActivity && (device.data.state == 'disconnected' || device.data.state == 'offline')) {
      if (device.config.mode == 'mqtt') {
        device.data['state'] = 'online'
      } else {
        device.data['state'] = 'connected'
      }
    }
    if (countsAsActivity) {
      device.data['enable'] = true
    }
    if (typeof (data) == 'string' || typeof (data) == "number" || typeof (data) == "boolean") {
      if (writeDebug) this.send2debug(device, 'unknown', `[设备反馈] ${data.toString()}`)
      if (countsAsActivity) {
        this.syncDeviceAvailability(device, true);
      }
      return
    }
    if (data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length === 0) {
      device.subject.next({ key: 'loaded' });
      return;
    }
    const orderedReplay = this.splitOrderedFeedbackData(device, data);
    let appliedNow = false;
    let appliedDataKeys: string[] = [];
    if (orderedReplay) {
      if (orderedReplay.immediateData) {
        appliedNow = this.applyIncomingDataFields(device, orderedReplay.immediateData);
        appliedDataKeys = Object.keys(orderedReplay.immediateData);
      }
      this.scheduleOrderedFeedbackReplay(device, data, orderedReplay.orderedKeys);
    } else {
      appliedNow = this.applyIncomingDataFields(device, data);
      appliedDataKeys = Object.keys(data);
    }

    // 鏀跺埌鍦ㄧ嚎鐘舵€佸悗閲嶇疆 30 绉掔绾垮畾鏃跺櫒
    if (countsAsActivity) {
      this.syncDeviceAvailability(device);
    }

    // 鏄剧ず鍒癲egbug绐楀彛
    if (writeDebug) this.send2debug(device, 'receive', `[设备反馈] ${this.formatMonitorPayload(data)}`)
    if (appliedNow || !orderedReplay) {
      device.subject.next({ key: 'loaded', dataKeys: appliedDataKeys });
    }
  }

  searchLocalDevice() {
    if (this.demo.enabled) return;
    if (!this.plt.is('cordova')) return;
    this.scanMdnsDevice();
    this.scanBleDevice();
  }

  protocol = '_blinker._tcp.';
  async scanMdnsDevice() {
    if (this.demo.enabled) return;
    for (let deviceName in this.lanDeviceList) {
      let deviceWsClient = this.lanDeviceList[deviceName].client
      try {
        if (typeof deviceWsClient.close == 'function')
          deviceWsClient.close();
      } catch (error) {
        console.log(error);
      }
    }
    this.lanDeviceList = {};

    if (this.plt.is('android')) {
      this.zeroconf.watchAddressFamily = 'ipv4';
      await this.zeroconf.reInit();
    }
    this.zeroconf.watch(this.protocol, 'local.').subscribe(result => {
      // console.log(result);
      if (typeof result.service.txtRecord.mac == 'string')
        if ((!(result.service.name in this.lanDeviceList)) && (result.service.ipv4Addresses.length > 0)) {
          let device = {
            client: new Object,
            state: 'disconnected',
            ip: result.service.ipv4Addresses[0],
          }
          this.lanDeviceList[result.service.name] = device
          this.lanDeviceList[result.service.txtRecord.mac] = device
        }
    });
    setTimeout(() => {
      this.zeroconf.close();
    }, 30000);
  }

  closeScanMdnsDevice() {
    this.zeroconf.close();
  }

  async scanBleDevice() {
    if (this.demo.enabled) return;
    if (!this.plt.is('cordova')) return;
    // 妫€鏌ヨ摑鐗欐槸鍚︽墦寮€
    if (!await this.permissionService.CheckBleAvailability({ showNotice: false })) return
    this.bleDeviceList = {};
    this.ble.scan([], 5).subscribe(result => {
      if (this.plt.is('android')) {
        let UUID = Uint8Array2hex(result.advertising).toUpperCase();
        //console.log(UUID);
        if ((UUID.indexOf("02E0FF") != -1) || (UUID.indexOf("02F0FF") != -1) || (UUID.indexOf("03E0FF") != -1) || (UUID.indexOf("03F0FF") != -1))
          this.bleDeviceList[mac2name(result)] = "ble";
      }
      else if (typeof (result.advertising.kCBAdvDataServiceUUIDs) != 'undefined') {
        let UUIDs = result.advertising.kCBAdvDataServiceUUIDs;
        for (let i = 0; i < UUIDs.length; i++) {
          if ((UUIDs[i].indexOf("FFE0") != -1) || ((UUIDs[i].indexOf("FFF0") != -1))) {
            if (typeof (result.advertising.kCBAdvDataManufacturerData) != 'undefined') {
              let data = new Uint8Array(result.advertising.kCBAdvDataManufacturerData);
              if (data.length <= 12) {
                this.bleDeviceList[mac2name(result)] = "ble";
              }
            }
          }
        }
      }
    });
    setTimeout(() => {
      this.ble.stopScan();
    }, 3900);
  }


  // 查询设备是否在线
  queryDevice(
    device: BlinkerDevice,
    scope: DeviceQueryScope = 'control',
    homeBatchStartedAt = 0,
    requestAttempt = 0
  ): boolean {
    if (this.demo.enabled) return this.demo.markOnline(device, true);
    if (!device || !this.isAppForeground()) return false;
    if (scope === 'home' && homeBatchStartedAt > 0
      && Number(this.lastHomeQueryAt[device.deviceName] || 0) >= homeBatchStartedAt) {
      return true;
    }

    const pendingRequest = this.dataRequestStates[device.deviceName];
    if (requestAttempt === 0 && isSameProbePending(
      pendingRequest,
      scope,
      Date.now(),
      this.getDeviceReplyTimeoutMs(device)
    )) {
      this.traceDeviceProbe('device-state-probe-deduped', device, {
        scope,
        requestAt: pendingRequest.requestAt
      });
      return true;
    }

    if (device.config.mode == "mqtt") {
      const broker = this.resolveDeviceBroker(device);
      if (!broker) {
        this.syncDeviceAvailability(device, true);
        this.ensureMqttConnectedFromUserAction();
        return false;
      }
      if (!this.getBrokerConnected(device)) {
        this.syncDeviceAvailability(device, true);
        this.queueDeviceQueryAfterMqttReconnect(
          device,
          scope,
          homeBatchStartedAt,
          requestAttempt
        );
        return false;
      }

      delete this.pendingMqttDeviceQueries[device.deviceName];

      // 低功耗设备不主动探测：未启用缓存时完全不查询；启用后只向 Broker
      // 查询单份缓存（get will 强制走 MQTT，绝不转发唤醒设备本体）
      const lowPower = this.isLowPowerDevice(device);
      if (lowPower && !this.isLatestStateCacheEnabled(device)) {
        if (scope === 'control') {
          this.lastControlQueryAt[device.deviceName] = Date.now();
        } else {
          this.lastHomeQueryAt[device.deviceName] = Date.now();
        }
        return true;
      }

      const request = this.buildDeviceStateRequest(scope, device);
      this.traceDeviceProbe('device-state-probe-tx', device, {
        scope,
        request,
        requestAttempt,
        transport: lowPower ? 'mqtt-cache' : (this.islocalDevice(device) ? 'local' : 'mqtt')
      });
      this.beginDeviceDataRequest(device, scope, requestAttempt);
      this.pubMessage(device, request, lowPower ? 'mqtt' : 'auto');
      if (scope === 'control') {
        this.lastControlQueryAt[device.deviceName] = Date.now();
      } else {
        this.lastHomeQueryAt[device.deviceName] = Date.now();
      }
      return true;
    }

    if (device.data.state == "connected") {
      // 本地 WS/BLE 直连不经过 Broker 缓存，低功耗策略只适用于云端 MQTT 链路
      const request = this.buildDeviceStateRequest(scope);
      this.traceDeviceProbe('device-state-probe-tx', device, {
        scope,
        request,
        requestAttempt,
        transport: 'local'
      });
      this.sendData(device, request);
      if (scope === 'control') {
        this.lastControlQueryAt[device.deviceName] = Date.now();
      } else {
        this.lastHomeQueryAt[device.deviceName] = Date.now();
      }
      return true;
    }
    return false;
  }

  // 查询实时数据
  queryRealtimeData(device) {
    if (!this.isAppForeground()) return;
    let realtimeKeys = device.data['layouterData'].rt;
    if (typeof realtimeKeys == 'undefined') return
    if (realtimeKeys.length > 0)
      this.sendData(device, JSON.stringify({ "rt": realtimeKeys }));
  }

  requestLocalTlvHistory(
    device: BlinkerDevice,
    limit: number = 256,
    range: LocalTlvHistoryRange = {}
  ): Promise<boolean> {
    return this.requestTlvHistory('local', device, limit, range);
  }

  requestCloudTlvHistory(
    device: BlinkerDevice,
    limit: number = 256,
    range: LocalTlvHistoryRange = {}
  ): Promise<boolean> {
    return this.requestTlvHistory('cloud', device, limit, range);
  }

  private requestTlvHistory(
    source: TlvHistorySource,
    device: BlinkerDevice,
    limit: number = 256,
    range: LocalTlvHistoryRange = {}
  ): Promise<boolean> {
    if (this.demo.enabled) return Promise.resolve(false);
    if (!device || !this.isAppForeground()) return Promise.resolve(false);

    const requestedLimit = Math.max(1, Math.min(50000, Math.round(Number(limit) || 256)));
    const fromSec = Math.max(0, Math.round(Number(range?.fromSec) || 0));
    const toSec = Math.max(fromSec, Math.round(Number(range?.toSec) || 0));
    const dataKey = String(range?.dataKey || '').trim();
    const deviceName = device.deviceName;
    const requestBook = source === 'cloud'
      ? this.cloudHistoryRequests
      : this.localHistoryRequests;
    const activeRequest = requestBook[deviceName];
    if (activeRequest
      && activeRequest.limit >= requestedLimit
      && activeRequest.fromSec === fromSec
      && activeRequest.toSec === toSec
      && activeRequest.dataKey === dataKey) {
      this.pushAppDebug('info', `${source}-history-request-coalesced`, deviceName, {
        deviceName,
        requestedLimit,
        activeLimit: activeRequest.limit
      });
      return activeRequest.promise;
    }

    const promise = activeRequest
      ? activeRequest.promise
        .catch(() => false)
        .then(() => this.performTlvHistoryRequest(source, device, requestedLimit, fromSec, toSec, dataKey))
      : this.performTlvHistoryRequest(source, device, requestedLimit, fromSec, toSec, dataKey);
    const request = { limit: requestedLimit, fromSec, toSec, dataKey, promise };
    requestBook[deviceName] = request;
    promise.finally(() => {
      if (requestBook[deviceName] === request) {
        delete requestBook[deviceName];
      }
    });
    return promise;
  }

  private async performTlvHistoryRequest(
    source: TlvHistorySource,
    device: BlinkerDevice,
    requestedLimit: number,
    fromSec: number,
    toSec: number,
    dataKey: string
  ): Promise<boolean> {
    const requestAt = Date.now();
    const requestId = `${requestAt.toString(36)}${Math.floor(Math.random() * 1000).toString(36)}`;
    const historyKey = source === 'cloud' ? 'cloudTlvHistory' : 'localTlvHistory';
    const controlType = source === 'cloud' ? 'ch' : 'lh';
    device.data = device.data || {};
    device.data[historyKey] = {
      ...(device.data[historyKey] || {}),
      records: [],
      loading: true,
      requestId,
      requestToken: this.deviceProtocolService.getLocalHistoryRequestToken(requestId),
      requestedSchemaId: 0,
      requestedLimit,
      requestedFromSec: fromSec,
      requestedToSec: toSec,
      requestedDataKey: dataKey,
      requestedAt: requestAt,
      requestStartedAt: requestAt,
      updatedAt: requestAt,
      timeoutAt: 0,
      failureReason: '',
      pageIndex: 0,
      pagesCompleted: 0,
      nextCursor: 0,
      remaining: 0,
      more: false,
      batchPackets: 0,
      batchBytes: 0,
      controlResponseBytes: 0,
      schemaResponseBytes: 0,
      txPayloadBytes: 0,
      schemaRefreshPending: true,
      schemaRefreshStartedAt: requestAt,
      schemaRefreshCompletedAt: 0,
      schemaRefreshMs: 0
    };
    device.subject?.next({ key: 'loaded' });

    const refreshedSchema = await this.refreshSchemaBeforeHistory(device, historyKey, requestId);
    if (!refreshedSchema) return false;
    const requestedSchemaId = Number(refreshedSchema.schemaId || 0);
    const refreshedHistory = device.data?.[historyKey];
    if (!refreshedHistory || refreshedHistory.requestId !== requestId) return false;
    refreshedHistory.requestedSchemaId = requestedSchemaId;
    refreshedHistory.updatedAt = Date.now();
    device.subject?.next({ key: 'loaded' });

    let cursor = 0;
    let remaining = 0;
    let pageIndex = 0;
    while ((device.data?.[historyKey]?.records?.length || 0) < requestedLimit) {
      const history = device.data[historyKey];
      pageIndex++;
      const recordsNeeded = requestedLimit - (history.records?.length || 0);
      const pageLimit = Math.max(
        1,
        Math.min(512, recordsNeeded, remaining > 0 ? remaining : recordsNeeded)
      );
      const pageStartedAt = Date.now();

      history.loading = true;
      history.pageIndex = pageIndex;
      history.pageRequestedAt = pageStartedAt;
      history.doneAt = 0;
      history.timeoutAt = 0;
      history.failureReason = '';
      history.updatedAt = pageStartedAt;
      device.subject?.next({ key: 'loaded' });

      const control: any = {
        t: controlType,
        cmd: 'dump',
        rid: requestId,
        limit: pageLimit,
        maxFrameBytes: 256
      };
      if (requestedSchemaId > 0) control.sid = requestedSchemaId;
      if (fromSec > 0) control.from = fromSec;
      if (toSec > 0) control.to = toSec;
      if (dataKey) control.key = dataKey;
      if (cursor > 0) {
        control.cur = cursor;
        control.rem = remaining;
      }

      this.pushAppDebug('info', `${source}-history-page-request`, device.deviceName, {
        deviceName: device.deviceName,
        requestId,
        page: pageIndex,
        limit: pageLimit,
        cursor,
        remaining,
        fromSec,
        toSec,
        dataKey
      });
      // Local history is an MQTT control flow even when LAN discovery is active.
      this.pubMessage(device, JSON.stringify({ c: control }), 'mqtt', {
        trackFeedback: false,
        onPublished: payloadBytes => {
          const current = device.data?.[historyKey];
          if (current?.requestId !== requestId) return;
          current.txPayloadBytes = Number(current.txPayloadBytes || 0) + payloadBytes;
        }
      });

      const pageDone = await this.waitForTlvHistoryPage(
        source,
        device,
        requestId,
        pageStartedAt,
        pageLimit,
        pageIndex
      );
      if (!pageDone) {
        return false;
      }

      const completedHistory = device.data?.[historyKey];
      const nextCursor = Number(completedHistory?.nextCursor || 0);
      remaining = Math.max(0, Number(completedHistory?.remaining || 0));
      const hasMore = completedHistory?.more === true && remaining > 0;
      if (!hasMore || nextCursor <= 0) {
        break;
      }
      if (cursor > 0 && nextCursor === cursor) {
        completedHistory.failureReason = 'cursor-stalled';
        this.pushAppDebug('warn', `${source}-history-cursor-stalled`, device.deviceName, {
          deviceName: device.deviceName,
          requestId,
          page: pageIndex,
          cursor
        });
        return false;
      }
      cursor = nextCursor;
    }

    const completedHistory = device.data?.[historyKey];
    this.pushAppDebug('info', `${source}-history-complete`, device.deviceName, {
      deviceName: device.deviceName,
      requestId,
      pages: completedHistory?.pagesCompleted || pageIndex,
      records: completedHistory?.records?.length || 0,
      requestedLimit,
      fromSec,
      toSec,
      dataKey
    });
    return true;
  }

  private async refreshSchemaBeforeHistory(
    device: BlinkerDevice,
    historyKey: 'localTlvHistory' | 'cloudTlvHistory',
    requestId: string
  ): Promise<DeviceSchema | null> {
    const history = device.data?.[historyKey];
    if (!history || history.requestId !== requestId) return null;

    const alias = Number(device?.config?.alias);
    if (!Number.isInteger(alias) || alias <= 0 || alias > 255) {
      history.loading = false;
      history.schemaRefreshPending = false;
      history.failureReason = 'alias-unavailable';
      history.updatedAt = Date.now();
      device.subject?.next({ key: 'loaded' });
      return null;
    }

    const preferredBroker = this.resolveDeviceBroker(device);
    const broker = preferredBroker?.connected?.value && preferredBroker?.client?.connected
      ? preferredBroker
      : this.brokerDataList
        .map(key => this.brokerDataDict[key])
        .find(item => item?.connected?.value && item?.client?.connected);
    if (!broker) {
      history.loading = false;
      history.schemaRefreshPending = false;
      history.failureReason = 'broker-offline';
      history.updatedAt = Date.now();
      device.subject?.next({ key: 'loaded' });
      return null;
    }

    const revisionBefore = this.deviceProtocolService.getSchemaRevision(device);
    const payload = this.deviceProtocolService.buildAccountDeviceControlRefreshRequest(alias);
    history.txPayloadBytes = Number(history.txPayloadBytes || 0) + payload.length;
    this.trafficStatistics.recordMqttPublish({
      direction: 'tx',
      topic: broker.topic.send,
      payload,
      protocol: 'tlv',
      restoredJson: { get: 'schema', alias },
      equivalentJson: { get: 'schema', alias },
      category: 'schema',
      deviceName: device.deviceName,
      secure: this.isSecureMqttBroker(broker)
    });
    this.pushAppDebug('info', 'mqtt-history-schema-refresh', device.deviceName, {
      deviceName: device.deviceName,
      alias,
      bytes: payload.length
    });
    try {
      broker.client.publish(broker.topic.send, payload, { qos: 0 });
    } catch (error) {
      history.loading = false;
      history.schemaRefreshPending = false;
      history.failureReason = 'broker-offline';
      history.updatedAt = Date.now();
      device.subject?.next({ key: 'loaded' });
      return null;
    }

    const timeoutAt = Date.now() + 5000;
    while (Date.now() < timeoutAt) {
      await new Promise(resolve => setTimeout(resolve, 50));
      const current = device.data?.[historyKey];
      if (!current || current.requestId !== requestId) return null;
      if (this.deviceProtocolService.getSchemaRevision(device) > revisionBefore) {
        const schema = this.deviceProtocolService.getCachedSchema(device);
        if (schema?.schemaId) return schema;
      }
    }

    const current = device.data?.[historyKey];
    if (current?.requestId === requestId) {
      current.loading = false;
      current.schemaRefreshPending = false;
      current.failureReason = 'schema-unavailable';
      current.timeoutAt = Date.now();
      current.updatedAt = current.timeoutAt;
      device.subject?.next({ key: 'loaded' });
    }
    return null;
  }

  private waitForTlvHistoryPage(
    source: TlvHistorySource,
    device: BlinkerDevice,
    requestId: string,
    pageStartedAt: number,
    requestedPageLimit: number,
    pageIndex: number
  ): Promise<boolean> {
    return new Promise(resolve => {
      const startedAt = Date.now();
      const timeoutMs = Math.max(8000, Math.min(60000, 5000 + requestedPageLimit * 35));
      const historyKey = source === 'cloud' ? 'cloudTlvHistory' : 'localTlvHistory';
      const timer = setInterval(() => {
        const history = device.data?.[historyKey];
        const cancelled = history && history.requestId !== requestId;
        const done = history
          && history.requestId === requestId
          && history.loading === false
          && Number(history.doneAt || 0) >= pageStartedAt;
        const failed = !!history?.failureReason;
        const timeout = Date.now() - startedAt > timeoutMs;

        if (!cancelled && !done && !failed && !timeout) return;

        clearInterval(timer);
        if (cancelled) {
          resolve(false);
          return;
        }
        if (failed) {
          if (history && history.requestId === requestId) {
            history.loading = false;
            history.updatedAt = Date.now();
            device.subject?.next({ key: 'loaded' });
          }
          this.pushAppDebug('warn', `${source}-history-page-failed`, device.deviceName, {
            deviceName: device.deviceName,
            requestId,
            page: pageIndex,
            reason: history?.failureReason
          });
        } else if (!done && timeout) {
          if (history && history.requestId === requestId) {
            history.loading = false;
            history.timeoutAt = Date.now();
            history.failureReason = 'timeout';
            history.updatedAt = history.timeoutAt;
            device.subject?.next({ key: 'loaded' });
          }
          this.pushAppDebug('warn', `${source}-history-timeout`, device.deviceName, {
            deviceName: device.deviceName,
            requestId,
            page: pageIndex,
            timeoutMs
          });
        } else {
          this.pushAppDebug('info', `${source}-history-page-complete`, device.deviceName, {
            deviceName: device.deviceName,
            requestId,
            page: pageIndex,
            records: history?.records?.length || 0,
            remaining: history?.remaining || 0
          });
        }
        resolve(!!done && !failed);
      }, 200);
    });
  }

  queryDevices(
    scope: DeviceQueryScope = 'home',
    homeBatchStartedAt = 0
  ): number {
    if (scope === 'home') {
      return this.queryAccountSnapshot(homeBatchStartedAt) ? 0 : 1;
    }
    let pending = 0;
    try {
      for (let deviceName in this.deviceDataDict) {
        const device = this.deviceDataDict[deviceName];
        if (!this.queryDevice(
          device,
          scope,
          homeBatchStartedAt
        )) {
          pending++;
        }
      }
    } catch (error) {
      console.warn(error);
    }
    return pending;
  }

  private shouldQueryHomeDevice(device: BlinkerDevice): boolean {
    if (!device) return false;
    if (device.config?.mode === 'ble') {
      return this.islocalDevice(device);
    }
    if (this.islocalDevice(device)) return true;

    const status = this.ensureOnlineStatus(device);
    return status.mqttOnline === true || this.hasRecentData(device);
  }

  connectDeviceTimer;
  connectDevice(device: any, mode: string = "show"): Promise<boolean> {
    if (this.demo.enabled) return Promise.resolve(this.demo.markOnline(device, true));
    return new Promise<boolean>(async (resolve, reject) => {
      if (!this.plt.is('cordova')) return resolve(false);
      this.connectDeviceTimer = setTimeout(() => {
        if (mode == "show")
          this.noticeService.showToast('timeoutConnect')
        this.disconnectDevice(device);
        return resolve(false);
      }, 6000);
      if (device.data.state != "disconnected") device.data.state = "disconnected";
      if (device.config.mode == "ble") {
        if (! await this.permissionService.CheckBleAvailability()) return resolve(false);
        if (mode == "show")
          await this.noticeService.showLoading('connect')
        let result = await this.connectBleDevice(device)
        return resolve(result);
      }
    })
  }

  disconnectDevice(device) {
    if (this.demo.enabled) return;
    if (!this.plt.is('cordova')) return;
    window.clearTimeout(this.connectDeviceTimer);
    this.noticeService.hideLoading();
    if (device.config.mode == "ble") {
      this.disconnectBleDevice(device);
    }
  }

  sendTimerList = {};
  fullMqttDateList = {};

  sendData(device, data, options: DeviceSendOptions = {}): boolean {
    if (this.demo.enabled) return this.echoDemoCommand(device, data);
    const unregisteredKeys = this.getUnregisteredLayouterKeys(device, data);
    if (unregisteredKeys.length > 0) {
      const names = unregisteredKeys.map(key => `“${key}”`).join('、');
      const message = unregisteredKeys.length === 1
        ? `设备端未注册此组件键名${names}`
        : `设备端未注册这些组件键名：${names}`;
      this.send2debug(device, 'unknown', `[未发送] ${message}`);
      this.pushAppDebug('warn', 'unregistered-widget-blocked', message, {
        deviceName: device?.deviceName,
        keys: unregisteredKeys
      });
      return false;
    }

    // A user command is more useful than a periodic full-state probe. Move the
    // next probe forward immediately so get=state cannot overtake queued
    // button, RGB, slider, or realtime joystick traffic. A real reply starts
    // the interval again in trackDeviceDataReceived().
    this.postponeDeviceStateProbe(device);

    // Cloud MQTT batches ordinary widget changes; realtime controls use their own lane.
    if (device.config.mode == "mqtt") {
      if (isJson(data)) {
        if (options.realtime) {
          if (typeof this.realtimeMqttDataList[device.deviceName] == 'undefined') {
            this.realtimeMqttDataList[device.deviceName] = '';
          }
          const queued = this.realtimeMqttDataList[device.deviceName] == ''
            ? {}
            : JSON.parse(this.realtimeMqttDataList[device.deviceName]);
          const next = JSON.parse(data);
          this.realtimeMqttDataList[device.deviceName] = JSON.stringify(
            Object.assign(queued, next)
          );
          this.scheduleRealtimeMqttSend(device);
          return true;
        }
        const deviceInLocal = this.isLocalWebSocketWritable(device);
        if (!deviceInLocal) {
          const message = JSON.parse(data);
          this.cloudMqttSendWindow.push(
            device.deviceName,
            message,
            payload => {
              // Resolve retries at the actual publish boundary. A device ACK
              // may arrive while this payload is waiting in the 1.5 s merge
              // window; copying retries when the click is queued would keep a
              // stale, already-confirmed key in the trailing packet.
              const outgoing = this.mergePendingRetryIntoNextCommand(device, payload);
              this.pubMessage(
                device,
                typeof outgoing === 'string' ? outgoing : JSON.stringify(outgoing)
              );
            }
          );
          return true;
        }

        data = this.mergePendingRetryIntoNextCommand(device, data);
        if (typeof this.fullMqttDateList[device.deviceName] == 'undefined') this.fullMqttDateList[device.deviceName] = '';
        let ob = this.fullMqttDateList[device.deviceName] == '' ? {} : JSON.parse(this.fullMqttDateList[device.deviceName]);
        let ob2 = JSON.parse(data)
        this.fullMqttDateList[device.deviceName] = JSON.stringify(Object.assign(ob, ob2))
        this.scheduleQueuedMqttSend(device);
      } else {
        const outgoing = options.realtime
          ? data
          : this.mergePendingRetryIntoNextCommand(device, data);
        this.pubMessage(device, outgoing);
      }
      return true;
    }
    if (!this.plt.is('cordova')) return false;
    if (typeof data == 'string') {
      if (data[data.length - 1] != '\n') data = data + '\n';
    }
    if (device.data.state != 'disconnected') {
      if (device.config.mode == "ble") {
        this.send2ble(device, data);
        return true;
      }
    }
    return false;
  }

  //鎼滅储骞惰繛鎺ュ埌鎸囧畾ble璁惧
  lastbuf = new Uint8Array(10240);
  lastbufcnt = 0;
  bleUUID = null;

  connectBleDevice(device): Promise<boolean> {
    if (this.demo.enabled) return Promise.resolve(this.demo.markOnline(device, true));
    return new Promise<boolean>((resolve, reject) => {
      // this.noticeService.showLoading('connect');
      if (this.bleUUID != null)
        this.ble.disconnect(this.bleUUID);
      this.ble.startScan([]).subscribe(result => {
        if (this.plt.is('android') || (typeof (result.advertising.kCBAdvDataManufacturerData) != 'undefined')) {
          if (deviceName2id(device.deviceName) == mac2name(result)) {
            this.ble.stopScan();
            window.clearTimeout(this.connectDeviceTimer);
            this.ble.connect(result.id).subscribe(async data => {
              this.bleUUID = result.id;
              await this.noticeService.hideLoading();
              if (device.data.state != "connected") device.data.state = "connected";
              this.lastbuf.fill(0);
              this.lastbufcnt = 0;
              this.ble.startNotification(result.id, 'FFE0', 'FFE1').subscribe(buffer => {
                let buftmp = new Uint8Array(buffer[0]);
                this.lastbuf.set(buftmp, this.lastbufcnt);
                this.lastbufcnt += buftmp.length;
                while (this.lastbuf.indexOf(10) > -1) {//鎵惧埌/n锛岃浆瀛楃涓插悗娴嬭瘯鏄惁鑳借浆json
                  let index = this.lastbuf.indexOf(10);
                  let fullMessage = transcoding(this.lastbuf);
                  let message = {};
                  message["fromDevice"] = device.deviceName;
                  if (fullMessage.indexOf('{') > -1) {
                    try {
                      message["data"] = JSON.parse(fullMessage);
                    }
                    catch (e) {
                      message["data"] = fullMessage;
                    }
                  }
                  else message["data"] = fullMessage;
                  // console.log(message)
                  this.processMessage(message);
                  let slicetmp = this.lastbuf.slice(index + 1, this.lastbufcnt);
                  this.lastbuf.fill(0);
                  this.lastbuf.set(slicetmp);
                  this.lastbufcnt -= index + 1;
                }
              });
              return resolve(true);
            },
              error => {
                this.bleUUID = null;
                if (device.data.state != "disconnected") device.data.state = "disconnected";
                console.log(error);
                return resolve(false);
              }
            );
          }
        }
      },
        error => {
          console.log(error);
          if (error == 'Location Services are disabled') {
            this.noticeService.showAlert('bleNeedLocation');
          }
        }
      );
    })
  }

  async disconnectBleDevice(device) {
    if (this.demo.enabled) return;
    this.ble.stopScan();
    this.ble.stopStateNotifications();
    this.ble.disconnect(this.bleUUID);
    if (device.data.state != "disconnected") device.data.state = "disconnected";
    this.bleUUID = null;
    //娓呯┖缂撳瓨
    this.lastbuf.fill(0);
  }

  //鍙戦€乥le鏁版嵁
  lastSendTime = 0;
  send2ble(device, message: string) {
    if (this.demo.enabled) {
      this.echoDemoCommand(device, message);
      return;
    }
    if (this.plt.is('android')) {
      let t = this.lastSendTime - new Date().getTime();
      this.lastSendTime = new Date().getTime();
      if (t < 0) t = 0;
      let i = 0;
      for (i = 0; i < message.length; i += 20) {
        let tmp = message.slice(i, i + 20);
        let delay = i + t;
        setTimeout(() => {
          this.ble.writeWithoutResponse(this.bleUUID, 'ffe0', 'ffe1', str2ab(tmp))
        }, delay);
      }
      this.lastSendTime = this.lastSendTime + i + t;
    }
    else {
      this.ble.writeWithoutResponse(this.bleUUID, 'ffe0', 'ffe1', str2ab(message))
    }
    this.send2debug(device, 'send', message)
  }

  async isWifiAvailable() {
    if (await this.permissionService.CheckWifiAvailability()) {
      return true;
    } else {
      this.noticeService.showAlert('openWifi');
      return false;
    }
  }

  // 鎶婂彂閫佺殑鏁版嵁鏄剧ず鍒癲ebug缁勪欢
  send2debug(device, type, data) {
    this.pushAppDebug('info', `monitor-${type}`, device?.deviceName || '', {
      deviceName: device?.deviceName,
      type,
      data
    });
    if (this.debugService.enable)
      this.debugService.update({ deviceName: device.deviceName, type: type, data: data });
  }

  traceProtocolPayload(device, direction, payload: DecodedIncomingPayload) {
    if (!device || !payload) return;

    if (this.isProtocolErrorPayload(payload.data) && payload.data?.error?.code === 'TARGET_OFFLINE') {
      return;
    }

    if (payload.control) {
      return;
    }

    if (payload.protocol === 'tlv') {
      const label = direction === 'send' ? '[手机发送]' : '[设备反馈]';
      this.send2debug(device, direction, `${label} ${this.formatMonitorPayload(payload.data)}`);
      return;
    }

    if (typeof payload.raw === 'string') {
      const label = direction === 'send' ? '[手机发送]' : '[设备反馈]';
      this.send2debug(device, direction, `${label} ${payload.raw}`);
      return;
    }

    const label = direction === 'send' ? '[手机发送]' : '[设备反馈]';
    this.send2debug(device, direction, `${label} ${this.formatMonitorPayload(payload.data)}`);
  }

  private formatMonitorCommand(message: any) {
    if (typeof message === 'string') return message.trim();
    try {
      return JSON.stringify(message);
    } catch (error) {
      return String(message);
    }
  }

  private formatMonitorPayload(data: any) {
    try {
      return JSON.stringify(this.compactMonitorPayload(data, 0));
    } catch (error) {
      return String(data);
    }
  }

  private compactMonitorPayload(value: any, depth: number): any {
    if (Array.isArray(value)) {
      return value.map(item => this.compactMonitorPayload(item, depth + 1));
    }

    if (!value || typeof value !== 'object' || value instanceof Uint8Array) {
      return value;
    }

    const keys = Object.keys(value);
    if (depth > 0 && keys.length === 1 && this.isPrimaryMonitorProp(keys[0])) {
      return value[keys[0]];
    }

    const compacted = {};
    keys.forEach(key => {
      compacted[key] = this.compactMonitorPayload(value[key], depth + 1);
    });
    return compacted;
  }

  private isPrimaryMonitorProp(key: string) {
    return key === 'swi'
      || key === 'switch'
      || key === 'val'
      || key === 'value'
      || key === 'tex';
  }

  //saveDeviceConfig鍚庨渶瑕佽皟鐢╨oadConifg鏇存柊鏈湴鐨刢onfig
  saveDeviceConfig(device, deviceConfig) {
    if (this.demo.enabled) return Promise.resolve(this.demo.saveConfig(device, deviceConfig));
    if (!device) return Promise.resolve(false);
    device.config = device.config || {};
    device.data = device.data || {};
    const operationKey = this.getDeviceConfigOperationKey(device);
    this.deviceConfigWriteGuard.begin(operationKey);
    this.deviceConfigLoadGuard.invalidate(operationKey);

    const url = `${API.DEVICE.SAVE_CONFIG}/${device.deviceName}`;
    let wireConfig;
    try {
      wireConfig = prepareDeviceConfigForWire(deviceConfig);
    } catch (error) {
      console.error('prepare layouter wire config failed', error);
      return Promise.resolve(false);
    }
    const requestedLayouter = this.parseLayouterValue(deviceConfig?.layouter);
    return this.deviceConfigSaveQueue.run(operationKey, () => this.http
        .put(url, { config: wireConfig })
        .toPromise()
        .then(async response => {
          let data = JSON.parse(JSON.stringify(response));
          if (data.message == 1000) {
            if (device.config && data.detail && data.detail.config) {
              const restored = restoreDeviceConfigFromWire(data.detail.config);
              if (typeof requestedLayouter !== 'undefined') {
                restored.layouter = requestedLayouter == null ? 'null' : JSON.stringify(requestedLayouter);
                device.data['layouterData'] = requestedLayouter;
              }
              this.mergeDeviceConfigFromServer(device, restored);
              await this.cacheDeviceConfig(device, device.config);
            }
            return true;
          }
          return false;
        })
        .catch(error => this.handleError(error))
    );
  }

  async saveDeviceConfigLocal(device, deviceConfig) {
    if (this.demo.enabled) return this.demo.saveConfig(device, deviceConfig);
    if (!device) return false;
    const operationKey = this.getDeviceConfigOperationKey(device);
    this.deviceConfigWriteGuard.begin(operationKey);
    this.deviceConfigLoadGuard.invalidate(operationKey);
    device.config = device.config || {};
    device.data = device.data || {};

    const nextConfig = this.normalizeDeviceConfigBrokerValue({
      ...(device.config || {}),
      ...(deviceConfig || {})
    }, device.config?.broker);
    device.config = nextConfig;

    if (typeof deviceConfig?.layouter === 'string' && deviceConfig.layouter.length > 0) {
      try {
        device.data['layouterData'] = JSON.parse(deviceConfig.layouter);
      } catch (e) {
        console.error('layouter parse error', e);
      }
    }

    await this.cacheDeviceConfig(device, nextConfig);
    return true;
  }

  async loadDeviceConfig(device) {
    if (this.demo.enabled) {
      if (!device) return {};
      if (!device.config?.layouter && !device.data?.layouterData) {
        const cached = await this.storage.get(this.getDeviceConfigCacheKey(device)).catch(() => null)
          || await this.storage.get(this.getLegacyDeviceConfigCacheKey(device)).catch(() => null);
        if (cached) this.demo.saveConfig(device, restoreDeviceConfigFromWire(cached));
      }
      if (!device.config?.layouter && !device.data?.layouterData) {
        try {
          const response: any = await this.http.get(`${API.DEVICE.LOAD_CONFIG}/${device.deviceName}`, {
            headers: { 'X-Silent-Error': '1' }
          }).pipe(timeout(2000)).toPromise();
          if (response?.message === 1000) {
            this.demo.saveConfig(device, restoreDeviceConfigFromWire(response.detail?.config || {}));
          }
        } catch (_) { /* Existing in-memory settings remain usable offline. */ }
      }
      return device.config || {};
    }
    const operationKey = this.getDeviceConfigOperationKey(device);
    await this.deviceConfigSaveQueue.wait(operationKey);
    const loadKey = [
      String(this.uuid || 'anonymous'),
      String(device?.deviceName || 'unknown'),
      String(device?.config?.layouterRevision || 'unversioned')
    ].join(':');
    const activeLoad = this.deviceConfigLoads.get(loadKey);
    if (activeLoad) return activeLoad;

    const loadGeneration = this.deviceConfigLoadGuard.begin(operationKey);
    const writeGeneration = this.deviceConfigWriteGuard.current(operationKey);
    const load = this.loadDeviceConfigOnce(
      device,
      operationKey,
      loadGeneration,
      writeGeneration
    );
    this.deviceConfigLoads.set(loadKey, load);
    try {
      return await load;
    } finally {
      if (this.deviceConfigLoads.get(loadKey) === load) {
        this.deviceConfigLoads.delete(loadKey);
      }
    }
  }

  private async loadDeviceConfigOnce(
    device,
    operationKey: string,
    loadGeneration: number,
    writeGeneration: number
  ) {
    const cached = await this.readCachedDeviceConfig(device);
    const expectedRevision = String(device?.config?.layouterRevision || '');
    const result = await resolveRevisionedDeviceConfig({
      expectedRevision,
      cached,
      fetchRemote: async () => {
        const url = `${API.DEVICE.LOAD_CONFIG}/${device.deviceName}`;
        const response: any = await this.http.get(url).toPromise();
        const data = JSON.parse(JSON.stringify(response));
        if (data.message != 1000) throw new Error(`load device config failed: ${data.message}`);
        return restoreDeviceConfigFromWire(data.detail.config || {});
      },
      isCurrent: () => this.canApplyDeviceConfigLoad(operationKey, loadGeneration, writeGeneration)
    });

    if (result.source === 'cache') {
      const merged = this.normalizeDeviceConfigBrokerValue(
        { ...(cached || {}), ...(device?.config || {}), layouter: cached.layouter },
        device?.config?.broker
      );
      if (this.canApplyDeviceConfigLoad(operationKey, loadGeneration, writeGeneration)
        && device?.config) {
        this.mergeDeviceConfigFromServer(device, merged);
      }
      return merged;
    }

    if (result.source === 'remote') {
      const normalized = this.normalizeDeviceConfigBrokerValue(
        result.config,
        device?.config?.broker
      );
      if (device?.config) this.mergeDeviceConfigFromServer(device, normalized);
      await this.cacheDeviceConfig(device, normalized);
      return normalized;
    }
    if (result.source === 'superseded') return device?.config || cached || {};
    if (result.error) this.handleError(result.error);
    return result.config || {};
  }

  private canApplyDeviceConfigLoad(
    operationKey: string,
    loadGeneration: number,
    writeGeneration: number
  ): boolean {
    return this.deviceConfigLoadGuard.isCurrent(operationKey, loadGeneration)
      && this.deviceConfigWriteGuard.current(operationKey) === writeGeneration;
  }

  //璇诲彇璁惧Layouter閰嶇疆
  loadDeviceLayouter(device) {
    this.loadDeviceConfig(device).then(config => {
      if (config && typeof config.layouter === 'string' && config.layouter.length > 0) {
        device.config.layouter = config.layouter;
        try {
          device.data['layouterData'] = JSON.parse(config.layouter);
        } catch (e) {
          console.error('layouter parse error', e);
        }
      }
    })
  }

  async checkDeviceVersion(device): Promise<boolean> {
    if (this.demo.enabled) return false;
    if (!device?.data) return false;

    if (typeof device.data.version == 'undefined') {
      this.pubMessage(device, `{"get":"version"}`);
      await new Promise(resolve => setTimeout(resolve, 2500));
    }

    if (typeof device.data.version == 'undefined') {
      return false;
    }

    return this.checkDeviceNewVersion(device);
  }

  // 鏌ヨ璁惧鏈€鏂扮増鏈彿
  checkDeviceNewVersion(device): Promise<boolean> {
    if (this.demo.enabled) return Promise.resolve(false);
    if (typeof device.data.version == 'undefined') {
      console.log('no found version info');
      return Promise.resolve(false);
    }
    if (device.data.version != '0.0.0' && typeof device.data.newVersion == 'undefined')
      return this.http.get(API.DEVICE.NEW_VERSION, {
        params: {
          deviceName: device.deviceName,
          uuid: this.uuid,
          token: this.token
        }
      })
        .toPromise()
        .then(response => {
          let data = JSON.parse(JSON.stringify(response));
          if (data.message == 1000) {
            device.data['newVersion'] = data.detail.version
            if (device.data.newVersion == null) return false
            device.data['newVersionDescription'] = data.detail.description
            if (isNewerVersion(device.data.version, device.data.newVersion)) {
              device.data['hasNewVersion'] = true;
              return true;
            }
            return false
          } else
            return false;
        })
        .catch(error => {
          this.handleError(error);
          return false;
        });
    return Promise.resolve(false);
  }

  checkDeviceUpdate(device) {
    if (this.demo.enabled) return Promise.resolve(false);
    return this.http
      .get(API.DEVICE.OTA_STATE, {
        params: {
          deviceName: device.deviceName,
          uuid: this.uuid,
          token: this.token
        }
      })
      .toPromise()
      .then(response => {
        let data = JSON.parse(JSON.stringify(response));
        if (data.message == 1000)
          if (typeof data.detail.upgradeData.step != 'undefined')
            return data.detail.upgradeData.step;
      })
      .catch(this.handleError);
  }

  private getDeviceConfigCacheKey(device) {
    return getDeviceConfigCacheKey(
      this.uuid || 'anonymous',
      device?.deviceName || device?.id || ''
    );
  }

  private getDeviceConfigOperationKey(device) {
    return `${this.uuid || 'anonymous'}:${device?.deviceName || device?.id || 'unknown'}`;
  }

  private getLegacyDeviceConfigCacheKey(device) {
    return getLegacyDeviceConfigCacheKey(device?.deviceName || device?.id || '');
  }

  private async cacheDeviceConfig(device, config) {
    if (this.demo.enabled) return;
    if (!device) return;
    try {
      await this.storage.set(this.getDeviceConfigCacheKey(device), this.buildCachedConfig(config || {}));
    } catch (error) {
      console.warn('cache device config failed', device?.deviceName, error);
    }
  }

  private async readCachedDeviceConfig(device) {
    if (!device) return {};
    try {
      let cached = await this.storage.get(this.getDeviceConfigCacheKey(device));
      if (!cached) {
        cached = await this.storage.get(this.getLegacyDeviceConfigCacheKey(device));
        if (cached) {
          await this.storage.set(this.getDeviceConfigCacheKey(device), cached);
          await this.storage.remove(this.getLegacyDeviceConfigCacheKey(device));
        }
      }
      return restoreDeviceConfigFromWire(cached || {});
    } catch (error) {
      console.warn('read cached device config failed', device?.deviceName, error);
      return {};
    }
  }

  private buildCachedConfig(config) {
    try {
      const packed = prepareDeviceConfigForWire(config || {});
      // The cache may use a newer local codec than the server. Keep the
      // server revision so the next lightweight device list can validate it.
      if (config?.layouterRevision) {
        packed.layouterRevision = config.layouterRevision;
      }
      return packed;
    } catch (error) {
      console.warn('pack cached layouter failed', error);
      return { ...(config || {}) };
    }
  }

  private restoreCachedConfig(config) {
    return restoreDeviceConfigFromWire(config || {});
  }

  private parseLayouterValue(layouter) {
    if (typeof layouter === 'undefined') return undefined;
    if (layouter == null || layouter === '' || layouter === 'null') return null;
    if (typeof layouter === 'string') {
      try {
        return parseLayouterConfigText(layouter).data;
      } catch (error) {
        return undefined;
      }
    }
    if (typeof layouter === 'object') {
      return layouter;
    }
    return undefined;
  }

  handleError(error: any): boolean {
    console.error('An error occurred', error);
    return false;
  }

  private echoDemoCommand(device: BlinkerDevice, message: any): boolean {
    const accepted = this.demo.echo(device, message);
    this.send2debug(device, accepted ? 'receive' : 'unknown',
      `[DEMO ${accepted ? 'local echo' : 'not simulated'}] ${this.formatMonitorCommand(message)}`);
    return accepted;
  }
}
