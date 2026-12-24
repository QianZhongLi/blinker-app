const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');
const rxjs = require('rxjs');

const listeners = new Map();
const sockets = [];
class Socket {
  static OPEN = 1;
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); }
  send(raw) { this.sent.push(JSON.parse(raw)); }
  open() { this.readyState = 1; this.onopen?.(); }
  message(data) { this.onmessage?.({ data: JSON.stringify(data) }); }
  close() { this.readyState = 3; this.onclose?.(); }
}
const window = {
  setTimeout, clearTimeout,
  addEventListener(name, fn) { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn); },
  location: { search: '' }
};
function load(relative) {
  const file = path.join(__dirname, relative);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2019, module: ts.ModuleKind.CommonJS, experimentalDecorators: true }
  }).outputText;
  const sandbox = { exports: {}, window, WebSocket: Socket, ArrayBuffer, URL, URLSearchParams, AbortController,
    navigator: { userAgent: 'desktop' },
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, service: 'blinker-xiaozhi', protocolVersion: 1 }) }),
    require(name) {
      if (name === 'rxjs') return rxjs;
      if (name === '@angular/core') return { Injectable: () => type => type };
      return {};
    }
  };
  vm.runInNewContext(code, sandbox, { filename: file });
  return sandbox.exports;
}
const { XiaozhiBridgeService } = load('../src/app/core/services/xiaozhi-bridge.service.ts');
const { SpeechService } = load('../src/app/sections/speech/speech.service.ts');
const flush = () => new Promise(resolve => setImmediate(resolve));
const assistant = () => ({
  bridgeCandidates: ['ws://127.0.0.1:8094/app'],
  discoveredBridgeUrl: '', setBridgeUrl() {}, waitForDiscovery: async () => {}
});
async function main() {
  const service = new XiaozhiBridgeService(assistant());
  let resolved = false;
  const connection = service.connect([]).then(() => { resolved = true; });
  await flush();
  const socket = sockets.at(-1);
  socket.open();
  await flush();
  assert.equal(resolved, false, 'local WebSocket open must not mean cloud connected');
  assert.equal(service.isReady, false);
  assert.equal(service.sendText('test'), false);
  assert.deepEqual(socket.sent.map(x => x.type), ['configure', 'connect']);
  socket.message({ type: 'status', state: 'online' });
  assert.equal(service.state.value, 'connecting', 'only ready acknowledges this controller');
  socket.message({ type: 'ready', upstreamConnected: true });
  await connection;
  assert.equal(service.isReady, true);
  assert.equal(service.sendText('test'), true);
  assert.equal(socket.sent.filter(x => x.type === 'listen').length, 0, 'opening chat must never open microphone');
  socket.message({ type: 'status', state: 'error' });
  assert.equal(service.isReady, false);
  assert.equal(service.sendText('test'), false);
  service.disconnect();

  let release;
  const discovery = assistant();
  discovery.waitForDiscovery = () => new Promise(resolve => { release = resolve; });
  const cancelled = new XiaozhiBridgeService(discovery);
  const count = sockets.length;
  const cancelledPromise = cancelled.connect([]);
  cancelled.disconnect();
  release();
  await assert.rejects(cancelledPromise, /取消/);
  assert.equal(sockets.length, count, 'closing during discovery must not create a late socket');

  const failure = new XiaozhiBridgeService(assistant());
  const failedPromise = failure.connect([]);
  await flush();
  sockets.at(-1).open();
  sockets.at(-1).message({ type: 'error', message: 'cloud refused' });
  await assert.rejects(failedPromise, /cloud refused/);
  failure.disconnect();

  const discoveredAssistant = assistant();
  discoveredAssistant.discoveredBridgeUrl = discoveredAssistant.bridgeCandidates[0];
  const moving = new XiaozhiBridgeService(discoveredAssistant);
  const initial = moving.connect([]);
  await flush();
  const previous = sockets.at(-1);
  previous.open();
  previous.message({ type: 'ready', upstreamConnected: true });
  await initial;
  discoveredAssistant.discoveredBridgeUrl = 'ws://192.168.50.9:8094/app';
  discoveredAssistant.bridgeCandidates = [discoveredAssistant.discoveredBridgeUrl];
  listeners.get('blinker-xiaozhi-discovery').forEach(callback => callback());
  await flush();
  assert.equal(previous.readyState, 3, 'old discovery address must be disconnected');
  const replacement = sockets.at(-1);
  assert.equal(replacement.url, discoveredAssistant.discoveredBridgeUrl);
  replacement.open();
  replacement.message({ type: 'ready', upstreamConnected: true });
  await flush();
  assert.equal(replacement.sent.some(event => event.type === 'listen'), false, 'network change must not restart recording');
  moving.disconnect();
  const closedCount = sockets.length;
  discoveredAssistant.discoveredBridgeUrl = 'ws://192.168.50.10:8094/app';
  listeners.get('blinker-xiaozhi-discovery').forEach(callback => callback());
  await flush();
  assert.equal(sockets.length, closedCount, 'closed modal must ignore later discovery');

  const speech = Object.create(SpeechService.prototype);
  speech.voiceAssistant = { isXiaozhi: true };
  speech.dataService = { device: { list: [], dict: {} } };
  speech.xiaozhiBridge = { isReady: false };
  speech.content = new rxjs.Subject();
  let status = '';
  speech.content.subscribe(value => { status = value; });
  assert.equal(await speech.sendXiaozhiText('hello'), false);
  assert.match(status, /未连接/);
  assert.equal(await speech.askXiaozhiHelp(), false);
  let helpText = '';
  speech.xiaozhiBridge = { isReady: true, connect: async () => {}, sendText: text => { helpText = text; return true; } };
  speech.getSpeechCmd = () => {};
  speech.buildXiaozhiTools = () => [];
  speech.findXiaozhiLocalAction = () => { throw new Error('help must not use legacy local command path'); };
  assert.equal(await speech.askXiaozhiHelp(), true);
  assert.match(helpText, /哪些智能家居控制指令/);
  console.log('PASS: cloud-ready handshake, no automatic microphone, disconnect guards, cancellation, help prompt');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
