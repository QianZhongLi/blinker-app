import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { API } from 'src/app/configs/api.config';
import { BlinkerDevice } from '../model/device.model';

const TLV_MAGIC = 0xaa;
const LOCAL_HISTORY_MAGIC_0 = 0xab;
const LOCAL_HISTORY_MAGIC_1 = 0x48;
const CLOUD_HISTORY_MAGIC_1 = 0x43;
const LOCAL_HISTORY_VERSION = 0x01;
const TLV_MODE_NORMAL = 0x02;
const TLV_MODE_REALTIME = 0x03;
const TLV_FIELD_LEGACY_JSON = 0xef;
const TLV_RESERVED_FIELD_MIN = TLV_FIELD_LEGACY_JSON;
const TLV_FIELD_GET = 0xf0;
const TLV_GET_OPCODES: Record<string, number> = {
  state: 0x01,
  snapshot: 0x02,
  full: 0x03,
  will: 0x04,
  status: 0x05
};
const TLV_FIELD_RT = 0xf1;
const TLV_FIELD_STATE = 0xf2;
const TLV_FIELD_SWITCH = 0xf3;
const TLV_FIELD_ONLINE_STATUS = 0xf7;
const TLV_FIELD_ACCOUNT_CONTROL_REQUEST = 0xf8;
const TLV_FIELD_ACCOUNT_ALIAS_MANIFEST = 0xf9;
const TLV_FIELD_ACCOUNT_ALIAS_CHUNK = 0xfa;
const TLV_FIELD_ACCOUNT_KNOWN_VERSIONS = 0xfb;
const TLV_FIELD_ACCOUNT_SNAPSHOT = 0xfc;
const TLV_FIELD_SERVER_TIME = 0xfd;
const TLV_FIELD_CACHE_TIME = 0xfe;
const TLV_FIELD_COMMAND_SEQUENCE = 0xff;
const TLV_TYPE_BOOL_PACK = 0x08;
const GRID_COLS = 8;
const MAX_WIDGET_ROWS = 8;
const MAX_GRID_ROWS = 200;
const MISSING_SCHEMA_COOLDOWN_MS = 15000;

/*
 * MQTT TLV schema/control short-code map.
 *
 * Compact control root:
 * - c: control wrapper, t: control type ("s" = schema, "a" = alias), v: version,
 *   sid: schemaId, a: alias, f: field tuple list.
 *
 * Field tuple:
 * [fieldId, widgetKey, propCode, widgetCode, valueType, unitOrLength?]
 *
 * propCode expands to Layouter2/old-library property keys:
 * - s=swi, v=val, t=tex, n=tex1, i=ico, c=clr, o=con, q=tco, u=uni
 * - x/y=joystick axis, r/g/b/w=RGB/RGBW channel, $=$value for attachVar scalar values
 * - 0..127=attachArray element index; equal widget keys are restored as one JSON array
 *
 * widgetCode expands to APP widgets:
 * - b=button/switch, s=range/slider, n=number, t=text, j=joystick, c=color/RGB
 * - r is parsed as an old range/slider alias, but newly generated slider keys use s1/s2...
 *
 * valueType:
 * - S=string, c=char/int8/byte, h=int16, I=int32, F=float32, D=float64, B=bool, X=bytes
 *
 * Binary transport-only type:
 * - 0x08 BOOL_PACK: [count][bitset], fieldId is the first consecutive bool field.
 *
 * Wire TODO: ID-only values and realtime ordered arrays stay disabled until
 * marker/profile, session version, field order, and exact array length are
 * frozen across device, Broker, and APP. The typed v1 decoder must not infer
 * either profile from payload length.
 *
 * The matching design note lives at 3输出文档/双向Schema设计.md.
 */

interface TlvEntry {
  fieldId: number;
  type: number;
  value: any;
}

interface DecodedTlvPayload {
  mode: number;
  alias: number | null;
  schemaId: number;
  entries: TlvEntry[];
}

interface DecodedTlvCandidate {
  frameType: 'forwarded' | 'direct';
  decoded: DecodedTlvPayload;
}

type TlvSchemaRejectReason =
  | 'schema-missing'
  | 'schema-session-mismatch'
  | 'unknown-field-id'
  | 'schema-field-mapping-invalid'
  | 'schema-type-mismatch';

interface PendingSchemaRefresh {
  reason: TlvSchemaRejectReason;
  receivedSchemaId: number;
  expectedSchemaId: number | null;
  fieldId?: number;
  rejectedAt: number;
  requestedAt: number;
}

export interface DeviceSchemaProperty {
  id: number;
  name: string;
  type: string;
  widgetKey?: string;
  propKey?: string;
  widgetType?: string;
  arrayIndex?: number;
  unit?: string;
  min?: number;
  max?: number;
  alias?: string | number;
  label?: string;
}

export interface DeviceSchema {
  schemaId: number;
  version: number;
  deviceId?: string;
  gatewayId?: string;
  properties: DeviceSchemaProperty[];
}

export interface WidgetRecommendation {
  id: string;
  key: string;
  fieldName: string;
  title: string;
  reason: string;
  widgets: any[];
}

export interface RecommendedWidgetPlacement {
  recommendationId: string;
  variantIndex?: number;
  widget?: any;
}

export interface RecommendedWidgetPlacementOptions {
  awaitRelease?: boolean;
  pointerId?: number;
  pointerType?: string;
  pointerOffset?: { x: number; y: number };
  returnUrl?: string;
}

export interface DecodedIncomingPayload {
  protocol: 'json' | 'tlv';
  data: any;
  raw: any;
  message?: any;
  control?: boolean;
  sourceDeviceName?: string | null;
  schema?: DeviceSchema | null;
  schemaId?: number;
  mode?: number;
  alias?: number | null;
  cached?: boolean;
  publishedAt?: number;
  commandSequence?: number;
}

export interface AccountSnapshotResult {
  version: number;
  onlineAliases: number[];
  forwardedAliases: number[];
  authedAliases: number[];
}

export interface AccountAliasManifest {
  version: number;
  deviceCount: number;
}

export interface AccountAliasMapChunk {
  version: number;
  chunkIndex: number;
  chunkCount: number;
  items: Array<{ alias: number; deviceName: string }>;
}

export interface DeviceDataFieldPolicy {
  mode?: 'realtime' | 'normal' | 'storage';
  realtime?: boolean;
  storage?: boolean;
  storageTarget?: 'local' | 'cloud' | 'both';
}

export interface DeviceDataSchemaConfig {
  schemaId: number | null;
  schemaVersion: number | null;
  updatedAt: number;
  policy?: 'full' | 'change-only' | 'delta';
  intervals?: {
    storage: number;
    normal: number;
    realtime: number;
  };
  fullSnapshotMs?: number;
  appPollMs?: number;
  fields: Record<string, DeviceDataFieldPolicy>;
}

export interface DeviceDataConfigRow {
  name: string;
  label: string;
  value: string;
  unit: string;
  type: string;
  widgetType?: string;
  widgetKey?: string;
  propKey?: string;
  mode: 'realtime' | 'normal' | 'storage';
  realtime: boolean;
  storage: boolean;
  storageTarget?: 'local' | 'cloud' | 'both';
}

export interface DeviceLocalTlvHistoryRecord {
  timestamp?: number | string;
  tsSec?: number;
  mode?: number;
  schemaId?: number;
  payloadHex?: string;
  seq?: number;
  page?: number;
}

export interface DeviceSchemaDebugRow {
  id: string;
  key: string;
  prop: string;
  widget: string;
  type: string;
  unit: string;
}

export interface DeviceControlDebugRow {
  label: string;
  value: string;
}

export interface DeviceSchemaDiffRow {
  side: string;
  field: string;
  detail: string;
}

export interface DeviceDataIntervalConfig {
  storageSec: number;
  normalSec: number;
  realtimeSec: number;
  fullSnapshotSec: number;
  pollSec: number;
  policy: 'full' | 'change-only' | 'delta';
}

export type DeviceDataViewMode = 'visual' | 'pretty' | 'compact';

@Injectable({
  providedIn: 'root'
})
export class DeviceProtocolService {
  private pendingWidgetPlacements = new Map<string, {
    placements: RecommendedWidgetPlacement[];
    placementId: string;
    awaitRelease: boolean;
    released: boolean;
    consumed: boolean;
    pointerId?: number;
    pointerType?: string;
    pointerOffset?: { x: number; y: number };
    returnUrl?: string;
    previewWidgets?: any[];
  }>();
  private schemaCache = new Map<string, DeviceSchema | null>();
  private schemaRevision = new Map<string, number>();
  private missingSchemaAt = new Map<string, number>();
  private pendingSchemaRefresh = new Map<string, PendingSchemaRefresh>();
  private autoSaveTimers: Record<string, number> = {};
  private readonly textDecoder = new TextDecoder('utf-8');
  private readonly textEncoder = new TextEncoder();
  private readonly appToDeviceTlvEnabled = true;
  private readonly appTimeSyncIntervalMs = 60000;
  private readonly schemaStoragePrefix = 'blinker.tlvSchema.v1.';
  private readonly controlStoragePrefix = 'blinker.tlvControl.v1.';
  private appTimeSyncLastSent: { [deviceName: string]: number } = {};

  private readonly defaultLayouter = {
    version: '2.0.0',
    config: {
      headerColor: 'transparent',
      headerStyle: 'dark',
      background: {
        img: 'assets/img/headerbg.jpg',
        isFull: false
      }
    },
    dashboard: [],
    actions: [],
    triggers: [],
    rt: []
  };

  constructor(
    private http: HttpClient
  ) { }

  async prepareDevice(device: BlinkerDevice, force = false): Promise<DeviceSchema | null> {
    const schema = this.getCachedSchema(device);
    if (schema) {
      this.ensureAutoWidgets(device, schema);
    }
    return schema;
  }

  getCachedSchema(deviceOrName: BlinkerDevice | string): DeviceSchema | null {
    const deviceName = this.getDeviceName(deviceOrName);
    if (!deviceName) return null;

    if (typeof deviceOrName !== 'string' && deviceOrName?.data?.tlvSchema) {
      return this.schemaBelongsToDevice(deviceOrName, deviceOrName.data.tlvSchema)
        ? deviceOrName.data.tlvSchema
        : null;
    }

    let cached = this.schemaCache.get(deviceName) || null;
    if (!cached) {
      cached = this.loadPersistedSchema(deviceName);
      if (cached) this.schemaCache.set(deviceName, cached);
    }
    return typeof deviceOrName === 'string' || !cached || this.schemaBelongsToDevice(deviceOrName, cached)
      ? cached
      : null;
  }

  supportsCommandSequence(deviceOrName: BlinkerDevice | string): boolean {
    return Number(this.getCachedSchema(deviceOrName)?.version || 0) >= 3;
  }

  private storageKey(prefix: string, deviceName: string): string {
    return `${prefix}${encodeURIComponent(deviceName)}`;
  }

  private loadPersistedSchema(deviceName: string): DeviceSchema | null {
    try {
      const raw = localStorage.getItem(this.storageKey(this.schemaStoragePrefix, deviceName));
      if (!raw) return null;
      const schema = this.normalizeSchema(JSON.parse(raw));
      if (!schema) return null;
      if (schema.deviceId && schema.deviceId !== deviceName) return null;
      return schema;
    } catch (_error) {
      return null;
    }
  }

  private persistSchema(deviceName: string, schema: DeviceSchema): void {
    try {
      localStorage.setItem(
        this.storageKey(this.schemaStoragePrefix, deviceName),
        JSON.stringify(schema)
      );
    } catch (_error) {
      // A full browser cache must not break live MQTT decoding.
    }
  }

  private loadPersistedControl(deviceName: string): any | null {
    try {
      const raw = localStorage.getItem(this.storageKey(this.controlStoragePrefix, deviceName));
      return raw ? JSON.parse(raw) : null;
    } catch (_error) {
      return null;
    }
  }

  private persistControl(deviceName: string, control: any): void {
    if (!control || typeof control !== 'object') return;
    try {
      localStorage.setItem(
        this.storageKey(this.controlStoragePrefix, deviceName),
        JSON.stringify(control)
      );
    } catch (_error) {
      // Control persistence is an optimization, not a send-path dependency.
    }
  }

  getUnregisteredWidgetKeys(device: BlinkerDevice, widgetKeys: string[]): string[] {
    const schema = this.getCachedSchema(device);
    if (!schema?.properties?.length || !Array.isArray(widgetKeys)) {
      return [];
    }

    const reservedKeys = new Set([
      'get',
      'rt',
      'set',
      'c',
      'tlv',
      'serverTime'
    ]);
    const registeredKeys = new Set<string>();
    schema.properties.forEach(property => {
      const name = String(property?.name || '').trim();
      const widgetKey = String(property?.widgetKey || '').trim();
      if (widgetKey) registeredKeys.add(widgetKey);
      if (name) {
        registeredKeys.add(name);
        registeredKeys.add(name.split('.')[0]);
      }
    });

    return Array.from(new Set(
      widgetKeys
        .map(key => String(key || '').trim())
        .filter(key =>
          key.length > 0
          && !reservedKeys.has(key)
          && !registeredKeys.has(key)
        )
    ));
  }

  async fetchSchema(device: BlinkerDevice, force = false): Promise<DeviceSchema | null> {
    const deviceName = this.getDeviceName(device);
    if (!deviceName) return null;

    if (force) {
      this.schemaCache.delete(deviceName);
      this.missingSchemaAt.delete(deviceName);
    }

    const cached = this.getCachedSchema(device);
    if (!force && cached) {
      return cached;
    }

    // Schema/control sync is MQTT-only now. Missing schemas are cooled down here
    // so TLV decode does not accidentally revive the old HTTP schema polling path.
    const missingAt = this.missingSchemaAt.get(deviceName) || 0;
    if (!force && missingAt > 0 && (Date.now() - missingAt) < MISSING_SCHEMA_COOLDOWN_MS) {
      return null;
    }

    this.schemaCache.set(deviceName, null);
    this.missingSchemaAt.set(deviceName, Date.now());
    return null;
  }

  async decodeIncomingMessage(device: BlinkerDevice, message: any): Promise<DecodedIncomingPayload | null> {
    const bytes = this.toUint8Array(message);
    if (bytes && this.getHistoryBatchKind(bytes)) {
      return this.decodeLocalHistoryBatch(device, bytes);
    }
    if (bytes && bytes.length > 0 && bytes[0] === TLV_MAGIC) {
      return this.decodeIncomingTlv(device, bytes);
    }

    const text = this.toText(message);
    if (!text) return null;

    try {
      const parsed = JSON.parse(text);
      if (this.isMqttControlMessage(parsed)) {
        const extractedSchema = this.extractSchemaFromControl(parsed);
        const schema = extractedSchema && this.schemaBelongsToDevice(device, extractedSchema)
          ? extractedSchema
          : null;
        if (schema) {
          this.cacheSchema(device, schema);
          this.ensureAutoWidgets(device, schema);
        }
        this.applyMqttControlToDevice(device, parsed, schema, this.textEncoder.encode(text).length);
        return {
          protocol: 'json',
          data: parsed,
          raw: parsed,
          message: parsed,
          control: true,
          sourceDeviceName: typeof parsed?.fromDevice === 'string' ? parsed.fromDevice : (schema?.deviceId || this.getDeviceName(device)),
          schema,
          schemaId: this.readNumber(parsed?.tlv?.schemaId ?? schema?.schemaId) ?? undefined,
          mode: this.readNumber(parsed?.tlv?.mode) ?? undefined,
          alias: this.readNumber(parsed?.tlv?.alias)
        };
      }

      return {
        protocol: 'json',
        data: typeof parsed?.data !== 'undefined' ? parsed.data : parsed,
        raw: parsed,
        message: parsed,
        sourceDeviceName: typeof parsed?.fromDevice === 'string' ? parsed.fromDevice : null,
        cached: parsed?.cached === true,
        publishedAt: this.readNumber(parsed?.publishedAt)
      };
    } catch (error) {
      console.warn('mqtt payload parse failed', error);
      return null;
    }
  }

  async buildOutgoingPayload(
    device: BlinkerDevice,
    message: any,
    commandSequence?: number | null
  ): Promise<Uint8Array | null> {
    const payloadObject = this.parseOutgoingMessage(message);
    if (this.isOutgoingDeviceSchemaMessage(payloadObject)) {
      throw new Error('APP-originated device Schema publishing is forbidden');
    }
    if (!this.appToDeviceTlvEnabled) {
      return null;
    }
    if (this.isOutgoingMqttControlMessage(payloadObject)) {
      return null;
    }

    const schema = this.getCachedSchema(device);
    const schemaId = schema?.schemaId ?? 0;
    const rawMessage = this.outgoingMessageText(message);
    const entries: number[] = [];
    let encodedKnownField = false;

    if (commandSequence != null && this.supportsCommandSequence(device)) {
      this.pushEncodedEntry(entries, TLV_FIELD_COMMAND_SEQUENCE, {
        type: 0x06,
        bytes: [Math.round(Number(commandSequence)) & 0xff]
      });
    }

    if (payloadObject && typeof payloadObject === 'object' && !Array.isArray(payloadObject)) {
      if (typeof payloadObject.get !== 'undefined') {
        this.pushEncodedEntry(entries, TLV_FIELD_GET, this.encodeGetValue(payloadObject.get));
        encodedKnownField = true;
      }

      if (typeof payloadObject.rt !== 'undefined') {
        this.pushEncodedEntry(entries, TLV_FIELD_RT, this.encodeStringValue(JSON.stringify(payloadObject.rt)));
        encodedKnownField = true;
      }

      if (schema && Array.isArray(schema.properties) && schema.properties.length > 0) {
        for (const key of Object.keys(payloadObject)) {
          if (key === 'get' || key === 'rt' || key === 'serverTime') continue;
          const encodedItems = this.encodeOutgoingKey(schema, key, payloadObject[key]);
          encodedItems.forEach(item => {
            this.pushEncodedEntry(entries, item.property.id & 0xff, item.encoded);
            encodedKnownField = true;
          });
        }
      }
    }

    if (!encodedKnownField && rawMessage) {
      this.pushEncodedEntry(entries, TLV_FIELD_LEGACY_JSON, this.encodeStringValue(rawMessage));
    }

    if (this.shouldAppendAppServerTime(device)) {
      this.pushEncodedEntry(entries, TLV_FIELD_SERVER_TIME, this.encodeServerTimeValue());
    }

    if (entries.length === 0) return null;

    const mode = this.selectOutgoingMode(schema, payloadObject);
    const routeAlias = Math.round(Number(device?.config?.alias));
    if (routeAlias > 0 && routeAlias <= 255) {
      return new Uint8Array([
        TLV_MAGIC,
        mode,
        routeAlias,
        schemaId & 0xff,
        ...entries
      ]);
    }

    // Legacy per-device APP sessions use the original direct TLV header.
    return new Uint8Array([TLV_MAGIC, mode, schemaId & 0xff, ...entries]);
  }

  buildAccountSnapshotPayload(
    knownVersions: Array<{ alias: number; schemaId: number; controlVersion?: number }> = []
  ): Uint8Array {
    // Alias-0 snapshots are fan-out requests: the Broker must forward them to
    // online devices. The compact INT8 snapshot opcode is reserved by the
    // Broker for its cache/online-only query and deliberately wakes no device.
    const value = this.encodeStringValue('snapshot');
    const frame = [
      TLV_MAGIC,
      TLV_MODE_NORMAL,
      0x00,
      0x00,
      TLV_FIELD_GET,
      value.type,
      ...value.bytes
    ];

    const normalized = Array.from(new Map(
      knownVersions
        .filter(item => Number.isInteger(item?.alias)
          && item.alias > 0
          && item.alias <= 0xff
          && Number.isInteger(item?.schemaId)
          && item.schemaId > 0
          && item.schemaId <= 0xff)
        .map(item => [item.alias, {
          alias: item.alias & 0xff,
          schemaId: item.schemaId & 0xff,
          controlVersion: Math.max(0, Math.floor(Number(item.controlVersion) || 0)) >>> 0
        }])
    ).values()).sort((left, right) => left.alias - right.alias);

    // One BYTES value has a one-byte length. Version + 42 six-byte records
    // fits in 253 bytes; additional records continue in another 0xfb entry.
    for (let offset = 0; offset < normalized.length; offset += 42) {
      const chunk = normalized.slice(offset, offset + 42);
      const versionBytes: number[] = [0x01];
      chunk.forEach(item => {
        versionBytes.push(
          item.alias,
          item.schemaId,
          (item.controlVersion >>> 24) & 0xff,
          (item.controlVersion >>> 16) & 0xff,
          (item.controlVersion >>> 8) & 0xff,
          item.controlVersion & 0xff
        );
      });
      frame.push(
        TLV_FIELD_ACCOUNT_KNOWN_VERSIONS,
        0x05,
        versionBytes.length,
        ...versionBytes
      );
    }

    return new Uint8Array(frame);
  }

  getCachedControlVersion(deviceOrName: BlinkerDevice | string): number {
    const deviceName = this.getDeviceName(deviceOrName);
    if (!deviceName) return 0;
    const device = typeof deviceOrName === 'string' ? null : deviceOrName;
    const live = device?.data?.tlvControl;
    const persisted = this.loadPersistedControl(deviceName);
    return (this.readNumber(live?.cv ?? persisted?.cv) || 0) >>> 0;
  }

  buildAccountAliasMapRequest(version: number): Uint8Array {
    const value = new Uint8Array(6);
    value[0] = 0x01;
    value[1] = 0x01;
    const view = new DataView(value.buffer);
    view.setUint32(2, Math.max(0, Math.floor(Number(version) || 0)), false);
    return new Uint8Array([
      TLV_MAGIC,
      TLV_MODE_NORMAL,
      0x00,
      0x00,
      TLV_FIELD_ACCOUNT_CONTROL_REQUEST,
      0x05,
      value.length,
      ...value
    ]);
  }

  buildAccountDeviceControlRefreshRequest(deviceAlias: number): Uint8Array {
    const alias = Math.max(1, Math.min(255, Math.round(Number(deviceAlias) || 0)));
    const value = new Uint8Array([0x01, 0x02, alias]);
    return new Uint8Array([
      TLV_MAGIC,
      TLV_MODE_NORMAL,
      0x00,
      0x00,
      TLV_FIELD_ACCOUNT_CONTROL_REQUEST,
      0x05,
      value.length,
      ...value
    ]);
  }

  buildPendingSchemaRefreshRequest(device: BlinkerDevice): Uint8Array | null {
    const deviceName = this.getDeviceName(device);
    const pending = deviceName ? this.pendingSchemaRefresh.get(deviceName) : null;
    const alias = Math.round(Number(device?.config?.alias));
    if (!pending || !Number.isInteger(alias) || alias <= 0 || alias > 0xff) {
      return null;
    }

    const now = Date.now();
    if (pending.requestedAt > 0 && now - pending.requestedAt < MISSING_SCHEMA_COOLDOWN_MS) {
      return null;
    }

    pending.requestedAt = now;
    this.pendingSchemaRefresh.set(deviceName, pending);
    return this.buildAccountDeviceControlRefreshRequest(alias);
  }

  getSchemaRevision(deviceOrName: BlinkerDevice | string): number {
    const deviceName = this.getDeviceName(deviceOrName);
    return deviceName ? (this.schemaRevision.get(deviceName) || 0) : 0;
  }

  decodeAccountAliasManifest(message: any): AccountAliasManifest | null {
    const value = this.readAccountControlBytes(message, TLV_FIELD_ACCOUNT_ALIAS_MANIFEST);
    if (!value || value.length !== 6 || value[0] !== 0x01) return null;
    const view = new DataView(value.buffer, value.byteOffset, value.byteLength);
    return {
      version: view.getUint32(1, false),
      deviceCount: value[5]
    };
  }

  decodeAccountAliasMapChunk(message: any): AccountAliasMapChunk | null {
    const value = this.readAccountControlBytes(message, TLV_FIELD_ACCOUNT_ALIAS_CHUNK);
    if (!value || value.length < 8 || value[0] !== 0x01) return null;
    const view = new DataView(value.buffer, value.byteOffset, value.byteLength);
    const version = view.getUint32(1, false);
    const chunkIndex = value[5];
    const chunkCount = value[6];
    const itemCount = value[7];
    if (chunkCount <= 0 || chunkIndex >= chunkCount) return null;

    const items: Array<{ alias: number; deviceName: string }> = [];
    let offset = 8;
    for (let index = 0; index < itemCount; index++) {
      if (offset + 2 > value.length) return null;
      const alias = value[offset++];
      const length = value[offset++];
      if (alias <= 0 || offset + length > value.length) return null;
      const deviceName = this.textDecoder.decode(value.slice(offset, offset + length));
      offset += length;
      if (!deviceName) return null;
      items.push({ alias, deviceName });
    }
    if (offset !== value.length) return null;
    return { version, chunkIndex, chunkCount, items };
  }

  private readAccountControlBytes(message: any, fieldId: number): Uint8Array | null {
    const bytes = this.toUint8Array(message);
    if (!bytes || bytes.length < 8) return null;
    if (
      bytes[0] !== TLV_MAGIC
      || bytes[1] !== TLV_MODE_NORMAL
      || bytes[2] !== 0x00
      || bytes[3] !== 0x00
      || bytes[4] !== fieldId
      || bytes[5] !== 0x05
    ) {
      return null;
    }
    const length = bytes[6];
    if (bytes.length !== 7 + length) return null;
    return bytes.slice(7);
  }

  decodeAccountSnapshotResult(message: any): AccountSnapshotResult | null {
    const bytes = this.toUint8Array(message);
    if (!bytes || bytes.length < 9) return null;
    if (
      bytes[0] !== TLV_MAGIC
      || bytes[1] !== TLV_MODE_NORMAL
      || bytes[2] !== 0x00
      || bytes[3] !== 0x00
      || bytes[4] !== TLV_FIELD_ACCOUNT_SNAPSHOT
      || bytes[5] !== 0x05
    ) {
      return null;
    }

    const valueLength = bytes[6];
    if (valueLength < 2 || bytes.length !== 7 + valueLength) return null;
    const version = bytes[7];
    const bitmapLength = bytes[8];
    const hasAuthBitmap = version === 0x02 || version === 0x03;
    if (
      (version !== 0x01 && version !== 0x02 && version !== 0x03)
      || valueLength !== 2 + bitmapLength * (hasAuthBitmap ? 3 : 2)
    ) return null;

    const onlineAliases: number[] = [];
    const forwardedAliases: number[] = [];
    const authedAliases: number[] = [];
    for (let index = 0; index < bitmapLength * 8; index++) {
      const alias = index + 1;
      const mask = 1 << (index % 8);
      if ((bytes[9 + Math.floor(index / 8)] & mask) !== 0) {
        onlineAliases.push(alias);
      }
      if ((bytes[9 + bitmapLength + Math.floor(index / 8)] & mask) !== 0) {
        forwardedAliases.push(alias);
      }
      if (
        hasAuthBitmap
        && (bytes[9 + bitmapLength * 2 + Math.floor(index / 8)] & mask) !== 0
      ) {
        authedAliases.push(alias);
      }
    }
    return { version, onlineAliases, forwardedAliases, authedAliases };
  }

  private isMqttControlMessage(parsed: any): boolean {
    const compactControl = this.extractCompactControl(parsed);
    return !!(
      parsed
      && typeof parsed === 'object'
      && !Array.isArray(parsed)
      && (
        (parsed.tlv && typeof parsed.tlv === 'object')
        || (parsed.tlvSchema && typeof parsed.tlvSchema === 'object')
        || (parsed.schema && typeof parsed.schema === 'object')
        || !!compactControl
      )
    );
  }

  private isOutgoingMqttControlMessage(parsed: any): boolean {
    const compactControl = this.extractCompactControl(parsed);
    return !!(
      parsed
      && typeof parsed === 'object'
      && !Array.isArray(parsed)
      && (
        (parsed.tlv && typeof parsed.tlv === 'object')
        || (parsed.tlvSchema && typeof parsed.tlvSchema === 'object')
        || (parsed.schema && typeof parsed.schema === 'object')
        || !!compactControl
      )
    );
  }

  private isOutgoingDeviceSchemaMessage(parsed: any): boolean {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return false;
    }

    if (
      (parsed.schema && typeof parsed.schema === 'object')
      || (parsed.tlvSchema && typeof parsed.tlvSchema === 'object')
      || (parsed.tlv?.schema && typeof parsed.tlv.schema === 'object')
    ) {
      return true;
    }

    const compactControl = this.extractCompactControl(parsed);
    const candidates = [compactControl, parsed.tlv, parsed];
    return candidates.some(control => {
      const type = String(control?.t ?? control?.type ?? '').trim().toLowerCase();
      return type === 's' || type === 'schema' || type === 'tlvschema';
    });
  }

  private extractCompactControl(parsed: any) {
    if (parsed?.c && typeof parsed.c === 'object' && !Array.isArray(parsed.c)) {
      return parsed.c;
    }
    if (parsed?.data?.c && typeof parsed.data.c === 'object' && !Array.isArray(parsed.data.c)) {
      return parsed.data.c;
    }
    return null;
  }

  private extractSchemaFromControl(parsed: any): DeviceSchema | null {
    const compactControl = this.extractCompactControl(parsed);
    const compactSchema = compactControl && (compactControl.t === 's' || compactControl.t === 'schema' || compactControl.t === 'tlvSchema')
      ? compactControl
      : null;
    const schemaNode = parsed?.tlv?.schema || parsed?.tlvSchema || parsed?.schema || compactSchema;
    return this.normalizeSchema(schemaNode);
  }

  private applyMqttControlToDevice(
    device: BlinkerDevice,
    parsed: any,
    schema: DeviceSchema | null,
    wireBytes: number = 0
  ) {
    if (!device) return;
    device.data = device.data || {};
    const compactControl = this.extractCompactControl(parsed);

    if (parsed?.tlv && typeof parsed.tlv === 'object') {
      device.data['tlvControl'] = parsed.tlv;
      this.persistControl(this.getDeviceName(device), parsed.tlv);
    }
    if (compactControl) {
      if (this.isLocalHistoryControl(compactControl)) {
        this.applyHistoryControl(device, compactControl, 'localTlvHistory', wireBytes);
      } else if (this.isCloudHistoryControl(compactControl)) {
        this.applyHistoryControl(device, compactControl, 'cloudTlvHistory', wireBytes);
      } else if (this.isAliasControl(compactControl)) {
        device.data['tlvAlias'] = compactControl;
      } else if (this.isOnlineStatusControl(compactControl)) {
        this.applyOnlineStatusControl(device, compactControl);
      } else if (!(compactControl.t === 's' || compactControl.t === 'schema' || compactControl.t === 'tlvSchema')) {
        device.data['tlvControl'] = compactControl;
      }
    }

    if (schema) {
      device.data['tlvSchema'] = schema;
      (['localTlvHistory', 'cloudTlvHistory'] as const).forEach(historyKey => {
        const history = device.data[historyKey];
        if (!history?.loading || !history.schemaRefreshPending) return;
        history.schemaRefreshPending = false;
        history.schemaRefreshCompletedAt = Date.now();
        history.schemaRefreshMs = Math.max(
          0,
          history.schemaRefreshCompletedAt - Number(history.schemaRefreshStartedAt || history.requestStartedAt || 0)
        );
        history.schemaResponseBytes = Number(history.schemaResponseBytes || 0) + Math.max(0, wireBytes);
        history.updatedAt = history.schemaRefreshCompletedAt;
      });
    }
  }

  private isAliasControl(control: any): boolean {
    if (!control || typeof control !== 'object') return false;
    return control.t === 'a' || control.t === 'alias' || control.type === 'alias';
  }

  private isOnlineStatusControl(control: any): boolean {
    if (!control || typeof control !== 'object') return false;
    return control.t === 'o' || control.t === 'onlineStatus' || control.type === 'onlineStatus';
  }

  private applyOnlineStatusControl(device: BlinkerDevice, control: any) {
    const current = device.data['onlineStatus'] || {};
    device.data['onlineStatus'] = {
      ...current,
      status: Number(control.st ?? control.status) === 1 ? 1 : 0,
      mode: control.m ?? control.mode ?? current.mode ?? null,
      lastActiveAt: control.la ?? control.lastActiveAt ?? current.lastActiveAt ?? null,
      updatedAt: control.u ?? control.updatedAt ?? current.updatedAt ?? null,
      httpAuthed: control.ha === true || control.httpAuthed === true,
      httpAuthFresh: control.haf === true || control.httpAuthFresh === true,
      httpAuthAt: control.hat ?? control.httpAuthAt ?? current.httpAuthAt ?? null,
      mqttOnline: control.mo === true || control.mqttOnline === true,
      mqttConnectedAt: control.mct ?? control.mqttConnectedAt ?? current.mqttConnectedAt ?? null,
      mqttLastSeenAt: control.mls ?? control.mqttLastSeenAt ?? current.mqttLastSeenAt ?? null
    };
  }

  private isLocalHistoryControl(control: any): boolean {
    if (!control || typeof control !== 'object') return false;
    return control.t === 'lh' || control.t === 'localHistory' || control.type === 'localHistory';
  }

  private isCloudHistoryControl(control: any): boolean {
    if (!control || typeof control !== 'object') return false;
    return control.t === 'ch' || control.t === 'cloudHistory' || control.type === 'cloudHistory';
  }

  private applyHistoryControl(
    device: BlinkerDevice,
    control: any,
    historyKey: 'localTlvHistory' | 'cloudTlvHistory',
    wireBytes: number = 0
  ) {
    const now = Date.now();
    const command = String(control.cmd || control.command || 'stat');
    const requestId = String(control.rid || control.requestId || '');
    const history = device.data[historyKey] || {
      records: []
    };

    if (!Array.isArray(history.records)) {
      history.records = [];
    }
    history.controlResponseBytes = Number(history.controlResponseBytes || 0) + Math.max(0, wireBytes);

    if (requestId
      && history.loading
      && history.requestId
      && history.requestId !== requestId) {
      return;
    }

    if (requestId) {
      history.requestId = requestId;
    }

    if (command === 'stat' || command === 'status') {
      history.supported = control.supported ?? control.s;
      history.enabled = control.enabled ?? control.e;
      history.pending = control.pending;
      history.recordsCount = this.readNumber(control.records) ?? history.recordsCount ?? 0;
      history.usedBytes = this.readNumber(control.used) ?? history.usedBytes ?? 0;
      history.dropped = this.readNumber(control.dropped) ?? history.dropped ?? 0;
      history.crcErrors = this.readNumber(control.crc) ?? history.crcErrors ?? 0;
      history.maxBytes = this.readNumber(control.mb ?? control.maxBytes) ?? history.maxBytes ?? 0;
      history.updatedAt = now;
      if (control.phase === 'begin') {
        if (Number(history.pageIndex || 0) <= 1) {
          history.records = [];
        }
        history.loading = true;
        history.startedAt = now;
        history.timeoutAt = 0;
        history.failureReason = '';
        history.pageCursor = this.readNumber(control.cur ?? control.cursor) ?? 0;
        history.pageSize = this.readNumber(control.page) ?? 0;
        history.rangeFromSec = this.readNumber(control.from ?? control.fromSec) ?? history.rangeFromSec ?? 0;
        history.rangeToSec = this.readNumber(control.to ?? control.toSec) ?? history.rangeToSec ?? 0;
        history.remaining = this.readNumber(control.rem ?? control.remaining)
          ?? history.recordsCount
          ?? 0;
        history.deviceSchemaId = this.readNumber(control.sid ?? control.schemaId) ?? history.deviceSchemaId;
        history.expectedSchemaId = this.readNumber(control.expectedSid) ?? history.expectedSchemaId;
        if (control.schemaMismatch === true) {
          history.failureReason = 'schema-mismatch';
        }
      }
      if (control.phase === 'cleared') {
        history.records = [];
        history.loading = false;
        history.doneAt = now;
        history.timeoutAt = 0;
        history.failureReason = '';
      }
    } else if (command === 'record') {
      const payloadHex = typeof control.hex === 'string' ? control.hex : '';
      if (payloadHex) {
        const record: DeviceLocalTlvHistoryRecord = {
          timestamp: control.timestamp,
          tsSec: this.readNumber(control.tsSec ?? control.ts) ?? undefined,
          mode: this.readNumber(control.m ?? control.mode) ?? undefined,
          schemaId: this.readNumber(control.sid ?? control.schemaId) ?? undefined,
          payloadHex,
          seq: this.readNumber(control.seq) ?? undefined,
          page: this.readNumber(history.pageIndex) ?? undefined
        };
        history.records.push(record);
        const requestedLimit = Math.max(
          1,
          Math.min(50000, Math.round(Number(history.requestedLimit) || 4096))
        );
        if (history.records.length > requestedLimit) {
          history.records.splice(0, history.records.length - requestedLimit);
        }
      }
      history.updatedAt = now;
    } else if (command === 'done') {
      history.loading = false;
      history.doneAt = now;
      history.timeoutAt = 0;
      history.failureReason = control.schemaMismatch === true
        ? 'schema-mismatch'
        : typeof control.error === 'string' && control.error
          ? control.error
          : history.failureReason || '';
      history.lastCount = this.readNumber(control.count) ?? history.records.length;
      history.skipped = this.readNumber(control.skipped) ?? 0;
      history.filtered = this.readNumber(control.filtered) ?? 0;
      history.nextCursor = this.readNumber(control.next ?? control.cursor) ?? 0;
      history.remaining = this.readNumber(control.rem ?? control.remaining) ?? 0;
      history.more = control.more === true || history.remaining > 0;
      history.pagesCompleted = Math.max(
        Number(history.pagesCompleted || 0),
        Number(history.pageIndex || 0)
      );
      history.updatedAt = now;
    }

    device.data[historyKey] = history;
  }

  getLocalHistoryRequestToken(requestId: string): number {
    let hash = 0x811c9dc5;
    const value = String(requestId || '');
    for (let index = 0; index < value.length; index++) {
      hash ^= value.charCodeAt(index) & 0xff;
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
  }

  getHistoryBatchRequest(message: any): { kind: 'local' | 'cloud'; requestToken: number } | null {
    const bytes = this.toUint8Array(message);
    if (!bytes || bytes.length < 7) return null;
    const kind = this.getHistoryBatchKind(bytes);
    if (!kind) return null;
    return {
      kind,
      requestToken: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(3, true)
    };
  }

  private isLocalHistoryBatch(bytes: Uint8Array): boolean {
    const historyKind = this.getHistoryBatchKind(bytes);
    if (
      bytes.length < 11
      || bytes.length > 1024
      || !historyKind
      || bytes[9] === 0
    ) {
      return false;
    }

    let position = 11;
    const count = bytes[9];
    const recordHeaderLength = historyKind === 'cloud' ? 6 : 5;
    for (let index = 0; index < count; index++) {
      if (position + recordHeaderLength > bytes.length) return false;
      const bodyLength = historyKind === 'cloud'
        ? bytes[position + 4] | (bytes[position + 5] << 8)
        : bytes[position + 4];
      if (bodyLength === 0 || position + recordHeaderLength + bodyLength > bytes.length) {
        return false;
      }
      position += recordHeaderLength + bodyLength;
    }
    return position === bytes.length;
  }

  private getHistoryBatchKind(bytes: Uint8Array): 'local' | 'cloud' | null {
    if (!(bytes.length >= 3
      && bytes[0] === LOCAL_HISTORY_MAGIC_0
      && bytes[2] === LOCAL_HISTORY_VERSION)) {
      return null;
    }
    if (bytes[1] === LOCAL_HISTORY_MAGIC_1) return 'local';
    if (bytes[1] === CLOUD_HISTORY_MAGIC_1) return 'cloud';
    return null;
  }

  private decodeLocalHistoryBatch(
    device: BlinkerDevice,
    bytes: Uint8Array
  ): DecodedIncomingPayload | null {
    const historyKind = this.getHistoryBatchKind(bytes);
    if (!device || !historyKind) return null;
    device.data = device.data || {};
    const historyKey = historyKind === 'cloud' ? 'cloudTlvHistory' : 'localTlvHistory';
    const controlType = historyKind === 'cloud' ? 'ch' : 'lh';
    const history = device.data[historyKey];
    if (!history?.loading || !history.requestId) {
      return null;
    }

    if (!this.isLocalHistoryBatch(bytes)) {
      history.failureReason = bytes.length > 1024 ? 'batch-too-large' : 'batch-truncated';
      history.loading = false;
      history.timeoutAt = Date.now();
      history.updatedAt = history.timeoutAt;
      return {
        protocol: 'json',
        data: {
          c: {
            t: controlType,
            cmd: 'batch',
            malformed: true,
            reason: history.failureReason
          }
        },
        raw: bytes,
        control: true,
        sourceDeviceName: this.getDeviceName(device)
      };
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const requestToken = view.getUint32(3, true);
    const expectedToken = Number(
      history.requestToken ?? this.getLocalHistoryRequestToken(history.requestId)
    ) >>> 0;
    if (requestToken !== expectedToken) {
      return null;
    }

    const mode = bytes[7];
    const schemaId = bytes[8];
    const count = bytes[9];
    const requestedSchemaId = Number(history.requestedSchemaId || 0);
    if (requestedSchemaId > 0 && schemaId !== requestedSchemaId) {
      history.failureReason = 'schema-mismatch';
      history.loading = false;
      history.timeoutAt = Date.now();
      history.updatedAt = history.timeoutAt;
      return {
        protocol: 'json',
        data: { c: { t: controlType, cmd: 'batch', schemaMismatch: true } },
        raw: bytes,
        control: true,
        sourceDeviceName: this.getDeviceName(device)
      };
    }

    let position = 11;
    let decodedCount = 0;
    const requestedLimit = Math.max(
      1,
      Math.min(50000, Math.round(Number(history.requestedLimit) || 4096))
    );
    while (decodedCount < count) {
      const recordHeaderLength = historyKind === 'cloud' ? 6 : 5;
      if (position + recordHeaderLength > bytes.length) {
        history.failureReason = 'batch-truncated';
        history.loading = false;
        break;
      }
      const tsSec = view.getUint32(position, true);
      const bodyLength = historyKind === 'cloud'
        ? view.getUint16(position + 4, true)
        : bytes[position + 4];
      position += recordHeaderLength;
      if (position + bodyLength > bytes.length) {
        history.failureReason = 'batch-truncated';
        history.loading = false;
        break;
      }

      const payload = new Uint8Array(bodyLength + 3);
      payload[0] = TLV_MAGIC;
      payload[1] = mode;
      payload[2] = schemaId;
      payload.set(bytes.subarray(position, position + bodyLength), 3);
      position += bodyLength;

      history.records.push({
        tsSec,
        mode,
        schemaId,
        payloadHex: this.bytesToHex(payload),
        seq: history.records.length + 1,
        page: this.readNumber(history.pageIndex) ?? undefined
      } as DeviceLocalTlvHistoryRecord);
      decodedCount++;
    }

    if (history.records.length > requestedLimit) {
      history.records.splice(0, history.records.length - requestedLimit);
    }
    history.batchPackets = Number(history.batchPackets || 0) + 1;
    history.batchBytes = Number(history.batchBytes || 0) + bytes.length;
    history.lastBatchRecords = decodedCount;
    history.updatedAt = Date.now();
    device.data[historyKey] = history;

    return {
      protocol: 'json',
      data: {
        c: {
          t: controlType,
          cmd: 'batch',
          count: decodedCount,
          bytes: bytes.length,
          last: (bytes[10] & 0x01) !== 0
        }
      },
      raw: bytes,
      control: true,
      sourceDeviceName: this.getDeviceName(device),
      schemaId,
      mode
    };
  }

  getLocalTlvHistoryRecords(device: BlinkerDevice): DeviceLocalTlvHistoryRecord[] {
    const records = device?.data?.localTlvHistory?.records;
    return Array.isArray(records) ? records : [];
  }

  getCloudTlvHistoryRecords(device: BlinkerDevice): DeviceLocalTlvHistoryRecord[] {
    const records = device?.data?.cloudTlvHistory?.records;
    return Array.isArray(records) ? records : [];
  }

  decodeLocalHistoryRecords(device: BlinkerDevice, dataKey: string) {
    return this.decodeHistoryRecords(
      this.getLocalTlvHistoryRecords(device),
      this.getCachedSchema(device),
      dataKey
    );
  }

  buildLocalHistorySummary(device: BlinkerDevice) {
    const history = device?.data?.localTlvHistory;
    if (!history) return '本地 TLV 历史尚未拉取。';
    const updatedAt = history.updatedAt ? new Date(history.updatedAt).toLocaleString() : '-';
    const timeoutAt = Number(history.timeoutAt || 0);
    const doneAt = Number(history.doneAt || 0);
    const failureState: Record<string, string> = {
      'broker-offline': 'APP 的 MQTT 尚未连接',
      'alias-unavailable': '设备 alias 尚未就绪',
      'schema-unavailable': 'Broker 暂无该设备的最新 schema',
      'schema-mismatch': '设备存储 schema 与当前配置不一致',
      'batch-too-large': '设备返回的数据包超过 1024 字节',
      'batch-truncated': '设备返回的数据包不完整',
      'cursor-stalled': '设备分页游标未继续前进',
      timeout: '设备未回复，拉取超时'
    };
    const failureReason = String(history.failureReason || '');
    const state = history.loading
      ? '正在通过 MQTT 拉取'
      : failureReason
        ? (failureState[failureReason] || `拉取失败: ${failureReason}`)
        : timeoutAt > doneAt
          ? '设备未回复，拉取超时'
          : doneAt > 0
            ? '拉取完成'
            : '等待拉取';
    const supported = typeof history.supported === 'boolean'
      ? (history.supported ? '是' : '否')
      : '未知';
    const enabled = typeof history.enabled === 'boolean'
      ? (history.enabled ? '是' : '否')
      : '未知';
    const recordsReceived = Array.isArray(history.records) ? history.records.length : 0;
    const txPayloadBytes = Number(history.txPayloadBytes || 0);
    const rxPayloadBytes = Number(history.schemaResponseBytes || 0)
      + Number(history.controlResponseBytes || 0)
      + Number(history.batchBytes || 0);
    const requestStartedAt = Number(history.requestStartedAt || history.requestedAt || 0);
    const requestFinishedAt = Number(history.doneAt || history.timeoutAt || history.updatedAt || 0);
    const durationMs = requestStartedAt > 0 && requestFinishedAt >= requestStartedAt
      ? requestFinishedAt - requestStartedAt
      : 0;
    const formatBytes = (value: number) => value >= 1024
      ? `${(value / 1024).toFixed(value >= 10240 ? 1 : 2)} KB`
      : `${value} B`;
    const formatDuration = (value: number) => value >= 1000
      ? `${(value / 1000).toFixed(2)} 秒`
      : `${value} 毫秒`;
    const lines = [
      `状态: ${state}`,
      `支持: ${supported}`,
      `启用: ${enabled}`,
      `记录: ${recordsReceived}/${history.recordsCount || 0}`,
      `分页: ${history.pagesCompleted || 0} 页，剩余 ${history.remaining || 0} 条`,
      `已用: ${history.usedBytes || 0} 字节`,
      `丢弃: ${history.dropped || 0}`,
      `CRC错误: ${history.crcErrors || 0}`,
      `拉取耗时: ${formatDuration(durationMs)}`,
      `MQTT载荷: 上行 ${formatBytes(txPayloadBytes)}，下行 ${formatBytes(rxPayloadBytes)}，合计 ${formatBytes(txPayloadBytes + rxPayloadBytes)}`,
      `更新时间: ${updatedAt}`
    ];
    const previewLines = this.buildLocalHistoryPreview(device, history.records, 5);

    if (previewLines.length > 0) {
      lines.push('', '最近记录:', ...previewLines);
    } else if (doneAt > 0 && recordsReceived > 0) {
      lines.push('', '最近记录: 已收到记录，但当前 schema 无法解析其字段。');
    } else if (doneAt > 0 && Number(history.filtered || 0) > 0) {
      lines.push('', '最近记录: 设备内有记录，但本轮均被时间范围、schema 或停用字段策略过滤。');
    } else if (doneAt > 0 && Number(history.recordsCount || 0) > 0) {
      lines.push('', '最近记录: 当前范围内没有启用本地存储的字段。');
    }

    return lines.join('\n');
  }

  private buildLocalHistoryPreview(device: BlinkerDevice, records: any[], limit: number): string[] {
    if (!Array.isArray(records) || records.length === 0) return [];

    const currentSchema = this.getCachedSchema(device);
    const activeFields = this.getActiveLocalStorageFields(device);
    return records.slice(-Math.max(1, limit)).map(record => {
      const payload = this.toUint8Array(
        record?.payload
        ?? record?.tlv
        ?? record?.raw
        ?? record?.payloadBase64
        ?? record?.payloadHex
      );
      const prefix = this.formatLocalHistoryRecordPrefix(record);
      if (!payload || payload.length < 3) {
        return `${prefix} 无效 TLV`;
      }

      const recordSchemaId = this.readNumber(record?.schemaId ?? record?.schema_id);
      const schema = recordSchemaId != null && currentSchema?.schemaId !== recordSchemaId
        ? null
        : currentSchema;
      const decoded = this.tryDecodeDirectTlv(payload) || this.tryDecodeForwardedTlv(payload);
      if (!decoded || !schema) {
        return `${prefix} TLV=${this.truncateHistoryValue(this.bytesToHex(payload), 48)}`;
      }

      const values = this.flattenLocalHistoryData(
        this.entriesToLegacyData(decoded.entries, schema),
        activeFields
      );
      if (values.length === 0) {
        return `${prefix} 当前记录字段已停用`;
      }

      const visibleValues = values.slice(0, 6);
      if (values.length > visibleValues.length) {
        visibleValues.push(`另有${values.length - visibleValues.length}项`);
      }
      return `${prefix} ${visibleValues.join('，')} | TLV(${payload.length}B)=${this.truncateHistoryValue(this.bytesToHex(payload), 48)}`;
    });
  }

  private formatLocalHistoryRecordPrefix(record: any): string {
    const seq = this.readNumber(record?.seq);
    const timestampMs = this.readHistoryTimestampMs(record);
    const sequenceText = seq == null ? '' : `#${seq} `;
    const timeText = timestampMs == null
      ? '时间未知'
      : new Date(timestampMs).toLocaleString();
    return `${sequenceText}${timeText}`;
  }

  private flattenLocalHistoryData(data: any, activeFields: Set<string> | null = null): string[] {
    if (!this.isPlainObject(data)) return [];

    const values: string[] = [];
    Object.keys(data).forEach(key => {
      const value = data[key];
      if (this.isPlainObject(value)) {
        Object.keys(value).forEach(propKey => {
          if (propKey === 'uni') return;
          if (activeFields && !activeFields.has(key) && !activeFields.has(`${key}.${propKey}`)) {
            return;
          }
          values.push(`${key}.${propKey}=${this.formatLocalHistoryValue(value[propKey])}`);
        });
        return;
      }

      if (activeFields && !activeFields.has(key) && !activeFields.has(`${key}.$value`)) {
        return;
      }
      values.push(`${key}=${this.formatLocalHistoryValue(value)}`);
    });
    return values;
  }

  private getActiveLocalStorageFields(device: BlinkerDevice): Set<string> | null {
    const rawConfig = device?.config?.dataSchemaConfig;
    const liveControl = device?.data?.tlvControl;
    const hasPolicy = !!rawConfig
      || !!(liveControl?.fields && typeof liveControl.fields === 'object')
      || !!(liveControl?.f && typeof liveControl.f === 'object');
    if (!hasPolicy) return null;

    const fields = this.getDataSchemaConfig(device)?.fields || {};
    const active = new Set<string>();
    Object.keys(fields).forEach(name => {
      const field = fields[name] || {};
      if (field.mode === 'storage' && this.storageTargetIncludesLocal(field.storageTarget)) {
        active.add(name);
      }
    });
    return active;
  }

  private formatLocalHistoryValue(value: any): string {
    if (value instanceof Uint8Array) {
      return this.truncateHistoryValue(this.bytesToHex(value), 32);
    }
    if (Array.isArray(value)) {
      return this.truncateHistoryValue(JSON.stringify(value), 32);
    }
    if (this.isPlainObject(value)) {
      return this.truncateHistoryValue(JSON.stringify(value), 32);
    }
    return this.truncateHistoryValue(String(value ?? ''), 32);
  }

  private truncateHistoryValue(value: string, maxLength: number): string {
    return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
  }

  buildDataConfigSnapshot(device: BlinkerDevice, viewMode: DeviceDataViewMode = 'visual') {
    const schema = this.getCachedSchema(device);
    const appControl = this.getAppTlvControl(device);
    const embeddedAppSchema = this.normalizeSchema(appControl?.schema || appControl?.tlvSchema || appControl);
    const appSchemaId = this.readNumber(appControl?.schemaId ?? appControl?.sid);
    // The compact control plane references an already cached schema by sid and
    // deliberately does not repeat every field. Resolve that reference for the
    // visual comparison instead of reporting every APP field as missing.
    const appSchema = embeddedAppSchema
      || (schema && appSchemaId === schema.schemaId ? schema : null);
    const rows = this.buildDataRows(device, schema);
    const valuesText = rows.length > 0
      ? rows.map(row => `${row.name}\t${row.value}\t${row.unit}\t${row.type}`).join('\n')
      : '等待设备上报数据。';

    return {
      schemaText: this.formatDebugPayload(schema, '当前设备暂未上传数据格式 schema。', viewMode, 'schema'),
      deviceSchemaText: this.formatDebugPayload(schema, '当前设备暂未上传设备数据配置。', viewMode, 'schema'),
      appConfigText: this.formatDebugPayload(appControl, '当前 APP 暂未收到 broker 下发的 TLV control。', viewMode, 'control'),
      diffText: this.buildSchemaDiffText(schema, appSchema),
      deviceSchemaRows: this.buildSchemaDebugRows(schema),
      appSchemaRows: this.buildSchemaDebugRows(appSchema),
      appControlRows: this.buildControlDebugRows(appControl, appSchema),
      diffRows: this.buildSchemaDiffRows(schema, appSchema),
      valuesText
    };
  }

  buildDataConfigRows(device: BlinkerDevice): DeviceDataConfigRow[] {
    const schema = this.getCachedSchema(device);
    const policy = this.getDataSchemaConfig(device);
    const labels = new Map<string, string>();

    if (schema?.properties?.length) {
      schema.properties.forEach(property => {
        labels.set(
          property.name,
          property.label || (typeof property.alias === 'string' ? property.alias : '') || property.name
        );
      });
    }

    return this.buildDataRows(device, schema).map(row => {
      const fieldPolicy = policy.fields[row.name] || {};
      const mode = this.readFieldPolicyMode(fieldPolicy);
      const realtime = mode === 'realtime';
      const storage = mode === 'storage';
      const property = schema?.properties?.find(item => this.getPropertyDisplayName(item) === row.name || item.name === row.name);
      const storageTarget = this.normalizeStorageTarget(fieldPolicy.storageTarget) || 'local';

      return {
        ...row,
        label: labels.get(row.name) || row.name,
        widgetType: property?.widgetType,
        widgetKey: property ? this.getPropertyWidgetKey(property) : undefined,
        propKey: property ? this.getPropertyPropKey(property) : undefined,
        mode,
        realtime,
        storage,
        storageTarget
      };
    });
  }

  buildDataIntervalConfig(device: BlinkerDevice): DeviceDataIntervalConfig {
    const parsedConfig = this.getDataSchemaConfig(device);
    const appControl = this.getAppTlvControl(device);
    const controlIntervals = appControl?.intervals && typeof appControl.intervals === 'object'
      ? appControl.intervals
      : {};

    const storageSec = Math.round(this.clampInterval(
        parsedConfig?.intervals?.storage,
        60000,
        3600000,
        this.clampInterval(controlIntervals.storage, 60000, 3600000, 60000)
      ) / 1000);
    const normalSec = Math.round(this.clampInterval(
        parsedConfig?.intervals?.normal,
        5000,
        60000,
        this.clampInterval(controlIntervals.normal, 5000, 60000, 5000)
      ) / 1000);
    const realtimeSec = Number((this.clampInterval(
        parsedConfig?.intervals?.realtime,
        100,
        1000,
        this.clampInterval(controlIntervals.realtime, 100, 1000, 100)
      ) / 1000).toFixed(1));
    const fullSnapshotSec = Math.round(this.clampInterval(
      parsedConfig?.fullSnapshotMs,
      1000,
      3600000,
      120000
    ) / 1000);
    const configuredProbeMs = Number(device?.config?.onlinePolicy?.probeIntervalSec) * 1000;
    const pollSec = Math.round(this.clampInterval(
      Number.isFinite(configuredProbeMs) && configuredProbeMs > 0
        ? configuredProbeMs
        : parsedConfig?.appPollMs,
      10000,
      300000,
      30000
    ) / 1000);

    return {
      storageSec,
      normalSec,
      realtimeSec,
      fullSnapshotSec,
      pollSec,
      policy: this.normalizePolicyName(parsedConfig?.policy || appControl?.policy) || 'change-only'
    };
  }

  getDataSchemaConfig(device: BlinkerDevice): DeviceDataSchemaConfig {
    const schema = this.getCachedSchema(device);
    const appControl = this.getAppTlvControl(device) || {};
    const rawConfig = device?.config?.dataSchemaConfig;
    let parsedConfig: any = {};

    if (typeof rawConfig === 'string' && rawConfig.length > 0) {
      try {
        parsedConfig = JSON.parse(rawConfig);
      } catch (error) {
        parsedConfig = {};
      }
    } else if (rawConfig && typeof rawConfig === 'object') {
      parsedConfig = rawConfig;
    }

    const fields: Record<string, DeviceDataFieldPolicy> = {};
    const hasControlFieldMap = (appControl?.fields && typeof appControl.fields === 'object')
      || (appControl?.f && typeof appControl.f === 'object');
    const controlFields = appControl?.fields && typeof appControl.fields === 'object'
      ? appControl.fields
      : appControl?.f && typeof appControl.f === 'object'
        ? appControl.f
        : {};
    const configuredFields = parsedConfig?.fields && typeof parsedConfig.fields === 'object'
      ? parsedConfig.fields
      : {};
    const hasConfiguredFieldMap = parsedConfig?.fields && typeof parsedConfig.fields === 'object';
    // Broker control is a transport snapshot and can briefly lag behind a local
    // save. Keep control-only additions, but never let that stale snapshot erase
    // or downgrade the user's persisted field choices during chart auto-sync.
    const inputFields = hasConfiguredFieldMap
      ? { ...(hasControlFieldMap ? controlFields : {}), ...configuredFields }
      : hasControlFieldMap
        ? controlFields
        : {};

    Object.keys(inputFields).forEach(name => {
      const input = inputFields[name] || {};
      const compactCode = typeof input === 'number' ? input : Number.NaN;
      const mode = compactCode === 1
        ? 'realtime'
        : compactCode >= 2 && compactCode <= 4
          ? 'storage'
          : this.readFieldPolicyMode(input);
      const realtime = mode === 'realtime';
      const storageTarget = compactCode === 3
        ? 'cloud'
        : compactCode === 4
          ? 'both'
          : compactCode === 2
            ? 'local'
            : this.normalizeStorageTarget(input.storageTarget);
      fields[name] = {
        mode,
        realtime,
        storage: mode === 'storage',
        storageTarget: mode === 'storage' ? (storageTarget || 'local') : undefined
      };
    });

    const rawIntervals = parsedConfig?.intervals && typeof parsedConfig.intervals === 'object'
      ? parsedConfig.intervals
      : appControl?.intervals && typeof appControl.intervals === 'object'
        ? appControl.intervals
        : appControl?.i && typeof appControl.i === 'object'
          ? appControl.i
          : null;

    return {
      schemaId: schema?.schemaId
        ?? this.readNumber(parsedConfig?.schemaId)
        ?? this.readNumber(appControl?.schemaId ?? appControl?.sid),
      schemaVersion: schema?.version
        ?? this.readNumber(parsedConfig?.schemaVersion)
        ?? this.readNumber(appControl?.schemaVersion ?? appControl?.version ?? appControl?.v),
      updatedAt: this.readNumber(parsedConfig?.updatedAt)
        ?? this.readNumber(appControl?.updatedAt ?? appControl?.serverTime)
        ?? 0,
      policy: this.normalizePolicyName(parsedConfig?.policy ?? appControl?.policy ?? appControl?.p) || undefined,
      intervals: rawIntervals
        ? {
          storage: this.clampInterval(rawIntervals.storage ?? rawIntervals.s, 60000, 3600000, 60000),
          normal: this.clampInterval(rawIntervals.normal ?? rawIntervals.n, 5000, 60000, 5000),
          realtime: this.clampInterval(rawIntervals.realtime ?? rawIntervals.r, 100, 1000, 100)
        }
        : undefined,
      fullSnapshotMs: this.readNumber(
        parsedConfig?.fullSnapshotMs
        ?? appControl?.fullSnapshotMs
        ?? appControl?.fs
      ) ?? undefined,
      appPollMs: this.clampInterval(
        parsedConfig?.appPollMs ?? parsedConfig?.pollMs,
        10000,
        300000,
        30000
      ),
      fields
    };
  }

  buildDataSchemaConfig(
    device: BlinkerDevice,
    rows: DeviceDataConfigRow[],
    intervalConfig?: DeviceDataIntervalConfig
  ): DeviceDataSchemaConfig {
    const schema = this.getCachedSchema(device);
    const fields: Record<string, DeviceDataFieldPolicy> = {};

    rows.forEach(row => {
      const mode = row.mode || (row.realtime ? 'realtime' : row.storage ? 'storage' : 'normal');
      const realtime = mode === 'realtime';
      fields[row.name] = {
        mode,
        realtime,
        storage: mode === 'storage',
        storageTarget: mode === 'storage' ? (this.normalizeStorageTarget(row.storageTarget) || 'local') : undefined
      };
    });

    const config: DeviceDataSchemaConfig = {
      schemaId: schema?.schemaId ?? null,
      schemaVersion: schema?.version ?? null,
      updatedAt: Date.now(),
      fields
    };

    if (intervalConfig) {
      config.policy = intervalConfig.policy || 'change-only';
      config.intervals = {
        storage: this.clampInterval(Math.round(intervalConfig.storageSec * 1000), 60000, 3600000, 60000),
        normal: this.clampInterval(Math.round(intervalConfig.normalSec * 1000), 5000, 60000, 5000),
        realtime: this.clampInterval(Math.round(intervalConfig.realtimeSec * 1000), 100, 1000, 100)
      };
      config.fullSnapshotMs = this.clampInterval(
        Math.round(intervalConfig.fullSnapshotSec * 1000),
        1000,
        3600000,
        120000
      );
      config.appPollMs = this.clampInterval(
        Math.round(intervalConfig.pollSec * 1000),
        10000,
        300000,
        30000
      );
    }

    return config;
  }

  buildTlvControlOverride(config: DeviceDataSchemaConfig) {
    const fields = config.fields || {};
    const hasLocalStorage = Object.keys(fields).some(name => {
      const field = fields[name] || {};
      return field.mode === 'storage' && this.storageTargetIncludesLocal(field.storageTarget);
    });

    return {
      policy: config.policy || 'change-only',
      intervals: config.intervals || {
        storage: 60000,
        normal: 5000,
        realtime: 100
      },
      fullSnapshotMs: config.fullSnapshotMs || 120000,
      fields,
      schemaId: config.schemaId ?? undefined,
      ls: {
        e: hasLocalStorage,
        mb: 1048576,
        mm: 0x02
      }
    };
  }

  buildCompactTlvControlOverride(control: any) {
    const compactFields: Record<string, number | Record<string, any>> = {};
    const fields = control?.fields && typeof control.fields === 'object'
      ? control.fields
      : {};

    /*
     * MQTT data-policy field codes:
     * 1 = realtime, 2 = storage/local, 3 = storage/cloud, 4 = storage/both.
     * Normal fields are the default and are omitted from the wire payload.
     */
    Object.keys(fields).forEach(name => {
      const field = fields[name] || {};
      const mode = this.readFieldPolicyMode(field);
      if (mode === 'realtime') {
        compactFields[name] = 1;
        return;
      }
      if (mode !== 'storage') return;

      const target = this.normalizeStorageTarget(field.storageTarget) || 'local';
      compactFields[name] = target === 'cloud' ? 3 : target === 'both' ? 4 : 2;
    });

    const intervals = control?.intervals && typeof control.intervals === 'object'
      ? control.intervals
      : {};
    const compact: any = {
      p: control?.policy || 'change-only',
      i: {
        s: this.clampInterval(intervals.storage, 60000, 3600000, 60000),
        n: this.clampInterval(intervals.normal, 5000, 60000, 5000),
        r: this.clampInterval(intervals.realtime, 100, 1000, 100)
      },
      fs: this.clampInterval(control?.fullSnapshotMs, 1000, 3600000, 120000),
      f: compactFields,
      ls: {
        e: !!control?.ls?.e,
        mb: this.readNumber(control?.ls?.mb) || 1048576,
        mm: this.readNumber(control?.ls?.mm) ?? 0x02
      }
    };

    const schemaId = this.readNumber(control?.schemaId);
    if (schemaId !== null) {
      compact.sid = Math.max(0, Math.min(255, Math.round(schemaId)));
    }
    return compact;
  }

  private getAppTlvControl(device: BlinkerDevice) {
    if (device?.data?.tlvControl && typeof device.data.tlvControl === 'object') {
      return device.data.tlvControl;
    }

    const rawConfig = device?.config?.tlvControl;
    if (typeof rawConfig === 'string' && rawConfig.length > 0) {
      try {
        return JSON.parse(rawConfig);
      } catch (error) {
        return null;
      }
    }

    if (rawConfig && typeof rawConfig === 'object') return rawConfig;
    const deviceName = this.getDeviceName(device);
    const persisted = deviceName ? this.loadPersistedControl(deviceName) : null;
    if (persisted) {
      device.data = device.data || {};
      device.data.tlvControl = persisted;
    }
    return persisted;
  }

  private formatDebugPayload(
    payload: any,
    fallback: string,
    viewMode: DeviceDataViewMode,
    kind: 'schema' | 'control'
  ) {
    if (!payload) {
      return fallback;
    }

    if (viewMode === 'compact') {
      try {
        return JSON.stringify(kind === 'schema' ? this.buildCompactSchemaDebugPayload(payload) : payload);
      } catch (error) {
        return String(payload);
      }
    }

    if (viewMode === 'pretty') {
      try {
        return JSON.stringify(payload, null, 2);
      } catch (error) {
        return String(payload);
      }
    }

    return kind === 'control'
      ? this.formatTlvControlVisual(payload)
      : this.formatSchemaVisual(payload);
  }

  private buildCompactSchemaDebugPayload(schemaLike: any): any {
    const schema = this.normalizeSchema(schemaLike);
    if (!schema) return schemaLike;

    return {
      c: {
        t: 's',
        sid: schema.schemaId,
        v: schema.version,
        f: schema.properties.map(property => this.buildCompactSchemaField(property))
      }
    };
  }

  private buildCompactSchemaField(property: DeviceSchemaProperty): any[] {
    const nameParts = String(property.name || '').split('.');
    const widgetKey = property.widgetKey || nameParts[0] || property.name;
    const rawPropKey = property.arrayIndex != null
      ? String(property.arrayIndex)
      : property.propKey || nameParts.slice(1).join('.') || '$value';
    const tuple: any[] = [
      property.id,
      widgetKey,
      this.compactSchemaPropCode(rawPropKey),
      this.compactSchemaWidgetCode(property, widgetKey, rawPropKey),
      this.compactSchemaValueType(property.type)
    ];
    if (property.unit) tuple.push(property.unit);
    return tuple;
  }

  private compactSchemaPropCode(propKey: string): string {
    switch (String(propKey || '')) {
      case 'swi':
      case 'switch': return 's';
      case 'val':
      case 'value': return 'v';
      case 'tex': return 't';
      case 'tex1': return 'n';
      case 'ico': return 'i';
      case 'clr':
      case 'color': return 'c';
      case 'con':
      case 'content': return 'o';
      case 'tco':
      case 'textColor': return 'q';
      case 'uni':
      case 'unit': return 'u';
      case '$value': return '$';
      default: return String(propKey || '$');
    }
  }

  private compactSchemaWidgetCode(
    property: DeviceSchemaProperty,
    widgetKey: string,
    propKey: string
  ): string {
    const widgetType = String(property.widgetType || '').toLowerCase();
    if (['btn', 'button', 'switch'].includes(widgetType)) return 'b';
    if (['ran', 'range', 'slider'].includes(widgetType)) return 's';
    if (['num', 'number'].includes(widgetType)) return 'n';
    if (['tex', 'text'].includes(widgetType)) return 't';
    if (['joy', 'joystick'].includes(widgetType)) return 'j';
    if (['col', 'rgb', 'color'].includes(widgetType)) return 'c';
    if (['inp', 'input'].includes(widgetType)) return 'i';

    const normalizedProp = String(propKey || '').toLowerCase();
    const normalizedKey = String(widgetKey || '').toLowerCase();
    if (normalizedProp === 'swi' || normalizedProp === 'switch') return 'b';
    if (normalizedProp === 'x' || normalizedProp === 'y') return 'j';
    if (['r', 'g', 'b', 'w', 'bright'].includes(normalizedProp)) return 'c';
    if (/^b\d/.test(normalizedKey) || normalizedKey === 'all' || normalizedKey.startsWith('switch')) return 'b';
    if (/^j\d/.test(normalizedKey) || normalizedKey.startsWith('joy')) return 'j';
    if (/^c\d/.test(normalizedKey) || normalizedKey.startsWith('rgb') || normalizedKey.startsWith('color')) return 'c';
    if (/^s\d/.test(normalizedKey) || normalizedKey.startsWith('slider') || normalizedKey.startsWith('speed')) return 's';
    if (normalizedProp === 'tex' || normalizedProp === 'tex1') return 't';
    if (property.type === 'bool') return 'b';
    if (property.type === 'string') return 't';
    return 'n';
  }

  private compactSchemaValueType(type: string): string {
    switch (String(type || '').toLowerCase()) {
      case 'int8':
      case 'char':
      case 'byte': return 'c';
      case 'int16': return 'h';
      case 'int32':
      case 'integer': return 'I';
      case 'float':
      case 'float32':
      case 'number': return 'F';
      case 'double':
      case 'float64': return 'D';
      case 'bool':
      case 'boolean': return 'B';
      case 'bytes':
      case 'binary': return 'X';
      default: return 'S';
    }
  }

  private formatTlvControlVisual(control: any) {
    const schema = this.normalizeSchema(control?.schema || control?.tlvSchema || control);
    const intervals = control?.intervals && typeof control.intervals === 'object'
      ? control.intervals
      : control?.i && typeof control.i === 'object'
        ? control.i
        : {};
    const lines = [
      `控制类型: ${this.readControlTypeLabel(control?.type || control?.t || 'tlv')}`,
      `协议策略: ${this.readPolicyLabel(control?.policy ?? control?.p)}`,
      `schemaId: ${control?.schemaId ?? control?.sid ?? schema?.schemaId ?? '-'}`,
      `alias: ${control?.alias ?? control?.a ?? '-'}`,
      `角色: ${this.readRoleLabel(control?.role)}`,
      `目标设备: ${control?.targetDeviceId || '-'}`,
      `服务端时间: ${control?.serverTime ? new Date(control.serverTime).toLocaleString() : '-'}`,
      `存储间隔: ${this.formatSeconds(intervals.storage ?? intervals.s)}`,
      `普速间隔: ${this.formatSeconds(intervals.normal ?? intervals.n)}`,
      `实时间隔: ${this.formatSeconds(intervals.realtime ?? intervals.r)}`,
      `全量刷新: ${this.formatSeconds(control?.fullSnapshotMs ?? control?.fs)}`,
      '',
      '短键说明: c=控制面, t=类型, v=版本, f=字段列表, sid=schemaId, a=alias, p=策略数组, ts=时间戳',
      ''
    ];

    if (schema?.properties?.length) {
      lines.push(...this.formatSchemaFieldLines(schema));
    } else {
      lines.push('字段列表: 当前 control 中没有 schema 字段。');
    }

    return lines.join('\n');
  }

  private formatSchemaVisual(schemaLike: any) {
    const schema = this.normalizeSchema(schemaLike);
    if (!schema) {
      return '当前 schema 无法解析。';
    }

    return [
      `schemaId: ${schema.schemaId}`,
      `协议版本: ${schema.version}`,
      `设备ID: ${schema.deviceId || '-'}`,
      `网关ID: ${schema.gatewayId || '-'}`,
      '',
      ...this.formatSchemaFieldLines(schema)
    ].join('\n');
  }

  private formatSchemaFieldLines(schema: DeviceSchema) {
    const lines = [
      '字段ID\t键名\t属性\t组件\t值类型\t单位'
    ];

    schema.properties.forEach(property => {
      lines.push([
        property.id,
        this.getPropertyWidgetKey(property) || property.name,
        this.getPropertyPropKey(property) || '-',
        this.readWidgetLabel(property.widgetType),
        this.readTypeLabel(property.type),
        property.unit || '-'
      ].join('\t'));
    });

    return lines;
  }

  private buildSchemaDebugRows(schema: DeviceSchema | null): DeviceSchemaDebugRow[] {
    if (!schema?.properties?.length) {
      return [];
    }

    return schema.properties.map(property => ({
      id: String(property.id),
      key: this.getPropertyWidgetKey(property) || property.name,
      prop: this.getPropertyPropKey(property) || '-',
      widget: this.readWidgetLabel(property.widgetType),
      type: this.readTypeLabel(property.type),
      unit: property.unit || '-'
    }));
  }

  private buildControlDebugRows(control: any, schema: DeviceSchema | null): DeviceControlDebugRow[] {
    if (!control) {
      return [];
    }

    const intervals = control?.intervals && typeof control.intervals === 'object'
      ? control.intervals
      : control?.i && typeof control.i === 'object'
        ? control.i
        : {};

    return [
      { label: '控制类型', value: this.readControlTypeLabel(control?.type || control?.t || 'tlv') },
      { label: '协议策略', value: this.readPolicyLabel(control?.policy ?? control?.p) },
      { label: 'schemaId', value: String(control?.schemaId ?? control?.sid ?? schema?.schemaId ?? '-') },
      { label: 'alias', value: String(control?.alias ?? control?.a ?? '-') },
      { label: '角色', value: this.readRoleLabel(control?.role) },
      { label: '目标设备', value: String(control?.targetDeviceId || '-') },
      { label: '服务端时间', value: control?.serverTime ? new Date(control.serverTime).toLocaleString() : '-' },
      { label: '存储间隔', value: this.formatSeconds(intervals.storage ?? intervals.s) },
      { label: '普速间隔', value: this.formatSeconds(intervals.normal ?? intervals.n) },
      { label: '实时间隔', value: this.formatSeconds(intervals.realtime ?? intervals.r) }
    ];
  }

  private buildSchemaDiffText(deviceSchema: DeviceSchema | null, appSchema: DeviceSchema | null) {
    const rows = this.buildSchemaDiffRows(deviceSchema, appSchema);
    if (rows.length > 0) {
      return [
        '差异侧\t字段\t说明',
        ...rows.map(row => `${row.side}\t${row.field}\t${row.detail}`)
      ].join('\n');
    }

    return '两侧 schema 字段一致。';
  }

  private buildSchemaDiffRows(deviceSchema: DeviceSchema | null, appSchema: DeviceSchema | null): DeviceSchemaDiffRow[] {
    if (!deviceSchema && !appSchema) {
      return [
        { side: '两侧', field: '-', detail: '设备数据配置和 APP 数据配置都还没有 schema。' }
      ];
    }

    if (deviceSchema && !appSchema) {
      return deviceSchema.properties.map(property => ({
        side: 'APP',
        field: this.getPropertyDisplayName(property),
        detail: `缺少 ${this.describeSchemaProperty(property)}`
      }));
    }

    if (!deviceSchema && appSchema) {
      return appSchema.properties.map(property => ({
        side: '设备',
        field: this.getPropertyDisplayName(property),
        detail: `缺少 ${this.describeSchemaProperty(property)}`
      }));
    }

    const deviceMap = this.buildPropertyDiffMap(deviceSchema!);
    const appMap = this.buildPropertyDiffMap(appSchema!);
    const rows: DeviceSchemaDiffRow[] = [];

    deviceMap.forEach((property, key) => {
      if (!appMap.has(key)) {
        rows.push({
          side: 'APP',
          field: key,
          detail: `缺少 ${this.describeSchemaProperty(property)}`
        });
      }
    });

    appMap.forEach((property, key) => {
      if (!deviceMap.has(key)) {
        rows.push({
          side: '设备',
          field: key,
          detail: `缺少 ${this.describeSchemaProperty(property)}`
        });
      }
    });

    return rows;
  }

  private buildPropertyDiffMap(schema: DeviceSchema) {
    const result = new Map<string, DeviceSchemaProperty>();
    schema.properties.forEach(property => {
      result.set(this.getPropertyDisplayName(property), property);
    });
    return result;
  }

  private describeSchemaProperty(property: DeviceSchemaProperty) {
    return `${this.getPropertyDisplayName(property)}（${this.readWidgetLabel(property.widgetType)} / ${this.readTypeLabel(property.type)}）`;
  }

  private readFieldPolicyMode(input: DeviceDataFieldPolicy | any): 'realtime' | 'normal' | 'storage' {
    if (input?.mode === 'realtime' || input?.mode === 'normal' || input?.mode === 'storage') {
      return input.mode;
    }

    if (input?.realtime) return 'realtime';
    if (input?.storage) return 'storage';
    return 'normal';
  }

  private normalizePolicyName(policy: any): 'full' | 'change-only' | 'delta' | null {
    if (policy === 'full' || policy === 'full-snapshot' || policy === 0) return 'full';
    if (policy === 'change' || policy === 'change-only' || policy === 1) return 'change-only';
    if (policy === 'delta' || policy === 2) return 'delta';
    return null;
  }

  private normalizeStorageTarget(target: any): 'local' | 'cloud' | 'both' | null {
    if (target === 'local' || target === 'flash' || target === 0) return 'local';
    if (target === 'cloud' || target === 'server' || target === 1) return 'cloud';
    if (target === 'both' || target === 'local+cloud' || target === 'cloud+local' || target === 2) return 'both';
    return null;
  }

  private storageTargetIncludesLocal(target: any): boolean {
    const normalized = this.normalizeStorageTarget(target);
    return normalized === 'local' || normalized === 'both';
  }

  private readPolicyLabel(policy: any) {
    const normalized = this.normalizePolicyName(policy);
    if (normalized === 'full') return '全量';
    if (normalized === 'delta') return '增量';
    if (normalized === 'change-only') return '变化才发送';
    return policy ? String(policy) : '-';
  }

  private readControlTypeLabel(type: any) {
    const raw = String(type || '');
    if (raw === 's' || raw === 'schema' || raw === 'tlvSchema') return 'schema';
    if (raw === 'ctl' || raw === 'control') return '控制策略';
    if (raw === 'ui') return '界面配置';
    return raw || '-';
  }

  private readRoleLabel(role: any) {
    if (role === 'app') return 'APP';
    if (role === 'device') return '设备';
    return role ? String(role) : '-';
  }

  private readWidgetLabel(widgetType: any) {
    const raw = String(widgetType || '').toLowerCase();
    if (raw === 'btn' || raw === 'b') return '按钮';
    if (raw === 'swi' || raw === 'switch') return '开关';
    if (raw === 'ran' || raw === 'range' || raw === 'slider' || raw === 's' || raw === 'r') return '滑块';
    if (raw === 'num' || raw === 'number' || raw === 'n') return '数值';
    if (raw === 'tex' || raw === 'text' || raw === 't') return '文本';
    if (raw === 'joy' || raw === 'joystick' || raw === 'j') return '摇杆';
    if (raw === 'col' || raw === 'color' || raw === 'rgb' || raw === 'c') return '颜色';
    if (raw === 'inp' || raw === 'input' || raw === 'i') return '输入框';
    if (raw === 'img' || raw === 'image') return '图片';
    return raw || '-';
  }

  private readTypeLabel(type: any) {
    const raw = String(type || '').toLowerCase();
    if (raw === 'bool' || raw === 'boolean') return '布尔';
    if (raw === 'int8' || raw === 'char' || raw === 'byte') return 'int8/byte';
    if (raw === 'int16' || raw === 'short') return 'int16';
    if (raw === 'int32' || raw === 'integer' || raw === 'int') return 'int32';
    if (raw === 'float' || raw === 'number') return 'float';
    if (raw === 'double' || raw === 'float64') return 'double';
    if (raw === 'string') return '字符串';
    if (raw === 'bytes' || raw === 'binary') return 'bytes';
    return raw || '-';
  }

  private formatSeconds(ms: any) {
    const value = this.readNumber(ms);
    if (value == null) return '-';
    const seconds = value / 1000;
    return `${Number(seconds.toFixed(2))} 秒`;
  }

  private clampInterval(value: any, min: number, max: number, fallback: number) {
    const numericValue = this.readNumber(value);
    if (numericValue == null) return fallback;
    return Math.max(min, Math.min(max, Math.round(numericValue)));
  }

  decodeHistoryRecords(records: any[], schema: DeviceSchema | null, dataKey: string) {
    const points: Array<{ date: number; value: number }> = [];
    if (!Array.isArray(records) || !dataKey) {
      return points;
    }

    records.forEach(record => {
      const payload = this.toUint8Array(
        record?.payload
        ?? record?.tlv
        ?? record?.raw
        ?? record?.payloadBase64
        ?? record?.payloadHex
      );
      if (!payload || payload.length < 3) {
        return;
      }

      const recordSchemaId = this.readNumber(record?.schemaId ?? record?.schema_id);
      const resolvedSchema = recordSchemaId != null && schema?.schemaId !== recordSchemaId
        ? null
        : schema;

      const decoded = this.tryDecodeDirectTlv(payload) || this.tryDecodeForwardedTlv(payload);
      if (!decoded) {
        return;
      }

      const data = this.entriesToLegacyData(decoded.entries, resolvedSchema || null);
      const numericValue = this.toHistoryNumericValue(this.readHistoryDataValue(data, dataKey));
      if (numericValue == null) {
        return;
      }

      const timestampMs = this.readHistoryTimestampMs(record);
      if (timestampMs == null || timestampMs <= 0) {
        return;
      }

      points.push({
        date: Math.round(timestampMs / 1000),
        value: numericValue
      });
    });

    points.sort((left, right) => left.date - right.date);
    return points;
  }

  resolveHistoryFieldName(device: BlinkerDevice, dataKey: string): string {
    const requested = String(dataKey || '').trim();
    if (!requested) return requested;

    const schema = this.getCachedSchema(device);
    const properties = schema?.properties || [];
    const exact = properties.find(property =>
      property.name === requested
      || this.getPropertyDisplayName(property) === requested
    );
    if (exact) return this.getPropertyDisplayName(exact);

    const widgetMatches = properties.filter(property =>
      this.getPropertyWidgetKey(property) === requested
    );
    if (widgetMatches.length > 0) {
      const preferred = widgetMatches.find(property => {
        const propKey = this.getPropertyPropKey(property);
        return propKey === 'val' || propKey === '$value';
      }) || widgetMatches[0];
      return this.getPropertyDisplayName(preferred);
    }

    return requested;
  }

  private readHistoryDataValue(data: any, dataKey: string) {
    if (!data || !dataKey) return undefined;
    if (Object.prototype.hasOwnProperty.call(data, dataKey)) {
      return data[dataKey];
    }

    const separator = dataKey.indexOf('.');
    if (separator <= 0 || separator >= dataKey.length - 1) {
      return data[dataKey];
    }

    const widgetKey = dataKey.slice(0, separator);
    const propKey = dataKey.slice(separator + 1);
    if (propKey === '$value') return data[widgetKey];
    return data?.[widgetKey]?.[propKey];
  }

  private readHistoryTimestampMs(record: any): number | null {
    const tsSec = this.readNumber(record?.tsSec ?? record?.timestampSec ?? record?.seconds);
    if (tsSec != null && tsSec > 0) {
      return tsSec * 1000;
    }

    const timestamp = this.readNumber(record?.timestamp ?? record?.date ?? record?.ts);
    if (timestamp == null || timestamp <= 0) {
      return null;
    }

    return timestamp < 10000000000 ? timestamp * 1000 : timestamp;
  }

  ensureAutoWidgets(device: BlinkerDevice, schema: DeviceSchema | null): boolean {
    if (!device || !schema || !Array.isArray(schema.properties) || schema.properties.length === 0) {
      return false;
    }
    device.data = device.data || {};
    device.data['widgetRecommendations'] = this.getWidgetRecommendations(device, schema);
    return false;
  }

  getWidgetRecommendations(
    device: BlinkerDevice,
    schema: DeviceSchema | null = this.getCachedSchema(device)
  ): WidgetRecommendation[] {
    if (!device || !schema || !Array.isArray(schema.properties)) return [];

    const layouter = this.getLayouterData(device);
    const dashboard = Array.isArray(layouter.dashboard) ? layouter.dashboard : [];
    const existingKeys = new Set(
      dashboard.map(widget => String(widget?.key || '')).filter(Boolean)
    );
    const selected = new Map<string, DeviceSchemaProperty>();

    schema.properties.forEach(property => {
      const key = this.getPropertyDisplayKey(property);
      if (!key || existingKeys.has(key) || selected.has(key)) return;
      if (this.isReservedDataKey(key) || !this.shouldAutoBuildWidget(property)) return;
      selected.set(key, property);
    });

    return Array.from(selected.entries()).map(([key, property]) => {
      const primary = this.buildWidgetForProperty(property);
      const widgets = [primary];
      const numeric = ['int8', 'int16', 'int32', 'integer', 'float', 'double', 'number']
        .includes(String(property.type || '').toLowerCase());
      if (numeric && primary.type === 'num' && property.min != null && property.max != null) {
        widgets.push({
          ...primary,
          type: 'ran',
          ico: 'fal fa-sliders-h',
          cols: 8,
          min: this.readNumber(property.min) ?? 0,
          max: this.readNumber(property.max) ?? 100
        });
      }
      return {
        id: `${schema.schemaId}:${property.id}:${key}`,
        key,
        fieldName: this.getPropertyDisplayName(property),
        title: property.label || (typeof property.alias === 'string' ? property.alias : '') || key,
        reason: this.describeWidgetRecommendation(primary.type),
        widgets
      };
    });
  }

  placeRecommendedWidget(
    device: BlinkerDevice,
    recommendationId: string,
    variantIndex = 0,
    widgetOverride?: any
  ): any | null {
    return this.placeRecommendedWidgets(device, [{
      recommendationId,
      variantIndex,
      widget: widgetOverride
    }])[0] || null;
  }

  queueRecommendedWidget(
    device: BlinkerDevice,
    recommendationId: string,
    variantIndex = 0,
    widgetOverride?: any,
    options?: RecommendedWidgetPlacementOptions
  ): boolean {
    return this.queueRecommendedWidgets(device, [{
      recommendationId,
      variantIndex,
      widget: widgetOverride
    }], options);
  }

  queueRecommendedWidgets(
    device: BlinkerDevice,
    placements: RecommendedWidgetPlacement[],
    options?: RecommendedWidgetPlacementOptions
  ): boolean {
    const deviceName = this.getDeviceName(device);
    if (!deviceName) return false;
    const availableIds = new Set(this.getWidgetRecommendations(device).map(item => item.id));
    const queued = (Array.isArray(placements) ? placements : [])
      .filter(item => item && availableIds.has(item.recommendationId))
      .map(item => ({
        recommendationId: item.recommendationId,
        variantIndex: item.variantIndex || 0,
        widget: item.widget ? JSON.parse(JSON.stringify(item.widget)) : undefined
      }));
    if (queued.length === 0) return false;
    this.pendingWidgetPlacements.set(deviceName, {
      placements: queued,
      placementId: `generated-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      awaitRelease: !!options?.awaitRelease,
      released: !options?.awaitRelease,
      consumed: false,
      pointerId: options?.pointerId,
      pointerType: options?.pointerType,
      pointerOffset: options?.pointerOffset,
      returnUrl: options?.returnUrl
    });
    return true;
  }

  consumeRecommendedWidget(device: BlinkerDevice): any | null {
    return this.beginRecommendedWidgetPlacement(device)?.widget || null;
  }

  beginRecommendedWidgetPlacement(device: BlinkerDevice): {
    widget: any;
    widgets: any[];
    placementId: string;
    awaitRelease: boolean;
    released: boolean;
    pointerOffset?: { x: number; y: number };
    returnUrl?: string;
  } | null {
    const deviceName = this.getDeviceName(device);
    if (!deviceName) return null;
    const pending = this.pendingWidgetPlacements.get(deviceName);
    if (!pending || pending.consumed) return null;
    const placements = pending.placements.map(item => {
      const widget = item.widget ? JSON.parse(JSON.stringify(item.widget)) : undefined;
      if (widget) widget.__generatedPlacementPreview = pending.placementId;
      return { ...item, widget };
    });
    const widgets = this.placeRecommendedWidgets(device, placements, pending.placementId);
    if (widgets.length === 0) {
      this.pendingWidgetPlacements.delete(deviceName);
      return null;
    }
    pending.consumed = true;
    pending.previewWidgets = widgets;
    return {
      widget: widgets[0],
      widgets,
      placementId: pending.placementId,
      awaitRelease: pending.awaitRelease,
      released: pending.released,
      pointerOffset: pending.pointerOffset,
      returnUrl: pending.returnUrl
    };
  }

  releaseRecommendedWidgetPlacement(deviceOrName: BlinkerDevice | string): boolean {
    const deviceName = typeof deviceOrName === 'string'
      ? deviceOrName
      : this.getDeviceName(deviceOrName);
    const pending = this.pendingWidgetPlacements.get(deviceName);
    if (!pending || !pending.awaitRelease) return false;
    pending.released = true;
    return true;
  }

  getRecommendedWidgetPlacementState(device: BlinkerDevice) {
    const pending = this.pendingWidgetPlacements.get(this.getDeviceName(device));
    if (!pending) return null;
    return {
      placementId: pending.placementId,
      awaitRelease: pending.awaitRelease,
      released: pending.released,
      consumed: pending.consumed,
      count: pending.placements.length,
      pointerOffset: pending.pointerOffset,
      returnUrl: pending.returnUrl
    };
  }

  commitRecommendedWidgetPlacement(device: BlinkerDevice): boolean {
    const deviceName = this.getDeviceName(device);
    const pending = this.pendingWidgetPlacements.get(deviceName);
    if (!pending || !pending.previewWidgets?.length) return false;
    pending.previewWidgets.forEach(widget => delete widget.__generatedPlacementPreview);
    const layouter = this.getMutableLayouterData(device);
    const dashboard = Array.isArray(layouter.dashboard) ? layouter.dashboard : [];
    dashboard.forEach(widget => {
      if (widget?.__generatedPlacementPreview === pending.placementId) {
        delete widget.__generatedPlacementPreview;
      }
    });
    this.pendingWidgetPlacements.delete(deviceName);
    return true;
  }

  cancelRecommendedWidgetPlacement(device: BlinkerDevice): boolean {
    const deviceName = this.getDeviceName(device);
    const pending = this.pendingWidgetPlacements.get(deviceName);
    if (!pending) return false;
    const layouter = this.getMutableLayouterData(device);
    const dashboard = Array.isArray(layouter.dashboard) ? layouter.dashboard : [];
    const previewWidgets = new Set(pending.previewWidgets || []);
    const nextDashboard = dashboard.filter(widget => (
      !previewWidgets.has(widget)
      && widget?.__generatedPlacementPreview !== pending.placementId
    ));
    const removed = dashboard.length - nextDashboard.length;
    layouter.dashboard = nextDashboard;
    device.data = device.data || {};
    device.data['layouterData'] = layouter;
    device.data['widgetRecommendations'] = this.getWidgetRecommendations(device);
    this.pendingWidgetPlacements.delete(deviceName);
    return removed > 0;
  }

  private placeRecommendedWidgets(
    device: BlinkerDevice,
    placements: RecommendedWidgetPlacement[],
    placementId?: string
  ): any[] {
    const recommendations = new Map(
      this.getWidgetRecommendations(device).map(item => [item.id, item] as const)
    );
    const layouter = this.getLayouterData(device);
    const dashboard = Array.isArray(layouter.dashboard)
      ? layouter.dashboard.map(widget => this.normalizeWidget(widget))
      : [];
    const usedKeys = new Set(dashboard.map(widget => String(widget.key || '')));
    const usedRows = dashboard.reduce((maximum, item) => (
      Math.max(maximum, Number(item.y || 0) + Number(item.rows || 1))
    ), 0);
    let x = 0;
    let y = usedRows;
    let rowHeight = 0;
    const added: any[] = [];

    placements.forEach(item => {
      const recommendation = recommendations.get(item.recommendationId);
      if (!recommendation || usedKeys.has(recommendation.key)) return;
      const variantIndex = item.variantIndex || 0;
      const source = item.widget || recommendation.widgets[variantIndex] || recommendation.widgets[0];
      if (!source) return;
      const widget = this.normalizeWidget(JSON.parse(JSON.stringify(source)));
      if (x > 0 && x + widget.cols > GRID_COLS) {
        y += rowHeight;
        x = 0;
        rowHeight = 0;
      }
      if (y + widget.rows > MAX_GRID_ROWS) return;
      widget.x = x;
      widget.y = y;
      if (placementId) widget.__generatedPlacementPreview = placementId;
      dashboard.push(widget);
      added.push(widget);
      usedKeys.add(recommendation.key);
      x += widget.cols;
      rowHeight = Math.max(rowHeight, widget.rows);
    });

    if (added.length === 0) return [];
    layouter.dashboard = dashboard;
    device.data = device.data || {};
    device.data['layouterData'] = layouter;
    device.data['widgetRecommendations'] = this.getWidgetRecommendations(device);
    return added;
  }

  private describeWidgetRecommendation(type: string): string {
    const labels: Record<string, string> = {
      btn: '布尔或开关状态适合按键组件',
      ran: '带范围的数值适合滑块组件',
      num: '数值适合数值组件',
      tex: '字符串适合文本组件',
      img: '图片索引适合网络图片组件',
      col: '颜色通道适合调色盘组件',
      inp: '可写文本适合输入框组件'
    };
    return labels[type] || '根据设备 schema 推荐';
  }

  private repairInvalidAutoRange(widget: any, property: DeviceSchemaProperty) {
    if (widget?.type !== 'ran' || property?.widgetType !== 'ran') {
      return false;
    }

    const currentMin = this.readNumber(widget.min);
    const currentMax = this.readNumber(widget.max);
    if (currentMin != null && currentMax != null && currentMax > currentMin) {
      return false;
    }

    const defaults = this.buildWidgetForProperty(property);
    widget.min = defaults.min;
    widget.max = defaults.max;
    return true;
  }

  private cacheSchema(device: BlinkerDevice | null, schema: DeviceSchema): boolean {
    if (device && !this.schemaBelongsToDevice(device, schema)) {
      return false;
    }
    const deviceName = device ? this.getDeviceName(device) : schema.deviceId;
    if (deviceName) {
      this.schemaCache.set(deviceName, schema);
      this.schemaRevision.set(deviceName, (this.schemaRevision.get(deviceName) || 0) + 1);
      this.missingSchemaAt.delete(deviceName);
      this.pendingSchemaRefresh.delete(deviceName);
      this.persistSchema(deviceName, schema);
    }

    if (device) {
      device.data = device.data || {};
      device.data['tlvSchema'] = schema;
      if (device.data['tlvMeta']?.schemaRefreshRequired) {
        device.data['tlvMeta'] = {
          ...device.data['tlvMeta'],
          schemaRefreshRequired: false,
          schemaRefreshCompletedAt: Date.now()
        };
      }
    }
    return true;
  }

  private schemaBelongsToDevice(device: BlinkerDevice, schema: DeviceSchema): boolean {
    const schemaDeviceId = this.nonEmptyString(schema?.deviceId);
    if (!schemaDeviceId) return true;

    const config = device?.config as any;
    const identities = new Set<string>();
    [
      device?.deviceName,
      device?.id,
      config?.deviceName,
      config?.iotId,
      config?.clientId,
      config?.realDeviceName
    ].forEach(value => {
      const identity = this.nonEmptyString(value);
      if (identity) identities.add(identity);
    });
    return identities.size === 0 || identities.has(schemaDeviceId);
  }

  private normalizeSchema(raw: any): DeviceSchema | null {
    if (!raw || typeof raw !== 'object') {
      return null;
    }

    if (raw?.c && typeof raw.c === 'object') {
      raw = raw.c;
    }

    if (!raw || typeof raw !== 'object') {
      return null;
    }

    const properties = Array.isArray(raw.properties)
      ? raw.properties
      : Array.isArray(raw.fields)
        ? raw.fields
        : Array.isArray(raw.f)
          ? raw.f
          : null;

    if (!properties || properties.length === 0 || properties.length >= TLV_RESERVED_FIELD_MIN) {
      return null;
    }

    const schemaId = Number(raw.schemaId ?? raw.schema_id ?? raw.sid ?? raw.id ?? 0);
    if (!Number.isInteger(schemaId) || schemaId <= 0 || schemaId > 0xff) {
      return null;
    }
    const version = Number(raw.version ?? raw.v ?? 1);
    if (!Number.isInteger(version) || version <= 0) {
      return null;
    }

    const normalizedProperties = properties.map(item => this.normalizeSchemaProperty(item));
    if (normalizedProperties.some(item => item == null)) {
      return null;
    }

    const validProperties = normalizedProperties as DeviceSchemaProperty[];
    const fieldIds = new Set<number>();
    const fieldNames = new Set<string>();
    for (const property of validProperties) {
      if (fieldIds.has(property.id) || fieldNames.has(property.name)) {
        return null;
      }
      fieldIds.add(property.id);
      fieldNames.add(property.name);
    }

    return {
      schemaId,
      version,
      deviceId: this.nonEmptyString(raw.deviceId ?? raw.device_id ?? raw.did) || undefined,
      gatewayId: this.nonEmptyString(raw.gatewayId ?? raw.gateway_id ?? raw.gw) || undefined,
      properties: validProperties
    };
  }

  private normalizeSchemaProperty(raw: any): DeviceSchemaProperty | null {
    if (Array.isArray(raw)) {
      const id = Number(raw[0] ?? 0);
      if (!Number.isInteger(id) || id <= 0 || (id >= TLV_RESERVED_FIELD_MIN && id !== TLV_FIELD_SWITCH)) {
        return null;
      }

      const widgetKey = this.nonEmptyString(raw[1]);
      const propKey = this.expandPropCode(this.nonEmptyString(raw[2]));
      const widgetType = this.expandWidgetCode(this.nonEmptyString(raw[3]));
      const type = this.normalizeSchemaTypeName(raw[4]);
      const unit = this.nonEmptyString(raw[5]);
      const arrayIndex = this.readNumber(raw[6] ?? (typeof raw[5] === 'number' ? raw[5] : undefined));
      const name = widgetKey && propKey ? `${widgetKey}.${propKey}` : widgetKey || propKey;

      if (
        !widgetKey
        || !propKey
        || !name
        || !type
        || this.isSyntheticFieldKey(widgetKey)
        || this.isSyntheticFieldKey(propKey)
        || (arrayIndex != null && (!Number.isInteger(arrayIndex) || arrayIndex < 0 || arrayIndex > 127))
      ) {
        return null;
      }
      if (id === TLV_FIELD_SWITCH && (widgetKey !== 'switch' || (propKey !== 'swi' && propKey !== 'switch'))) {
        return null;
      }

      return {
        id,
        name,
        type,
        widgetKey,
        propKey,
        widgetType,
        unit: unit || undefined,
        arrayIndex: arrayIndex ?? undefined,
        min: this.readNumber(raw[7]) ?? undefined,
        max: this.readNumber(raw[8]) ?? undefined,
        label: this.nonEmptyString(raw[9]) || undefined
      };
    }

    if (!raw || typeof raw !== 'object') {
      return null;
    }

    const id = Number(raw.id ?? 0);
    if (!Number.isInteger(id) || id <= 0 || (id >= TLV_RESERVED_FIELD_MIN && id !== TLV_FIELD_SWITCH)) {
      return null;
    }

    const declaredName = this.nonEmptyString(raw.name);
    let widgetKey = this.nonEmptyString(raw.widgetKey ?? raw.widget_key ?? raw.widget ?? raw.key ?? raw.k);
    let propKey = this.expandPropCode(this.nonEmptyString(raw.propKey ?? raw.prop_key ?? raw.property ?? raw.attr ?? raw.attribute ?? raw.p));
    const dotIndex = declaredName.indexOf('.');
    if (!widgetKey && declaredName) {
      widgetKey = dotIndex > 0 ? declaredName.slice(0, dotIndex) : declaredName;
    }
    if (!propKey && declaredName) {
      propKey = dotIndex > 0 && dotIndex < declaredName.length - 1
        ? declaredName.slice(dotIndex + 1)
        : '$value';
    }
    const name = declaredName || (widgetKey && propKey ? `${widgetKey}.${propKey}` : '');

    const type = this.normalizeSchemaTypeName(raw.type ?? raw.valueType ?? raw.value_type ?? raw.T);
    const arrayIndex = this.readNumber(raw.arrayIndex ?? raw.array_index ?? raw.index);
    if (
      !widgetKey
      || !propKey
      || !name
      || !type
      || this.isSyntheticFieldKey(widgetKey)
      || this.isSyntheticFieldKey(propKey)
      || (arrayIndex != null && (!Number.isInteger(arrayIndex) || arrayIndex < 0 || arrayIndex > 127))
    ) {
      return null;
    }
    if (id === TLV_FIELD_SWITCH && (widgetKey !== 'switch' || (propKey !== 'swi' && propKey !== 'switch'))) {
      return null;
    }

    return {
      id,
      name,
      type,
      widgetKey,
      propKey,
      widgetType: this.expandWidgetCode(this.nonEmptyString(raw.widgetType ?? raw.widget_type ?? raw.uiType ?? raw.ui_type ?? raw.w)),
      arrayIndex,
      unit: raw.unit ? String(raw.unit) : undefined,
      min: this.readNumber(raw.min),
      max: this.readNumber(raw.max),
      alias: raw.alias,
      label: raw.label ? String(raw.label) : undefined
    };
  }

  private async decodeIncomingTlv(device: BlinkerDevice, bytes: Uint8Array): Promise<DecodedIncomingPayload | null> {
    const candidates = this.buildDecodedTlvCandidates(bytes);
    if (candidates.length === 0) {
      return null;
    }

    const cachedSchema = this.getCachedSchema(device);
    let schema = cachedSchema ? this.normalizeSchema(cachedSchema) : null;

    const selectedCandidate = this.selectDecodedTlvCandidate(candidates, schema);
    const decoded = selectedCandidate?.decoded;
    if (!decoded) {
      return null;
    }

    const schemaIndependent = this.isSchemaIndependentEntries(decoded.entries);
    const deviceName = this.getDeviceName(device);
    if (deviceName && this.pendingSchemaRefresh.has(deviceName) && !schemaIndependent) {
      return null;
    }

    if (!schema && !schemaIndependent) {
      this.markSchemaRefreshRequired(device, decoded, 'schema-missing');
      return null;
    }

    if (schema && schema.schemaId !== decoded.schemaId && !schemaIndependent) {
      this.markSchemaRefreshRequired(device, decoded, 'schema-session-mismatch', undefined, schema.schemaId);
      return null;
    }

    if (schema && !schemaIndependent) {
      const validation = this.validateSchemaBoundEntries(decoded.entries, schema);
      if (!validation.valid) {
        this.markSchemaRefreshRequired(
          device,
          decoded,
          validation.reason!,
          validation.fieldId,
          schema.schemaId
        );
        return null;
      }
    }

    const onlineStatusEntry = decoded.entries.find(entry => entry.fieldId === TLV_FIELD_ONLINE_STATUS);
    if (onlineStatusEntry) {
      const onlineStatus = this.decodeBinaryOnlineStatus(onlineStatusEntry.value);
      if (!onlineStatus) return null;
      this.applyOnlineStatusControl(device, onlineStatus);
      return {
        protocol: 'tlv',
        data: { c: onlineStatus },
        raw: bytes,
        control: true,
        sourceDeviceName: this.getDeviceName(device),
        schemaId: decoded.schemaId,
        mode: decoded.mode,
        alias: decoded.alias
      };
    }

    if (schema) {
      this.cacheSchema(device, schema);
      this.ensureAutoWidgets(device, schema);
    }

    const serverTimeEntry = decoded.entries.find(entry => entry.fieldId === TLV_FIELD_SERVER_TIME);
    const cacheTimeEntry = decoded.entries.find(entry => entry.fieldId === TLV_FIELD_CACHE_TIME);
    const serverTime = this.readServerTimeEntry(serverTimeEntry) ?? Date.now();
    const publishedAt = this.readNumber(cacheTimeEntry?.value) ?? serverTime;
    const commandSequenceEntry = decoded.entries.find(
      entry => entry.fieldId === TLV_FIELD_COMMAND_SEQUENCE
    );
    if (commandSequenceEntry && commandSequenceEntry.type !== 0x06) return null;
    const commandSequence = commandSequenceEntry
      ? (Number(commandSequenceEntry.value) & 0xff)
      : undefined;
    const dataEntries = decoded.entries.filter(entry => (
      entry.fieldId !== TLV_FIELD_SERVER_TIME
      && entry.fieldId !== TLV_FIELD_CACHE_TIME
      && entry.fieldId !== TLV_FIELD_COMMAND_SEQUENCE
    ));
    const data = this.entriesToLegacyData(dataEntries, schema);
    const sourceDeviceName = schema?.deviceId || this.getDeviceName(device);
    device.data = device.data || {};
    device.data['tlvMeta'] = {
      alias: decoded.alias,
      mode: decoded.mode,
      schemaId: decoded.schemaId,
      serverTime,
      updatedAt: serverTime,
      commandSequence,
      schemaRefreshRequired: false
    };

    return {
      protocol: 'tlv',
      data,
      raw: bytes,
      sourceDeviceName,
      schema,
      schemaId: decoded.schemaId,
      mode: decoded.mode,
      alias: decoded.alias,
      cached: !!cacheTimeEntry,
      publishedAt,
      commandSequence
    };
  }

  private markSchemaRefreshRequired(
    device: BlinkerDevice,
    decoded: DecodedTlvPayload,
    reason: TlvSchemaRejectReason,
    fieldId?: number,
    expectedSchemaId: number | null = null
  ): void {
    const deviceName = this.getDeviceName(device);
    if (!deviceName) return;

    const now = Date.now();
    const current = this.pendingSchemaRefresh.get(deviceName);
    const pending: PendingSchemaRefresh = {
      reason,
      receivedSchemaId: decoded.schemaId,
      expectedSchemaId,
      fieldId,
      rejectedAt: now,
      requestedAt: current?.receivedSchemaId === decoded.schemaId
        ? current.requestedAt
        : 0
    };
    this.pendingSchemaRefresh.set(deviceName, pending);
    this.missingSchemaAt.set(deviceName, now);

    device.data = device.data || {};
    device.data['tlvMeta'] = {
      ...(device.data['tlvMeta'] || {}),
      alias: decoded.alias,
      mode: decoded.mode,
      schemaId: decoded.schemaId,
      expectedSchemaId,
      schemaRefreshRequired: true,
      schemaRejectReason: reason,
      rejectedFieldId: fieldId,
      rejectedAt: now
    };
  }

  private validateSchemaBoundEntries(
    entries: TlvEntry[],
    schema: DeviceSchema
  ): { valid: boolean; reason?: TlvSchemaRejectReason; fieldId?: number } {
    const propertiesById = new Map<number, DeviceSchemaProperty>();
    schema.properties.forEach(property => propertiesById.set(property.id, property));
    const seenFieldIds = new Set<number>();

    for (const entry of entries) {
      if (entry.fieldId >= TLV_RESERVED_FIELD_MIN) {
        if (!this.isKnownReservedFieldId(entry.fieldId)) {
          return { valid: false, reason: 'unknown-field-id', fieldId: entry.fieldId };
        }
        continue;
      }

      const property = propertiesById.get(entry.fieldId);
      if (!property || seenFieldIds.has(entry.fieldId)) {
        return { valid: false, reason: 'unknown-field-id', fieldId: entry.fieldId };
      }
      seenFieldIds.add(entry.fieldId);

      const widgetKey = this.getPropertyWidgetKey(property);
      const propKey = this.getPropertyPropKey(property);
      if (
        !widgetKey
        || !propKey
        || this.isSyntheticFieldKey(widgetKey)
        || this.isSyntheticFieldKey(propKey)
      ) {
        return { valid: false, reason: 'schema-field-mapping-invalid', fieldId: entry.fieldId };
      }

      const expectedType = this.getSchemaPropertyTlvType(property);
      if (expectedType == null || entry.type !== expectedType) {
        return { valid: false, reason: 'schema-type-mismatch', fieldId: entry.fieldId };
      }
    }

    return { valid: true };
  }

  private getSchemaPropertyTlvType(property: DeviceSchemaProperty): number | null {
    switch (this.normalizeSchemaTypeName(property?.type)) {
      case 'string':
        return 0x00;
      case 'int16':
        return 0x01;
      case 'int32':
        return 0x02;
      case 'float':
        return 0x03;
      case 'bool':
        return 0x04;
      case 'bytes':
        return 0x05;
      case 'int8':
        return 0x06;
      case 'double':
        return 0x07;
      default:
        return null;
    }
  }

  private isKnownReservedFieldId(fieldId: number): boolean {
    return fieldId === TLV_FIELD_LEGACY_JSON
      || fieldId === TLV_FIELD_GET
      || fieldId === TLV_FIELD_RT
      || fieldId === TLV_FIELD_STATE
      || fieldId === TLV_FIELD_SWITCH
      || fieldId === TLV_FIELD_ONLINE_STATUS
      || fieldId === TLV_FIELD_ACCOUNT_CONTROL_REQUEST
      || fieldId === TLV_FIELD_ACCOUNT_ALIAS_MANIFEST
      || fieldId === TLV_FIELD_ACCOUNT_ALIAS_CHUNK
      || fieldId === TLV_FIELD_ACCOUNT_KNOWN_VERSIONS
      || fieldId === TLV_FIELD_ACCOUNT_SNAPSHOT
      || fieldId === TLV_FIELD_SERVER_TIME
      || fieldId === TLV_FIELD_CACHE_TIME
      || fieldId === TLV_FIELD_COMMAND_SEQUENCE;
  }

  private decodeBinaryOnlineStatus(value: any): any | null {
    const bytes = this.toUint8Array(value);
    if (!bytes || bytes.length !== 23 || bytes[0] !== 0x01) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const asMillis = (offset: number) => {
      const seconds = view.getUint32(offset, false);
      return seconds > 0 ? seconds * 1000 : null;
    };
    const flags = bytes[1];
    return {
      t: 'o',
      st: (flags & 0x08) !== 0 ? 1 : 0,
      m: bytes[2] === 1 ? 'mqtt' : bytes[2] === 2 ? 'http' : null,
      ha: (flags & 0x01) !== 0,
      haf: (flags & 0x02) !== 0,
      mo: (flags & 0x04) !== 0,
      hat: asMillis(3),
      mct: asMillis(7),
      mls: asMillis(11),
      la: asMillis(15),
      u: asMillis(19),
      ts: Date.now()
    };
  }

  private isSchemaIndependentEntries(entries: TlvEntry[]): boolean {
    return Array.isArray(entries)
      && entries.length > 0
      && entries.every(entry => (
        entry.fieldId >= TLV_RESERVED_FIELD_MIN
        && this.isKnownReservedFieldId(entry.fieldId)
      ));
  }

  private tryDecodeForwardedTlv(bytes: Uint8Array): DecodedTlvPayload | null {
    if (!bytes || bytes.length < 4 || bytes[0] !== TLV_MAGIC) {
      return null;
    }
    if (!this.isValidTlvMode(bytes[1])) {
      return null;
    }

    try {
      return {
        mode: bytes[1],
        alias: bytes[2],
        schemaId: bytes[3],
        entries: this.decodeEntries(bytes, 4)
      };
    } catch (error) {
      return null;
    }
  }

  private tryDecodeDirectTlv(bytes: Uint8Array): DecodedTlvPayload | null {
    if (!bytes || bytes.length < 3 || bytes[0] !== TLV_MAGIC) {
      return null;
    }
    if (!this.isValidTlvMode(bytes[1])) {
      return null;
    }

    try {
      return {
        mode: bytes[1],
        alias: null,
        schemaId: bytes[2],
        entries: this.decodeEntries(bytes, 3)
      };
    } catch (error) {
      return null;
    }
  }

  private buildDecodedTlvCandidates(bytes: Uint8Array): DecodedTlvCandidate[] {
    const candidates: DecodedTlvCandidate[] = [];
    const forwarded = this.tryDecodeForwardedTlv(bytes);
    const direct = this.tryDecodeDirectTlv(bytes);

    if (forwarded) {
      candidates.push({
        frameType: 'forwarded',
        decoded: forwarded
      });
    }

    if (direct) {
      candidates.push({
        frameType: 'direct',
        decoded: direct
      });
    }

    return candidates;
  }

  private selectDecodedTlvCandidate(candidates: DecodedTlvCandidate[], schema: DeviceSchema | null): DecodedTlvCandidate | null {
    if (candidates.length === 0) {
      return null;
    }

    return candidates
      .slice()
      .sort((left, right) => this.scoreDecodedTlvCandidate(right, schema) - this.scoreDecodedTlvCandidate(left, schema))[0] || null;
  }

  private scoreDecodedTlvCandidate(candidate: DecodedTlvCandidate, schema: DeviceSchema | null): number {
    let score = candidate.frameType === 'forwarded' ? 1 : 0;
    const entries = candidate.decoded.entries || [];

    if (schema) {
      if (candidate.decoded.schemaId === schema.schemaId) {
        score += 1000;
      } else {
        score -= 1000;
      }

      const knownFieldIds = new Set(schema.properties.map(property => property.id));
      const matchedFields = entries.filter(entry => knownFieldIds.has(entry.fieldId)).length;
      score += matchedFields * 20;
      score -= (entries.length - matchedFields) * 5;
    }

    score += Math.min(entries.length, 10);
    return score;
  }

  private decodeEntries(bytes: Uint8Array, start: number): TlvEntry[] {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const entries: TlvEntry[] = [];
    let pos = start;

    while (pos < bytes.length) {
      if (pos + 2 > bytes.length) {
        throw new Error('TLV entry header truncated');
      }

      const fieldId = bytes[pos++];
      if (fieldId === 0) {
        throw new Error('TLV fieldId 0 is invalid');
      }
      const type = bytes[pos++];
      if (type === TLV_TYPE_BOOL_PACK) {
        const result = this.readBoolPackValue(bytes, pos);
        if (fieldId + result.values.length > TLV_RESERVED_FIELD_MIN) {
          throw new Error('TLV bool-pack crosses the reserved field namespace');
        }
        pos = result.nextPos;
        result.values.forEach((value, index) => {
          entries.push({
            fieldId: fieldId + index,
            type: 0x04,
            value
          });
        });
        continue;
      }

      const result = this.readTlvValue(view, bytes, pos, type);
      pos = result.nextPos;
      entries.push({
        fieldId,
        type,
        value: result.value
      });
    }

    return entries;
  }

  private readBoolPackValue(bytes: Uint8Array, pos: number): { values: boolean[]; nextPos: number } {
    const count = bytes[pos++];
    if (typeof count === 'undefined' || count <= 0) {
      throw new Error('TLV bool-pack count invalid');
    }

    const byteCount = Math.ceil(count / 8);
    if (pos + byteCount > bytes.length) {
      throw new Error('TLV bool-pack truncated');
    }

    const values: boolean[] = [];
    for (let index = 0; index < count; index++) {
      const mask = bytes[pos + Math.floor(index / 8)] || 0;
      values.push((mask & (1 << (index % 8))) !== 0);
    }

    return {
      values,
      nextPos: pos + byteCount
    };
  }

  private readTlvValue(view: DataView, bytes: Uint8Array, pos: number, type: number) {
    switch (type) {
      case 0x00: {
        const len = bytes[pos];
        if (typeof len === 'undefined' || pos + 1 + len > bytes.length) {
          throw new Error('TLV string truncated');
        }
        const start = pos + 1;
        const end = start + len;
        return {
          value: this.textDecoder.decode(bytes.slice(start, end)),
          nextPos: end
        };
      }
      case 0x01:
        if (pos + 2 > bytes.length) throw new Error('TLV int16 truncated');
        return {
          value: view.getInt16(pos, false),
          nextPos: pos + 2
        };
      case 0x02:
        if (pos + 4 > bytes.length) throw new Error('TLV int32 truncated');
        return {
          value: view.getInt32(pos, false),
          nextPos: pos + 4
        };
      case 0x03:
        if (pos + 4 > bytes.length) throw new Error('TLV float truncated');
        return {
          value: view.getFloat32(pos, false),
          nextPos: pos + 4
        };
      case 0x04:
        if (pos + 1 > bytes.length) throw new Error('TLV bool truncated');
        if (bytes[pos] !== 0 && bytes[pos] !== 1) throw new Error('TLV bool value invalid');
        return {
          value: bytes[pos] === 1,
          nextPos: pos + 1
        };
      case 0x05: {
        const len = bytes[pos];
        if (typeof len === 'undefined' || pos + 1 + len > bytes.length) {
          throw new Error('TLV bytes truncated');
        }
        const start = pos + 1;
        const end = start + len;
        return {
          value: bytes.slice(start, end),
          nextPos: end
        };
      }
      case 0x06:
        if (pos + 1 > bytes.length) throw new Error('TLV int8 truncated');
        return {
          value: view.getInt8(pos),
          nextPos: pos + 1
        };
      case 0x07:
        if (pos + 8 > bytes.length) throw new Error('TLV double truncated');
        return {
          value: view.getFloat64(pos, false),
          nextPos: pos + 8
        };
      default:
        throw new Error(`unknown TLV type ${type}`);
    }
  }

  private entriesToLegacyData(entries: TlvEntry[], schema: DeviceSchema | null) {
    const data = {};
    const propertiesById = new Map<number, DeviceSchemaProperty>();

    if (schema && Array.isArray(schema.properties)) {
      schema.properties.forEach(property => {
        propertiesById.set(property.id, property);
      });
    }

    entries.forEach(entry => {
      if (entry.fieldId === TLV_FIELD_STATE) {
        data['state'] = entry.value ? 'online' : 'offline';
        return;
      }

      if (entry.fieldId === TLV_FIELD_SWITCH) {
        data['switch'] = entry.value ? 'on' : 'off';
        return;
      }

      const property = propertiesById.get(entry.fieldId);
      if (!property) {
        return;
      }

      const widgetKey = this.getPropertyWidgetKey(property);
      const propKey = this.getPropertyPropKey(property);
      if (
        !widgetKey
        || !propKey
        || this.isSyntheticFieldKey(widgetKey)
        || this.isSyntheticFieldKey(propKey)
      ) {
        return;
      }

      if (propKey === '$value') {
        data[widgetKey] = this.toComponentPropertyValue(entry.value, property, entry.type, propKey);
        return;
      }

      const arrayIndex = this.getPropertyArrayIndex(property);
      if (arrayIndex != null) {
        const index = arrayIndex;
        if (index == null) return;
        if (!Array.isArray(data[widgetKey])) data[widgetKey] = [];
        data[widgetKey][index] = this.toComponentPropertyValue(entry.value, property, entry.type, propKey);
        return;
      }

      if (!this.isPlainObject(data[widgetKey])) {
        data[widgetKey] = {};
      }

      data[widgetKey][propKey] = this.toComponentPropertyValue(entry.value, property, entry.type, propKey);

      if ((propKey === 'val' || propKey === 'value') && property.unit && typeof data[widgetKey].uni === 'undefined') {
        data[widgetKey].uni = property.unit;
      }
    });

    return data;
  }

  mergeIncomingValue(currentValue: any, incomingValue: any) {
    if (incomingValue instanceof Uint8Array) {
      return incomingValue;
    }

    if (Array.isArray(incomingValue)) {
      return incomingValue.slice();
    }

    if (!this.isPlainObject(incomingValue)) {
      return incomingValue;
    }

    const merged = this.isPlainObject(currentValue)
      ? { ...currentValue }
      : {};

    Object.keys(incomingValue).forEach(key => {
      merged[key] = incomingValue[key];
    });

    return merged;
  }

  private getPropertyWidgetKey(property: DeviceSchemaProperty | undefined): string {
    if (!property) return '';
    if (property.widgetKey) return property.widgetKey;

    const dotIndex = property.name.indexOf('.');
    if (dotIndex > 0) {
      return property.name.slice(0, dotIndex);
    }

    return this.isSyntheticFieldKey(property.name) ? '' : property.name;
  }

  private getPropertyPropKey(property: DeviceSchemaProperty | undefined): string {
    if (!property) return '';
    if (property.propKey) return property.propKey;

    const dotIndex = property.name.indexOf('.');
    if (dotIndex > 0 && dotIndex < property.name.length - 1) {
      return property.name.slice(dotIndex + 1);
    }

    return this.isSyntheticFieldKey(property.name) ? '' : '$value';
  }

  private isSyntheticFieldKey(value: any): boolean {
    return /^field_\d+$/i.test(String(value || '').trim());
  }

  private getPropertyDisplayKey(property: DeviceSchemaProperty): string {
    return this.getPropertyWidgetKey(property) || property.name;
  }

  private getPropertyDisplayName(property: DeviceSchemaProperty): string {
    const widgetKey = this.getPropertyWidgetKey(property);
    const propKey = this.getPropertyPropKey(property);
    return widgetKey && propKey ? `${widgetKey}.${propKey}` : property.name;
  }

  private toComponentPropertyValue(value: any, property: DeviceSchemaProperty | undefined, rawType: number, propKey: string) {
    const type = property?.type || this.normalizeTypeNameByCode(rawType);

    if (value instanceof Uint8Array) {
      return this.bytesToHex(value);
    }

    if (propKey === 'swi' || propKey === 'switch') {
      if (type === 'bool' || typeof value === 'boolean') {
        return value ? 'on' : 'off';
      }
      return String(value);
    }

    if (propKey === 'state' && (type === 'bool' || typeof value === 'boolean')) {
      return value ? 'online' : 'offline';
    }

    if (propKey === 'val' || propKey === 'value' || propKey === 'min' || propKey === 'max' || propKey === 'img') {
      const numericValue = this.readNumber(value);
      return numericValue == null ? value : numericValue;
    }

    if (type === 'bytes') {
      return this.bytesToHex(value);
    }

    if (type === 'bool') {
      return !!value;
    }

    if (type === 'int16' || type === 'int32' || type === 'integer') {
      const numericValue = this.readNumber(value);
      return numericValue == null ? 0 : Math.round(numericValue);
    }

    if (type === 'float' || type === 'number') {
      const numericValue = this.readNumber(value);
      return numericValue == null ? 0 : numericValue;
    }

    return value == null ? '' : String(value);
  }

  private toLegacyValue(value: any, property: DeviceSchemaProperty | undefined, rawType: number) {
    const type = property?.type || this.normalizeTypeNameByCode(rawType);
    const unit = property?.unit || '';

    if (type === 'bool') {
      const boolValue = !!value;
      return {
        raw: boolValue,
        val: boolValue ? 1 : 0,
        value: boolValue ? 1 : 0,
        swi: boolValue ? 'on' : 'off',
        switch: boolValue ? 'on' : 'off',
        tex1: boolValue ? 'true' : 'false',
        uni: unit,
        type
      };
    }

    if (type === 'int16' || type === 'int32' || type === 'integer') {
      const numericValue = Math.round(Number(value) || 0);
      return {
        raw: numericValue,
        val: numericValue,
        value: numericValue,
        uni: unit,
        min: this.readNumber(property?.min) ?? Math.min(0, numericValue),
        max: this.readNumber(property?.max) ?? Math.max(100, numericValue),
        type
      };
    }

    if (type === 'float' || type === 'number') {
      const numericValue = Number(value) || 0;
      const absValue = Math.abs(numericValue);
      return {
        raw: numericValue,
        val: numericValue,
        value: numericValue,
        uni: unit,
        min: this.readNumber(property?.min) ?? Math.min(0, Math.floor(numericValue)),
        max: this.readNumber(property?.max) ?? Math.max(100, Math.ceil(absValue * 1.25)),
        type
      };
    }

    if (type === 'bytes') {
      const hexValue = this.bytesToHex(value);
      return {
        raw: hexValue,
        value: hexValue,
        tex: hexValue,
        tex1: hexValue,
        uni: unit,
        type
      };
    }

    const stringValue = value == null ? '' : String(value);
    return {
      raw: stringValue,
      value: stringValue,
      tex: stringValue,
      tex1: stringValue,
      uni: unit,
      type: type || 'string'
    };
  }

  private parseOutgoingMessage(message: any) {
    if (message == null) {
      return null;
    }

    if (typeof message === 'string') {
      try {
        return JSON.parse(message);
      } catch (error) {
        return null;
      }
    }

    if (typeof message === 'object') {
      return message;
    }

    return null;
  }

  private outgoingMessageText(message: any): string {
    if (message == null) return '';
    if (typeof message === 'string') return message;
    try {
      return JSON.stringify(message);
    } catch (error) {
      return String(message);
    }
  }

  private pushEncodedEntry(entries: number[], fieldId: number, encoded: { type: number; bytes: number[] }) {
    entries.push(fieldId & 0xff, encoded.type & 0xff, ...encoded.bytes);
  }

  private encodeStringValue(value: string): { type: number; bytes: number[] } {
    const bytes = this.textEncoder.encode(value || '');
    const limited = bytes.length > 255 ? bytes.slice(0, 255) : bytes;
    return {
      type: 0x00,
      bytes: [limited.length, ...Array.from(limited)]
    };
  }

  private encodeGetValue(value: any): { type: number; bytes: number[] } {
    const command = String(value ?? '').trim().toLowerCase();
    const opcode = TLV_GET_OPCODES[command];
    if (typeof opcode === 'number') {
      return { type: 0x06, bytes: [opcode] };
    }
    return this.encodeStringValue(String(value ?? ''));
  }

  private encodeServerTimeValue(): { type: number; bytes: number[] } {
    const seconds = Math.max(0, Math.min(0xffffffff, Math.floor(Date.now() / 1000))) >>> 0;
    return {
      type: 0x05,
      bytes: [
        4,
        (seconds >>> 24) & 0xff,
        (seconds >>> 16) & 0xff,
        (seconds >>> 8) & 0xff,
        seconds & 0xff
      ]
    };
  }

  private shouldAppendAppServerTime(device: BlinkerDevice): boolean {
    const deviceName = this.getDeviceName(device) || 'unknown';
    const now = Date.now();
    const lastSent = this.appTimeSyncLastSent[deviceName] || 0;
    if (lastSent && now - lastSent < this.appTimeSyncIntervalMs) {
      return false;
    }

    this.appTimeSyncLastSent[deviceName] = now;
    return true;
  }

  private selectOutgoingMode(schema: DeviceSchema | null, payloadObject: any): number {
    if (!payloadObject || typeof payloadObject !== 'object' || Array.isArray(payloadObject)) {
      return TLV_MODE_NORMAL;
    }

    if (typeof payloadObject.rt !== 'undefined') {
      return TLV_MODE_REALTIME;
    }

    const keys = Object.keys(payloadObject);
    if (keys.some(key => key === 'joy' || key === 'joystick' || key === 'gps')) {
      return TLV_MODE_REALTIME;
    }

    if (schema?.properties?.length) {
      for (const key of keys) {
        const property = schema.properties.find(item => this.getPropertyWidgetKey(item) === key || item.name === key);
        const widgetType = property?.widgetType || '';
        if (widgetType === 'joy' || widgetType === 'joystick' || widgetType === 'video') {
          return TLV_MODE_REALTIME;
        }
      }
    }

    return TLV_MODE_NORMAL;
  }

  private encodeOutgoingKey(schema: DeviceSchema, key: string, rawValue: any): Array<{ property: DeviceSchemaProperty; encoded: { type: number; bytes: number[] } }> {
    if (this.isPlainObject(rawValue)) {
      const objectEntries: Array<{ property: DeviceSchemaProperty; encoded: { type: number; bytes: number[] } }> = [];
      Object.keys(rawValue).forEach(propKey => {
        const property = schema.properties.find(item =>
          this.getPropertyWidgetKey(item) === key && this.getPropertyPropKey(item) === propKey
        );
        if (!property) return;

        const encoded = this.encodePropertyValue(property, rawValue[propKey]);
        if (encoded) {
          objectEntries.push({ property, encoded });
        }
      });

      return objectEntries;
    }

    if (Array.isArray(rawValue)) {
      return this.encodeArrayValue(schema, key, rawValue);
    }

    const exactProperty = schema.properties.find(item => item.name === key && !this.getPropertyPropKey(item));
    const property = exactProperty || this.findMainPropertyForWidget(schema, key, rawValue);
    if (!property) {
      return [];
    }

    const encoded = this.encodePropertyValue(property, rawValue);
    return encoded ? [{ property, encoded }] : [];
  }

  private findMainPropertyForWidget(schema: DeviceSchema, key: string, rawValue: any): DeviceSchemaProperty | null {
    const candidates = schema.properties.filter(item => this.getPropertyWidgetKey(item) === key);
    if (!candidates.length) return null;

    const normalizedString = typeof rawValue === 'string' ? rawValue.trim().toLowerCase() : '';
    if (normalizedString === 'on' || normalizedString === 'off' || normalizedString === 'tap' || normalizedString === 'press' || normalizedString === 'pressup') {
      const switchProperty = candidates.find(item => {
        const propKey = this.getPropertyPropKey(item);
        return propKey === 'swi' || propKey === 'switch';
      });
      if (switchProperty) return switchProperty;
    }

    if (typeof rawValue === 'number') {
      const valueProperty = candidates.find(item => {
        const propKey = this.getPropertyPropKey(item);
        return propKey === 'val' || propKey === 'value';
      });
      if (valueProperty) return valueProperty;
    }

    return candidates.find(item => {
      const propKey = this.getPropertyPropKey(item);
      return propKey === 'val' || propKey === 'value' || propKey === 'swi' || propKey === 'switch' || propKey === 'tex';
    }) || candidates[0];
  }

  private encodeArrayValue(schema: DeviceSchema, key: string, values: any[]): Array<{ property: DeviceSchemaProperty; encoded: { type: number; bytes: number[] } }> {
    const encodedItems: Array<{ property: DeviceSchemaProperty; encoded: { type: number; bytes: number[] } }> = [];
    const indexedCandidates = schema.properties
      .filter(item => this.getPropertyWidgetKey(item) === key)
      .map(property => ({ property, index: this.getPropertyArrayIndex(property) }))
      .filter(item => item.index != null && item.index >= 0 && item.index < values.length);
    const indexedByPosition = new Map<number, { property: DeviceSchemaProperty; index: number }>();

    indexedCandidates.forEach(item => {
      const index = item.index!;
      const current = indexedByPosition.get(index);
      if (!current || this.getArrayPropertyPriority(item.property) > this.getArrayPropertyPriority(current.property)) {
        indexedByPosition.set(index, { property: item.property, index });
      }
    });

    const indexedProperties = Array.from(indexedByPosition.values())
      .sort((left, right) => (left.index! - right.index!));

    indexedProperties.forEach(item => {
      const encoded = this.encodePropertyValue(item.property, values[item.index!]);
      if (encoded) {
        encodedItems.push({ property: item.property, encoded });
      }
    });

    if (encodedItems.length > 0) {
      return encodedItems;
    }

    const exactProperty = schema.properties.find(item => item.name === key && !this.getPropertyPropKey(item));
    const fallbackProperty = exactProperty || schema.properties.find(item => this.getPropertyWidgetKey(item) === key);
    if (!fallbackProperty) {
      return [];
    }

    const encoded = this.encodePropertyValue(fallbackProperty, values);
    return encoded ? [{ property: fallbackProperty, encoded }] : [];
  }

  private getArrayPropertyPriority(property: DeviceSchemaProperty): number {
    const propKey = this.getPropertyPropKey(property).toLowerCase();
    if (['x', 'y', 'r', 'g', 'b', 'w', 'bright', 'brightness'].includes(propKey)) {
      return 2;
    }
    if (typeof property.arrayIndex === 'number' && Number.isFinite(property.arrayIndex)) {
      return 1;
    }
    return 0;
  }

  private getPropertyArrayIndex(property: DeviceSchemaProperty | undefined): number | null {
    if (!property) return null;
    if (typeof property.arrayIndex === 'number' && Number.isFinite(property.arrayIndex)) {
      return property.arrayIndex;
    }

    const propKey = this.getPropertyPropKey(property).toLowerCase();
    const numericIndex = this.readNumber(propKey);
    if (numericIndex != null) {
      return numericIndex;
    }

    if (propKey === 'x') return 0;
    if (propKey === 'y') return 1;
    if (propKey === 'r') return 0;
    if (propKey === 'g') return 1;
    if (propKey === 'b') return 2;
    if (propKey === 'w' || propKey === 'bright' || propKey === 'brightness') return 3;

    return null;
  }

  private encodePropertyValue(property: DeviceSchemaProperty, rawValue: any): { type: number; bytes: number[] } | null {
    const type = property?.type || 'string';
    const scalarValue = this.extractScalarValue(rawValue);
    const propKey = this.getPropertyPropKey(property);

    if (propKey === 'swi' || propKey === 'switch') {
      const commandCode = this.toButtonCommandCode(scalarValue);
      if (commandCode != null) {
        return {
          type: 0x06,
          bytes: [commandCode & 0xff]
        };
      }

      if (typeof scalarValue === 'string') {
        const bytes = this.textEncoder.encode(scalarValue);
        if (bytes.length > 255) return null;
        return {
          type: 0x00,
          bytes: [bytes.length, ...Array.from(bytes)]
        };
      }
    }

    if (type === 'bool') {
      const normalized = this.toBooleanValue(scalarValue);
      if (normalized == null) return null;
      return {
        type: 0x04,
        bytes: [normalized ? 1 : 0]
      };
    }

    if (type === 'int16') {
      const numericValue = this.readNumber(scalarValue);
      if (numericValue == null) return null;
      const value = Math.round(numericValue);
      return {
        type: 0x01,
        bytes: [(value >> 8) & 0xff, value & 0xff]
      };
    }

    if (type === 'int8' || type === 'byte' || type === 'char') {
      const numericValue = this.readNumber(scalarValue);
      if (numericValue == null) return null;
      const value = Math.max(-128, Math.min(127, Math.round(numericValue)));
      return {
        type: 0x06,
        bytes: [value & 0xff]
      };
    }

    if (type === 'int32' || type === 'integer') {
      const numericValue = this.readNumber(scalarValue);
      if (numericValue == null) return null;
      const value = Math.round(numericValue) | 0;
      return {
        type: 0x02,
        bytes: [
          (value >> 24) & 0xff,
          (value >> 16) & 0xff,
          (value >> 8) & 0xff,
          value & 0xff
        ]
      };
    }

    if (type === 'double') {
      const numericValue = this.readNumber(scalarValue);
      if (numericValue == null) return null;
      const view = new DataView(new ArrayBuffer(8));
      view.setFloat64(0, numericValue, false);
      return {
        type: 0x07,
        bytes: [
          view.getUint8(0),
          view.getUint8(1),
          view.getUint8(2),
          view.getUint8(3),
          view.getUint8(4),
          view.getUint8(5),
          view.getUint8(6),
          view.getUint8(7)
        ]
      };
    }

    if (type === 'float' || type === 'number') {
      const numericValue = this.readNumber(scalarValue);
      if (numericValue == null) return null;
      const view = new DataView(new ArrayBuffer(4));
      view.setFloat32(0, numericValue, false);
      return {
        type: 0x03,
        bytes: [
          view.getUint8(0),
          view.getUint8(1),
          view.getUint8(2),
          view.getUint8(3)
        ]
      };
    }

    if (type === 'bytes') {
      const rawBytes = scalarValue instanceof Uint8Array
        ? scalarValue
        : this.textEncoder.encode(String(scalarValue ?? ''));
      if (rawBytes.length > 255) return null;
      return {
        type: 0x05,
        bytes: [rawBytes.length, ...Array.from(rawBytes)]
      };
    }

    const stringValue = String(scalarValue ?? '');
    const bytes = this.textEncoder.encode(stringValue);
    if (bytes.length > 255) return null;
    return {
      type: 0x00,
      bytes: [bytes.length, ...Array.from(bytes)]
    };
  }

  private extractScalarValue(value: any) {
    if (value == null || typeof value !== 'object' || Array.isArray(value)) {
      return value;
    }

    if (typeof value.raw !== 'undefined') return value.raw;
    if (typeof value.val !== 'undefined') return value.val;
    if (typeof value.value !== 'undefined') return value.value;
    if (typeof value.swi !== 'undefined') return value.swi;
    if (typeof value.switch !== 'undefined') return value.switch;
    if (typeof value.tex1 !== 'undefined') return value.tex1;
    if (typeof value.tex !== 'undefined') return value.tex;
    return value;
  }

  private toBooleanValue(value: any): boolean | null {
    if (typeof value === 'boolean') {
      return value;
    }

    if (typeof value === 'number') {
      return value !== 0;
    }

    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized === 'true' || normalized === '1' || normalized === 'on' || normalized === 'tap' || normalized === 'press') {
        return true;
      }
      if (normalized === 'false' || normalized === '0' || normalized === 'off' || normalized === 'pressup') {
        return false;
      }
    }

    return null;
  }

  private toButtonCommandCode(value: any): number | null {
    if (typeof value === 'boolean') {
      return value ? 1 : 0;
    }

    if (typeof value === 'number') {
      const code = Math.round(value);
      return code >= 0 && code <= 4 ? code : null;
    }

    if (typeof value === 'string') {
      switch (value.trim().toLowerCase()) {
        case 'off':
          return 0;
        case 'on':
          return 1;
        case 'tap':
          return 2;
        case 'press':
          return 3;
        case 'pressup':
          return 4;
      }
    }

    return null;
  }

  private getLayouterData(device: BlinkerDevice) {
    let parsed = null;

    if (device?.data?.layouterData && typeof device.data.layouterData === 'object') {
      parsed = device.data.layouterData;
    } else if (typeof device?.config?.layouter === 'string' && device.config.layouter.length > 0 && device.config.layouter !== 'null') {
      try {
        parsed = JSON.parse(device.config.layouter);
      } catch (error) {
        parsed = null;
      }
    } else if (device?.config?.layouter && typeof device.config.layouter === 'object') {
      parsed = device.config.layouter;
    }

    return this.normalizeLayouterData(parsed);
  }

  private getMutableLayouterData(device: BlinkerDevice) {
    device.data = device.data || {};
    if (!device.data['layouterData'] || typeof device.data['layouterData'] !== 'object') {
      device.data['layouterData'] = this.getLayouterData(device);
    }
    if (!Array.isArray(device.data['layouterData'].dashboard)) {
      device.data['layouterData'].dashboard = [];
    }
    return device.data['layouterData'];
  }

  private normalizeLayouterData(raw: any) {
    const defaults = JSON.parse(JSON.stringify(this.defaultLayouter));
    const source = raw && typeof raw === 'object' ? raw : {};
    const config = source.config && typeof source.config === 'object' ? source.config : {};
    const background = config.background && typeof config.background === 'object' ? config.background : {};

    return {
      ...defaults,
      ...source,
      config: {
        ...defaults.config,
        ...config,
        background: {
          ...defaults.config.background,
          ...background
        }
      },
      dashboard: Array.isArray(source.dashboard) ? source.dashboard.map(item => ({ ...item })) : [],
      actions: Array.isArray(source.actions) ? source.actions : [],
      triggers: Array.isArray(source.triggers) ? source.triggers : [],
      rt: Array.isArray(source.rt) ? source.rt : []
    };
  }

  private normalizeWidget(widget: any) {
    const cols = this.clamp(this.toInt(widget?.cols, 4), 1, GRID_COLS);
    const rows = this.clamp(this.toInt(widget?.rows, 2), 1, MAX_WIDGET_ROWS);
    const x = this.clamp(this.toInt(widget?.x, 0), 0, GRID_COLS - cols);
    const y = this.clamp(this.toInt(widget?.y, 0), 0, MAX_GRID_ROWS - rows);

    return {
      ...widget,
      cols,
      rows,
      x,
      y
    };
  }

  private buildWidgetForProperty(property: DeviceSchemaProperty): any {
    const type = property.type;
    const key = this.getPropertyDisplayKey(property);
    const propKey = this.getPropertyPropKey(property);
    const widgetType = property.widgetType;
    const title = property.label || (typeof property.alias === 'string' ? property.alias : '') || key || property.name;

    if (widgetType === 'btn' || propKey === 'swi' || propKey === 'switch' || type === 'bool') {
      return {
        type: 'btn',
        key,
        ico: 'fal fa-power-off',
        mode: 1,
        t0: title,
        t1: '',
        bg: 0,
        clr: '#389BEE',
        lstyle: 0,
        cols: 2,
        rows: 2
      };
    }

    if (widgetType === 'ran') {
      const min = this.readNumber(property.min) ?? 0;
      const schemaMax = this.readNumber(property.max);
      const max = schemaMax != null && schemaMax > min ? schemaMax : Math.max(100, min + 100);
      return {
        type: 'ran',
        key,
        ico: 'fal fa-sliders-h',
        t0: title,
        bg: 0,
        clr: '#389BEE',
        lstyle: 0,
        min,
        max,
        cols: 8,
        rows: 2
      };
    }

    if (widgetType === 'num'
      || propKey === 'val'
      || propKey === 'value'
      || type === 'int8'
      || type === 'int16'
      || type === 'int32'
      || type === 'integer'
      || type === 'float'
      || type === 'double'
      || type === 'number'
      || type === 'bytes') {
      return {
        type: 'num',
        key,
        ico: 'fal fa-chart-line',
        t0: title,
        bg: 0,
        clr: '#389BEE',
        lstyle: 0,
        min: this.readNumber(property.min) ?? 0,
        max: this.readNumber(property.max) ?? 100,
        uni: property.unit || '',
        cols: 2,
        rows: 2
      };
    }

    if (widgetType === 'img' || propKey === 'img') {
      return {
        type: 'img',
        key,
        bg: 0,
        lstyle: 0,
        cols: 2,
        rows: 2
      };
    }

    if (widgetType === 'col') {
      return {
        type: 'col',
        key,
        t0: title,
        clr: '#389BEE',
        bg: 0,
        cols: 6,
        rows: 6
      };
    }

    if (widgetType === 'inp' || widgetType === 'input') {
      return {
        type: 'inp',
        key,
        t0: title,
        bg: 0,
        cols: 4,
        rows: 1
      };
    }

    return {
      type: 'tex',
      key,
      ico: 'fal fa-font',
      t0: title,
      t1: '',
      size: 14,
      bg: 0,
      lstyle: 2,
      cols: 2,
      rows: 1
    };
  }

  private shouldAutoBuildWidget(property: DeviceSchemaProperty) {
    const propKey = this.getPropertyPropKey(property);
    if (!propKey) return true;

    return propKey === '$value'
      || propKey === 'swi'
      || propKey === 'switch'
      || propKey === 'val'
      || propKey === 'value'
      || propKey === 'tex'
      || propKey === 'img'
      || property.widgetType === 'col';
  }

  private findPlacement(cols: number, rows: number, occupied: Set<string>) {
    for (let y = 0; y < MAX_GRID_ROWS; y++) {
      for (let x = 0; x <= GRID_COLS - cols; x++) {
        if (this.canPlace(x, y, cols, rows, occupied)) {
          return { x, y };
        }
      }
    }

    return {
      x: 0,
      y: 0
    };
  }

  private canPlace(x: number, y: number, cols: number, rows: number, occupied: Set<string>) {
    if (x < 0 || y < 0) return false;
    if (x + cols > GRID_COLS) return false;
    if (y + rows > MAX_GRID_ROWS) return false;

    for (let row = y; row < y + rows; row++) {
      for (let col = x; col < x + cols; col++) {
        if (occupied.has(`${col},${row}`)) {
          return false;
        }
      }
    }

    return true;
  }

  private occupy(x: number, y: number, cols: number, rows: number, occupied: Set<string>) {
    for (let row = y; row < y + rows; row++) {
      for (let col = x; col < x + cols; col++) {
        occupied.add(`${col},${row}`);
      }
    }
  }

  private scheduleLayouterSave(device: BlinkerDevice, layouter: any) {
    const deviceName = this.getDeviceName(device);
    if (!deviceName) return;

    if (this.autoSaveTimers[deviceName]) {
      window.clearTimeout(this.autoSaveTimers[deviceName]);
    }

    this.autoSaveTimers[deviceName] = window.setTimeout(() => {
      this.http.put(`${API.DEVICE.SAVE_CONFIG}/${deviceName}`, {
        config: {
          layouter: JSON.stringify(layouter)
        }
      }).toPromise().catch(error => {
        console.warn('auto save layouter failed', deviceName, error);
      });
    }, 600);
  }

  private buildDataRows(device: BlinkerDevice, schema: DeviceSchema | null) {
    const rows: Array<{ name: string; value: string; unit: string; type: string }> = [];

    const deviceData = device?.data || {};
    const schemaKeys = new Set<string>();

    if (schema && Array.isArray(schema.properties)) {
      schema.properties.forEach(property => {
        const displayName = this.getPropertyDisplayName(property);
        const widgetKey = this.getPropertyWidgetKey(property);
        if (this.isReservedDataKey(displayName) || this.isReservedDataKey(property.name) || this.isReservedDataKey(widgetKey)) {
          return;
        }

        schemaKeys.add(property.name);
        if (widgetKey) schemaKeys.add(widgetKey);
        rows.push({
          name: displayName,
          value: this.formatDisplayValue(this.getDataValueForProperty(deviceData, property)),
          unit: this.readUnit(this.getDataValueForProperty(deviceData, property), property.unit),
          type: property.type
        });
      });
    }

    Object.keys(deviceData).forEach(key => {
      if (this.isReservedDataKey(key) || schemaKeys.has(key)) {
        return;
      }

      rows.push({
        name: key,
        value: this.formatDisplayValue(deviceData[key]),
        unit: this.readUnit(deviceData[key], ''),
        type: this.inferValueType(deviceData[key])
      });
    });

    return rows;
  }

  private isReservedDataKey(key: string | undefined): boolean {
    if (!key) return false;
    return [
      'get',
      'state',
      'switch',
      'enable',
      'timer',
      'version',
      'newVersion',
      'newVersionDescription',
      'hasNewVersion',
      'layouterData',
      'tlvSchema',
      'tlvControl',
      'tlvAlias',
      'tlvMeta',
      'localTlvHistory',
      'cloudTlvHistory',
      'history',
      'historyMeta',
      'historyStatus',
      'onlineStatus',
      'lastProtocolError',
      'value'
    ].indexOf(key) !== -1;
  }

  private getDataValueForProperty(deviceData: any, property: DeviceSchemaProperty) {
    const widgetKey = this.getPropertyWidgetKey(property);
    const propKey = this.getPropertyPropKey(property);

    if (widgetKey && propKey) {
      if (propKey === '$value') return deviceData?.[widgetKey];
      return deviceData?.[widgetKey]?.[propKey];
    }

    return deviceData?.[property.name];
  }

  private formatDisplayValue(value: any) {
    if (typeof value === 'undefined') {
      return '-';
    }

    if (value == null) {
      return 'null';
    }

    if (value instanceof Uint8Array) {
      return this.bytesToHex(value);
    }

    if (typeof value !== 'object') {
      return String(value);
    }

    const scalarValue = this.extractScalarValue(value);
    if (scalarValue !== value) {
      if (scalarValue instanceof Uint8Array) {
        return this.bytesToHex(scalarValue);
      }
      return String(scalarValue);
    }

    if (this.isPresentationOnlyObject(value)) {
      return '-';
    }

    try {
      return JSON.stringify(value);
    } catch (error) {
      return String(value);
    }
  }

  private readUnit(value: any, fallback: string) {
    if (value && typeof value === 'object') {
      if (typeof value.uni === 'string') return value.uni;
      if (typeof value.unit === 'string') return value.unit;
    }
    return fallback || '-';
  }

  private inferValueType(value: any) {
    if (value && typeof value === 'object' && typeof value.type === 'string') {
      return value.type;
    }

    if (typeof value === 'boolean') return 'bool';
    if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'float';
    if (value instanceof Uint8Array) return 'bytes';
    return 'string';
  }

  private toHistoryNumericValue(value: any): number | null {
    const scalarValue = this.extractScalarValue(value);
    const numericValue = Number(scalarValue);
    return Number.isFinite(numericValue) ? numericValue : null;
  }

  private isPresentationOnlyObject(value: any) {
    if (!this.isPlainObject(value)) {
      return false;
    }

    const keys = Object.keys(value);
    if (keys.length === 0) {
      return false;
    }

    const presentationKeys = new Set([
      'clr',
      'col',
      'color',
      'ico',
      'icon',
      'bg',
      'mode',
      'cus',
      'custom',
      'lstyle',
      'size',
      'min',
      'max',
      'uni',
      'unit',
      'type'
    ]);

    return keys.every(key => presentationKeys.has(key));
  }

  private isPlainObject(value: any) {
    return value != null
      && typeof value === 'object'
      && !Array.isArray(value)
      && !(value instanceof Uint8Array);
  }

  private expandPropCode(code: string) {
    switch (code) {
      case 's':
        return 'swi';
      case 'v':
        return 'val';
      case 't':
        return 'tex';
      case 'n':
        return 'tex1';
      case 'i':
        return 'ico';
      case 'c':
        return 'clr';
      case 'o':
        return 'con';
      case 'q':
        return 'tco';
      case 'u':
        return 'uni';
      case '$':
        return '$value';
      default:
        return code;
    }
  }

  private expandWidgetCode(code: string) {
    switch (code) {
      case 'b':
        return 'btn';
      case 's':
      case 'r':
        return 'ran';
      case 'n':
        return 'num';
      case 't':
        return 'tex';
      case 'j':
        return 'joy';
      case 'c':
        return 'col';
      case 'i':
        return 'inp';
      default:
        return code;
    }
  }

  private normalizeTypeName(type: any) {
    const raw = String(type || '').trim().toLowerCase();
    if (raw === 'c' || raw === 'int8' || raw === 'char' || raw === 'byte') return 'int8';
    if (raw === 'bool' || raw === 'boolean') return 'bool';
    if (raw === 'h' || raw === 'int16' || raw === 'short') return 'int16';
    if (raw === 'i' || raw === 'int32' || raw === 'long' || raw === 'int') return 'int32';
    if (raw === 'integer') return 'integer';
    if (raw === 'f' || raw === 'float') return 'float';
    if (raw === 'd' || raw === 'double' || raw === 'float64') return 'double';
    if (raw === 'number') return 'number';
    if (raw === 'b' || raw === 'bool') return 'bool';
    if (raw === 'x' || raw === 'bytes' || raw === 'binary') return 'bytes';
    return 'string';
  }

  private normalizeSchemaTypeName(type: any): string | null {
    const raw = String(type == null || type === '' ? 'string' : type).trim().toLowerCase();
    if (raw === 's' || raw === 'string') return 'string';
    if (raw === 'c' || raw === 'int8' || raw === 'char' || raw === 'byte') return 'int8';
    if (raw === 'h' || raw === 'int16' || raw === 'short') return 'int16';
    if (raw === 'i' || raw === 'int32' || raw === 'long' || raw === 'int' || raw === 'integer') return 'int32';
    if (raw === 'f' || raw === 'float' || raw === 'float32' || raw === 'number') return 'float';
    if (raw === 'd' || raw === 'double' || raw === 'float64') return 'double';
    if (raw === 'b' || raw === 'bool' || raw === 'boolean') return 'bool';
    if (raw === 'x' || raw === 'bytes' || raw === 'binary') return 'bytes';
    return null;
  }

  private isValidTlvMode(mode: number): boolean {
    return mode === 0x01 || mode === 0x02 || mode === 0x03;
  }

  private normalizeTypeNameByCode(type: number) {
    switch (type) {
      case 0x01:
        return 'int16';
      case 0x02:
        return 'int32';
      case 0x03:
        return 'float';
      case 0x04:
        return 'bool';
      case 0x05:
        return 'bytes';
      case 0x06:
        return 'int8';
      case 0x07:
        return 'double';
      default:
        return 'string';
    }
  }

  private bytesToHex(value: any) {
    const bytes = value instanceof Uint8Array ? value : this.toUint8Array(value);
    if (!bytes) return String(value ?? '');
    return Array.from(bytes).map(byte => byte.toString(16).padStart(2, '0')).join('');
  }

  private toUint8Array(value: any): Uint8Array | null {
    if (typeof value === 'string') {
      const text = value.trim();
      if (!text) return null;

      if (/^[0-9a-fA-F]+$/.test(text) && text.length % 2 === 0) {
        const bytes = new Uint8Array(text.length / 2);
        for (let index = 0; index < bytes.length; index++) {
          bytes[index] = parseInt(text.substr(index * 2, 2), 16);
        }
        return bytes;
      }

      try {
        const binary = atob(text);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index++) {
          bytes[index] = binary.charCodeAt(index);
        }
        return bytes;
      } catch (error) {
        return null;
      }
    }

    if (value instanceof Uint8Array) {
      return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    }

    if (value instanceof ArrayBuffer) {
      return new Uint8Array(value);
    }

    if (value && value.buffer instanceof ArrayBuffer && typeof value.byteLength === 'number') {
      return new Uint8Array(value.buffer, value.byteOffset || 0, value.byteLength);
    }

    return null;
  }

  private toText(value: any) {
    if (typeof value === 'string') {
      return value;
    }

    const bytes = this.toUint8Array(value);
    if (!bytes) return '';

    try {
      return this.textDecoder.decode(bytes);
    } catch (error) {
      return '';
    }
  }

  private readNumber(value: any): number | null {
    if (value == null || value === '') return null;
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  }

  private readServerTimeEntry(entry: any): number | null {
    const bytes = this.toUint8Array(entry?.value);
    if (Number(entry?.type) === 0x05 && bytes?.length === 4) {
      const seconds = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, false);
      return seconds > 0 ? seconds * 1000 : null;
    }

    const numeric = this.readNumber(entry?.value);
    if (numeric == null || numeric <= 0) return null;
    return numeric < 100000000000 ? numeric * 1000 : numeric;
  }

  private nonEmptyString(value: any): string {
    if (value == null) return '';
    const text = String(value).trim();
    return text.length > 0 ? text : '';
  }

  private getDeviceName(deviceOrName: BlinkerDevice | string | null | undefined) {
    if (!deviceOrName) return '';
    return typeof deviceOrName === 'string' ? deviceOrName : (deviceOrName.deviceName || deviceOrName.id || '');
  }

  private toInt(value: any, fallback: number) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.round(parsed);
  }

  private clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
  }
}
