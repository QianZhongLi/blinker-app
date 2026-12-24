const assert = require('assert/strict');
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const { createRequire } = require('module');
const root = path.resolve(__dirname, '..');
const requireApp = createRequire(path.join(root, 'package.json'));
const ts = requireApp('typescript');
const rxjs = requireApp('rxjs');
const compiler = requireApp('@angular/compiler');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const timers = new Map();
let timerId = 0;
const sockets = [];
class FakeWebSocket {
  static OPEN = 1;
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
}
function load(file, name) {
  const compiled = ts.transpileModule(read(file), {compilerOptions: {
    target: ts.ScriptTarget.ES2019, module: ts.ModuleKind.CommonJS, experimentalDecorators: true
  }, reportDiagnostics: true});
  assert.equal(compiled.diagnostics.length, 0);
  const sandbox = {exports: {}, Error, URL, URLSearchParams, ArrayBuffer, DataView, Int16Array,
    WebSocket: FakeWebSocket, document: {hidden: false}, window: {
      setTimeout(fn) {const id = ++timerId; timers.set(id, fn); return id;},
      clearTimeout(id) {timers.delete(id);}, requestAnimationFrame(fn) {fn();}, addEventListener() {}
    }, require(module) {
      if (module === 'rxjs') return rxjs;
      if (module === '@angular/core') return {
        Component: () => type => type, Injectable: () => type => type,
        HostListener: () => () => {}, ViewChild: () => () => {}
      };
      if (module.includes('functions/func')) return {randomNum: () => 0};
      return {};
    }};
  vm.runInNewContext(compiled.outputText, sandbox, {filename: file});
  return sandbox.exports[name];
}
const SpeechPage = load('src/app/sections/speech/speech.ts', 'SpeechPage');
const SpeechButton = load('src/app/sections/speech/speech-button/speech-button.ts', 'SpeechButtonComponent');
const SpeechService = load('src/app/sections/speech/speech.service.ts', 'SpeechService');
const Bridge = load('src/app/core/services/xiaozhi-bridge.service.ts', 'XiaozhiBridgeService');
const ticks = async () => {for (let i = 0; i < 12; i++) await Promise.resolve();};
const deferred = () => {let resolve, reject; const promise = new Promise((a,b) => {resolve=a; reject=b;}); return {promise, resolve, reject};};
function fixture(isXiaozhi = true) {
  const calls = {prepare: 0, start: 0, help: 0, end: 0, pause: 0, disconnect: 0, flush: 0, audio: [], sent: [], commands: 0, popped: 0};
  const state = new rxjs.BehaviorSubject('idle');
  const service = {
    isXiaozhi, assistantLabel: isXiaozhi ? 'xiaozhi' : 'blinker', speechTextList: [],
    action: new rxjs.Subject(), content: new rxjs.Subject(), xiaozhiTranscript: new rxjs.Subject(),
    xiaozhiEmotion: new rxjs.BehaviorSubject({name: 'neutral', glyph: 'N'}), xiaozhiStateChanges: state.asObservable(),
    audio: {Begin: ['Begin'], Help: ['Help'], Error: ['Error']},
    getXiaozhiHistory: () => [], getCompleteXiaozhiHistory: async () => [],
    flushXiaozhiHistoryNow() {calls.flush++;}, getSpeechCmd() {calls.commands++;},
    prepareXiaozhi: async () => {calls.prepare++; state.next('online'); service.content.next('connected'); return true;},
    start: async () => {calls.start++; state.next('listening'); return true;},
    end() {calls.end++;}, disconnectXiaozhi() {calls.disconnect++; state.next('idle');},
    pauseXiaozhiListening() {calls.pause++; state.next('online'); return true;},
    askXiaozhiHelp: async () => {calls.help++; return true;},
    getLocalCommandGroups: () => [{devices: ['Lamp'], commands: ['Turn on'], online: true}],
    loadLocalCommandGroups: async () => service.getLocalCommandGroups(),
    sendXiaozhiText: async text => {calls.sent.push(text); return true;}, process: async () => true
  };
  const data = {user: {avatar: '/user-avatar.jpg'}};
  const modals = [];
  const pages = [];
  function createPage() {
    const modal = {dismissed: 0, async dismiss() {this.dismissed++;}};
    modals.push(modal);
    const page = new SpeechPage(service, {pop() {calls.popped++;}}, {detectChanges() {}},
      {nativeElement: {closest: tag => tag === 'ion-modal' ? modal : null}},
      {play(value) {calls.audio.push(value);}}, data);
    pages.push(page);
    return page;
  }
  const page = createPage();
  return {page, service, calls, state, data, modals, createPage,
    open() {page.ngOnInit(); page.ngAfterViewInit();},
    mount() {const next = createPage(); next.ngOnInit(); next.ngAfterViewInit(); return next;},
    cleanup() {for (const item of pages) if (!item.destroyed) item.ngOnDestroy();}
  };
}
const tests = [];
function test(name, run) {tests.push({name, run});}
function pageTest(name, run, legacy = false) {
  test(name, async () => {
    const f = fixture(!legacy); f.open(); await ticks();
    // Most interaction cases begin with an explicitly paused session.
    if (!legacy) {await f.page.startXiaozhiVoice(); f.calls.start=0; f.calls.pause=0;}
    try {await run(f);} finally {f.cleanup();}
  });
}

// Original 24 checks, with close cleanup now intentionally idempotent.
test('opening Xiaozhi automatically starts continuous listening', async () => {
  const f=fixture(); f.open(); await ticks();
  assert.equal(f.calls.start,1); assert.equal(f.page.xiaozhiGlowActive,true); assert.equal(f.calls.audio.length,0); f.cleanup();
});
pageTest('typed and help replies cannot light the rim', async f => {
  f.state.next('speaking'); assert.equal(f.page.xiaozhiGlowActive,false); await f.page.help(); assert.equal(f.calls.help,0); assert.equal(f.page.showSpeechCmdList,true); assert.equal(f.page.commandGroups.length,1); assert.equal(f.calls.audio.length,0);
});
pageTest('voice rim follows listening, thinking, speaking, reply-end', async f => {
  await f.page.startXiaozhiVoice(); assert.equal(f.page.xiaozhiGlowActive,true); f.state.next('thinking'); assert.equal(f.page.xiaozhiGlowActive,true); f.state.next('speaking'); assert.equal(f.page.xiaozhiGlowActive,true); f.state.next('online'); assert.equal(f.page.xiaozhiGlowActive,false); assert.equal(f.page.xiaozhiVoiceEnabled,true); f.state.next('listening'); assert.equal(f.page.xiaozhiGlowActive,true);
});
pageTest('click without confirmed recording cannot light reply glow', async f => {
  f.service.start=async()=>true; await f.page.startXiaozhiVoice(); f.state.next('speaking'); assert.equal(f.page.xiaozhiGlowActive,false);
});
for (const terminal of ['error','idle','standby']) pageTest(terminal+' extinguishes and disarms voice rim', async f => {
  await f.page.startXiaozhiVoice(); f.state.next(terminal); assert.equal(f.page.xiaozhiGlowActive,false); f.state.next('speaking'); assert.equal(f.page.xiaozhiGlowActive,false);
});
pageTest('service Error extinguishes the voice rim', async f => {
  await f.page.startXiaozhiVoice(); f.service.action.next('Error'); assert.equal(f.page.xiaozhiGlowActive,false); assert.equal(f.calls.audio.length,0);
});
pageTest('mic again stops listening, never restarts implicitly', async f => {
  await f.page.startXiaozhiVoice(); await f.page.startXiaozhiVoice(); assert.equal(f.calls.start,1); assert.equal(f.calls.pause,1); assert.equal(f.page.xiaozhiGlowActive,false);
});
pageTest('false send keeps draft and service error', async f => {
  f.page.xiaozhiTextInput=' keep me '; f.service.sendXiaozhiText=async()=>{f.service.content.next('specific-disconnection-error'); return false;}; await f.page.sendXiaozhiText(); assert.equal(f.page.xiaozhiTextInput,' keep me '); assert.equal(f.page.speechContent,'specific-disconnection-error'); assert.equal(f.page.xiaozhiRequestPending,false);
});
pageTest('accepted send clears unchanged draft only', async f => {
  f.page.xiaozhiTextInput=' hello '; await f.page.sendXiaozhiText(); assert.equal(f.calls.sent[0],'hello'); assert.equal(f.page.xiaozhiTextInput,''); const pending=deferred(); f.service.sendXiaozhiText=()=>pending.promise; f.page.xiaozhiTextInput='old'; const request=f.page.sendXiaozhiText(); f.page.xiaozhiTextInput='new draft'; pending.resolve(true); await request; assert.equal(f.page.xiaozhiTextInput,'new draft');
});
pageTest('duplicate sends are blocked while pending', async f => {
  const pending=deferred(); let sends=0; f.service.sendXiaozhiText=()=>{sends++; return pending.promise;}; f.page.xiaozhiTextInput='hello'; const request=f.page.sendXiaozhiText(); await f.page.sendXiaozhiText(); await f.page.help(); assert.equal(sends,1); assert.equal(f.calls.help,0); pending.resolve(true); await request;
});
pageTest('unexpected send rejection retains draft and releases controls', async f => {
  f.service.sendXiaozhiText=async()=>{throw new Error('network-failure');}; f.page.xiaozhiTextInput='draft'; await f.page.sendXiaozhiText(); assert.equal(f.page.xiaozhiTextInput,'draft'); assert.equal(f.page.speechContent,'network-failure'); assert.equal(f.page.xiaozhiRequestPending,false);
});
pageTest('mic-start failure stays dark and preserves service error', async f => {
  f.service.start=async()=>{f.service.content.next('permission-denied'); return false;}; await f.page.startXiaozhiVoice(); assert.equal(f.page.xiaozhiGlowActive,false); assert.equal(f.page.speechContent,'permission-denied'); assert.equal(f.calls.end,0);
});
pageTest('closing disconnects once and unsubscribes', async f => {
  await f.page.startXiaozhiVoice(); await f.page.closeView(); assert.equal(f.calls.disconnect,1); assert.equal(f.page.xiaozhiGlowActive,false); f.page.ngOnDestroy(); assert.equal(f.calls.disconnect,1); assert.equal(f.calls.end,0); assert.equal(f.state.observers.length,0);
});
test('late automatic start after close cannot repeat disconnect', async () => {
  const f=fixture(); const pending=deferred(); f.service.start=()=>pending.promise; f.open(); await f.page.closeView(); pending.resolve(true); await ticks(); assert.equal(f.calls.disconnect,1); f.cleanup();
});
pageTest('late recording start after close cannot repeat disconnect', async f => {
  const pending=deferred(); f.service.start=()=>pending.promise; const start=f.page.startXiaozhiVoice(); await f.page.closeView(); pending.resolve(true); await start; assert.equal(f.calls.disconnect,1); assert.equal(f.page.xiaozhiGlowActive,false);
});
pageTest('focusing text preserves continuous listening intent', async f => {
  const pending=deferred(); f.service.start=()=>pending.promise; const start=f.page.startXiaozhiVoice(); f.page.focusXiaozhiTextInput(); pending.resolve(true); await start; assert.equal(f.calls.end,0); assert.equal(f.page.xiaozhiVoiceEnabled,true); assert.equal(f.calls.disconnect,0);
});
pageTest('legacy open auto-starts and help plays legacy audio', async f => {
  assert.equal(f.calls.audio[0],'Begin'); const timer=timers.get(f.page.startTimer); assert.ok(timer); timer(); await ticks(); assert.equal(f.calls.start,1); assert.equal(f.calls.prepare,0); await f.page.help(); assert.equal(f.page.showSpeechCmdList,true); assert.equal(f.calls.audio.at(-1),'Help'); f.page.ngOnDestroy(); assert.equal(f.calls.disconnect,0);
}, true);
test('Xiaozhi play guard rejects legacy audio', async () => {
  const f=fixture(); f.page.play('Help'); f.page.play('Begin'); f.page.play('Error'); assert.equal(f.calls.audio.length,0);
});
test('avatar uses existing account image and existing default', async () => {
  const f=fixture(); assert.equal(f.page.userAvatar,'/user-avatar.jpg'); f.data.user=null; assert.equal(f.page.userAvatar,'assets/img/avatar.png');
});
test('per-message emotions survive merge without changing older reply', async () => {
  const f=fixture(); const messages=[]; f.page.mergeXiaozhiMessage(messages,{role:'assistant',text:'first',timestamp:1000,emotion:{name:'happy',glyph:'H'}}); f.page.mergeXiaozhiMessage(messages,{role:'assistant',text:'second',timestamp:40000,emotion:{name:'sad',glyph:'S'}}); assert.equal(messages.length,2); assert.equal(messages[0].emotion.name,'happy'); assert.equal(messages[1].emotion.name,'sad'); f.page.mergeXiaozhiMessage(messages,{role:'assistant',text:'second continued',timestamp:41000,emotion:{name:'cool',glyph:'C'}}); assert.equal(messages.length,2); assert.equal(messages[1].emotion.name,'cool'); assert.equal(messages[0].emotion.name,'happy');
});
test('Angular speech and home templates parse without errors', async () => {
  for(const file of ['src/app/sections/speech/speech.html','src/app/view/home/view-home.page.html','src/app/sections/speech/speech-button/speech-button.html']) assert.equal(compiler.parseTemplate(read(file),file).errors,null);
});
test('fixed FAB dimensions and state-driven glow styles', async () => {
  assert.match(read('src/app/app.component.scss'), /&\.pc-mobile-view\s*\{[^}]*overflow:\s*clip;/);
  const css=read('src/app/view/home/view-home.page.scss'); const speech=css.slice(css.indexOf('\n.speech {'),css.indexOf('\n.speech.tab')); assert.match(speech,/--home-speech-size:\s*56px/); assert.match(speech,/--home-speech-icon-size:\s*30px/); assert.match(speech,/min-width:\s*48px/); assert.match(speech,/min-height:\s*48px/); assert.doesNotMatch(speech,/\d(?:rem|em|cqw|vw)\b/); assert.match(read('src/app/view/home/view-home.page.html'),/class="speech" slot="fixed"/); const glow=read('src/app/sections/speech/speech.scss'); assert.match(glow,/\.speech-edge-glow\.is-off\s*\{\s*visibility: hidden;\s*opacity: 0;/); assert.match(glow,/animation-duration: 18s/); assert.match(glow,/animation-duration: 4s/);
});

pageTest('real protocol sequence listening -> speaking -> online', async f => {
  await f.page.startXiaozhiVoice(); f.state.next('speaking'); assert.equal(f.page.xiaozhiGlowActive,true); assert.equal(f.page.xiaozhiState,'speaking'); f.state.next('online'); assert.equal(f.page.xiaozhiGlowActive,false);
});
pageTest('prepare-only connecting -> online never lights rim', async f => {
  for(const state of ['connecting','online','online']) {f.state.next(state); assert.equal(f.page.xiaozhiGlowActive,false);} assert.equal(f.calls.start,0);
});
for (const rejection of [false,true]) test('old prepare '+(rejection?'reject':'resolve')+' cannot disconnect successor', async () => {
  const f=fixture(); const pending=deferred(); const normalStart=f.service.start; f.service.start=()=>pending.promise; f.open(); await f.page.closeView(); f.service.start=normalStart; const next=f.mount(); await ticks(); if(rejection) pending.reject(new Error('old-cancellation')); else pending.resolve(true); await ticks(); assert.equal(f.calls.disconnect,1); assert.equal(next.xiaozhiGlowActive,true); f.page.ngOnDestroy(); assert.equal(f.calls.disconnect,1); f.cleanup();
});
for (const rejection of [false,true]) pageTest('old start '+(rejection?'reject':'resolve')+' cannot disconnect successor', async f => {
  const pending=deferred(); const normalStart=f.service.start; f.service.start=()=>pending.promise; const start=f.page.startXiaozhiVoice(); await f.page.closeView(); f.service.start=normalStart; const next=f.mount(); await ticks(); if(rejection) pending.reject(new Error('old-cancellation')); else pending.resolve(true); await start; assert.equal(f.calls.disconnect,1); assert.equal(next.xiaozhiGlowActive,true); f.page.ngOnDestroy(); assert.equal(f.calls.disconnect,1);
});
pageTest('late destroy without prior close cannot release new owner', async f => {
  const next=f.mount(); await ticks(); f.page.ngOnDestroy(); assert.equal(f.calls.disconnect,0); assert.equal(next.xiaozhiGlowActive,true);
});
pageTest('superseded page cannot close successor or send requests', async f => {
  const next=f.mount(); await ticks(); const before=f.page.speechContent; f.service.content.next('new-page-only'); assert.equal(f.page.speechContent,before); assert.equal(next.speechContent,'new-page-only'); await f.page.closeView(); await f.page.startXiaozhiVoice(); await f.page.help(); f.page.xiaozhiTextInput='old-draft'; await f.page.sendXiaozhiText(); f.page.focusXiaozhiTextInput(); assert.equal(f.calls.disconnect,0); assert.equal(f.calls.start,1); assert.equal(f.calls.help,0); assert.equal(f.calls.pause,0); assert.equal(f.calls.sent.length,0); assert.equal(f.modals[1].dismissed,0);
});
pageTest('close dismisses its own element, not the new top modal', async f => {
  const pending=deferred(); f.modals[0].dismiss=()=>{f.modals[0].dismissed++;return pending.promise;}; const closing=f.page.closeView(); f.mount(); await ticks(); pending.resolve(); await closing; assert.equal(f.modals[0].dismissed,1); assert.equal(f.modals[1].dismissed,0); assert.equal(f.calls.disconnect,1);
});
test('connection ownership is scoped to each service singleton', async () => {
  const a=fixture(), b=fixture(); a.open(); b.open(); await ticks(); await a.page.closeView(); assert.equal(a.calls.disconnect,1); assert.equal(b.calls.disconnect,0); a.cleanup(); b.cleanup();
});
test('native FAB has type and accessible label/title', async () => {
  const html=read('src/app/sections/speech/speech-button/speech-button.html'); assert.match(html,/<button[^>]*type="button"/); assert.match(html,/aria-label="打开语音助手"/); assert.match(html,/title="语音助手"/);
});
test('rapid FAB clicks guarded through create, present and dismissal', async () => {
  const created=deferred(), presented=deferred(), dismissed=deferred(); let creates=0;
  const button=new SpeechButton({create(){creates++;return created.promise;}});
  const opening=button.speech(); await button.speech(); assert.equal(creates,1);
  created.resolve({present:()=>presented.promise,onDidDismiss:()=>dismissed.promise}); await ticks(); await button.speech(); assert.equal(creates,1);
  presented.resolve(); await opening; await button.speech(); assert.equal(creates,1);
  dismissed.resolve(); await ticks(); await button.speech(); assert.equal(creates,2);
});
test('FAB create failure releases guard for retry', async () => {
  let creates=0; const button=new SpeechButton({async create(){creates++;if(creates===1) throw new Error('create-failed'); return {present:async()=>{},onDidDismiss:()=>new Promise(()=>{})};}});
  await assert.rejects(button.speech(),/create-failed/); await button.speech(); assert.equal(creates,2);
});
test('late dismissed failed modal cannot unlock newer FAB opening', async () => {
  let creates=0; const oldDismissed=deferred(), newDismissed=deferred();
  const button=new SpeechButton({async create(){creates++;return creates===1?{present:async()=>{throw new Error('present-failed');},onDidDismiss:()=>oldDismissed.promise}:{present:async()=>{},onDidDismiss:()=>newDismissed.promise};}});
  await assert.rejects(button.speech(),/present-failed/); await button.speech(); oldDismissed.resolve(); await ticks(); await button.speech(); assert.equal(creates,2); newDismissed.resolve(); await ticks(); await button.speech(); assert.equal(creates,3);
});

function actualServiceFixture() {
  const f=fixture(); Object.setPrototypeOf(f.service,SpeechService.prototype);
  for(const key of ['prepareXiaozhi','start','sendXiaozhiText','askXiaozhiHelp','disconnectXiaozhi','pauseXiaozhiListening','xiaozhiStateChanges','isXiaozhi']) delete f.service[key];
  f.service.voiceAssistant={isXiaozhi:true}; f.service.ngzone={run:fn=>fn()}; f.service.buildXiaozhiTools=()=>[];
  f.service.xiaozhiLifecycleEpoch=0; f.service.xiaozhiListeningIntent=0;
  f.service.dataService={device:{list:[],dict:{}}};
  const bridge=new Bridge({waitForDiscovery:async()=>{}}); bridge.resolveReachableBridgeUrl=async()=> 'ws://unit.invalid/app';
  bridge.shouldUseMobileAudio=()=>false;
  f.service.xiaozhiBridge=bridge; bridge.events.subscribe(event=>f.service.handleXiaozhiEvent(event));
  f.bridge=bridge; return f;
}
test('actual service waits for cloud ready before automatically listening', async () => {
  const f=actualServiceFixture(); f.open(); await ticks(); const socket=sockets.at(-1); assert.equal(f.bridge.isReady,false); socket.readyState=1; socket.onopen(); await ticks(); assert.equal(socket.sent.some(event=>event.type==='listen'),false); assert.equal(f.page.xiaozhiGlowActive,false); socket.onmessage({data:JSON.stringify({type:'ready',upstreamConnected:true})}); await ticks(); assert.equal(f.bridge.isReady,true); assert.equal(socket.sent.some(event=>event.type==='listen'),true); assert.equal(f.page.xiaozhiGlowActive,false); f.cleanup();
});
test('actual offline send immediately preserves draft and reports connection error', async () => {
  const f=actualServiceFixture(); f.page.ngOnInit(); f.service.prepareXiaozhi=async()=>false; f.page.ngAfterViewInit(); await ticks(); f.page.xiaozhiTextInput='offline draft'; await f.page.sendXiaozhiText(); assert.equal(f.page.xiaozhiTextInput,'offline draft'); assert.match(f.page.speechContent,/未连接/); assert.equal(f.page.xiaozhiRequestPending,false); f.cleanup();
});
test('local help opens immediately without sending cloud text or device commands', async () => {
  const f=actualServiceFixture(); f.open(); await ticks(); const socket=sockets.at(-1); socket.readyState=1; socket.onopen(); socket.onmessage({data:JSON.stringify({type:'ready',upstreamConnected:true})}); await ticks(); f.service.findXiaozhiLocalAction=()=>{throw new Error('help must not dispatch');}; await f.page.help(); assert.equal(socket.sent.some(event=>event.type==='text'),false); assert.equal(f.page.showSpeechCmdList,true); assert.equal(f.calls.audio.length,0); f.cleanup();
});
test('actual bridge status error updates content and extinguishes rim', async () => {
  const f=actualServiceFixture(); f.open(); await ticks(); const socket=sockets.at(-1); socket.readyState=1; socket.onopen(); socket.onmessage({data:JSON.stringify({type:'ready',upstreamConnected:true})}); await ticks(); f.bridge.handleMessage({type:'status',state:'listening'}); assert.equal(f.page.xiaozhiGlowActive,true); f.bridge.handleMessage({type:'status',state:'error',text:'protocol-status-error'}); assert.equal(f.page.xiaozhiGlowActive,false); assert.equal(f.page.speechContent,'protocol-status-error'); f.cleanup();
});

test('actual cancelled prepare cannot broadcast errors into successor', async () => {
  const f=actualServiceFixture(); const pending=deferred(); let connects=0;
  f.bridge.connect=()=>++connects===1?pending.promise:Promise.resolve(); f.bridge.startListening=async()=>true;
  let errors=0; f.service.action.subscribe(action=>{if(action==='Error') errors++;});
  f.open(); await ticks(); assert.equal(connects,1); await f.page.closeView(); const next=f.mount(); await ticks();
  f.service.content.next('new-session-content'); pending.reject(new Error('old-prepare-cancelled')); await ticks();
  assert.equal(next.speechContent,'new-session-content'); assert.equal(errors,0); f.cleanup();
});
test('actual cancelled microphone await cannot broadcast errors into successor', async () => {
  const f=actualServiceFixture(); f.bridge.connect=async()=>{}; const pending=deferred();
  let starts=0; f.bridge.startListening=()=>++starts===1?pending.promise:Promise.resolve(true); let errors=0;
  f.service.action.subscribe(action=>{if(action==='Error') errors++;});
  f.open(); await ticks(); const started=f.page.startXiaozhiVoice(); await ticks();
  await f.page.closeView(); const next=f.mount(); await ticks(); f.service.content.next('new-session-content');
  pending.resolve(false); await started;
  assert.equal(next.speechContent,'new-session-content'); assert.equal(errors,0); f.cleanup();
});

test('home entry loads only online missing layouts with bounded concurrency', async () => {
  const f=actualServiceFixture(); let active=0, maximum=0; const loaded=[];
  const devices=Array.from({length:9},(_,id)=>({id,config:{},data:{}}));
  devices[0].config.layouter='cached';
  f.service.dataService={device:{list:devices.map(d=>String(d.id)),dict:Object.fromEntries(devices.map(d=>[d.id,d]))}};
  f.service.deviceService={isDeviceOnlineForControl:d=>d.id!==1,loadDeviceConfig:async d=>{
    active++; maximum=Math.max(maximum,active); await ticks(); d.config.layouter='loaded'; loaded.push(d.id); active--;
  }};
  await f.service.ensureXiaozhiActionConfigs();
  assert.equal(maximum,4); assert.deepEqual(loaded.sort((a,b)=>a-b),[2,3,4,5,6,7,8]);
  await f.service.ensureXiaozhiActionConfigs(); assert.equal(loaded.length,7); f.cleanup();
});

test('read-only MCP command listing returns local actions without device writes', async () => {
  const f=actualServiceFixture(); f.service.xiaozhiListToolName='blinker_list_local_actions';
  f.service.deviceService={isDeviceOnlineForControl:()=>true};
  f.service.xiaozhiDeviceActionTools={lamp:{displayName:'Test lamp',actionTexts:['Turn lamp on','Turn lamp off']}};
  f.service.xiaozhiOfflineDeviceNames=['Offline lamp']; let reply;
  f.bridge.sendToolResult=(id,ok,message)=>{reply={id,ok,data:JSON.parse(message)};return true;};
  await f.service.handleXiaozhiToolCall({name:'blinker_list_local_actions',callId:'list-1',arguments:{}});
  assert.equal(reply.ok,true); assert.equal(reply.data.devices[0].device,'Test lamp');
  assert.deepEqual(reply.data.devices[0].actions,['Turn lamp on','Turn lamp off']);
  assert.deepEqual(reply.data.offlineDevices,['Offline lamp']); f.cleanup();
});

test('manual pause during discovery prevents a late automatic microphone start', async () => {
  const f=actualServiceFixture(); f.open(); await ticks();
  await f.page.startXiaozhiVoice();
  const socket=sockets.at(-1); socket.readyState=1; socket.onopen();
  socket.onmessage({data:JSON.stringify({type:'ready',upstreamConnected:true})}); await ticks();
  assert.equal(socket.sent.some(x=>x.type==='listen' && x.state==='start'),false);
  assert.equal(f.page.xiaozhiVoiceEnabled,false); f.cleanup();
});

test('continuous listening resumes after playback, but never after manual pause or close', async () => {
  const f=actualServiceFixture(); f.open(); await ticks();
  const socket=sockets.at(-1); socket.readyState=1; socket.onopen();
  socket.onmessage({data:JSON.stringify({type:'ready',upstreamConnected:true})}); await ticks();
  f.bridge.handleMessage({type:'status',state:'speaking'});
  f.bridge.handleMessage({type:'status',state:'online'});
  f.bridge.handleMessage({type:'tts',state:'stop',outputDelayMs:100});
  assert.ok(timers.has(f.bridge.resumeTimer));
  const resume=timers.get(f.bridge.resumeTimer); timers.delete(f.bridge.resumeTimer); resume(); await ticks();
  assert.equal(socket.sent.filter(x=>x.type==='listen' && x.state==='start').length,2);
  f.bridge.handleMessage({type:'tts',state:'stop'});
  const cancelled=timers.get(f.bridge.resumeTimer);
  await f.page.startXiaozhiVoice(); cancelled(); await ticks();
  assert.equal(socket.sent.filter(x=>x.type==='listen' && x.state==='start').length,2);
  assert.equal(f.bridge.listeningEnabled,false); f.cleanup();
});

test('late rejected microphone permission cannot disable a newer voice session', async () => {
  const f=actualServiceFixture(); const b=f.bridge; b.socket=new FakeWebSocket('ws://unit'); b.socket.readyState=1; b.upstreamReady=true;
  b.shouldUseMobileAudio=()=>true; const pending=deferred(); b.startMobileCapture=()=>pending.promise;
  const old=b.startListening(); b.pauseListening(); b.startMobileCapture=async()=>true;
  assert.equal(await b.startListening(),true); pending.reject(new Error('old permission'));
  assert.equal(await old,false); assert.equal(b.listeningEnabled,true); b.disconnect();
});

test('local tree groups identical page configurations, preserves all commands and hides offline actions', async () => {
  const f=actualServiceFixture(); delete f.service.getLocalCommandGroups;
  const actions=Array.from({length:320},(_,i)=>({text:'Action '+i,cmd:{b:i}}));
  const device=(id,online,config)=>({id,online,config:{customName:id},data:{layouterData:config}});
  const a=device('A',true,{dashboard:[{key:'b',type:'button'}],actions});
  const b=device('B',true,{actions,dashboard:[{type:'button',key:'b'}]});
  const c=device('C',true,{dashboard:[{key:'s',type:'slider'}],actions:[{text:'Dim',cmd:{s:1}}]});
  const d=device('D',false,a.data.layouterData);
  f.service.dataService={device:{list:['A','B','C','D'],dict:{A:a,B:b,C:c,D:d}}};
  f.service.deviceService={isDeviceOnlineForControl:d=>d.online};
  const groups=f.service.getLocalCommandGroups();
  assert.equal(groups.length,3); assert.equal(groups[0].devices.join(','),'A,B');
  assert.equal(groups[0].commands.length,320); assert.equal(groups[2].online,false); assert.equal(groups[2].commands.length,0);
});

(async () => {
  let passed=0;
  for(const {name,run} of tests) {await run(); passed++; console.log('PASS '+passed+' '+name);}
  console.log('RESULT: '+passed+' tests passed; no application build or browser QA executed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
