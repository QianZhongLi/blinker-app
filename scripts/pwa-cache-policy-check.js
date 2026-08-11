const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const config = JSON.parse(fs.readFileSync(path.join(root, 'ngsw-config.json'), 'utf8'));
const groups = new Map((config.assetGroups || []).map(group => [group.name, group]));

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

const shell = groups.get('blinker-shell');
const routeChunks = groups.get('blinker-route-chunks');

assert(shell, 'Missing blinker-shell asset group');
assert(shell.installMode === 'prefetch', 'The app shell must be prefetched');

const shellFiles = (shell.resources && shell.resources.files) || [];
for (const required of ['/runtime*.js', '/polyfills*.js', '/main*.js', '/scripts*.js']) {
  assert(shellFiles.includes(required), `App shell is missing ${required}`);
}
assert(!shellFiles.includes('/*.js'), 'App shell must not prefetch every lazy JavaScript chunk');

assert(routeChunks, 'Missing blinker-route-chunks asset group');
assert(routeChunks.installMode === 'lazy', 'Route chunks must use lazy install mode');
assert(routeChunks.updateMode === 'lazy', 'Route chunks must use lazy update mode');
assert(
  routeChunks.resources && routeChunks.resources.files.includes('/*.js'),
  'Route chunk group must cover remaining JavaScript chunks'
);

console.log('PWA cache policy OK: shell prefetched, route chunks cached on demand.');
