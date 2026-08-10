import { parse as zipsonParse, stringify as zipsonStringify } from 'zipson';
import { deflateRaw, inflateRaw } from 'pako';

export const LAYOUTER_WIRE_VERSION = '3.0.0';
export const LAYOUTER_WIRE_MAX_BYTES = 2 * 1024 * 1024;

export interface ParsedLayouterConfig {
  data: any;
  text: string;
  format: 'json' | 'zipson';
}

export interface PackedLayouterConfig {
  layouterCodec: string;
  layouterEncoding: 'deflate-base64' | 'zipson-short' | 'zipson-dictionary';
  layouterRevision: string;
  layouterBytes: number;
  layouterPayload: string;
}

type KeyMap = Record<string, string>;

/*
 * Layouter wire v3 key table. The same one-character token can be reused in a
 * different object scope; decode always knows the scope from its parent.
 * Unknown properties are escaped as "~originalName" so future widget fields
 * survive a v3 round trip without colliding with a known short key.
 *
 * root:       v=wire version, o=source version, c=config, d=dashboard,
 *             a=actions, t=triggers, r=rt, e=unknown root properties
 * config:     a=headerColor, b=headerStyle, c=background
 * background: a=img, b=isFull
 * widget:     a=type, b=key, c=x, d=y, e=cols, f=rows, g=bg, h=lstyle,
 *             i=ico, j=clr, k=t0, l=t1, m=mode, n=min, o=max, p=uni,
 *             q=size, r=speech, s=rt, t=sty, u=sty1, v=sty2, w=clr1,
 *             x=clr2, y=key0, z=key1, A=key2, B=t2, C=list, D=img,
 *             E=api, F=mapKey, G=zoom, H=inputMode, I=step, J=value,
 *             K=cus, L=series, M=layerIndex
 * action:     a=cmd, b=text
 * trigger:    a=source, b=source_zh, c=state, d=state_zh
 */
const CONFIG_KEYS: KeyMap = {
  headerColor: 'a',
  headerStyle: 'b',
  background: 'c'
};

const BACKGROUND_KEYS: KeyMap = {
  img: 'a',
  isFull: 'b'
};

const WIDGET_KEYS: KeyMap = {
  type: 'a',
  key: 'b',
  x: 'c',
  y: 'd',
  cols: 'e',
  rows: 'f',
  bg: 'g',
  lstyle: 'h',
  ico: 'i',
  clr: 'j',
  t0: 'k',
  t1: 'l',
  mode: 'm',
  min: 'n',
  max: 'o',
  uni: 'p',
  size: 'q',
  speech: 'r',
  rt: 's',
  sty: 't',
  sty1: 'u',
  sty2: 'v',
  clr1: 'w',
  clr2: 'x',
  key0: 'y',
  key1: 'z',
  key2: 'A',
  t2: 'B',
  list: 'C',
  img: 'D',
  api: 'E',
  mapKey: 'F',
  zoom: 'G',
  inputMode: 'H',
  step: 'I',
  value: 'J',
  cus: 'K',
  series: 'L',
  layerIndex: 'M'
};

const ACTION_KEYS: KeyMap = {
  cmd: 'a',
  text: 'b'
};

const TRIGGER_KEYS: KeyMap = {
  source: 'a',
  source_zh: 'b',
  state: 'c',
  state_zh: 'd'
};

const LIST_ITEM_KEYS: KeyMap = {
  url: 'a',
  key: 'b',
  text: 'c',
  clr: 'd',
  color: 'e',
  label: 'f'
};

export function cleanLayouterConfigText(value: any): string {
  return String(value == null ? '' : value)
    .replace(/\uFEFF/g, '')
    .replace(/[\u200B-\u200D\u2060]/g, '')
    .trim();
}

export function parseLayouterConfigText(value: any): ParsedLayouterConfig {
  const original = String(value == null ? '' : value);
  const cleaned = cleanLayouterConfigText(original);
  const candidates = Array.from(new Set([original, cleaned].filter(text => text && text.trim().length > 0)));
  let lastError: any = null;

  for (const text of candidates) {
    try {
      const data = normalizeDecodedLayouter(JSON.parse(text));
      return { data, text, format: 'json' };
    } catch (error) {
      lastError = error;
    }

    try {
      const data = normalizeDecodedLayouter(zipsonParse(text));
      return { data, text, format: 'zipson' };
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error('empty layouter config');
}

export function packLayouterConfig(value: any): PackedLayouterConfig {
  const layouter = normalizeLayouterInput(value);
  const compact = compactLayouterConfig(layouter);
  const compactJson = JSON.stringify(compact);
  const compactZipson = zipsonStringify(compact);
  const dictionaryZipson = zipsonStringify(layouter);
  const deflated = bytesToBase64(deflateRaw(compactJson));
  // Zipson already dictionaries repeated property names. Short keys win for
  // varied layouts, while full keys can win for repeated widgets. Deflate is
  // usually smaller still, but every save measures all three representations.
  const candidates: Array<{ encoding: PackedLayouterConfig['layouterEncoding']; payload: string }> = [
    { encoding: 'deflate-base64', payload: deflated },
    { encoding: 'zipson-short', payload: compactZipson },
    { encoding: 'zipson-dictionary', payload: dictionaryZipson }
  ];
  candidates.sort((left, right) => utf8ByteLength(left.payload) - utf8ByteLength(right.payload));
  const selected = candidates[0];
  const layouterBytes = utf8ByteLength(selected.payload);
  if (layouterBytes > LAYOUTER_WIRE_MAX_BYTES) {
    throw new Error(`layouter wire payload exceeds ${LAYOUTER_WIRE_MAX_BYTES} bytes`);
  }
  return {
    layouterCodec: LAYOUTER_WIRE_VERSION,
    layouterEncoding: selected.encoding,
    layouterRevision: createLayouterRevision(selected.payload),
    layouterBytes,
    layouterPayload: selected.payload
  };
}

export function unpackLayouterConfig(config: any): any | undefined {
  if (!config || typeof config !== 'object') return undefined;

  if (typeof config.layouterPayload === 'string' && config.layouterPayload.length > 0) {
    if (config.layouterEncoding === 'deflate-base64') {
      const json = inflateRaw(base64ToBytes(config.layouterPayload), { to: 'string' }) as string;
      return normalizeDecodedLayouter(JSON.parse(json));
    }
    const parsed = zipsonParse(config.layouterPayload);
    return normalizeDecodedLayouter(parsed);
  }

  if (typeof config.layouterZipson === 'string' && config.layouterZipson.length > 0) {
    const parsed = zipsonParse(config.layouterZipson);
    return normalizeDecodedLayouter(parsed);
  }

  if (typeof config.layouter !== 'undefined') {
    return normalizeLayouterInput(config.layouter);
  }

  return undefined;
}

export function prepareDeviceConfigForWire(config: any): any {
  const next = { ...(config || {}) };
  if (!Object.prototype.hasOwnProperty.call(next, 'layouter')) return next;

  const packed = packLayouterConfig(next.layouter);
  delete next.layouter;
  delete next.layouterZipson;
  delete next.layouterPayload;
  delete next.layouterUpdatedAt;
  return { ...next, ...packed };
}

export function restoreDeviceConfigFromWire(config: any): any {
  const next = { ...(config || {}) };
  try {
    const layouter = unpackLayouterConfig(next);
    if (typeof layouter !== 'undefined') {
      next.layouter = layouter == null ? 'null' : JSON.stringify(layouter);
    }
  } catch (error) {
    console.warn('restore layouter wire config failed', error);
  }
  return next;
}

export function compactLayouterConfig(input: any): any {
  const source = normalizeLayouterInput(input);
  if (source == null) return null;
  if (isCompactLayouterV3(source)) return cloneValue(source);

  const knownRoot = new Set(['version', 'config', 'dashboard', 'actions', 'triggers', 'rt']);
  const extras: any = {};
  Object.keys(source).forEach(key => {
    if (!knownRoot.has(key)) extras[escapeUnknownKey(key)] = cloneValue(source[key]);
  });

  const result: any = {
    v: LAYOUTER_WIRE_VERSION,
    o: typeof source.version === 'string' ? source.version : '2.0.0'
  };
  if (Object.prototype.hasOwnProperty.call(source, 'config')) {
    result.c = encodeConfig(source.config);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'dashboard')) {
    result.d = Array.isArray(source.dashboard) ? source.dashboard.map(encodeWidget) : cloneValue(source.dashboard);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'actions')) {
    result.a = Array.isArray(source.actions)
      ? source.actions.map(item => encodeMappedObject(item, ACTION_KEYS))
      : cloneValue(source.actions);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'triggers')) {
    result.t = Array.isArray(source.triggers)
      ? source.triggers.map(item => encodeMappedObject(item, TRIGGER_KEYS))
      : cloneValue(source.triggers);
  }
  if (Object.prototype.hasOwnProperty.call(source, 'rt')) {
    result.r = cloneValue(source.rt);
  }
  if (Object.keys(extras).length > 0) result.e = extras;
  return result;
}

export function expandLayouterConfig(input: any): any {
  if (input == null) return null;
  if (!isCompactLayouterV3(input)) return cloneValue(input);

  const result: any = {
    version: typeof input.o === 'string' ? input.o : '2.0.0'
  };
  if (Object.prototype.hasOwnProperty.call(input, 'c')) {
    result.config = decodeConfig(input.c);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'd')) {
    result.dashboard = Array.isArray(input.d) ? input.d.map(decodeWidget) : cloneValue(input.d);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'a')) {
    result.actions = Array.isArray(input.a)
      ? input.a.map(item => decodeMappedObject(item, ACTION_KEYS))
      : cloneValue(input.a);
  }
  if (Object.prototype.hasOwnProperty.call(input, 't')) {
    result.triggers = Array.isArray(input.t)
      ? input.t.map(item => decodeMappedObject(item, TRIGGER_KEYS))
      : cloneValue(input.t);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'r')) {
    result.rt = cloneValue(input.r);
  }
  if (input.e && typeof input.e === 'object' && !Array.isArray(input.e)) {
    Object.keys(input.e).forEach(key => {
      result[unescapeUnknownKey(key)] = cloneValue(input.e[key]);
    });
  }
  return result;
}

export function isCompactLayouterV3(value: any): boolean {
  return !!value
    && typeof value === 'object'
    && !Array.isArray(value)
    && value.v === LAYOUTER_WIRE_VERSION
    && Object.prototype.hasOwnProperty.call(value, 'o');
}

export function createLayouterRevision(text: string): string {
  // FNV-1a is used only as a fast cache/content revision, not as a security hash.
  let hash = 0x811c9dc5;
  const encoded = encodeUtf8(String(text || ''));
  for (let index = 0; index < encoded.length; index++) {
    hash ^= encoded[index];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `l3-${hash.toString(16).padStart(8, '0')}-${encoded.length}`;
}

export function utf8ByteLength(value: string): number {
  return encodeUtf8(String(value || '')).length;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(offset, offset + chunkSize)));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index) & 0xff;
  }
  return bytes;
}

function normalizeDecodedLayouter(value: any): any {
  if (isCompactLayouterV3(value)) return expandLayouterConfig(value);
  if (value && typeof value === 'object' && !Array.isArray(value)
    && (typeof value.layouterPayload === 'string' || typeof value.layouterZipson === 'string')) {
    return unpackLayouterConfig(value);
  }
  return value;
}

function normalizeLayouterInput(value: any): any {
  if (value == null || value === '' || value === 'null') return null;
  if (typeof value === 'string') {
    const parsed = parseLayouterConfigText(value).data;
    return parsed == null ? null : parsed;
  }
  if (typeof value === 'object') {
    return normalizeDecodedLayouter(value);
  }
  throw new Error('layouter config must be an object, JSON, Zipson or null');
}

function encodeConfig(value: any): any {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const encoded = encodeMappedObject(source, CONFIG_KEYS);
  if (Object.prototype.hasOwnProperty.call(source, 'background')) {
    encoded[CONFIG_KEYS.background] = encodeMappedObject(source.background || {}, BACKGROUND_KEYS);
  }
  return encoded;
}

function decodeConfig(value: any): any {
  const decoded = decodeMappedObject(value || {}, CONFIG_KEYS);
  if (value && Object.prototype.hasOwnProperty.call(value, CONFIG_KEYS.background)) {
    decoded.background = decodeMappedObject(value[CONFIG_KEYS.background] || {}, BACKGROUND_KEYS);
  }
  return decoded;
}

function encodeWidget(value: any): any {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const encoded = encodeMappedObject(source, WIDGET_KEYS);
  ['list', 'series'].forEach(key => {
    if (!Array.isArray(source[key])) return;
    const token = WIDGET_KEYS[key];
    encoded[token] = source[key].map(item => (
      item && typeof item === 'object' && !Array.isArray(item)
        ? encodeMappedObject(item, LIST_ITEM_KEYS)
        : cloneValue(item)
    ));
  });
  return encoded;
}

function decodeWidget(value: any): any {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const decoded = decodeMappedObject(source, WIDGET_KEYS);
  ['list', 'series'].forEach(key => {
    const token = WIDGET_KEYS[key];
    if (!Array.isArray(source[token])) return;
    decoded[key] = source[token].map(item => (
      item && typeof item === 'object' && !Array.isArray(item)
        ? decodeMappedObject(item, LIST_ITEM_KEYS)
        : cloneValue(item)
    ));
  });
  return decoded;
}

function encodeMappedObject(value: any, map: KeyMap): any {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return cloneValue(value);
  const result: any = {};
  Object.keys(value).forEach(key => {
    const token = map[key] || escapeUnknownKey(key);
    result[token] = cloneValue(value[key]);
  });
  return result;
}

function decodeMappedObject(value: any, map: KeyMap): any {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return cloneValue(value);
  const reverse: KeyMap = {};
  Object.keys(map).forEach(key => { reverse[map[key]] = key; });
  const result: any = {};
  Object.keys(value).forEach(token => {
    const key = reverse[token] || unescapeUnknownKey(token);
    result[key] = cloneValue(value[token]);
  });
  return result;
}

function escapeUnknownKey(key: string): string {
  return `~${key}`;
}

function unescapeUnknownKey(key: string): string {
  return key.startsWith('~') ? key.slice(1) : key;
}

function cloneValue<T>(value: T): T {
  if (value == null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => cloneValue(item)) as any;
  const result: any = {};
  Object.keys(value as any).forEach(key => {
    result[key] = cloneValue((value as any)[key]);
  });
  return result;
}

function encodeUtf8(value: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value);
  const bytes: number[] = [];
  for (let index = 0; index < value.length; index++) {
    let code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        index++;
      }
    }
    if (code <= 0x7f) bytes.push(code);
    else if (code <= 0x7ff) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code <= 0xffff) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return new Uint8Array(bytes);
}
