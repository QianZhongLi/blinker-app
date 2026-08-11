const fs = require('fs');
const path = require('path');

const routingPath = path.resolve(__dirname, '..', 'src', 'app', 'app-routing.module.ts');
const source = fs.readFileSync(routingPath, 'utf8');

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

assert(!source.includes('PreloadAllModules'), 'PWA must not preload every feature route');
assert(source.includes('NoPreloading'), 'PWA route policy must explicitly use NoPreloading');
assert(
  /preloadingStrategy\s*:\s*NoPreloading/.test(source),
  'Router configuration must apply the on-demand route policy'
);

console.log('PWA route loading OK: feature modules load on first navigation.');
