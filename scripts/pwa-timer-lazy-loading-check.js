const fs = require('fs');
const path = require('path');

const appRoot = path.resolve(__dirname, '..', 'src', 'app');

function read(relativePath) {
  return fs.readFileSync(path.join(appRoot, relativePath), 'utf8');
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

const appModule = read('app.module.ts');
const deviceModule = read(path.join('device', 'device.module.ts'));
const routingModule = read('app-routing.module.ts');
const timerModule = read(path.join('sections', 'timer', 'timer.module.ts'));

assert(!appModule.includes('BlinkerTimerModule'), 'AppModule must not eagerly import the timer feature');
assert(!deviceModule.includes('BlinkerTimerModule'), 'DeviceModule must not eagerly import the timer feature');
assert(
  /path:\s*['"]timer['"][\s\S]*import\(['"]\.\/sections\/timer\/timer\.module['"]\)/.test(routingModule),
  'Root router must lazy-load the timer feature'
);
assert(/path:\s*['"]:deviceId['"]/.test(timerModule), 'Timer child route must preserve /timer/:deviceId');
assert(!/path:\s*['"]timer\/:deviceId['"]/.test(timerModule), 'Timer feature must not duplicate its root path');
assert(timerModule.includes('NgZorroAntdMobileModule'), 'Timer feature must retain its existing TabBar dependency');

console.log('PWA timer loading OK: /timer/:deviceId is lazy and keeps its existing UI dependencies.');
