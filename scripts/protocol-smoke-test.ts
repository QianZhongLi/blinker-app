import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { stringify as zipsonStringify } from 'zipson';
import { DeviceProtocolService } from '../src/app/core/services/device-protocol.service';
import { CloudStorageService } from '../src/app/core/services/cloudStorage.service';
import { DebugService } from '../src/app/debug/debug.service';
import {
  LeadingTrailingMergeWindow,
  MergeWindowScheduler
} from '../src/app/core/services/leading-trailing-merge-window';
import {
  canRetryDeviceProbe,
  getAdaptiveProbeIntervalMs,
  getEffectiveRecentDataWindowMs,
  isBusinessDevicePayload,
  isPendingProbeGraceActive,
  shouldQueryBrokerAfterProbeTimeout
} from '../src/app/core/services/adaptive-online-probe';
import {
  compactLayouterConfig,
  expandLayouterConfig,
  packLayouterConfig,
  parseLayouterConfigText,
  restoreDeviceConfigFromWire
} from '../src/app/core/functions/layouter-config-codec';
import {
  summarizeLayouterDiff,
  validateLayouterConfig
} from '../src/app/core/functions/layouter-config-validation';
import {
  KeyedSerialTaskQueue,
  LatestRequestGuard
} from '../src/app/core/services/keyed-request-coordinator';
import {
  clearAccountDeviceConfigCacheEntries,
  clearDeviceConfigCacheEntries,
  getDeviceConfigCacheKey,
  getLegacyDeviceConfigCacheKey,
  resolveRevisionedDeviceConfig
} from '../src/app/core/services/revisioned-device-config';
import { AuthKeyConflictNoticeGate } from '../src/app/core/services/auth-key-conflict-notice';
import { IeconfigComponent } from '../src/app/device/layouter2/ieconfig/ieconfig.component';
import {
  clampGroupDelta,
  createWidgetClipboard,
  findGroupPasteY,
  moveGroupToAnchor,
  normalizeSelectionRect,
  parseWidgetClipboard,
  selectionRectsOverlap,
  serializeWidgetClipboard,
  widgetsOverlap
} from '../src/app/device/layouter2/layouter2-selection';

function installBrowserStubs() {
  (global as any).window = {
    setTimeout: () => 0,
    clearTimeout: () => undefined
  };
}

function stringBytes(value: string): number[] {
  return [value.length, ...Array.from(value).map(char => char.charCodeAt(0))];
}

function int16Bytes(value: number): number[] {
  return [(value >> 8) & 0xff, value & 0xff];
}

function int32Bytes(value: number): number[] {
  return [
    (value >> 24) & 0xff,
    (value >> 16) & 0xff,
    (value >> 8) & 0xff,
    value & 0xff
  ];
}

function float32Bytes(value: number): number[] {
  const buffer = new ArrayBuffer(4);
  new DataView(buffer).setFloat32(0, value, false);
  return Array.from(new Uint8Array(buffer));
}

function uint32LeBytes(value: number): number[] {
  return [
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff
  ];
}

function includesSequence(payload: Uint8Array, sequence: number[]): boolean {
  const bytes = Array.from(payload);
  for (let index = 0; index <= bytes.length - sequence.length; index++) {
    if (sequence.every((value, offset) => bytes[index + offset] === value)) {
      return true;
    }
  }
  return false;
}

function assertLayouterWireCodec() {
  const source = {
    version: '2.0.0',
    config: {
      headerColor: 'transparent',
      headerStyle: 'light',
      background: { img: 'assets/img/headerbg.jpg', isFull: false },
      futureTheme: 'kept'
    },
    dashboard: [
      {
        type: 'btn', ico: 'fal fa-power-off', mode: 1, t0: '左正', t1: '',
        bg: 0, cols: 2, rows: 2, key: 'b1', x: 0, y: 1, lstyle: 1,
        clr: '#00A90C', layerIndex: 0, futureWidgetOption: { enabled: true }
      },
      {
        type: 'cha', key: 'ch1', x: 0, y: 3, cols: 8, rows: 3,
        series: [{ key: 'temperature.val', text: '温度', color: '#389BEE' }]
      },
      {
        type: 'img', key: 'img1', x: 0, y: 6, cols: 4, rows: 2,
        list: [{ url: 'https://example.invalid/1.png' }]
      }
    ],
    actions: [{ cmd: { b1: 'on' }, text: '打开左正' }],
    triggers: [{ source: 'b1', source_zh: '按钮', state: ['on', 'off'], state_zh: ['开', '关'] }],
    rt: ['temperature'],
    futureRoot: ['kept', 1, false, null]
  };

  const compact = compactLayouterConfig(source);
  assert.strictEqual(compact.v, '3.0.0');
  assert.ok(compact.d[0].a === 'btn' && compact.d[0].b === 'b1', 'v3 must use scoped short widget keys');
  assert.strictEqual(compact.d[0].M, 0, 'widget layer must use the one-character v3 key');
  assert.deepStrictEqual(expandLayouterConfig(compact), source, 'v3 short keys must be lossless');

  const packed = packLayouterConfig(source);
  assert.strictEqual(packed.layouterCodec, '3.0.0');
  assert.ok(packed.layouterRevision.startsWith('l3-'));
  assert.strictEqual(packed.layouterBytes, Buffer.byteLength(packed.layouterPayload, 'utf8'));

  const restored = restoreDeviceConfigFromWire(packed);
  assert.deepStrictEqual(JSON.parse(restored.layouter), source, 'wire Zipson must restore the full legacy-key layout');
  assert.deepStrictEqual(
    parseLayouterConfigText(`\n${JSON.stringify(packed)}\n`).data,
    source,
    'the complete v3 wire envelope must be directly pasteable with surrounding whitespace'
  );
  assert.deepStrictEqual(parseLayouterConfigText(JSON.stringify(compact)).data, source);
  assert.deepStrictEqual(parseLayouterConfigText(JSON.stringify(source)).data, source, 'legacy v2 JSON must remain compatible');

  const unicodeSource = {
    ...source,
    config: { ...source.config, futureTheme: '温度 🌡️ / 中文\n第二行' },
    futureUnicode: '客厅灯光 💡'
  };
  const unicodeCompact = compactLayouterConfig(unicodeSource);
  const unicodePacked = packLayouterConfig(unicodeSource);
  const representations = [
    JSON.stringify(unicodeSource),
    zipsonStringify(unicodeSource),
    JSON.stringify(unicodeCompact),
    JSON.stringify(unicodePacked)
  ];
  representations.forEach((text, index) => {
    assert.deepStrictEqual(
      parseLayouterConfigText(`\uFEFF\u200B\n${text}\n`).data,
      unicodeSource,
      `layouter representation ${index} must preserve Unicode and unknown fields`
    );
  });
  assert.throws(() => parseLayouterConfigText(''), /empty layouter config/);
  assert.throws(() => parseLayouterConfigText('  \n\u200B\uFEFF  '));
  assert.throws(() => parseLayouterConfigText('{"version":"2.0.0","dashboard":['));
}

function assertLayouterSelectionClipboard() {
  const widgets: any[] = [
    { type: 'btn', key: 'b1', x: 1, y: 2, cols: 2, rows: 2, __runtime: true },
    { type: 'num', key: 'n1', x: 3, y: 2, cols: 2, rows: 2, layerIndex: 2 }
  ];
  const serialized = serializeWidgetClipboard(createWidgetClipboard(widgets, 1234));
  const parsed = parseWidgetClipboard(serialized);
  assert.ok(parsed, 'versioned widget clipboard should round-trip');
  assert.strictEqual(Object.prototype.hasOwnProperty.call(parsed, 'sourceDeviceId'), false);
  assert.strictEqual(parsed.widgets.length, 2);
  assert.strictEqual(parsed.widgets[0].__runtime, undefined, 'runtime fields must not enter clipboard');
  assert.strictEqual(parsed.widgets[1].layerIndex, undefined, 'source layers must not leak across devices');
  assert.strictEqual(parseWidgetClipboard('{"kind":"wrong"}'), null);

  const marquee = normalizeSelectionRect({ x: 90, y: 70 }, { x: 20, y: 10 });
  assert.deepStrictEqual(marquee, { left: 20, top: 10, right: 90, bottom: 70 });
  assert.strictEqual(
    selectionRectsOverlap(marquee, { left: 80, top: 60, right: 120, bottom: 100 }),
    true,
    'marquee should select every widget it intersects'
  );
  assert.strictEqual(
    selectionRectsOverlap(marquee, { left: 90, top: 10, right: 120, bottom: 30 }),
    false,
    'touching an edge without area must not select a widget'
  );

  assert.deepStrictEqual(
    clampGroupDelta(widgets, { x: 8, y: -9 }, 8, 40),
    { x: 3, y: -2 },
    'group movement should be clamped as one shape'
  );
  assert.deepStrictEqual(
    moveGroupToAnchor(widgets, { x: 0, y: 10 }, 8, 40).map(widget => ({ x: widget.x, y: widget.y })),
    [{ x: 0, y: 10 }, { x: 2, y: 10 }],
    'in-place replacement must retain clipboard group geometry at the selected anchor'
  );
  assert.strictEqual(
    widgetsOverlap(
      { x: 0, y: 0, cols: 2, rows: 2 },
      { x: 1, y: 1, cols: 2, rows: 2 }
    ),
    true
  );
  assert.strictEqual(
    findGroupPasteY(
      [{ x: 0, y: 5, cols: 2, rows: 2 }],
      [{ x: 0, y: 3, cols: 2, rows: 2 }],
      3,
      20
    ),
    5,
    'paste placement should skip occupied rows while retaining group geometry'
  );
}

async function assertLayouterImportSession() {
  let saveCount = 0;
  const device = {
    deviceName: 'test-device',
    config: {
      layouter: JSON.stringify({
        version: '2.0.0',
        dashboard: [{ type: 'btn', key: 'b1', x: 0, y: 0, cols: 2, rows: 2 }],
        actions: [],
        triggers: []
      })
    },
    data: {},
    storage: {}
  };
  let copiedText = '';
  const fakeClipboard = {
    copy: async (text: string) => { copiedText = text; },
    paste: async () => ''
  } as any;
  const fakeDeviceService = {
    saveDeviceConfig: async () => {
      saveCount += 1;
      await Promise.resolve();
      return true;
    }
  } as any;
  const fakeNoticeService = {
    confirmAction: async () => true,
    showToast: () => undefined
  } as any;
  const fakeActionConfigService = {
    stripActions: (value: any) => value,
    writeLocalLayouter: (target: any, value: any) => {
      target.config.layouter = JSON.stringify(value);
      target.data.layouterData = value;
    },
    cacheLocalLayouter: async () => undefined
  } as any;
  const component = new IeconfigComponent(
    fakeClipboard,
    fakeDeviceService,
    fakeNoticeService,
    fakeActionConfigService
  );
  component.device = device;
  component.ngOnInit();
  const baselineText = device.config.layouter;
  const changed = {
    version: '2.0.0',
    dashboard: [
      { type: 'btn', key: 'b1', x: 0, y: 0, cols: 2, rows: 2 },
      { type: 'num', key: 'n1', x: 2, y: 0, cols: 2, rows: 2 }
    ],
    actions: [],
    triggers: []
  };

  component.changeMode('json');
  component.configData = JSON.stringify(changed);
  component.onTextInput();
  component.beginPreview();
  component.cancelPreview();
  assert.strictEqual(component.isChanged, false, 'cancel preview must restore the exact baseline');
  assert.strictEqual(device.config.layouter, baselineText, 'cancel preview must not modify device config');
  assert.strictEqual(saveCount, 0, 'cancel preview must not call save');

  component.configData = JSON.stringify(changed);
  component.onTextInput();
  component.beginPreview();
  component.confirmPreview();
  await Promise.all([component.requestSave(), component.requestSave()]);
  assert.strictEqual(saveCount, 1, 'double confirmation clicks must result in one save only');
  assert.strictEqual(component.saveBusy, false, 'single-flight save lock must always release');

  component.changeMode('json');
  const fullJson = component.configData;
  await component.copy();
  assert.strictEqual(copiedText, fullJson, 'copy must write the complete current mode body, not only visible rows');
}

function assertLayouterImportValidation() {
  const baseline = {
    version: '2.0.0',
    dashboard: [
      { type: 'btn', key: 'b1', x: 0, y: 0, cols: 2, rows: 2 }
    ],
    actions: [],
    triggers: []
  };
  const imported = {
    version: '2.0.0',
    dashboard: [
      { type: 'btn', key: 'b1', x: 0, y: 0, cols: 2, rows: 2, t0: '更新' },
      { type: 'num', key: 'n1', x: 2, y: 0, cols: 2, rows: 2 }
    ],
    actions: [],
    triggers: []
  };
  const valid = validateLayouterConfig(imported);
  assert.strictEqual(valid.errors.length, 0, 'ordinary legacy layouts must pass preview validation');
  assert.deepStrictEqual(summarizeLayouterDiff(baseline, imported), {
    added: ['n1'],
    removed: [],
    changed: ['b1']
  });

  const duplicate = validateLayouterConfig({
    dashboard: [
      { type: 'btn', key: 'b1', x: 0, y: 0, cols: 2, rows: 2 },
      { type: 'btn', key: 'b1', x: 2, y: 0, cols: 2, rows: 2 }
    ]
  });
  assert.ok(duplicate.errors.some(issue => issue.code === 'DUPLICATE_KEY'));
  assert.ok(validateLayouterConfig({
    dashboard: [{ type: 'img', key: 'img1', x: 0, y: 0, cols: 2, rows: 2, list: [
      { url: 'javascript:alert(1)' }
    ] }]
  }).errors.some(issue => issue.code === 'UNSAFE_URL'));
  assert.ok(validateLayouterConfig({
    dashboard: [{ type: 'btn', key: 'b1', x: 7, y: 0, cols: 2, rows: 2 }]
  }).errors.some(issue => issue.code === 'WIDGET_BOUNDS'));
  assert.ok(validateLayouterConfig({
    dashboard: [],
    actions: [{ cmd: { b1: 'on' }, text: '打开', executable: 'alert(1)' }]
  }).errors.some(issue => issue.code === 'ACTION_WHITELIST'));
}

async function assertKeyedRequestCoordination() {
  const queue = new KeyedSerialTaskQueue();
  const order: string[] = [];
  let releaseFirst: () => void = () => undefined;
  const firstGate = new Promise<void>(resolve => {
    releaseFirst = resolve;
  });

  const first = queue.run('device-a', async () => {
    order.push('first-start');
    await firstGate;
    order.push('first-end');
    return 1;
  });
  const second = queue.run('device-a', async () => {
    order.push('second-start');
    return 2;
  });
  const otherDevice = queue.run('device-b', async () => {
    order.push('other-device');
    return 3;
  });

  await Promise.resolve();
  await Promise.resolve();
  assert.deepStrictEqual(
    order,
    ['first-start', 'other-device'],
    'same-device saves must serialize without blocking another device'
  );
  assert.strictEqual(queue.hasPending('device-a'), true);
  releaseFirst();
  assert.deepStrictEqual(await Promise.all([first, second, otherDevice]), [1, 2, 3]);
  assert.deepStrictEqual(order, ['first-start', 'other-device', 'first-end', 'second-start']);
  await queue.wait('device-a');
  assert.strictEqual(queue.hasPending('device-a'), false);

  const guard = new LatestRequestGuard();
  const oldLoad = guard.begin('device-a');
  const newLoad = guard.begin('device-a');
  assert.strictEqual(guard.isCurrent('device-a', oldLoad), false);
  assert.strictEqual(guard.isCurrent('device-a', newLoad), true);
  guard.invalidate('device-a');
  assert.strictEqual(
    guard.isCurrent('device-a', newLoad),
    false,
    'a save/local mutation must invalidate an older load response'
  );
}

async function assertRevisionedDeviceConfigCache() {
  const cached = {
    layouterRevision: 'l3-old',
    layouter: JSON.stringify({ version: '2.0.0', dashboard: [{ key: 'b1' }] })
  };
  let fetchCount = 0;
  const exact = await resolveRevisionedDeviceConfig({
    expectedRevision: 'l3-old',
    cached,
    fetchRemote: async () => {
      fetchCount++;
      return {};
    }
  });
  assert.strictEqual(exact.source, 'cache');
  assert.strictEqual(exact.remoteAttempted, false);
  assert.strictEqual(fetchCount, 0, 'matching revision must not create a body request');

  const fresh = await resolveRevisionedDeviceConfig({
    expectedRevision: 'l3-new',
    cached,
    fetchRemote: async () => {
      fetchCount++;
      return {
        layouterRevision: 'l3-new',
        layouter: JSON.stringify({ version: '2.0.0', dashboard: [{ key: 'b2' }] })
      };
    }
  });
  assert.strictEqual(fresh.source, 'remote');
  assert.strictEqual(fresh.config.layouterRevision, 'l3-new');

  const offline = await resolveRevisionedDeviceConfig({
    expectedRevision: 'l3-newer',
    cached,
    fetchRemote: async () => {
      throw new Error('offline');
    }
  });
  assert.strictEqual(offline.source, 'stale-cache');
  assert.strictEqual(offline.config.layouter, cached.layouter, 'offline startup must retain the last usable layout');

  const timeout = await resolveRevisionedDeviceConfig({
    expectedRevision: 'l3-newer',
    cached,
    fetchRemote: async () => Promise.reject(new Error('timeout'))
  });
  assert.strictEqual(timeout.source, 'stale-cache');
  assert.strictEqual(timeout.config.layouterRevision, 'l3-old');

  const superseded = await resolveRevisionedDeviceConfig({
    expectedRevision: 'l3-newer',
    cached,
    fetchRemote: async () => ({ layouterRevision: 'l3-newer', layouter: '{}' }),
    isCurrent: () => false
  });
  assert.strictEqual(superseded.source, 'superseded', 'an old response must not be eligible for cache/writeback');

  const values = new Map<string, any>([
    [getDeviceConfigCacheKey('account-a', 'device-1'), cached],
    [getDeviceConfigCacheKey('account-a', 'device-2'), cached],
    [getDeviceConfigCacheKey('account-b', 'device-1'), cached],
    [getLegacyDeviceConfigCacheKey('device-1'), cached],
    ['unrelated', true]
  ]);
  const storage = {
    get: async (key: string) => values.get(key),
    set: async (key: string, value: any) => values.set(key, value),
    remove: async (key: string) => values.delete(key),
    keys: async () => Array.from(values.keys())
  };
  await clearDeviceConfigCacheEntries(storage, 'account-a', 'device-1');
  assert.strictEqual(values.has(getDeviceConfigCacheKey('account-a', 'device-1')), false);
  assert.strictEqual(values.has(getLegacyDeviceConfigCacheKey('device-1')), false);
  assert.strictEqual(values.has(getDeviceConfigCacheKey('account-b', 'device-1')), true);
  const removed = await clearAccountDeviceConfigCacheEntries(storage, 'account-a');
  assert.strictEqual(removed, 1);
  assert.strictEqual(values.has(getDeviceConfigCacheKey('account-a', 'device-2')), false);
  assert.strictEqual(values.has(getDeviceConfigCacheKey('account-b', 'device-1')), true);
  assert.strictEqual(values.has('unrelated'), true, 'account cleanup must not touch another cache namespace');

  const baseDevice = { id: 'device-000000000000', config: {} };
  const revisionDevice = {
    id: baseDevice.id,
    config: { layouterCodec: '3.0.0', layouterRevision: 'l3-12345678-1234', layouterBytes: 1234 }
  };
  const perDeviceMetadataBytes = Buffer.byteLength(JSON.stringify(revisionDevice), 'utf8')
    - Buffer.byteLength(JSON.stringify(baseDevice), 'utf8');
  assert.ok(perDeviceMetadataBytes < 100, 'revision metadata piggyback must stay smaller than a separate HTTP request');
}

function assertLeadingTrailingMergeWindow() {
  let now = 0;
  let timerId = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const scheduler: MergeWindowScheduler = {
    now: () => now,
    setTimeout: (callback, delayMs) => {
      const id = ++timerId;
      timers.set(id, { at: now + delayMs, callback });
      return id;
    },
    clearTimeout: timer => timers.delete(timer)
  };
  const advanceTo = (target: number) => {
    while (true) {
      const due = Array.from(timers.entries())
        .filter(([, timer]) => timer.at <= target)
        .sort((left, right) => left[1].at - right[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].callback();
    }
    now = target;
  };
  const sent: Array<{ at: number; payload: Record<string, any> }> = [];
  const send = (payload: Record<string, any>) => sent.push({ at: now, payload });
  const window = new LeadingTrailingMergeWindow<Record<string, any>>(
    1000,
    (current, incoming) => Object.assign({}, current, incoming),
    scheduler,
    3000
  );

  assert.strictEqual(window.push('device', { b1: 'on' }, send), 'immediate');
  assert.deepStrictEqual(sent, [{ at: 0, payload: { b1: 'on' } }]);

  now = 200;
  assert.strictEqual(window.push('device', { b2: 'on' }, send), 'queued');
  now = 700;
  assert.strictEqual(window.push('device', { b2: 'off', b3: 'on' }, send), 'queued');
  assert.strictEqual(sent.length, 1, 'windowed operations must not publish early');

  advanceTo(1000);
  assert.deepStrictEqual(sent[1], {
    at: 1000,
    payload: { b2: 'off', b3: 'on' }
  });

  now = 1001;
  assert.strictEqual(window.push('device', { b4: 'on' }, send), 'queued');
  now = 1500;
  assert.strictEqual(window.push('device', { b5: 'on', b6: 'on' }, send), 'queued');
  assert.strictEqual(sent.length, 2, 'a new one-second bucket must not add an immediate packet after a tail');

  advanceTo(2000);
  assert.deepStrictEqual(sent[2], {
    at: 2000,
    payload: { b4: 'on', b5: 'on', b6: 'on' }
  });

  now = 2001;
  assert.strictEqual(window.push('device', { b7: 'on' }, send), 'queued');
  advanceTo(3000);
  assert.deepStrictEqual(sent[3], { at: 3000, payload: { b7: 'on' } });

  advanceTo(5001);
  now = 5100;
  assert.strictEqual(window.push('device', { b8: 'on' }, send), 'immediate');
  assert.deepStrictEqual(sent[4], { at: 5100, payload: { b8: 'on' } });

  // Simulate a throttled/background tab where the expiry callback is late.
  now = 5300;
  assert.strictEqual(window.push('device', { b9: 'on' }, send), 'queued');
  now = 6600;
  assert.strictEqual(window.push('device', { b10: 'on' }, send), 'merged-immediate');
  assert.deepStrictEqual(sent[5], {
    at: 6600,
    payload: { b9: 'on', b10: 'on' }
  });
  assert.ok(
    sent.slice(1).every((item, index) => item.at - sent[index].at >= 1000),
    'cloud burst packets must never be published less than one second apart'
  );
}

function assertAdaptiveOnlineProbePolicy() {
  const minute = 60 * 1000;
  assert.strictEqual(getAdaptiveProbeIntervalMs(30000, 0), 30000);
  assert.strictEqual(getAdaptiveProbeIntervalMs(30000, 5 * minute), 30000);
  assert.strictEqual(getAdaptiveProbeIntervalMs(30000, 7.5 * minute), 45000);
  assert.strictEqual(getAdaptiveProbeIntervalMs(30000, 10 * minute), 60000);
  assert.strictEqual(getAdaptiveProbeIntervalMs(30000, 35 * minute), 180000);
  assert.strictEqual(getAdaptiveProbeIntervalMs(30000, 60 * minute), 300000);
  assert.strictEqual(getAdaptiveProbeIntervalMs(120000, 7.5 * minute), 120000);

  assert.strictEqual(
    getEffectiveRecentDataWindowMs(40000, 30000, 30000, 20000),
    40000,
    'the configured recent-data window must remain unchanged during the first five minutes'
  );
  assert.strictEqual(
    getEffectiveRecentDataWindowMs(40000, 30000, 60000, 20000),
    85000,
    'a slowed probe must extend data validity through its fixed reply wait'
  );
  assert.strictEqual(
    getEffectiveRecentDataWindowMs(40000, 30000, 300000, 20000),
    325000
  );

  assert.strictEqual(isPendingProbeGraceActive({
    lastRequestResult: 'pending',
    pendingGreenUntil: 50000
  }, 49999), true);
  assert.strictEqual(isPendingProbeGraceActive({
    lastRequestResult: 'pending',
    pendingGreenUntil: 50000
  }, 50000), false);
  assert.strictEqual(canRetryDeviceProbe(0), true);
  assert.strictEqual(canRetryDeviceProbe(1), false);
  assert.strictEqual(canRetryDeviceProbe(2), false);
  assert.strictEqual(shouldQueryBrokerAfterProbeTimeout(0, false), false);
  assert.strictEqual(shouldQueryBrokerAfterProbeTimeout(1, false), true);
  assert.strictEqual(shouldQueryBrokerAfterProbeTimeout(1, true), false);
  assert.strictEqual(isBusinessDevicePayload({ state: 'online' }), true);
  assert.strictEqual(isBusinessDevicePayload({ b1: 'on' }), true);
  assert.strictEqual(isBusinessDevicePayload({ c: { t: 'lh' } }), false);
  assert.strictEqual(isBusinessDevicePayload({ error: { code: 'TARGET_OFFLINE' } }), false);
  assert.strictEqual(isBusinessDevicePayload({ tlv: { policy: 'change-only' } }), false);
  assert.strictEqual(isBusinessDevicePayload({ c: { t: 'meta' }, b1: 'on' }), true);
  assert.strictEqual(isBusinessDevicePayload({}), false);
}

function bytesToHex(payload: Uint8Array): string {
  return Array.from(payload)
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
}

function assertMqttReconnectPolicy() {
  const dataServiceSource = fs.readFileSync(
    path.resolve(__dirname, '../src/app/core/services/data.service.ts'),
    'utf8'
  );
  const deviceServiceSource = fs.readFileSync(
    path.resolve(__dirname, '../src/app/core/services/device.service.ts'),
    'utf8'
  );
  const userServiceSource = fs.readFileSync(
    path.resolve(__dirname, '../src/app/core/services/user.service.ts'),
    'utf8'
  );
  const deviceConfigSource = fs.readFileSync(
    path.resolve(__dirname, '../src/app/core/services/device-config.service.ts'),
    'utf8'
  );
  const layouterSource = fs.readFileSync(
    path.resolve(__dirname, '../src/app/device/layouter2/layouter2.ts'),
    'utf8'
  );
  const htmlPipeSource = fs.readFileSync(
    path.resolve(__dirname, '../src/app/core/pipes/html.pipe.ts'),
    'utf8'
  );
  const debugServiceSource = fs.readFileSync(
    path.resolve(__dirname, '../src/app/debug/debug.service.ts'),
    'utf8'
  );
  const homeSource = fs.readFileSync(
    path.resolve(__dirname, '../src/app/view/home/view-home.page.ts'),
    'utf8'
  );
  const devicePageSource = fs.readFileSync(
    path.resolve(__dirname, '../src/app/device/device.page.ts'),
    'utf8'
  );
  const cloudStorageSource = fs.readFileSync(
    path.resolve(__dirname, '../src/app/core/services/cloudStorage.service.ts'),
    'utf8'
  );
  const chartSource = fs.readFileSync(
    path.resolve(__dirname, '../src/app/device/layouter2/widgets/widget-chart/widget-chart.ts'),
    'utf8'
  );
  const statusSource = fs.readFileSync(
    path.resolve(__dirname, '../src/app/sections/device/device-status/device-status.ts'),
    'utf8'
  );
  const statusHtml = fs.readFileSync(
    path.resolve(__dirname, '../src/app/sections/device/device-status/device-status.html'),
    'utf8'
  );
  const dataConfigHtml = fs.readFileSync(
    path.resolve(__dirname, '../src/app/sections/device/device-data-config/device-data-config.html'),
    'utf8'
  );
  const ieconfigSource = fs.readFileSync(
    path.resolve(__dirname, '../src/app/device/layouter2/ieconfig/ieconfig.component.ts'),
    'utf8'
  );

  assert.ok(
    (dataServiceSource.match(/reconnectPeriod:\s*0/g) || []).length >= 2,
    'all MQTT clients must disable the library fixed-period reconnect loop'
  );
  const mqttConnectHandlerAt = deviceServiceSource.indexOf("mqttClient.on('connect'");
  const brokerConnectedAt = deviceServiceSource.indexOf('broker.connected.next(true)', mqttConnectHandlerAt);
  const appOnlineAt = deviceServiceSource.indexOf("this.appMqttState.next('online')", mqttConnectHandlerAt);
  assert.ok(
    mqttConnectHandlerAt >= 0
      && brokerConnectedAt > mqttConnectHandlerAt
      && appOnlineAt > brokerConnectedAt,
    'MQTT connect must publish the broker-connected flag before notifying synchronous UI subscribers'
  );
  assert.ok(
    (dataServiceSource.match(/queueQoSZero:\s*false/g) || []).length >= 2,
    'all MQTT clients must avoid accumulating stale QoS0 commands while offline'
  );
  assert.ok(
    /mqttReconnectBaseMs\s*=\s*1000/.test(deviceServiceSource)
      && /mqttReconnectMaxMs\s*=\s*30000/.test(deviceServiceSource)
      && /Math\.pow\(2,\s*Math\.min\(10,\s*state\.attempt\s*-\s*1\)\)/.test(deviceServiceSource),
    'manual MQTT reconnect must retain capped exponential backoff'
  );
  assert.ok(
    /pendingMqttDeviceQueries/.test(deviceServiceSource)
      && /queueDeviceQueryAfterMqttReconnect/.test(deviceServiceSource)
      && /ensureMqttConnectedFromUserAction\(\)/.test(deviceServiceSource)
      && /setTimeout\(\(\)\s*=>\s*this\.flushPendingMqttDeviceQueries\(broker\),\s*25\)/.test(deviceServiceSource)
      && /delete\s+this\.pendingMqttDeviceQueries\[device\.deviceName\]/.test(deviceServiceSource),
    'a manual device refresh made while MQTT is offline must reconnect and replay only the latest queued query'
  );
  assert.ok(
    /defaultProbeIntervalMs\s*=\s*30000/.test(deviceServiceSource)
      && /defaultReplyTimeoutMs\s*=\s*20000/.test(deviceServiceSource)
      && /defaultRecentDataWindowMs\s*=\s*40000/.test(deviceServiceSource)
      && /private\s+postponeDeviceStateProbe\(device:\s*any,\s*at:\s*number\s*=\s*Date\.now\(\)\)/.test(deviceServiceSource)
      && /this\.lastControlQueryAt\[key\]\s*=\s*at/.test(deviceServiceSource)
      && /this\.postponeDeviceStateProbe\(device,\s*now\)/.test(deviceServiceSource)
      && /this\.trackDeviceDataReceived\(device\)/.test(deviceServiceSource),
    'every real device payload must mark activity and postpone the next state probe by the full 30s poll interval'
  );
  assert.ok(
    /probeIntervalSec\s*=\s*30/.test(statusSource)
      && /replyTimeoutSec\s*=\s*20/.test(statusSource)
      && /messageValidSec\s*=\s*40/.test(statusSource)
      && /ionViewWillLeave\(\)[\s\S]*?this\.active\s*=\s*false/.test(statusSource)
      && !/设备页面自动刷新/.test(dataConfigHtml),
    'online probe settings must live only on the detailed status page and stop querying after leave'
  );
  assert.ok(
    /private\s+retryDeviceDataRequest\(device:\s*BlinkerDevice,\s*scope:\s*DeviceQueryScope\)/.test(deviceServiceSource)
      && /canRetryDeviceProbe\(attempt\)[\s\S]*?this\.retryDeviceDataRequest\(device,\s*scope\)/.test(deviceServiceSource)
      && /retryDeviceDataRequest[\s\S]*?return\s+this\.queryDevice\(device,\s*scope,\s*0,\s*1\)/.test(deviceServiceSource)
      && /device-state-probe-retry/.test(deviceServiceSource)
      && /cancelDeviceDataRequest\(this\.device,\s*'control'\)/.test(devicePageSource)
      && /cancelHomeDataRequests\(\)/.test(homeSource)
      && /const\s+device\s*=\s*this\.resolveDevice\(deviceName\)/.test(deviceServiceSource),
    'a state probe may retry exactly once before yellow and must be cancelled when its page leaves'
  );
  assert.ok(
    /shouldQueryBrokerAfterProbeTimeout\(attempt,\s*this\.isLowPowerDevice\(device\)\)[\s\S]*?this\.queryDeviceOnlineStatus\(device\)/.test(deviceServiceSource),
    'two unanswered business probes must trigger one Broker MQTT-status recheck without probing low-power devices'
  );
  assert.ok(
    /有鉴权过/.test(deviceServiceSource)
      && /还未鉴权/.test(deviceServiceSource)
      && !/鉴权OK|鉴权成功|设备未鉴权|设备曾鉴权/.test(deviceServiceSource)
      && /formatTime\(details\.mqttLastSeenAt,\s*true\)/.test(statusHtml)
      && /分钟前/.test(statusSource)
      && /小时前/.test(statusSource)
      && /天前/.test(statusSource),
    'authentication wording and Broker heartbeat age must describe history rather than imply a current successful login'
  );
  assert.ok(
    /appMqttState\.subscribe\(state\s*=>[\s\S]*?state\s*!==\s*'online'[\s\S]*?this\.pauseHomeProbes\(\)[\s\S]*?this\.homeEntryActive\s*&&\s*this\.loaded[\s\S]*?this\.pauseHomeProbes\(\)[\s\S]*?this\.resetHomeProbeSession\(\)[\s\S]*?this\.queryHomeDeviceStates\(\)/.test(homeSource),
    'an actual APP MQTT reconnect must replace stale foreground retry timers with one immediate home snapshot'
  );
  assert.ok(
    /sendData\(device,\s*data,\s*options:[\s\S]*?this\.postponeDeviceStateProbe\(device\);[\s\S]*?scheduleQueuedMqttSend/.test(deviceServiceSource),
    'accepted user controls must postpone get=state before entering the MQTT send queue'
  );
  assert.ok(
    /feedbackRetryDelaysMs\s*=\s*\[1500,\s*2500\]/.test(deviceServiceSource)
      && /mqtt-command-retry/.test(deviceServiceSource)
      && /trackFeedback:\s*false/.test(deviceServiceSource)
      && /monitorLabel:\s*`\[自动重试/.test(deviceServiceSource),
    'idempotent MQTT controls must receive two bounded end-to-end retries without recursively tracking retries'
  );
  assert.ok(
    /normalized\s*===\s*'on'\s*\|\|\s*normalized\s*===\s*'off'/.test(deviceServiceSource)
      && /widgetType\s*===\s*'rgb'/.test(deviceServiceSource)
      && /widgetType\s*===\s*'color'/.test(deviceServiceSource)
      && !/normalized\s*===\s*'tap'/.test(deviceServiceSource)
      && !/normalized\s*===\s*'press'/.test(deviceServiceSource)
      && !/normalized\s*===\s*'pressup'/.test(deviceServiceSource),
    'feedback retries must be limited to idempotent state and never replay edge-triggered button actions'
  );
  assert.ok(
    /LeadingTrailingMergeWindow/.test(deviceServiceSource)
      && /cloudMqttSendWindow\.push/.test(deviceServiceSource)
      && /payload\s*=>\s*this\.pubMessage\(device,\s*JSON\.stringify\(payload\)\)/.test(deviceServiceSource),
    'cloud MQTT controls must use the tested three-second-idle burst window'
  );
  assert.ok(
    /return\s+isBusinessDevicePayload\(data\)/.test(deviceServiceSource)
      && /if\s*\(payload\.cached\)\s*\{\s*this\.applyCachedProtocolPayload/.test(deviceServiceSource),
    'broker errors, pure policy controls, and cached wills must not manufacture a green device state'
  );
  assert.ok(
    /\/user\/device\/connections/.test(userServiceSource)
      && /pendingDevices\.slice/.test(userServiceSource)
      && /batch\.map\(device\s*=>\s*this\.loadDeviceConnection/.test(userServiceSource),
    'APP startup must prefer one batch connection bootstrap and retain legacy fallback'
  );
  assert.ok(
    /getDeviceCatalogs/.test(deviceConfigSource)
      && /getPublicDeviceConfig/.test(deviceConfigSource)
      && /getDevDeviceConfig/.test(deviceConfigSource),
    'device catalogs must prefer the combined endpoint and retain legacy fallbacks'
  );
  assert.ok(
    /avatarName\s*\?/.test(dataServiceSource)
      && /assets\/img\/avatar\.png/.test(dataServiceSource),
    'an empty avatar id must use the local fallback without issuing a broken HTTP request'
  );
  assert.ok(
    /new ResizeObserver/.test(layouterSource)
      && /clientWidth <= 0/.test(layouterSource)
      && /this\.options\.api\.resize\(\)/.test(layouterSource),
    'Layouter2 must defer Gridster sizing until its Ionic container is visible'
  );
  assert.ok(
    !/bypassSecurityTrustHtml/.test(htmlPipeSource)
      && /escapeHtml\(message\)/.test(debugServiceSource),
    'device debug text must keep Angular sanitization enabled and escape payload text'
  );
  assert.ok(
    /private homeProbeTimer/.test(homeSource)
      && /this\.scheduleNextHomeProbe\(\);\s*return;/.test(homeSource)
      && /isHomeRouteActive\(\)/.test(homeSource)
      && /path\s*===\s*'\/view\/home'/.test(homeSource)
      && /stopHomeProbes\(\)/.test(homeSource),
    'home account probing must recover after retries and stop outside the actual home route'
  );
  assert.ok(
    /if\s*\(this\.homeEntryActive\s*&&\s*this\.isHomeRouteActive\(\)\)/.test(homeSource)
      && !/if\s*\(this\.isHomeRouteActive\(\)\)\s*\{\s*this\.homeEntryActive\s*=\s*true/.test(homeSource),
    'the synchronous foreground subscription must not duplicate the first Ionic home snapshot'
  );
  assert.ok(
    /event\s+instanceof\s+NavigationEnd/.test(homeSource)
      && /this\.homeRouteSettleTimer\s*=\s*setTimeout/.test(homeSource)
      && /if\s*\(!this\.homeEntryActive\)/.test(homeSource)
      && /this\.loaded\s*&&\s*!this\.homeEntryQueried/.test(homeSource),
    'browser history must restore one home snapshot even when Ionic reuses a cached page'
  );
  assert.ok(
    /appForegroundState\s*=\s*new BehaviorSubject<boolean>/.test(deviceServiceSource)
      && /visibilityState\s*===\s*'hidden'\)\s*suspend\('visibilitychange'\)/.test(deviceServiceSource)
      && /addEventListener\('freeze',\s*\(\)\s*=>\s*suspend\('freeze',\s*true\)\)/.test(deviceServiceSource)
      && /addEventListener\('resume',\s*\(\)\s*=>\s*recover\('resume',\s*true\)\)/.test(deviceServiceSource)
      && /addEventListener\('pagehide',\s*\(\)\s*=>\s*suspend\('pagehide',\s*true\)\)/.test(deviceServiceSource)
      && /mqtt-app-background-disconnect/.test(deviceServiceSource)
      && /const task\s*=\s*this\.disconnectMqttBrokers\(\)/.test(deviceServiceSource)
      && /ensureMqttConnectedFromUserAction[\s\S]*?visibilityState\s*===\s*'hidden'\) return;[\s\S]*?appForegroundState\.next\(true\)/.test(deviceServiceSource)
      && !/mqttBackgroundGraceMs/.test(deviceServiceSource),
    'a hidden browser page must stop immediately instead of relying on a timer that Chrome may freeze'
  );
  assert.ok(
    /if \(!device \|\| !this\.isAppForeground\(\)\) return false;/.test(deviceServiceSource)
      && /queryAccountSnapshot\([^)]*\): boolean \{\s*if \(!this\.isAppForeground\(\)\) return false;/.test(deviceServiceSource)
      && /requestTlvHistory[\s\S]*?!this\.isAppForeground\(\)/.test(deviceServiceSource),
    'hidden APP pages must not publish state, account snapshot, or history requests'
  );
  assert.ok(
    /appForegroundState\.subscribe/.test(devicePageSource)
      && /ionViewWillLeave\(\)[\s\S]*?pauseDevicePolling\(\)/.test(devicePageSource)
      && /startDevicePolling\(true\)/.test(devicePageSource)
      && /appForegroundState\.subscribe/.test(homeSource)
      && /pauseHomeProbes\(\)/.test(homeSource),
    'cached Ionic pages must pause probes in the background and resume only their active route'
  );
  assert.ok(
    /!this\.deviceService\.isAppForeground\(\)/.test(cloudStorageSource)
      && /appForegroundState\.subscribe/.test(chartSource)
      && /historyLoadSequence\+\+/.test(chartSource),
    'chart and history loading must stop while the APP page is hidden'
  );
  assert.ok(
    /private\s+async\s+writeClipboardText\(text:\s*string\)/.test(ieconfigSource)
      && /navigator\.clipboard\?\.writeText/.test(ieconfigSource)
      && /this\.clipboard\.copy\(text\)/.test(ieconfigSource)
      && /document\.execCommand\('copy'\)/.test(ieconfigSource)
      && /if\s*\(!copied\)\s*throw/.test(ieconfigSource),
    'interface configuration copy must retain browser, native, and selected-text fallbacks'
  );
}

async function main() {
  installBrowserStubs();
  const conflictNoticeGate = new AuthKeyConflictNoticeGate(30_000);
  assert.strictEqual(conflictNoticeGate.shouldPresent('device-a', 100_000), true);
  assert.strictEqual(conflictNoticeGate.shouldPresent('device-a', 100_001), false);
  assert.strictEqual(conflictNoticeGate.shouldPresent('device-b', 100_001), true);
  assert.strictEqual(conflictNoticeGate.shouldPresent('device-a', 130_000), true);

  const settingsSource = fs.readFileSync(
    path.resolve(__dirname, '..', 'src', 'app', 'sections', 'device', 'device-settings', 'device-settings.ts'),
    'utf8'
  );
  const settingsTemplate = fs.readFileSync(
    path.resolve(__dirname, '..', 'src', 'app', 'sections', 'device', 'device-settings', 'device-settings.html'),
    'utf8'
  );
  const backendAdapterSource = fs.readFileSync(
    path.resolve(__dirname, '..', 'src', 'app', 'core', 'services', 'backend-adapter.service.ts'),
    'utf8'
  );
  assert.ok(/rotateDeviceAuthKey/.test(settingsSource));
  assert.ok(/resetDeviceAuthIdentity/.test(settingsSource));
  assert.ok(/授权码泄露换新授权码/.test(settingsTemplate));
  assert.ok(/不换授权码，只换物理设备/.test(settingsTemplate));
  assert.ok(/权限管理/.test(settingsTemplate));
  assert.ok(
    /const isShared = serverConfig\.isShared === true/.test(backendAdapterSource)
      && /isShared,/.test(backendAdapterSource)
      && /isDev,/.test(backendAdapterSource)
      && /String\(deviceType\)\.startsWith\('Diy'\)/.test(backendAdapterSource),
    'device list adaptation must preserve shared/developer ownership and derive DIY status from device type'
  );
  assertLayouterWireCodec();
  assertLayouterSelectionClipboard();
  assertLayouterImportValidation();
  await assertLayouterImportSession();
  await assertKeyedRequestCoordination();
  await assertRevisionedDeviceConfigCache();
  assertMqttReconnectPolicy();
  assertLeadingTrailingMergeWindow();
  assertAdaptiveOnlineProbePolicy();

  const service = new DeviceProtocolService(null as any);
  const compactControlDevice: any = {
    deviceName: 'COMPACT_CONTROL_DEVICE',
    data: {
      tlvSchema: {
        schemaId: 13,
        version: 2,
        deviceId: 'COMPACT_CONTROL_DEVICE',
        properties: [
          { id: 1, name: 'temperature.val', widgetKey: 'temperature', propKey: 'val', widgetType: 'num', type: 'float' }
        ]
      },
      tlvControl: {
        sid: 13,
        p: 'change-only',
        i: { s: 60000, n: 5000, r: 100 },
        f: { 'temperature.val': 2 }
      }
    }
  };
  const compactControlSnapshot = service.buildDataConfigSnapshot(compactControlDevice, 'visual');
  assert.strictEqual(
    compactControlSnapshot.appSchemaRows.length,
    1,
    'a compact control sid must resolve the cached APP schema without repeating it on the wire'
  );
  assert.deepStrictEqual(
    compactControlSnapshot.diffRows,
    [],
    'matching compact control and device schema must not report every APP field as missing'
  );
  assert.ok(
    compactControlSnapshot.appControlRows.some(row => row.label === '存储间隔' && row.value === '60 秒'),
    'compact interval keys must be visible in the APP data configuration'
  );
  const compactSchemaSnapshot = service.buildDataConfigSnapshot(compactControlDevice, 'compact');
  assert.deepStrictEqual(
    JSON.parse(compactSchemaSnapshot.deviceSchemaText),
    {
      c: {
        t: 's',
        sid: 13,
        v: 2,
        f: [[1, 'temperature', 'v', 'n', 'F']]
      }
    },
    'the compact schema tab must show the short MQTT wire tuple instead of the expanded APP cache object'
  );
  const debugService = new DebugService();
  for (let index = 0; index < 180; index++) {
    debugService.update({
      deviceName: 'DEBUG_TRIM_DEVICE',
      type: index % 2 === 0 ? 'send' : 'receive',
      data: `line-${index}-${'x'.repeat(80)}`
    });
  }
  const trimmedDebugHtml = debugService.dataList['DEBUG_TRIM_DEVICE'];
  assert.ok(trimmedDebugHtml.startsWith('<div class='), 'Monitor trimming must preserve an entry boundary');
  assert.ok(!debugService.getPlainText('DEBUG_TRIM_DEVICE', true).startsWith('iv>'));
  const colorDebugDevice = 'DEBUG_COLOR_DEVICE';
  debugService.update({ deviceName: colorDebugDevice, type: 'send', data: '[手机发送] {"b1":"on"}' });
  debugService.update({ deviceName: colorDebugDevice, type: 'receive', data: '[设备反馈] {"b1":"on"}' });
  debugService.update({ deviceName: colorDebugDevice, type: 'retry', data: '[自动重试 1/2] {"b1":"on"}' });
  debugService.update({ deviceName: colorDebugDevice, type: 'unknown', data: '[未反馈] (b1)' });
  const colorDebugHtml = debugService.dataList[colorDebugDevice];
  assert.ok(colorDebugHtml.includes('class="senddata"'), 'phone sends must keep the blue Monitor class');
  assert.ok(colorDebugHtml.includes('class="receivedata"'), 'device feedback must keep the black Monitor class');
  assert.ok(colorDebugHtml.includes('class="retrydata"'), 'automatic retries must have a distinct Monitor class');
  assert.ok(colorDebugHtml.includes('class="errordata"'), 'missing feedback must keep the red Monitor class');
  const historyService: any = new CloudStorageService(
    service,
    { get: async () => null, set: async () => undefined } as any,
    { getDeviceStatusTone: () => 'green' } as any
  );
  assert.deepStrictEqual(
    historyService.getMissingCoverage(
      [{ fromSec: 100, toSec: 199 }, { fromSec: 300, toSec: 399 }],
      { fromSec: 50, toSec: 450 }
    ),
    [
      { fromSec: 50, toSec: 99 },
      { fromSec: 200, toSec: 299 },
      { fromSec: 400, toSec: 450 }
    ],
    'history range expansion should request only uncovered gaps'
  );
  assert.deepStrictEqual(
    historyService.mergeCoverage(
      [{ fromSec: 100, toSec: 199 }, { fromSec: 300, toSec: 399 }],
      { fromSec: 190, toSec: 310 }
    ),
    [{ fromSec: 100, toSec: 399 }],
    'overlapping history ranges should collapse into one cached interval'
  );
  assert.deepStrictEqual(
    historyService.getMissingCoverage(
      [{ fromSec: 1, toSec: 1000000 }],
      historyService.rangeEndingAt('1h', 1000000)
    ),
    [],
    'a wider cached range should satisfy a smaller one without a device request'
  );
  assert.strictEqual(
    historyService.rangeEndingAt('1m', 4000000).fromSec,
    4000000 - 31 * 86400,
    'month history must cover 31 days'
  );
  let resetCacheWrite: any = null;
  const schemaResetHistoryService: any = new CloudStorageService(
    service,
    {
      get: async () => ({
        version: 2,
        deviceName: 'SCHEMA_RESET_DEVICE',
        schema: { schemaId: 8 },
        coverage: [{ fromSec: 100, toSec: 200 }],
        records: [{ timestamp: 150, schemaId: 8, payloadHex: 'aa0108' }],
        live: { 's1.val': [{ date: 150, value: 1 }] }
      }),
      set: async (_key: string, value: any) => {
        resetCacheWrite = value;
      }
    } as any,
    { getDeviceStatusTone: () => 'green' } as any
  );
  const schemaResetDevice: any = {
    deviceName: 'SCHEMA_RESET_DEVICE',
    data: {
      tlvSchema: { schemaId: 9 },
      history: { s1: { '1h': [{ date: 150, value: 1 }] } },
      localTlvHistory: { records: [{ timestamp: 150 }], count: 1 }
    }
  };
  const resetCache = await schemaResetHistoryService.readLocalRawHistoryCache(schemaResetDevice);
  assert.strictEqual(resetCache.schema.schemaId, 9, 'history cache should adopt the new schema');
  assert.deepStrictEqual(resetCache.coverage, [], 'schema changes must invalidate cached coverage');
  assert.deepStrictEqual(resetCache.records, [], 'schema changes must invalidate raw TLV records');
  assert.deepStrictEqual(resetCache.live, {}, 'schema changes must invalidate live history tails');
  assert.deepStrictEqual(schemaResetDevice.data.history, {}, 'schema changes must clear decoded chart buckets');
  assert.strictEqual(resetCacheWrite.schema.schemaId, 9, 'schema reset should persist immediately');
  const wrappedSchemaCache = (schemaResetHistoryService as any).reconcileLocalRawHistorySchema(
    {
      deviceName: 'SCHEMA_RESET_DEVICE',
      data: {
        tlvSchema: {
          schemaId: 9,
          properties: [{ id: 1, name: 'temperature.val', type: 'float' }]
        },
        history: { old: true },
        localTlvHistory: { records: [{ timestamp: 150 }] }
      }
    },
    {
      version: 2,
      deviceName: 'SCHEMA_RESET_DEVICE',
      schema: {
        schemaId: 9,
        properties: [{ id: 1, name: 'humidity.val', type: 'float' }]
      },
      coverage: [{ fromSec: 100, toSec: 200 }],
      records: [{ timestamp: 150, schemaId: 9, payloadHex: 'aa0109' }],
      live: {}
    }
  );
  assert.deepStrictEqual(
    wrappedSchemaCache.records,
    [],
    'a reused one-byte schema id must still invalidate history when field definitions change'
  );
  let sameSidCacheWrite: any = null;
  const sameSidResetHistoryService: any = new CloudStorageService(
    service,
    {
      get: async () => ({
        version: 2,
        deviceName: 'SAME_SID_RESET_DEVICE',
        schema: {
          schemaId: 9,
          properties: [{ id: 1, name: 'humidity.val', type: 'float' }]
        },
        coverage: [{ fromSec: 100, toSec: 200 }],
        records: [{ timestamp: 150, schemaId: 9, payloadHex: 'aa0109' }],
        live: {}
      }),
      set: async (_key: string, value: any) => {
        sameSidCacheWrite = value;
      }
    } as any,
    { getDeviceStatusTone: () => 'green' } as any
  );
  await sameSidResetHistoryService.readLocalRawHistoryCache({
    deviceName: 'SAME_SID_RESET_DEVICE',
    data: {
      tlvSchema: {
        schemaId: 9,
        properties: [{ id: 1, name: 'temperature.val', type: 'float' }]
      }
    }
  });
  assert.deepStrictEqual(
    sameSidCacheWrite?.records,
    [],
    'a same-sid schema reset must be persisted so stale records cannot return after restart'
  );

  const legacyCoverageHistoryService: any = new CloudStorageService(
    service,
    {
      get: async () => ({
        version: 1,
        deviceName: 'LEGACY_COVERAGE_DEVICE',
        schema: { schemaId: 9 },
        coverage: [{ fromSec: 100, toSec: 200 }],
        records: [],
        live: {}
      }),
      set: async () => undefined
    } as any,
    { getDeviceStatusTone: () => 'green' } as any
  );
  const legacyCoverageCache = await legacyCoverageHistoryService.readLocalRawHistoryCache({
    deviceName: 'LEGACY_COVERAGE_DEVICE',
    data: { tlvSchema: { schemaId: 9 } }
  });
  assert.deepStrictEqual(
    legacyCoverageCache.sourceCoverage,
    { local: [], cloud: [] },
    'old combined coverage must not suppress the first source-specific local/cloud refresh'
  );

  let staleDecodedCacheRemoved = '';
  const staleDecodedHistoryService: any = new CloudStorageService(
    service,
    {
      get: async () => ({
        version: 1,
        records: [{ date: 150, value: 99 }],
        updatedAt: Date.now(),
        schema: {
          schemaId: 9,
          properties: [{ id: 1, name: 'humidity.val', type: 'float' }]
        }
      }),
      set: async () => undefined,
      remove: async (key: string) => {
        staleDecodedCacheRemoved = key;
      }
    } as any,
    { getDeviceStatusTone: () => 'green' } as any
  );
  const staleDecodedCache = await staleDecodedHistoryService.readHistoryCache(
    {
      deviceName: 'STALE_DECODED_DEVICE',
      data: {
        tlvSchema: {
          schemaId: 9,
          properties: [{ id: 1, name: 'temperature.val', type: 'float' }]
        }
      }
    },
    'temperature',
    '1h'
  );
  assert.strictEqual(staleDecodedCache, null);
  assert.ok(
    staleDecodedCacheRemoved.includes('STALE_DECODED_DEVICE'),
    'decoded history from another schema must be removed instead of restoring its schema'
  );
  const dualPullCalls: string[] = [];
  const dualPullProtocol: any = {
    getCloudTlvHistoryRecords: () => [{
      timestamp: 100,
      schemaId: 1,
      payloadHex: 'aa0101'
    }],
    getLocalTlvHistoryRecords: () => [{
      timestamp: 200,
      schemaId: 1,
      payloadHex: 'aa0102'
    }]
  };
  const dualPullHistoryService: any = new CloudStorageService(
    dualPullProtocol,
    { get: async () => null, set: async () => undefined } as any,
    {
      requestCloudTlvHistory: async () => {
        dualPullCalls.push('cloud');
        return true;
      },
      requestLocalTlvHistory: async () => {
        dualPullCalls.push('local');
        return true;
      }
    } as any
  );
  const dualPullCache: any = {
    version: 2,
    deviceName: 'DUAL_PULL_DEVICE',
    schema: null,
    coverage: [],
    sourceCoverage: {
      local: [],
      cloud: []
    },
    records: [],
    live: {}
  };
  const cloudPullSucceeded = await dualPullHistoryService.pullMissingRawRange(
    { deviceName: 'DUAL_PULL_DEVICE' },
    dualPullCache,
    { fromSec: 1, toSec: 300 },
    'temperature.val',
    'cloud'
  );
  const localPullSucceeded = await dualPullHistoryService.pullMissingRawRange(
    { deviceName: 'DUAL_PULL_DEVICE' },
    dualPullCache,
    { fromSec: 1, toSec: 300 },
    'temperature.val',
    'local'
  );
  assert.strictEqual(cloudPullSucceeded, true);
  assert.strictEqual(localPullSucceeded, true);
  assert.deepStrictEqual(
    dualPullCalls,
    ['cloud', 'local'],
    'dual storage history must merge cloud retention and device flash instead of stopping at the first source'
  );
  assert.strictEqual(dualPullCache.records.length, 2);
  assert.deepStrictEqual(
    dualPullCache.records.map((record: any) => record.source).sort(),
    ['cloud', 'local'],
    'raw history records must retain their source so local/cloud views cannot leak into each other'
  );
  assert.strictEqual(
    dualPullHistoryService.mergeRawHistoryRecords(
      [{ timestamp: 100, schemaId: 1, payloadHex: 'aa0101', source: 'cloud' }],
      [{ timestamp: 100, schemaId: 1, payloadHex: 'aa0101', source: 'local' }]
    ).length,
    2,
    'identical TLV frames stored locally and in the cloud must remain independently filterable'
  );
  assert.deepStrictEqual(dualPullCache.coverage, [{ fromSec: 1, toSec: 300 }]);
  assert.deepStrictEqual(dualPullCache.sourceCoverage, {
    cloud: [{ fromSec: 1, toSec: 300 }],
    local: [{ fromSec: 1, toSec: 300 }]
  });
  const device: any = {
    deviceName: 'TEST_DEVICE',
    config: {
      deviceName: 'TEST_DEVICE',
      customName: 'TEST_DEVICE'
    },
    data: {}
  };
  const runtimeRows = service.buildDataConfigRows({
    deviceName: 'RUNTIME_ROW_DEVICE',
    config: {},
    data: {
      sensor_value: 12,
      tlvControl: { p: 'change-only' },
      localTlvHistory: { records: [] },
      cloudTlvHistory: { records: [] },
      history: { sensor_value: {} },
      historyMeta: { sensor_value: {} },
      historyStatus: { sensor_value: {} },
      onlineStatus: { mqttOnline: true }
    }
  } as any);
  assert.deepStrictEqual(
    runtimeRows.map((row: any) => row.name),
    ['sensor_value'],
    'data config must not expose protocol/history runtime caches as device fields'
  );

  const tlvControlPayload = await service.buildOutgoingPayload(device, {
    tlv: {
      policy: 'change-only',
      intervals: { storage: 60000, normal: 1000, realtime: 50 },
      schemaId: 1
    }
  });
  assert.strictEqual(tlvControlPayload, null, 'MQTT tlv control must stay JSON so broker can save it');

  const compactStorageControl = service.buildCompactTlvControlOverride({
    policy: 'change-only',
    intervals: { storage: 300000, normal: 2000, realtime: 100 },
    fullSnapshotMs: 2000,
    schemaId: 13,
    fields: {
      'b1.swi': { mode: 'normal', storage: false },
      'speed_level.val': { mode: 'storage', storage: true, storageTarget: 'local' },
      'total_count.val': { mode: 'storage', storage: true, storageTarget: 'both' },
      'temperature.val': { mode: 'realtime', realtime: true }
    },
    ls: { e: true, mb: 1048576, mm: 2 }
  });
  assert.deepStrictEqual(compactStorageControl.f, {
    'speed_level.val': 2,
    'total_count.val': 4,
    'temperature.val': 1
  });
  assert.strictEqual(compactStorageControl.i.s, 300000);
  assert.strictEqual(compactStorageControl.sid, 13);
  assert.ok(
    Buffer.byteLength(JSON.stringify({ data: { tlv: compactStorageControl } })) < 1024,
    'compact data control must fit the regular MQTT payload limit'
  );

  const compactControlPayload = await service.buildOutgoingPayload(device, {
    c: {
      p: 'change-only',
      i: { storage: 60000, normal: 1000, realtime: 50 },
      sid: 1
    }
  });
  assert.strictEqual(compactControlPayload, null, 'compact MQTT control must stay JSON so broker can save it');

  const compactControlResult = await service.decodeIncomingMessage(device, JSON.stringify({
    c: {
      p: 'change-only',
      i: { storage: 60000, normal: 1000, realtime: 50 },
      sid: 1
    }
  }));
  assert.strictEqual(compactControlResult?.control, true, 'compact control should be treated as MQTT control');
  assert.strictEqual(device.data.tlvControl.p, 'change-only', 'compact control should be cached separately from schema');

  const aliasControlPayload = await service.buildOutgoingPayload(device, {
    c: {
      t: 'a',
      v: 1,
      self: 2,
      items: [
        [0, '*', 'broadcast', 'online'],
        [1, 'TEST_DEVICE', 'device', 'online']
      ],
      ts: 123
    }
  });
  assert.strictEqual(aliasControlPayload, null, 'alias MQTT control must stay JSON so broker can save it');

  const aliasControlResult = await service.decodeIncomingMessage(device, JSON.stringify({
    c: {
      t: 'a',
      v: 1,
      self: 2,
      items: [
        [0, '*', 'broadcast', 'online'],
        [1, 'TEST_DEVICE', 'device', 'online']
      ],
      ts: 123
    }
  }));
  assert.strictEqual(aliasControlResult?.control, true, 'alias control should be treated as MQTT control');
  assert.strictEqual(device.data.tlvAlias.self, 2, 'alias control should be cached as tlvAlias');
  assert.strictEqual(device.data.tlvControl.p, 'change-only', 'alias control must not overwrite tlvControl');

  const onlineControlResult = await service.decodeIncomingMessage(device, JSON.stringify({
    c: {
      t: 'o',
      st: 0,
      m: 'mqtt',
      ha: true,
      hat: '2026-07-30 08:00:00',
      mo: false,
      u: '2026-07-30 08:00:01'
    }
  }));
  assert.strictEqual(onlineControlResult?.control, true, 'online status should use the MQTT control plane');
  assert.strictEqual(device.data.onlineStatus.httpAuthed, true);
  assert.strictEqual(device.data.onlineStatus.mqttOnline, false);
  assert.strictEqual(device.data.tlvControl.p, 'change-only', 'online status must not overwrite tlvControl');

  const brokerPolicyDevice: any = {
    deviceName: 'BROKER_POLICY_DEVICE',
    config: {},
    data: {
      tlvControl: {
        p: 'change-only',
        i: { s: 300000, n: 2000, r: 100 },
        fs: 2000,
        sid: 13,
        f: {
          'temperature.val': 1,
          'speed_level.val': 2,
          'total_count.val': 4
        }
      }
    }
  };
  const brokerPolicy = service.getDataSchemaConfig(brokerPolicyDevice);
  assert.strictEqual(brokerPolicy.policy, 'change-only', 'broker control should restore policy after cold start');
  assert.strictEqual(brokerPolicy.intervals?.storage, 300000, 'compact broker interval should be restored');
  assert.strictEqual(brokerPolicy.fields['temperature.val'].mode, 'realtime');
  assert.strictEqual(brokerPolicy.fields['speed_level.val'].storageTarget, 'local');
  assert.strictEqual(brokerPolicy.fields['total_count.val'].storageTarget, 'both');
  const brokerIntervals = service.buildDataIntervalConfig(brokerPolicyDevice);
  assert.strictEqual(brokerIntervals.storageSec, 300);
  assert.strictEqual(brokerIntervals.normalSec, 5, 'normal interval should clamp to the five-second UI floor');
  assert.strictEqual(brokerIntervals.realtimeSec, 0.1);
  assert.strictEqual(brokerIntervals.pollSec, 30);

  const savedNineFieldPolicyDevice: any = {
    deviceName: 'SAVED_NINE_FIELD_POLICY_DEVICE',
    config: {
      dataSchemaConfig: {
        schemaId: 42,
        updatedAt: Date.now(),
        fields: {
          's1.val': { mode: 'storage', storage: true, storageTarget: 'both' },
          'abcd.val': { mode: 'storage', storage: true, storageTarget: 'both' },
          speed_level: { mode: 'storage', storage: true, storageTarget: 'local' },
          total_count: { mode: 'storage', storage: true, storageTarget: 'both' },
          'temperature.val': { mode: 'storage', storage: true, storageTarget: 'local' },
          'total_count.val': { mode: 'storage', storage: true, storageTarget: 'local' },
          'speed_level.val': { mode: 'storage', storage: true, storageTarget: 'local' },
          status_text: { mode: 'normal', storage: false },
          raw_bytes: { mode: 'normal', storage: false }
        }
      }
    },
    data: {
      // Reproduce the stale five-field Broker snapshot that used to replace
      // all nine freshly saved UI selections during chart auto-storage sync.
      tlvControl: {
        sid: 42,
        cv: 0x12345678,
        f: {
          speed_level: 2,
          total_count: 2,
          'temperature.val': 2,
          'total_count.val': 2,
          'speed_level.val': 2
        }
      }
    }
  };
  const mergedSavedPolicy = service.getDataSchemaConfig(savedNineFieldPolicyDevice);
  assert.strictEqual(
    Object.keys(mergedSavedPolicy.fields).length,
    9,
    'a stale Broker field subset must not delete freshly saved data policies'
  );
  assert.strictEqual(mergedSavedPolicy.fields['s1.val'].storageTarget, 'both');
  assert.strictEqual(mergedSavedPolicy.fields['abcd.val'].storageTarget, 'both');
  assert.strictEqual(
    mergedSavedPolicy.fields.total_count.storageTarget,
    'both',
    'persisted UI policy must win when stale Broker control has an older target'
  );
  const mergedSavedCompactControl = service.buildCompactTlvControlOverride(
    service.buildTlvControlOverride(mergedSavedPolicy)
  );
  assert.strictEqual(mergedSavedCompactControl.f['s1.val'], 4);
  assert.strictEqual(mergedSavedCompactControl.f['abcd.val'], 4);

  const getStatePayload = await service.buildOutgoingPayload(device, { get: 'state' });
  assert.ok(getStatePayload instanceof Uint8Array, 'get state should be encoded as TLV');
  assert.strictEqual(getStatePayload[0], 0xaa);
  assert.strictEqual(getStatePayload[3], 0xf0);
  assert.ok(
    includesSequence(getStatePayload, [0xfd, 0x05, 0x04]),
    'APP time fallback should use 0xFD plus four binary epoch-second bytes'
  );

  const accountSnapshotPayload = service.buildAccountSnapshotPayload();
  assert.deepStrictEqual(
    Array.from(accountSnapshotPayload),
    [0xaa, 0x02, 0x00, 0x00, 0xf0, 0x00, 0x08, ...Buffer.from('snapshot')],
    'home must publish one schema-independent alias-0 snapshot request'
  );
  const versionedAccountSnapshot = service.buildAccountSnapshotPayload([
    { alias: 3, schemaId: 9, controlVersion: 0x12345678 }
  ]);
  assert.deepStrictEqual(
    Array.from(versionedAccountSnapshot).slice(-10),
    [0xfb, 0x05, 0x07, 0x01, 0x03, 0x09, 0x12, 0x34, 0x56, 0x78],
    'warm home snapshot must acknowledge cached schema/control versions in TLV'
  );
  const accountSnapshotResult = service.decodeAccountSnapshotResult(new Uint8Array([
    0xaa, 0x02, 0x00, 0x00, 0xfc, 0x05, 0x08,
    0x02, 0x02,
    0x05, 0x02,
    0x01, 0x02,
    0x04, 0x00
  ]));
  assert.deepStrictEqual(accountSnapshotResult?.onlineAliases, [1, 3, 10]);
  assert.deepStrictEqual(accountSnapshotResult?.forwardedAliases, [1, 10]);
  assert.deepStrictEqual(accountSnapshotResult?.authedAliases, [3]);

  const aliasManifest = service.decodeAccountAliasManifest(new Uint8Array([
    0xaa, 0x02, 0x00, 0x00, 0xf9, 0x05, 0x06,
    0x01, 0x12, 0x34, 0x56, 0x78, 0x02
  ]));
  assert.deepStrictEqual(aliasManifest, { version: 0x12345678, deviceCount: 2 });
  assert.deepStrictEqual(
    Array.from(service.buildAccountAliasMapRequest(0x12345678)),
    [0xaa, 0x02, 0x00, 0x00, 0xf8, 0x05, 0x06, 0x01, 0x01, 0x12, 0x34, 0x56, 0x78]
  );
  assert.deepStrictEqual(
    Array.from(service.buildAccountDeviceControlRefreshRequest(175)),
    [0xaa, 0x02, 0x00, 0x00, 0xf8, 0x05, 0x03, 0x01, 0x02, 0xaf],
    'history preflight must request one device schema from Broker without waking the device'
  );

  const id1 = Buffer.from('device-a');
  const id2 = Buffer.from('device-b');
  const chunkValue = [
    0x01, 0x12, 0x34, 0x56, 0x78, 0x00, 0x01, 0x02,
    0x01, id1.length, ...id1,
    0x02, id2.length, ...id2
  ];
  const aliasChunk = service.decodeAccountAliasMapChunk(new Uint8Array([
    0xaa, 0x02, 0x00, 0x00, 0xfa, 0x05, chunkValue.length, ...chunkValue
  ]));
  assert.deepStrictEqual(aliasChunk, {
    version: 0x12345678,
    chunkIndex: 0,
    chunkCount: 1,
    items: [
      { alias: 1, deviceName: 'device-a' },
      { alias: 2, deviceName: 'device-b' }
    ]
  });
  assert.deepStrictEqual(accountSnapshotResult?.forwardedAliases, [1, 10]);

  const schemaControl = {
    c: {
      t: 's',
      sid: 9,
      v: 2,
      f: [
        [0xf3, 'switch', 's', 'b', 'c'],
        [1, 'b1', 's', 'b', 'B'],
        [2, 's1', 'v', 's', 'I'],
        [3, 't1', 't', 't', 'S'],
        [4, 'rgb1', 'r', 'c', 'h'],
        [5, 'rgb1', 'g', 'c', 'h'],
        [6, 'rgb1', 'b', 'c', 'h'],
        [7, 'rgb1', 'w', 'c', 'h'],
        [8, 'joy1', 'x', 'j', 'h'],
        [9, 'joy1', 'y', 'j', 'h'],
        [10, 'i1', '$', 'i', 'S'],
        [11, 'temps', '0', 'n', 'F'],
        [12, 'temps', '1', 'n', 'F'],
        [13, 'temps', '2', 'n', 'F'],
        [14, 'rgb1', '0', 'c', 'I'],
        [15, 'rgb1', '1', 'c', 'I'],
        [16, 'rgb1', '2', 'c', 'I'],
        [17, 'rgb1', '3', 'c', 'I']
      ]
    }
  };

  const controlResult = await service.decodeIncomingMessage(device, JSON.stringify(schemaControl));
  assert.strictEqual(controlResult?.control, true, 'compact schema should be treated as MQTT control');
  assert.strictEqual(device.data.tlvSchema.schemaId, 9, 'schema should be cached on device data');
  assert.deepStrictEqual(
    service.getUnregisteredWidgetKeys(device, ['switch', 'b1', 'joy1', 'j1', 'get', 'set']),
    ['j1'],
    'only non-control widget keys missing from the device schema should be rejected'
  );
  assert.deepStrictEqual(
    service.getUnregisteredWidgetKeys({ deviceName: 'LEGACY_DEVICE', data: {} } as any, ['j1']),
    [],
    'legacy devices without a schema must keep the JSON compatibility path'
  );
  const recommendations = service.getWidgetRecommendations(device);
  const autoSlider = recommendations.find((item: any) => item.key === 's1')?.widgets[0];
  assert.strictEqual(autoSlider.min, 0, 'recommended slider should default to min=0 when schema omits min');
  assert.strictEqual(autoSlider.max, 100, 'recommended slider should default to max=100 when schema omits max');
  const autoInput = recommendations.find((item: any) => item.key === 'i1')?.widgets[0];
  assert.strictEqual(autoInput.type, 'inp', 'input schema should recommend an input widget');
  assert.strictEqual(
    recommendations.some((item: any) => item.key === 'switch'),
    false,
    'the library-owned total switch must not create a duplicate recommendation'
  );
  const invalidRangeDevice: any = {
    deviceName: 'INVALID_RANGE_DEVICE',
    config: {
      layouter: JSON.stringify({
        version: '2.0.0',
        dashboard: [{ type: 'ran', key: 's1', min: 0, max: 0, cols: 8, rows: 2, x: 0, y: 0 }]
      })
    },
    data: {}
  };
  assert.strictEqual(
    service.ensureAutoWidgets(invalidRangeDevice, device.data.tlvSchema),
    false,
    'schema refresh must never silently rewrite an existing layout'
  );
  assert.strictEqual(
    JSON.parse(invalidRangeDevice.config.layouter).dashboard[0].max,
    0,
    'an invalid existing range remains user-owned until it is edited'
  );
  assert.strictEqual(service.queueRecommendedWidget(device, recommendations[0].id, 0), true);
  const commandPlacement = service.beginRecommendedWidgetPlacement(device);
  assert.ok(commandPlacement, 'a confirmed recommendation should be placed explicitly');
  assert.ok(
    commandPlacement?.widget.__generatedPlacementPreview,
    'command placement must stay visibly provisional until the user confirms or saves'
  );
  assert.strictEqual(service.getRecommendedWidgetPlacementState(device)?.awaitRelease, false);
  assert.strictEqual(service.commitRecommendedWidgetPlacement(device), true);
  assert.strictEqual(commandPlacement?.widget.__generatedPlacementPreview, undefined);

  const dragRecommendation = service.getWidgetRecommendations(device)[0];
  assert.ok(dragRecommendation, 'another recommendation is required for drag placement coverage');
  assert.strictEqual(service.queueRecommendedWidget(
    device,
    dragRecommendation.id,
    0,
    dragRecommendation.widgets[0],
    { awaitRelease: true, pointerId: 7, pointerType: 'touch', pointerOffset: { x: 12, y: 18 } }
  ), true);
  const dragPlacement = service.beginRecommendedWidgetPlacement(device);
  assert.ok(dragPlacement?.awaitRelease);
  assert.ok(dragPlacement?.widget.__generatedPlacementPreview, 'cross-page drag must start as a preview');
  assert.strictEqual(service.getRecommendedWidgetPlacementState(device)?.released, false);
  assert.strictEqual(service.releaseRecommendedWidgetPlacement(device), true);
  assert.strictEqual(service.getRecommendedWidgetPlacementState(device)?.released, true);
  const clonedPreview = JSON.parse(JSON.stringify(dragPlacement?.widget));
  device.data.layouterData.dashboard[device.data.layouterData.dashboard.length - 1] = clonedPreview;
  assert.strictEqual(service.commitRecommendedWidgetPlacement(device), true);
  assert.strictEqual(dragPlacement?.widget.__generatedPlacementPreview, undefined);
  assert.strictEqual(clonedPreview.__generatedPlacementPreview, undefined, 'commit must clear a Layouter2-cloned preview');
  assert.strictEqual(service.getRecommendedWidgetPlacementState(device), null);

  const cancelRecommendation = service.getWidgetRecommendations(device)[0];
  assert.ok(cancelRecommendation, 'another recommendation is required for cancellation coverage');
  const beforeCancelCount = device.data.layouterData.dashboard.length;
  assert.strictEqual(service.queueRecommendedWidget(
    device,
    cancelRecommendation.id,
    0,
    cancelRecommendation.widgets[0],
    { awaitRelease: true }
  ), true);
  assert.ok(service.beginRecommendedWidgetPlacement(device));
  assert.strictEqual(device.data.layouterData.dashboard.length, beforeCancelCount + 1);
  assert.strictEqual(service.cancelRecommendedWidgetPlacement(device), true);
  assert.strictEqual(device.data.layouterData.dashboard.length, beforeCancelCount);
  assert.strictEqual(service.getRecommendedWidgetPlacementState(device), null);

  const batchRecommendations = service.getWidgetRecommendations(device).slice(0, 2);
  assert.strictEqual(batchRecommendations.length, 2, 'two recommendations are required for batch placement coverage');
  const beforeBatchCount = device.data.layouterData.dashboard.length;
  const beforeBatchBottom = device.data.layouterData.dashboard.reduce((bottom: number, widget: any) => (
    Math.max(bottom, Number(widget.y || 0) + Number(widget.rows || 1))
  ), 0);
  assert.strictEqual(service.queueRecommendedWidgets(
    device,
    batchRecommendations.map((item: any) => ({
      recommendationId: item.id,
      widget: item.widgets[0]
    }))
  ), true);
  const batchPlacement = service.beginRecommendedWidgetPlacement(device);
  assert.strictEqual(batchPlacement?.widgets.length, 2);
  assert.ok(
    batchPlacement?.widgets.every((widget: any) => (
      widget.y >= beforeBatchBottom && !!widget.__generatedPlacementPreview
    )),
    'batch recommendations must append below the existing layout as provisional widgets'
  );
  assert.strictEqual(device.data.layouterData.dashboard.length, beforeBatchCount + 2);
  assert.strictEqual(service.cancelRecommendedWidgetPlacement(device), true);
  assert.strictEqual(
    device.data.layouterData.dashboard.length,
    beforeBatchCount,
    'cancelling a batch placement must remove every provisional widget'
  );

  const incoming = new Uint8Array([
    0xaa, 0x02, 0x09,
    0xf2, 0x04, 1,
    0xf3, 0x04, 0,
    1, 0x04, 1,
    2, 0x02, ...int32Bytes(42),
    3, 0x00, ...stringBytes('hello'),
    4, 0x01, ...int16Bytes(36),
    5, 0x01, ...int16Bytes(255),
    6, 0x01, ...int16Bytes(66),
    7, 0x01, ...int16Bytes(246),
    8, 0x01, ...int16Bytes(128),
    9, 0x01, ...int16Bytes(64),
    11, 0x03, ...float32Bytes(20.5),
    12, 0x03, ...float32Bytes(21.5),
    13, 0x03, ...float32Bytes(22.5)
  ]);
  const decoded = await service.decodeIncomingMessage(device, incoming);
  assert.strictEqual(decoded?.protocol, 'tlv');
  assert.strictEqual(decoded?.data.state, 'online', 'reserved bool state should restore the legacy online marker');
  assert.strictEqual(decoded?.data.switch, 'off', 'reserved total switch should restore the legacy on/off marker');
  assert.deepStrictEqual(decoded?.data.b1, { swi: 'on' });
  assert.deepStrictEqual(decoded?.data.s1, { val: 42 });
  assert.deepStrictEqual(decoded?.data.t1, { tex: 'hello' });
  assert.deepStrictEqual(decoded?.data.rgb1, [36, 255, 66, 246]);
  assert.deepStrictEqual(decoded?.data.joy1, [128, 64]);
  assert.deepStrictEqual(decoded?.data.temps, [20.5, 21.5, 22.5]);

  const sameSidOtherDevice: any = {
    deviceName: 'SAME_SID_OTHER_DEVICE',
    config: { deviceName: 'SAME_SID_OTHER_DEVICE' },
    data: {}
  };
  await service.decodeIncomingMessage(sameSidOtherDevice, JSON.stringify({
    c: {
      t: 's',
      sid: 9,
      v: 1,
      f: [[1, 'other_number', 'v', 'n', 'I']]
    }
  }));
  const schemaUnknownDevice: any = {
    deviceName: 'SCHEMA_UNKNOWN_DEVICE',
    config: { deviceName: 'SCHEMA_UNKNOWN_DEVICE' },
    data: {}
  };
  const unknownSidPayload = new Uint8Array([
    0xaa, 0x02, 0x09,
    1, 0x02, ...int32Bytes(99)
  ]);
  const unknownSidDecoded = await service.decodeIncomingMessage(
    schemaUnknownDevice,
    unknownSidPayload
  );
  assert.strictEqual(
    unknownSidDecoded,
    null,
    'unknown device schemas must drop user data instead of reporting an empty successful reply'
  );
  const schemaIndependentDecoded = await service.decodeIncomingMessage(
    schemaUnknownDevice,
    new Uint8Array([0xaa, 0x02, 0x63, 0xf2, 0x04, 1])
  );
  assert.strictEqual(
    schemaIndependentDecoded?.data?.state,
    'online',
    'reserved control fields must remain decodable before the device schema arrives'
  );

  const localHistoryBegin = await service.decodeIncomingMessage(device, JSON.stringify({
    fromDevice: 'TEST_DEVICE',
    data: {
      c: {
        t: 'lh',
        cmd: 'stat',
        rid: 'r1',
        phase: 'begin',
        records: 1,
        used: 64
      }
    }
  }));
  assert.strictEqual(localHistoryBegin?.control, true, 'local history stat should be treated as MQTT control');
  assert.strictEqual(localHistoryBegin?.sourceDeviceName, 'TEST_DEVICE', 'local history source should use fromDevice');

  await service.decodeIncomingMessage(device, JSON.stringify({
    fromDevice: 'TEST_DEVICE',
    data: {
      c: {
        t: 'lh',
        cmd: 'record',
        rid: 'r1',
        seq: 1,
        tsSec: 1785000000,
        m: 1,
        sid: 9,
        hex: bytesToHex(incoming)
      }
    }
  }));
  await service.decodeIncomingMessage(device, JSON.stringify({
    fromDevice: 'TEST_DEVICE',
    data: {
      c: {
        t: 'lh',
        cmd: 'done',
        rid: 'r1',
        count: 1,
        skipped: 0,
        next: 320,
        rem: 1,
        more: true
      }
    }
  }));
  assert.strictEqual(device.data.localTlvHistory.records.length, 1, 'local history record should be cached');
  const localPoints = service.decodeLocalHistoryRecords(device, 's1');
  assert.deepStrictEqual(localPoints, [{ date: 1785000000, value: 42 }], 'local TLV history should decode to chart points');
  const dottedLocalPoints = service.decodeLocalHistoryRecords(device, 's1.val');
  assert.deepStrictEqual(
    dottedLocalPoints,
    [{ date: 1785000000, value: 42 }],
    'dotted widget property keys should decode to the same chart points'
  );
  const zeroStorageFrame = new Uint8Array([
    0xaa, 0x01, 0x09,
    2, 0x02, ...int32Bytes(0)
  ]);
  const zeroLocalPoints = service.decodeHistoryRecords([{
    tsSec: 1785000060,
    schemaId: 9,
    payloadHex: bytesToHex(zeroStorageFrame)
  }], device.data.tlvSchema, 's1.val');
  assert.deepStrictEqual(
    zeroLocalPoints,
    [{ date: 1785000060, value: 0 }],
    'numeric zero must remain a valid chart point'
  );
  const localSummary = service.buildLocalHistorySummary(device);
  assert.ok(/最近记录:/.test(localSummary), 'local history summary should expose recent records');
  assert.ok(/s1\.val=42/.test(localSummary), 'local history summary should expose decoded values');
  assert.ok(/t1\.tex=hello/.test(localSummary), 'local history summary should expose decoded text');
  assert.strictEqual(device.data.localTlvHistory.nextCursor, 320, 'local history should retain next page cursor');
  assert.strictEqual(device.data.localTlvHistory.more, true, 'local history should expose more pages');
  const filteredOnlyDevice: any = {
    deviceName: 'FILTERED_HISTORY_DEVICE',
    data: {
      localTlvHistory: {
        records: [],
        recordsCount: 662,
        filtered: 662,
        doneAt: Date.now(),
        updatedAt: Date.now(),
        requestStartedAt: Date.now() - 1250,
        txPayloadBytes: 120,
        batchBytes: 0,
        controlResponseBytes: 180,
        schemaResponseBytes: 90
      }
    }
  };
  const filteredOnlySummary = service.buildLocalHistorySummary(filteredOnlyDevice);
  assert.ok(/均被时间范围、schema 或停用字段策略过滤/.test(filteredOnlySummary));
  assert.ok(/拉取耗时:/.test(filteredOnlySummary) && /MQTT载荷:/.test(filteredOnlySummary));
  assert.ok(!/已收到记录，但当前 schema 无法解析/.test(filteredOnlySummary));

  const batchRequestId = 'batch-r1';
  const batchToken = service.getLocalHistoryRequestToken(batchRequestId);
  const incomingStorage = incoming.slice();
  incomingStorage[1] = 0x01;
  const incomingBody = Array.from(incomingStorage.subarray(3));
  const zeroBody = Array.from(zeroStorageFrame.subarray(3));
  const batchDevice: any = {
    deviceName: 'BATCH_DEVICE',
    config: { deviceName: 'BATCH_DEVICE' },
    data: {
      tlvSchema: device.data.tlvSchema,
      localTlvHistory: {
        loading: true,
        requestId: batchRequestId,
        requestToken: batchToken,
        requestedSchemaId: 9,
        requestedLimit: 8,
        pageIndex: 1,
        records: []
      }
    }
  };
  const localBatch = new Uint8Array([
    0xab, 0x48, 0x01,
    ...uint32LeBytes(batchToken),
    0x01, 0x09, 0x02, 0x01,
    ...uint32LeBytes(1785000000), incomingBody.length, ...incomingBody,
    ...uint32LeBytes(1785000060), zeroBody.length, ...zeroBody
  ]);
  assert.ok(localBatch.length <= 1024, 'test history batch must fit one MQTT payload');
  const decodedBatch = await service.decodeIncomingMessage(batchDevice, localBatch);
  assert.strictEqual(decodedBatch?.control, true);
  assert.strictEqual(decodedBatch?.data?.c?.cmd, 'batch');
  assert.strictEqual(batchDevice.data.localTlvHistory.records.length, 2);
  assert.strictEqual(
    batchDevice.data.localTlvHistory.records[0].payloadHex,
    bytesToHex(incomingStorage),
    'APP must restore the original AA/mode/schema TLV frame'
  );
  assert.deepStrictEqual(
    service.decodeLocalHistoryRecords(batchDevice, 's1.val'),
    [
      { date: 1785000000, value: 42 },
      { date: 1785000060, value: 0 }
    ],
    'binary batch records should feed charts without server-side JSON conversion'
  );

  const cloudRequestId = 'cloud-batch-r1';
  const cloudToken = service.getLocalHistoryRequestToken(cloudRequestId);
  const cloudBatchDevice: any = {
    deviceName: 'CLOUD_BATCH_DEVICE',
    config: { deviceName: 'CLOUD_BATCH_DEVICE' },
    data: {
      tlvSchema: device.data.tlvSchema,
      cloudTlvHistory: {
        loading: true,
        requestId: cloudRequestId,
        requestToken: cloudToken,
        requestedSchemaId: 9,
        requestedLimit: 8,
        pageIndex: 1,
        records: []
      }
    }
  };
  const cloudBatch = new Uint8Array([
    0xab, 0x43, 0x01,
    ...uint32LeBytes(cloudToken),
    0x01, 0x09, 0x01, 0x01,
    ...uint32LeBytes(1785000120), zeroBody.length, 0x00, ...zeroBody
  ]);
  const decodedCloudBatch = await service.decodeIncomingMessage(cloudBatchDevice, cloudBatch);
  assert.strictEqual(decodedCloudBatch?.control, true);
  assert.strictEqual(decodedCloudBatch?.data?.c?.t, 'ch');
  assert.strictEqual(cloudBatchDevice.data.cloudTlvHistory.records.length, 1);
  assert.deepStrictEqual(
    service.decodeHistoryRecords(
      service.getCloudTlvHistoryRecords(cloudBatchDevice),
      cloudBatchDevice.data.tlvSchema,
      's1.val'
    ),
    [{ date: 1785000120, value: 0 }],
    'broker cloud-history batches must stay raw TLV until APP-side chart decode'
  );

  const maxBody = new Uint8Array(253);
  maxBody.set(incomingBody.slice(0, Math.min(incomingBody.length, maxBody.length)));
  const maxFrameBatch = new Uint8Array([
    0xab, 0x48, 0x01,
    ...uint32LeBytes(batchToken),
    0x01, 0x09, 0x01, 0x01,
    ...uint32LeBytes(1785000120), maxBody.length, ...maxBody
  ]);
  const maxFrameResult = await service.decodeIncomingMessage(batchDevice, maxFrameBatch);
  assert.strictEqual(maxFrameResult?.control, true, '253-byte TLV body should fit the history batch');
  assert.strictEqual(
    batchDevice.data.localTlvHistory.records.at(-1).payloadHex.length,
    512,
    'APP should restore a full 256-byte AA/mode/schema frame'
  );

  const malformedDevice: any = {
    deviceName: 'MALFORMED_BATCH_DEVICE',
    config: { deviceName: 'MALFORMED_BATCH_DEVICE' },
    data: {
      tlvSchema: device.data.tlvSchema,
      localTlvHistory: {
        loading: true,
        requestId: batchRequestId,
        requestToken: batchToken,
        requestedSchemaId: 9,
        requestedLimit: 8,
        pageIndex: 1,
        records: []
      }
    }
  };
  const truncatedBatch = new Uint8Array([
    0xab, 0x48, 0x01,
    ...uint32LeBytes(batchToken),
    0x01, 0x09, 0x01, 0x01,
    ...uint32LeBytes(1785000180), 10, 0x01, 0x02
  ]);
  await service.decodeIncomingMessage(malformedDevice, truncatedBatch);
  assert.strictEqual(
    malformedDevice.data.localTlvHistory.failureReason,
    'batch-truncated',
    'truncated binary history must fail immediately'
  );
  assert.strictEqual(
    malformedDevice.data.localTlvHistory.loading,
    false,
    'truncated binary history must not wait for the page timeout'
  );
  await service.decodeIncomingMessage(malformedDevice, JSON.stringify({
    fromDevice: 'MALFORMED_BATCH_DEVICE',
    data: {
      c: {
        t: 'lh',
        cmd: 'done',
        rid: batchRequestId,
        count: 0
      }
    }
  }));
  assert.strictEqual(
    malformedDevice.data.localTlvHistory.failureReason,
    'batch-truncated',
    'a later done control must not hide a malformed binary batch'
  );
  assert.ok(
    /数据包不完整/.test(service.buildLocalHistorySummary(malformedDevice)),
    'malformed binary history should expose the precise failure in the UI summary'
  );

  device.data.localTlvHistory.pageIndex = 2;
  await service.decodeIncomingMessage(device, JSON.stringify({
    fromDevice: 'TEST_DEVICE',
    data: {
      c: {
        t: 'lh',
        cmd: 'stat',
        rid: 'r1',
        phase: 'begin',
        cur: 320,
        page: 1,
        rem: 1
      }
    }
  }));
  assert.strictEqual(device.data.localTlvHistory.records.length, 1, 'next page must retain prior records');
  await service.decodeIncomingMessage(device, JSON.stringify({
    fromDevice: 'TEST_DEVICE',
    data: {
      c: {
        t: 'lh',
        cmd: 'record',
        rid: 'r1',
        seq: 1,
        tsSec: 1785000060,
        m: 1,
        sid: 9,
        hex: bytesToHex(incoming)
      }
    }
  }));
  await service.decodeIncomingMessage(device, JSON.stringify({
    fromDevice: 'TEST_DEVICE',
    data: {
      c: {
        t: 'lh',
        cmd: 'done',
        rid: 'r1',
        count: 1,
        skipped: 0,
        next: 0,
        rem: 0,
        more: false
      }
    }
  }));
  assert.strictEqual(device.data.localTlvHistory.records.length, 2, 'next page should append records');
  assert.strictEqual(device.data.localTlvHistory.pagesCompleted, 2, 'completed page count should advance');

  const boolPackDevice: any = {
    deviceName: 'BOOL_PACK_DEVICE',
    config: {
      deviceName: 'BOOL_PACK_DEVICE',
      customName: 'BOOL_PACK_DEVICE'
    },
    data: {}
  };
  const boolPackSchemaResult = await service.decodeIncomingMessage(boolPackDevice, JSON.stringify({
    c: {
      t: 's',
      sid: 10,
      v: 2,
      f: [
        [1, 'b1', 's', 'b', 'B'],
        [2, 'b2', 's', 'b', 'B'],
        [3, 'b3', 's', 'b', 'B']
      ]
    }
  }));
  assert.strictEqual(boolPackSchemaResult?.control, true, 'bool-pack schema should be accepted');
  const normalizeSchemaForTest = (value: any) => (service as any).normalizeSchema(value);
  assert.strictEqual(normalizeSchemaForTest({
    sid: 11,
    f: [
      [1, 'b1', 's', 'b', 'B'],
      [1, 'b2', 's', 'b', 'B']
    ]
  }), null, 'duplicate field ids must reject the entire schema');
  assert.strictEqual(normalizeSchemaForTest({
    sid: 11,
    f: [
      [1, 'b1', 's', 'b', 'B'],
      [2, 'b1', 's', 'b', 'B']
    ]
  }), null, 'duplicate field names must reject the entire schema');
  assert.strictEqual(normalizeSchemaForTest({
    sid: 11,
    f: [
      [0xef, 'b1', 's', 'b', 'B']
    ]
  }), null, 'schema fields must not occupy the reserved control namespace');
  assert.ok(normalizeSchemaForTest({
    sid: 11,
    f: [[0xf3, 'switch', 's', 'b', 'c']]
  }), 'the exact built-in switch declaration may use reserved field 0xF3');
  assert.strictEqual(normalizeSchemaForTest({
    sid: 11,
    f: [[0xf3, 'not-switch', 's', 'b', 'c']]
  }), null, 'field 0xF3 must not be reusable by ordinary widgets');
  assert.strictEqual(normalizeSchemaForTest({
    sid: 11,
    f: [
      [1, 'b1', 's', 'b', 'not-a-type']
    ]
  }), null, 'one malformed property must reject the entire schema');
  assert.strictEqual(normalizeSchemaForTest({
    sid: 11,
    v: 1.5,
    f: [[1, 'b1', 's', 'b', 'B']]
  }), null, 'schema versions must be positive integers');
  assert.strictEqual(normalizeSchemaForTest({
    sid: 11,
    f: [[1, 'temps', '$', 'n', 'F', '', 1.5]]
  }), null, 'array indexes must be bounded integers');
  const mismatchedSchemaDevice: any = {
    deviceName: 'EXPECTED_DEVICE',
    config: { deviceName: 'EXPECTED_DEVICE' },
    data: {}
  };
  const mismatchedSchemaControl = await service.decodeIncomingMessage(
    mismatchedSchemaDevice,
    JSON.stringify({
      c: {
        t: 's',
        sid: 12,
        v: 1,
        did: 'ANOTHER_DEVICE',
        f: [[1, 'b1', 's', 'b', 'B']]
      }
    })
  );
  assert.strictEqual(mismatchedSchemaControl?.control, true);
  assert.strictEqual(
    service.getCachedSchema(mismatchedSchemaDevice),
    null,
    'a schema explicitly naming another device must never enter this device cache'
  );
  const boolPackIncoming = new Uint8Array([
    0xaa, 0x02, 0x0a,
    1, 0x08, 3, 0b00000101
  ]);
  const boolPackDecoded = await service.decodeIncomingMessage(boolPackDevice, boolPackIncoming);
  assert.deepStrictEqual(boolPackDecoded?.data.b1, { swi: 'on' });
  assert.deepStrictEqual(boolPackDecoded?.data.b2, { swi: 'off' });
  assert.deepStrictEqual(boolPackDecoded?.data.b3, { swi: 'on' });
  const malformedBoolPack = await service.decodeIncomingMessage(boolPackDevice, new Uint8Array([
    0xaa, 0x02, 0x0a,
    0xee, 0x08, 2, 0b00000011
  ]));
  assert.strictEqual(
    malformedBoolPack,
    null,
    'bool-pack must not wrap into reserved control fields'
  );
  assert.strictEqual(
    await service.decodeIncomingMessage(boolPackDevice, new Uint8Array([
      0xaa, 0x07, 0x0a,
      1, 0x04, 1
    ])),
    null,
    'unknown TLV modes must be rejected on direct/local transport'
  );
  assert.strictEqual(
    await service.decodeIncomingMessage(boolPackDevice, new Uint8Array([
      0xaa, 0x02, 0x0a,
      1, 0x04, 2
    ])),
    null,
    'bool payload bytes other than 0 or 1 must be rejected'
  );

  const buttonPayload = await service.buildOutgoingPayload(device, { b1: 'on' });
  assert.ok(buttonPayload instanceof Uint8Array, 'button command should be TLV');
  assert.ok(includesSequence(buttonPayload, [1, 0x06, 1]), 'button on should use compact command code 1');

  const totalSwitchPayload = await service.buildOutgoingPayload(device, { switch: 'pressup' });
  assert.ok(totalSwitchPayload instanceof Uint8Array, 'built-in total switch command should be TLV');
  assert.ok(
    includesSequence(totalSwitchPayload, [0xf3, 0x06, 4]),
    'built-in total switch should retain the five-state command semantics on reserved field 0xF3'
  );

  const sliderPayload = await service.buildOutgoingPayload(device, { s1: 42 });
  assert.ok(sliderPayload instanceof Uint8Array, 'slider command should be TLV');
  assert.ok(includesSequence(sliderPayload, [2, 0x02, ...int32Bytes(42)]), 'slider value should encode field 2 as int32');

  const rgbPayload = await service.buildOutgoingPayload(device, { rgb1: [36, 255, 66, 246] });
  assert.ok(rgbPayload instanceof Uint8Array, 'RGB command should be TLV');
  assert.ok(includesSequence(rgbPayload, [4, 0x01, ...int16Bytes(36)]), 'RGB red should encode as field 4');
  assert.ok(includesSequence(rgbPayload, [7, 0x01, ...int16Bytes(246)]), 'RGB brightness should encode as field 7');
  assert.ok(
    !includesSequence(rgbPayload, [14, 0x02, ...int32Bytes(36)]),
    'legacy duplicate numeric RGB fields must not be encoded alongside r/g/b/bright'
  );

  const joyPayload = await service.buildOutgoingPayload(device, { joy1: [128, 64] });
  assert.ok(joyPayload instanceof Uint8Array, 'joystick command should be TLV');
  assert.strictEqual(joyPayload[1], 0x03, 'joystick command should use realtime mode');
  assert.ok(includesSequence(joyPayload, [8, 0x01, ...int16Bytes(128)]), 'joystick x should encode as field 8');
  assert.ok(includesSequence(joyPayload, [9, 0x01, ...int16Bytes(64)]), 'joystick y should encode as field 9');

  const inputPayload = await service.buildOutgoingPayload(device, { i1: 'hello' });
  assert.ok(inputPayload instanceof Uint8Array, 'input command should be TLV');
  assert.ok(includesSequence(inputPayload, [10, 0x00, ...stringBytes('hello')]), 'input text should encode as a root scalar field');

  const arrayPayload = await service.buildOutgoingPayload(device, { temps: [23.5, 24.5, 25.5] });
  assert.ok(arrayPayload instanceof Uint8Array, 'fixed numeric array should be TLV');
  assert.ok(includesSequence(arrayPayload, [11, 0x03, ...float32Bytes(23.5)]), 'array index 0 should encode as field 11');
  assert.ok(includesSequence(arrayPayload, [13, 0x03, ...float32Bytes(25.5)]), 'array index 2 should encode as field 13');

  const inputDecoded = await service.decodeIncomingMessage(device, new Uint8Array([
    0xaa, 0x02, 0x09,
    10, 0x00, ...stringBytes('echo')
  ]));
  assert.strictEqual(inputDecoded?.data.i1, 'echo', 'input feedback should decode to the widget root key');
}

main()
  .then(() => console.log('APP protocol smoke tests passed'))
  .catch(error => {
    console.error(error);
    process.exit(1);
  });
