import { BleClient } from '@capacitor-community/bluetooth-le';
import { Capacitor } from '@capacitor/core';
import { BLINKER_BLE_SERVICE_UUID } from '../ble-direct/wire';

type GattClient = Pick<typeof BleClient,
  'initialize' | 'connect' | 'getServices' | 'discoverServices' | 'disconnect'>;

export async function prepareAndroidProvisioningService(
  target: { id: string; serviceUuid?: string },
  assertActive: () => void,
  client: GattClient = BleClient,
  platform = Capacitor.getPlatform(),
): Promise<void> {
  const service = target.serviceUuid?.toLowerCase();
  if (service === BLINKER_BLE_SERVICE_UUID) {
    throw new Error('WIFI_PROV_DIRECT_CONTROL_SERVICE');
  }
  if (platform !== 'android') return;
  const match = /^android:((?:[\da-f]{2}:){5}[\da-f]{2})$/i.exec(target.id);
  if (!match || !service || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(service)) {
    throw new Error('WIFI_PROV_GATT_TARGET_INVALID');
  }
  assertActive();
  await client.initialize({ androidNeverForLocation: true });
  assertActive();
  const deviceId = match[1];
  try {
    await client.connect(deviceId, undefined, { timeout: 10_000 });
    assertActive();
    let services = await client.getServices(deviceId);
    assertActive();
    if (!services.some(value => value.uuid.toLowerCase() === service)) {
      // The same radio switches between Direct BLE and WiFiProv services.
      // Android can retain the previous GATT table after a firmware/mode change.
      await client.discoverServices(deviceId);
      assertActive();
      services = await client.getServices(deviceId);
      assertActive();
    }
    if (!services.some(value => value.uuid.toLowerCase() === service)) {
      throw new Error('WIFI_PROV_GATT_SERVICE_MISSING');
    }
  } finally {
    try {
      await client.disconnect(deviceId);
    } catch {
      throw new Error('WIFI_PROV_GATT_CLOSE_FAILED');
    }
  }
  assertActive();
}
