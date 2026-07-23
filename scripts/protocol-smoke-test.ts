import * as assert from 'assert';
import { DeviceProtocolService } from '../src/app/core/services/device-protocol.service';

async function main() {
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

  const compactControlPayload = await service.buildOutgoingPayload(device, {
    c: {
      p: 'change-only',
      i: { storage: 60000, normal: 1000, realtime: 50 },
      sid: 1
    }
  });
  assert.strictEqual(compactControlPayload, null, 'compact MQTT control must stay JSON so broker can save it');

  const getStatePayload = await service.buildOutgoingPayload(device, { get: 'state' });
  assert.ok(getStatePayload instanceof Uint8Array, 'get state should be encoded as TLV');
  assert.strictEqual(getStatePayload[0], 0xaa);
  assert.strictEqual(getStatePayload[3], 0xf0);
}

main()
  .then(() => console.log('APP protocol smoke tests passed'))
  .catch(error => {
    console.error(error);
    process.exit(1);
  });
