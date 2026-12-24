'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const rxjs = require('rxjs');
const listeners = new Map();
const commands = [];
const window = {
  setTimeout, clearTimeout,
  BlinkerXiaozhiNative: { postMessage: raw => commands.push(JSON.parse(raw)) },
  addEventListener(name, callback) { listeners.set(name, callback); }
};
const source = fs.readFileSync(path.join(__dirname, '../src/app/core/services/xiaozhi-bridge.service.ts'), 'utf8');
const context = { exports: {}, window, ArrayBuffer, URL, URLSearchParams, Date,
  WebSocket: class { constructor() { throw new Error('Native APK must not open a JS bridge socket'); } },
  fetch: () => { throw new Error('Native APK must not probe a PC bridge'); },
  require: name => name === 'rxjs' ? rxjs : name === '@angular/core' ? { Injectable: () => type => type } : {} };
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, experimentalDecorators: true
} }).outputText, context);
const service = new context.exports.XiaozhiBridgeService({ nativeXiaozhi: true,
  waitForDiscovery: () => { throw new Error('Native APK must not wait for discovery'); } });
const events = [];
service.events.subscribe(event => events.push(event));
const emit = (epoch, value) => listeners.get('blinker-xiaozhi-native')({ detail: { epoch, ...value } });
async function main() {
  assert.equal(service.sendText('hello'), false);
  const connected = service.connect([{ name: 'lamp' }]);
  const request = commands.at(-1);
  assert.equal(request.type, 'connect');
  assert.equal(request.tools[0].name, 'lamp');
  emit(request.epoch, { type: 'status', state: 'online' });
  assert.equal(service.isReady, false);
  emit(request.epoch, { type: 'activation', code: '123456' });
  assert.equal(service.isReady, false);
  emit(request.epoch - 1, { type: 'ready', upstreamConnected: true });
  assert.equal(service.isReady, false);
  emit(request.epoch, { type: 'ready', upstreamConnected: true });
  await connected;
  assert.equal(service.isReady, true);
  assert.equal(await service.startListening(), true);
  assert.equal(commands.at(-1).type, 'listen');
  assert.equal(service.listeningEnabled, true);
  emit(request.epoch, { type: 'input_error', message: 'permission denied' });
  assert.equal(service.listeningEnabled, false);
  assert.equal(service.isReady, true, 'mic permission failure must not disconnect cloud');
  assert.equal(service.sendText('hello'), true);
  assert.equal(commands.at(-1).text, 'hello');
  const beforeDrain = commands.length;
  emit(request.epoch, { type: 'tts', state: 'stop' });
  assert.equal(commands.length, beforeDrain, 'only native audio drain may resume capture');
  const beforeDiscovery = commands.length;
  listeners.get('blinker-xiaozhi-discovery')();
  assert.equal(commands.length, beforeDiscovery, 'PC discovery must not disturb native session');
  service.disconnect();
  emit(request.epoch, { type: 'ready', upstreamConnected: true });
  assert.equal(service.isReady, false);
  const cancelled = service.connect([]);
  service.disconnect();
  await assert.rejects(cancelled, /取消/);
  const failed = service.connect([]);
  const failureEpoch = commands.at(-1).epoch;
  emit(failureEpoch, { type: 'error', message: 'cloud refused' });
  await assert.rejects(failed, /cloud refused/);
  emit(failureEpoch, { type: 'ready', upstreamConnected: true });
  assert.equal(service.isReady, false, 'late hello must not resurrect a failed connection');
  service.disconnect();
  assert.ok(events.some(event => event.type === 'activation'));
  console.log('PASS: native routing, no PC bridge, activation, microphone denial, stale events, native audio ownership');
}
main().catch(error => { console.error(error); service.disconnect(); process.exitCode = 1; });
