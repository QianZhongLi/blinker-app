import * as assert from 'assert';
import { DeviceProtocolService } from '../src/app/core/services/device-protocol.service';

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
  const device: any = {
    deviceName: 'TEST_DEVICE',
    config: {
      deviceName: 'TEST_DEVICE',
      customName: 'TEST_DEVICE'
    },
    data: {}
  };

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
  assert.deepStrictEqual(decoded?.data.b1, { swi: 'on' });
  assert.deepStrictEqual(decoded?.data.s1, { val: 42 });
  assert.deepStrictEqual(decoded?.data.t1, { tex: 'hello' });
  assert.deepStrictEqual(decoded?.data.rgb1, [36, 255, 66, 246]);
  assert.deepStrictEqual(decoded?.data.joy1, [128, 64]);
  assert.deepStrictEqual(decoded?.data.temps, [20.5, 21.5, 22.5]);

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
  const localSummary = service.buildLocalHistorySummary(device);
  assert.ok(/最近记录:/.test(localSummary), 'local history summary should expose recent records');
  assert.ok(/s1\.val=42/.test(localSummary), 'local history summary should expose decoded values');
  assert.ok(/t1\.tex=hello/.test(localSummary), 'local history summary should expose decoded text');
  assert.strictEqual(device.data.localTlvHistory.nextCursor, 320, 'local history should retain next page cursor');
  assert.strictEqual(device.data.localTlvHistory.more, true, 'local history should expose more pages');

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
  const boolPackIncoming = new Uint8Array([
    0xaa, 0x02, 0x0a,
    1, 0x08, 3, 0b00000101
  ]);
  const boolPackDecoded = await service.decodeIncomingMessage(boolPackDevice, boolPackIncoming);
  assert.deepStrictEqual(boolPackDecoded?.data.b1, { swi: 'on' });
  assert.deepStrictEqual(boolPackDecoded?.data.b2, { swi: 'off' });
  assert.deepStrictEqual(boolPackDecoded?.data.b3, { swi: 'on' });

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
