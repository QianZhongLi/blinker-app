// Sample once, before bootstrap. Never derive this from persisted user settings.
export const BLINKER_DEMO_ENABLED = typeof window !== 'undefined'
  && (window as any).__BLINKER_DEMO__ === true;

export const BLINKER_DEMO_SCREENSHOT = BLINKER_DEMO_ENABLED
  && (window as any).__BLINKER_DEMO_SCREENSHOT__ === true;

export function createDemoAccount() {
  const ids = ['DEMO82660001', 'DEMOESP32001', 'DEMO32C30001', 'DEMO32S30001'];
  const devices = ['ESP8266', 'ESP32', 'ESP32-C3', 'ESP32-S3'].map((board, index) => ({
    deviceName: ids[index],
    deviceType: 'DiyArduino',
    config: {
      broker: '', customName: `${board}\u6f14\u793a`, mode: 'mqtt',
      isDiy: true, showSwitch: true,
      layouter: JSON.stringify(createDemoLayouter())
    },
    data: { switch: 'off', b1: { swi: 'off' }, b2: { swi: 'off' }, s1: { val: 50 } },
    storage: {}
  }));
  return {
    profiles: {
      username: 'Blinker Demo', phone: '', avatar: '', userLevel: 0,
      userConf: {
        deviceList: devices.map(device => device.deviceName),
        sceneList: { data: {}, order: [] }, roomList: { data: {}, order: [] },
        blockList: { data: {}, order: [] },
        shareList: { share: {}, share0: {}, shared: [], shared0: [] }
      }
    },
    devices, brokers: []
  };
}

export function createDemoLayouter() {
  const labels = { switch: '\u603b\u5f00\u5173', b1: '\u6309\u952e1', b2: '\u6309\u952e2' };
  return {
    version: '2.0.0',
    config: { headerColor: 'transparent', headerStyle: 'dark', background: { img: '', isFull: false } },
    dashboard: [
      ...['switch', 'b1', 'b2'].map((key, index) => ({
        type: 'btn', key, mode: 1, t0: labels[key], ico: 'fal fa-power-off',
        bg: 0, clr: '#389BEE', cols: 2, rows: 2, x: index * 2, y: 0, lstyle: 0
      })),
      { type: 'ran', key: 's1', t0: '\u6ed1\u57571', min: 0, max: 100, step: 1, val: 50,
        bg: 0, clr: '#389BEE', cols: 8, rows: 2, x: 0, y: 2, lstyle: 0 }
    ],
    actions: [
      ...['switch', 'b1', 'b2'].reduce((actions, key) => actions.concat([
        { cmd: { [key]: 'on' }, text: `\u6253\u5f00${labels[key]}` },
        { cmd: { [key]: 'off' }, text: `\u5173\u95ed${labels[key]}` }
      ]), [] as any[]),
      { cmd: { s1: '50' }, text: '\u8bbe\u7f6e\u6ed1\u57571', kind: 'slider', key: 's1', min: 0, max: 100, step: 1 }
    ],
    triggers: [], rt: []
  };
}

// These API families include legacy GET endpoints that mutate hardware/account
// state. A read-only allowlist is safer than checking the HTTP method alone.
export function isDemoBackendRequestAllowed(method: string, url: string): boolean {
  const path = new URL(url, 'http://localhost').pathname.replace(/\/$/, '');
  if (!/^\/(user|device|dev|auto)(\/|$)/.test(path)) return true;
  return method === 'GET' && (
    path === '/user/devices'
    || /^\/user\/device\/config\/[^/]+$/.test(path)
    || /^\/device\/conf\/(catalogs|all)$/.test(path)
    || path === '/dev/device/conf/all'
  );
}
