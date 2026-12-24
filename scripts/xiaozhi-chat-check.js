const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');
const rxjs = require('rxjs');

const file = path.join(__dirname, '../src/app/sections/speech/speech.service.ts');
const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2019, module: ts.ModuleKind.CommonJS, experimentalDecorators: true }
}).outputText;
const sandbox = {
  exports: {},
  require(name) {
    if (name === 'rxjs') return rxjs;
    if (name === '@angular/core') return { Injectable: () => type => type };
    return {};
  }
};
vm.runInNewContext(code, sandbox, { filename: file });
const service = Object.create(sandbox.exports.SpeechService.prototype);
service.ngzone = { run: callback => callback() };
service.content = new rxjs.Subject();
service.xiaozhiTranscript = new rxjs.Subject();
service.xiaozhiEmotion = new rxjs.Subject();
service.action = new rxjs.Subject();
const messages = [];
const statuses = [];
service.content.subscribe(value => statuses.push(value));
service.xiaozhiTranscript.subscribe(value => messages.push(value));
const receive = event => service.handleXiaozhiEvent(event);
receive({ type: 'text_sent', text: '你好小智' });
receive({ type: 'stt', text: '你好，小志。', source: 'typed_echo' });
assert.equal(messages.length, 1, 'typed input and its ASR echo must produce one user bubble');
receive({ type: 'tts', state: 'start' });
assert.equal(messages.length, 1, 'tts/start alone is not a reply');
receive({ type: 'tts', state: 'sentence_start', text: '你好，我是小智。' });
assert.equal(messages[1].role, 'assistant');
assert.equal(messages[1].text, '你好，我是小智。');
receive({ type: 'llm', emotion: 'happy', text: '😊' });
assert.equal(messages.length, 2, 'emotion must not become a chat reply');
receive({ type: 'response_timeout', message: '云端回复超时，请重试' });
receive({ type: 'status', state: 'online', text: '云端回复超时，请重试' });
assert.equal(messages[2].role, 'system');
assert.equal(statuses.at(-1), '云端回复超时，请重试');
receive({ type: 'stt', text: '真实麦克风提问' });
assert.equal(messages[3].role, 'user');
receive({ type: 'tts', state: 'sentence_start', text: '迟到的回复' });
assert.equal(messages.at(-1).text, '迟到的回复');
console.log('PASS: typed echo, voice input, cloud subtitles, emotion, timeout, late reply');
