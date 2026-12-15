import { prepareAndroidProvisioningService } from './android-gatt-service';
import { BLINKER_BLE_SERVICE_UUID } from '../ble-direct/wire';

const uuid = '1775244d-6b43-439b-877c-060f2d9bed07';
const target = { id: 'android:02:00:00:00:00:11', serviceUuid: uuid };
function fixture() {
  return {
    initialize: vi.fn(async () => undefined),
    connect: vi.fn(async () => undefined),
    getServices: vi.fn(async () => [{ uuid, characteristics: [] }]),
    discoverServices: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
  };
}

describe('Android WiFiProv service cache', () => {
  it.each([
    ['android', BLINKER_BLE_SERVICE_UUID],
    ['android', BLINKER_BLE_SERVICE_UUID.toUpperCase()],
    ['ios', BLINKER_BLE_SERVICE_UUID],
    ['ios', BLINKER_BLE_SERVICE_UUID.toUpperCase()],
  ])('rejects a Direct control target before native I/O on %s (%s)', async (platform, serviceUuid) => {
    const client = fixture();
    client.getServices.mockResolvedValue([{ uuid: BLINKER_BLE_SERVICE_UUID, characteristics: [] }]);
    await expect(prepareAndroidProvisioningService({ ...target, serviceUuid }, () => {}, client, platform))
      .rejects.toThrow('WIFI_PROV_DIRECT_CONTROL_SERVICE');
    for (const method of Object.values(client)) expect(method).not.toHaveBeenCalled();
  });

  it('retains matching custom provisioning UUID admission', async () => {
    const client = fixture();
    const serviceUuid = '12345678-1234-4321-8765-123456789abc';
    client.getServices.mockResolvedValue([{ uuid: serviceUuid, characteristics: [] }]);
    await prepareAndroidProvisioningService({ ...target, serviceUuid: serviceUuid.toUpperCase() }, () => {}, client, 'android');
    expect(client.initialize).toHaveBeenCalledOnce();
    expect(client.connect).toHaveBeenCalledOnce();
    expect(client.discoverServices).not.toHaveBeenCalled();
    expect(client.disconnect).toHaveBeenCalledOnce();
  });

  it('does not refresh a matching GATT table and closes before returning', async () => {
    const client = fixture();
    await prepareAndroidProvisioningService(target, () => {}, client, 'android');
    expect(client.connect).toHaveBeenCalledWith('02:00:00:00:00:11', undefined, { timeout: 10_000 });
    expect(client.discoverServices).not.toHaveBeenCalled();
    expect(client.disconnect).toHaveBeenCalledOnce();
  });

  it('refreshes once when Android still has the old Direct BLE service', async () => {
    const client = fixture();
    client.getServices.mockResolvedValueOnce([{ uuid: '5f6d0001-3f5b-4e4f-9f4d-626c696e6b32', characteristics: [] }]);
    await prepareAndroidProvisioningService(target, () => {}, client, 'android');
    expect(client.discoverServices).toHaveBeenCalledOnce();
    expect(client.getServices).toHaveBeenCalledTimes(2);
    expect(client.disconnect).toHaveBeenCalledOnce();
  });

  it('fails closed when the advertised service is still missing', async () => {
    const client = fixture();
    client.getServices.mockResolvedValue([]);
    await expect(prepareAndroidProvisioningService(target, () => {}, client, 'android'))
      .rejects.toThrow('WIFI_PROV_GATT_SERVICE_MISSING');
    expect(client.discoverServices).toHaveBeenCalledOnce();
    expect(client.disconnect).toHaveBeenCalledOnce();
  });

  it('closes a late connection if the page was left while connecting', async () => {
    const client = fixture();
    let active = true;
    client.connect.mockImplementation(async () => { active = false; });
    await expect(prepareAndroidProvisioningService(target, () => {
      if (!active) throw new Error('CLOSED');
    }, client, 'android')).rejects.toThrow('CLOSED');
    expect(client.getServices).not.toHaveBeenCalled();
    expect(client.disconnect).toHaveBeenCalledOnce();
  });

  it('reports uncertain native close instead of handing off the GATT link', async () => {
    const client = fixture();
    client.disconnect.mockRejectedValue(Error('native close'));
    await expect(prepareAndroidProvisioningService(target, () => {}, client, 'android'))
      .rejects.toThrow('WIFI_PROV_GATT_CLOSE_FAILED');
  });

  it('closes on connection and refresh errors without retrying', async () => {
    for (const stage of ['connect', 'discoverServices'] as const) {
      const client = fixture();
      client.getServices.mockResolvedValue([]);
      client[stage].mockRejectedValue(Error('FAILED'));
      await expect(prepareAndroidProvisioningService(target, () => {}, client, 'android'))
        .rejects.toThrow('FAILED');
      expect(client.disconnect).toHaveBeenCalledOnce();
    }
  });

  it('does not acquire a radio for invalid targets or non-Android platforms', async () => {
    const client = fixture();
    for (const platform of ['ios', 'web']) {
      await prepareAndroidProvisioningService(target, () => {}, client, platform);
    }
    await expect(prepareAndroidProvisioningService({ id: 'invalid' }, () => {}, client, 'android'))
      .rejects.toThrow('WIFI_PROV_GATT_TARGET_INVALID');
    expect(client.initialize).not.toHaveBeenCalled();
    expect(client.connect).not.toHaveBeenCalled();
  });
});
