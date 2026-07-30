import * as assert from 'assert';
import { DeviceProtocolService } from '../src/app/core/services/device-protocol.service';
import { CloudStorageService } from '../src/app/core/services/cloudStorage.service';
import { DebugService } from '../src/app/debug/debug.service';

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

function bytesToHex(payload: Uint8Array): string {
  return Array.from(payload)
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
}

async function main() {
  installBrowserStubs();

  const service = new DeviceProtocolService(null as any);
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

  const getStatePayload = await service.buildOutgoingPayload(device, { get: 'state' });
  assert.ok(getStatePayload instanceof Uint8Array, 'get state should be encoded as TLV');
  assert.strictEqual(getStatePayload[0], 0xaa);
  assert.strictEqual(getStatePayload[3], 0xf0);

  const schemaControl = {
    c: {
      t: 's',
      sid: 9,
      v: 2,
      f: [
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
        [13, 'temps', '2', 'n', 'F']
      ]
    }
  };

  const controlResult = await service.decodeIncomingMessage(device, JSON.stringify(schemaControl));
  assert.strictEqual(controlResult?.control, true, 'compact schema should be treated as MQTT control');
  assert.strictEqual(device.data.tlvSchema.schemaId, 9, 'schema should be cached on device data');
  assert.deepStrictEqual(
    service.getUnregisteredWidgetKeys(device, ['b1', 'joy1', 'j1', 'get', 'set']),
    ['j1'],
    'only non-control widget keys missing from the device schema should be rejected'
  );
  assert.deepStrictEqual(
    service.getUnregisteredWidgetKeys({ deviceName: 'LEGACY_DEVICE', data: {} } as any, ['j1']),
    [],
    'legacy devices without a schema must keep the JSON compatibility path'
  );
  const autoSlider = device.data.layouterData.dashboard.find((widget: any) => widget.key === 's1');
  assert.strictEqual(autoSlider.min, 0, 'auto slider should default to min=0 when schema omits min');
  assert.strictEqual(autoSlider.max, 100, 'auto slider should default to max=100 when schema omits max');
  const autoInput = device.data.layouterData.dashboard.find((widget: any) => widget.key === 'i1');
  assert.strictEqual(autoInput.type, 'inp', 'input schema should create an input widget');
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
    true,
    'invalid existing auto slider should be repaired'
  );
  assert.strictEqual(invalidRangeDevice.data.layouterData.dashboard[0].max, 100);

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

  const sliderPayload = await service.buildOutgoingPayload(device, { s1: 42 });
  assert.ok(sliderPayload instanceof Uint8Array, 'slider command should be TLV');
  assert.ok(includesSequence(sliderPayload, [2, 0x02, ...int32Bytes(42)]), 'slider value should encode field 2 as int32');

  const rgbPayload = await service.buildOutgoingPayload(device, { rgb1: [36, 255, 66, 246] });
  assert.ok(rgbPayload instanceof Uint8Array, 'RGB command should be TLV');
  assert.ok(includesSequence(rgbPayload, [4, 0x01, ...int16Bytes(36)]), 'RGB red should encode as field 4');
  assert.ok(includesSequence(rgbPayload, [7, 0x01, ...int16Bytes(246)]), 'RGB brightness should encode as field 7');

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
