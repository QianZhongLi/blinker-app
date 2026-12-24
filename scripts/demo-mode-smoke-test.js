const assert = require('assert');
const path = require('path');
const { spawnSync } = require('child_process');

if (!process.argv[2]) {
  for (const mode of ['demo', 'screenshot', 'screenshot-string', 'normal', 'string-flag']) {
    const result = spawnSync(process.execPath, [__filename, mode], { stdio: 'inherit' });
    if (result.status !== 0) process.exit(result.status || 1);
  }
  console.log('Demo isolation smoke tests passed (5 isolated runtimes).');
} else {
  run().catch(error => { console.error(error); process.exitCode = 1; });
}

async function run() {
  const mode = process.argv[2];
  const enabled = ['demo', 'screenshot', 'screenshot-string'].includes(mode);
  const screenshot = mode === 'screenshot';
  global.window = {
    __BLINKER_DEMO__: enabled ? true : mode === 'string-flag' ? 'true' : undefined,
    __BLINKER_DEMO_SCREENSHOT__: mode === 'screenshot-string' ? 'true' : mode !== 'demo',
    location: { origin: 'http://localhost', hostname: 'localhost' },
    setTimeout, clearTimeout
  };
  const writes = [];
  global.localStorage = { getItem: () => null, setItem: (...args) => writes.push(args) };
  process.env.NODE_PATH = path.resolve(__dirname, '..');
  require('module').Module._initPaths();
  require('ts-node').register({
    project: path.resolve(__dirname, '../tsconfig.json'),
    transpileOnly: true, compilerOptions: { module: 'commonjs' }
  });
  const { of, throwError } = require('rxjs');
  const { BLINKER_DEMO_ENABLED, BLINKER_DEMO_SCREENSHOT, createDemoAccount, isDemoBackendRequestAllowed } =
    require('../src/app/core/services/demo-mode');
  const { DemoDeviceService } = require('../src/app/core/services/demo-device.service');
  const { Deviceblock } = require('../src/app/view/home/components/deviceblock/deviceblock');
  const { DataService } = require('../src/app/core/services/data.service');
  const { DeviceService } = require('../src/app/core/services/device.service');
  const { DeviceActionConfigService } = require('../src/app/core/services/device-action-config.service');
  const { UserService } = require('../src/app/core/services/user.service');
  const { BackendAdapterService } = require('../src/app/core/services/backend-adapter.service');
  const { ServerInterceptor } = require('../src/app/core/injectable/server.interceptor');
  const { HttpRequest, HttpErrorResponse, HttpResponse } = require('@angular/common/http');
  const { compactLayouterConfig } = require('../src/app/core/functions/layouter-config-codec');
  const { stringify: zipsonStringify } = require('zipson');
  const demo = new DemoDeviceService();
  assert.strictEqual(BLINKER_DEMO_ENABLED, enabled);
  assert.strictEqual(BLINKER_DEMO_SCREENSHOT, screenshot);
  window.__BLINKER_DEMO__ = !enabled;
  assert.strictEqual(new DemoDeviceService().enabled, enabled, 'flag must be latched before bootstrap');
  const fixture = createDemoAccount();
  assert.strictEqual(new Set(fixture.devices.map(d => d.deviceName.substr(0, 12))).size, 4,
    'legacy 12-character identifiers must be unique');
  assert.deepStrictEqual(fixture.devices.map(d => d.config.customName), [
    'ESP8266\u6f14\u793a', 'ESP32\u6f14\u793a', 'ESP32-C3\u6f14\u793a', 'ESP32-S3\u6f14\u793a'
  ]);
  assert.ok(!/authKey|password|token|iotId/.test(JSON.stringify(fixture)), 'fixture has no credentials');
  const storage = { get: async () => null, set: async (...args) => writes.push(args),
    remove: async (...args) => writes.push(args) };
  const data = new DataService(storage, demo);
  data._auth = { uuid: 'test-account', token: '' };
  data.load(fixture);
  assert.strictEqual(data.device.list.length, 4, 'all four fixture boards survive DataService loading');
  assert.strictEqual(Object.keys(data.device.dict).length, 4);
  const first = data.device.dict[data.device.list[0]];
  assert.strictEqual(!!first.data.simulated, enabled);
  if (!enabled) {
    const before = JSON.stringify(first.data);
    assert.strictEqual(demo.echo(first, { switch: 'on' }), false);
    assert.strictEqual(JSON.stringify(first.data), before, 'normal state must not change');
    const deviceService = makeDeviceService();
    const published = [];
    deviceService.pubMessage = (device, message) => published.push(message);
    assert.strictEqual(deviceService.sendData(first, 'normal-command'), true);
    assert.deepStrictEqual(published, ['normal-command'], 'normal sending still uses original publisher');
    console.log(`${mode}: opt-in and unchanged normal publisher passed`);
    return;
  }

  const fixtureBefore = JSON.stringify(fixture);
  const deviceService = makeDeviceService();
  const expectedStatus = screenshot ? '\u5728\u7ebf' : '\u6a21\u62df\u5728\u7ebf';
  assert.strictEqual(deviceService.getDeviceStatusText(first), expectedStatus);
  assert.strictEqual(deviceService.getDeviceStatusShortText(first), expectedStatus);
  assert.deepStrictEqual(deviceService.getDeviceCardStatusLines(first), [{ text: expectedStatus, tone: 'green' }]);
  assert.strictEqual(deviceService.getDeviceStatusDetailText(first), screenshot
    ? expectedStatus : '\u6a21\u62df\u5728\u7ebf \u00b7 \u672c\u5730\u56de\u663e');
  const audio = [];
  const card = new Deviceblock({}, deviceService, {}, { switch: value => audio.push(value) },
    { detectChanges() {} }, { run: callback => callback() }, {});
  card.device = first;
  card.ngOnChanges({});
  for (const target of ['on', 'off', 'on', 'off']) {
    card.tapSwitch({ stopPropagation() {} });
    assert.strictEqual(first.data.switch, target, 'one click changes the local switch immediately');
    assert.strictEqual(card.switchWaiting, false, 'synchronous echo must clear pending UI');
  }
  assert.deepStrictEqual(audio, ['on', 'off', 'on', 'off']);
  card.ngOnDestroy();
  const fullLayout = JSON.parse(first.config.layouter);
  for (const packed of [zipsonStringify(fullLayout), JSON.stringify(compactLayouterConfig(fullLayout)),
    zipsonStringify(compactLayouterConfig(fullLayout))]) {
    const packedDevice = { ...first, data: {}, config: { ...first.config, layouter: packed } };
    assert.strictEqual(deviceService.sendData(packedDevice, '{"b1":"on","s1":30}'), true);
    assert.deepStrictEqual(packedDevice.data.b1, { swi: 'on' }, 'packed layout must preserve button shape');
    assert.deepStrictEqual(packedDevice.data.s1, { val: 30 }, 'packed layout must preserve slider shape');
  }
  const events = [];
  first.subject.subscribe(event => events.push(event));
  for (const device of Object.values(data.device.dict)) {
    assert.strictEqual(deviceService.isDeviceAvailable(device), true);
    assert.strictEqual(deviceService.isDeviceOnlineForControl(device), true);
    assert.strictEqual(deviceService.isDeviceCommandTransportReady(device), true);
    assert.strictEqual(deviceService.sendData(device, '{"switch":"on","b1":"on","b2":"off","s1":75}'), true);
    assert.strictEqual(device.data.switch, 'on');
    assert.deepStrictEqual(device.data.b1, { swi: 'on' });
    assert.deepStrictEqual(device.data.b2, { swi: 'off' });
    assert.deepStrictEqual(device.data.s1, { val: 75 });
  }
  assert.strictEqual(JSON.stringify(fixture), fixtureBefore, 'source backend/fixture objects remain untouched');
  assert.ok(events.some(event => event.simulated && event.dataKeys.includes('b1')));
  deviceService.pubMessage(first, '{"b1":"off"}', 'mqtt');
  deviceService.send2ble(first, '{"b2":"on"}');
  assert.strictEqual(first.data.b1.swi, 'off');
  assert.strictEqual(first.data.b2.swi, 'on');
  assert.strictEqual(deviceService.sendData(first, '{"set":{"upgrade":true}}'), false);
  assert.strictEqual(deviceService.sendData(first, 'not json'), false);
  assert.strictEqual(deviceService.sendData(first, '{"__proto__":{"polluted":true}}'), false);
  assert.strictEqual({}.polluted, undefined);
  first.config.disabled = true;
  assert.strictEqual(deviceService.sendData(first, '{"switch":"off"}'), false);
  delete first.config.disabled;
  const bleDevice = data.device.dict[data.device.list[1]];
  bleDevice.config.mode = 'ble';
  assert.strictEqual(deviceService.isDeviceAvailable(bleDevice), true);
  assert.strictEqual(await deviceService.connectBleDevice(bleDevice), true);
  assert.strictEqual(await deviceService.connectDevice(bleDevice), true);
  assert.strictEqual(await deviceService.connectLocalDevice(first), true);
  deviceService.init();
  deviceService.connectMqttBrokers();
  deviceService.connectMqttBroker({});
  deviceService.reconnectMqttBroker({});
  deviceService.ensureMqttConnectedFromUserAction();
  deviceService.searchLocalDevice();
  await deviceService.scanMdnsDevice();
  await deviceService.scanBleDevice();
  assert.strictEqual(deviceService.queryAccountSnapshot(), true);
  assert.strictEqual(deviceService.queryDevice(first), true);
  assert.strictEqual(await deviceService.requestCloudTlvHistory(first), false);
  assert.strictEqual(await deviceService.requestLocalTlvHistory(first), false);
  assert.strictEqual(await deviceService.checkDeviceVersion(first), false);
  const actionConfig = new DeviceActionConfigService(storage);
  assert.strictEqual(actionConfig.getLayouter(first).actions[0].text, '\u6253\u5f00\u603b\u5f00\u5173');
  assert.strictEqual(await actionConfig.ensureLocalActions(first), 7);
  const layout = actionConfig.getLayouter(first);
  layout.actions[0].text = 'local action retained';
  await deviceService.saveDeviceConfig(first, { layouter: JSON.stringify(layout), customName: 'local name' });
  assert.strictEqual((await deviceService.loadDeviceConfig(first)).customName, 'local name');
  assert.strictEqual(actionConfig.getLayouter(first).actions[0].text, 'local action retained');
  data.saveAuthData();
  data.removeAuthData();
  assert.deepStrictEqual(writes, [], 'demo must not write ordinary caches/auth');

  assert.strictEqual(isDemoBackendRequestAllowed('PUT', '/user/device/config/real-device'), false);
  assert.strictEqual(isDemoBackendRequestAllowed('GET', '/user/device/connection'), false);
  assert.strictEqual(isDemoBackendRequestAllowed('GET', '/user/device/share/master'), false);
  assert.strictEqual(isDemoBackendRequestAllowed('GET', '/user/password/change'), false);
  assert.strictEqual(isDemoBackendRequestAllowed('GET', '/user/device/config/real-device'), true);
  assert.strictEqual(isDemoBackendRequestAllowed('POST', '/__xiaozhi/app'), true);
  let handled = 0;
  const interceptor = new ServerInterceptor({}, {}, { showToast: () => undefined }, data, {
    beginHttp: () => 1, finishHttp: () => undefined
  });
  await interceptor.intercept(new HttpRequest('POST', '/user/device/remove', {}), {
    handle: () => { handled++; return of({}); }
  }).toPromise().then(() => assert.fail('write should fail'), error => assert.strictEqual(error.status, 403));
  assert.strictEqual(handled, 0, 'blocked requests never reach HTTP backend');
  data._auth.token = 'test-only-expired-token';
  await interceptor.intercept(new HttpRequest('GET', '/user/device/config/real-device'), {
    handle: () => throwError(new HttpErrorResponse({ status: 401 }))
  }).toPromise().then(() => assert.fail('401 should remain an error'), error => assert.strictEqual(error.status, 401));
  const authFailure = new HttpResponse({ status: 200, body: { message: 1008 } });
  assert.strictEqual(await interceptor.intercept(new HttpRequest('GET', '/user/devices'), {
    handle: () => of(authFailure)
  }).toPromise(), authFailure, 'application auth errors also remain honest without a forced logout');
  assert.strictEqual(data._auth.token, 'test-only-expired-token');

  const userService = new UserService({ get: () => throwError(new Error('offline')) }, data,
    {}, new BackendAdapterService(), storage);
  assert.strictEqual(await userService.getAllInfo(), true, 'offline fallback succeeds');
  assert.strictEqual(data.device.list.length, 4);
  const backend = { detail: { devices: [{ uuid: 'real-id', config: { customName: 'Actual Name' } }] } };
  const liveRead = new UserService({ get: () => of(backend) }, data, {}, new BackendAdapterService(), storage);
  await liveRead.getAllInfo();
  assert.strictEqual(data.device.dict['real-id'].config.customName, 'Actual Name');
  assert.strictEqual(data.device.dict['real-id'].data.simulated, true);
  assert.deepStrictEqual(data.brokers.list, [], 'never request or install real MQTT credentials');
  assert.deepStrictEqual(writes, []);
  console.log('demo: 4 boards, local echo/actions, read-only fallback and zero real transport/cache writes passed');

  function makeDeviceService() {
    const forbidden = label => () => { throw new Error(`Real transport/schema called: ${label}`); };
    global.mqtt = { connect: forbidden('MQTT') };
    global.WebSocket = forbidden('WebSocket');
    const protocol = enabled ? new Proxy({}, { get: (_, key) => forbidden(String(key)) }) : { getCachedSchema: () => null };
    return new DeviceService({ get: forbidden('HTTP GET'), put: forbidden('HTTP PUT') },
      { watch: forbidden('mDNS') }, { is: () => true },
      { startScan: forbidden('BLE scan'), writeWithoutResponse: forbidden('BLE write') },
      data, {}, { enable: false }, {}, {}, {}, {}, protocol, {}, storage, demo);
  }
}
