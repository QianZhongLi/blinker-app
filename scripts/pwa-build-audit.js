'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..', 'dist');
const manifestPath = path.join(root, 'ngsw.json');
const appRoot = path.resolve(__dirname, '..');

assert.ok(fs.existsSync(manifestPath), `Missing service-worker manifest: ${manifestPath}`);

const sourceIndex = fs.readFileSync(path.join(appRoot, 'src', 'index.html'), 'utf8');
const appModuleSource = fs.readFileSync(path.join(appRoot, 'src', 'app', 'app.module.ts'), 'utf8');
const appComponentSource = fs.readFileSync(path.join(appRoot, 'src', 'app', 'app.component.ts'), 'utf8');
const appRoutingSource = fs.readFileSync(path.join(appRoot, 'src', 'app', 'app-routing.module.ts'), 'utf8');
const deviceModuleSource = fs.readFileSync(path.join(appRoot, 'src', 'app', 'device', 'device.module.ts'), 'utf8');
const timerModuleSource = fs.readFileSync(path.join(appRoot, 'src', 'app', 'sections', 'timer', 'timer.module.ts'), 'utf8');
const offlineServiceSource = fs.readFileSync(path.join(appRoot, 'src', 'app', 'core', 'services', 'offline.service.ts'), 'utf8');
assert.ok(
  !/getRegistrations\s*\(/.test(sourceIndex),
  'Production index must not silently unregister the PWA service worker'
);
assert.ok(
  !/<script[^>]+https?:\/\/[^>]+mqtt/i.test(sourceIndex),
  'MQTT must come from the versioned local scripts bundle, not an external CDN'
);
assert.ok(
  !/unregisterLocalServiceWorker/.test(appComponentSource),
  'The APP must not silently disable PWA caching on loopback hosts'
);
assert.ok(
  /const enableServiceWorker\s*=\s*environment\.production\s*;/.test(appModuleSource),
  'Production Service Worker registration must also stay enabled on localhost'
);
assert.ok(
  /preloadingStrategy:\s*NoPreloading/.test(appRoutingSource)
    && !/PreloadAllModules/.test(appRoutingSource),
  'Angular route preloading must stay disabled so lazy chunks remain on demand'
);
assert.ok(
  /path:\s*['"]timer['"][\s\S]*loadChildren:[\s\S]*timer\.module/.test(appRoutingSource),
  'The timer feature must stay behind a lazy route'
);
assert.ok(
  !/BlinkerTimerModule/.test(appModuleSource)
    && !/BlinkerTimerModule/.test(deviceModuleSource)
    && /path:\s*['"]:deviceId['"]/.test(timerModuleSource),
  'The timer module must not be pulled back into the eager APP or device modules'
);
assert.ok(
  /NavigationError/.test(appComponentSource)
    && /handleNavigationError/.test(appComponentSource)
    && /showNavigationRecoveryMessage/.test(appComponentSource)
    && /isLazyRouteLoadError/.test(offlineServiceSource),
  'A failed first-use lazy route must return to the cached shell with a user-facing message'
);

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const groups = Array.isArray(manifest.assetGroups) ? manifest.assetGroups : [];
const dataGroups = Array.isArray(manifest.dataGroups) ? manifest.dataGroups : [];
const core = groups.find(group => group.name === 'blinker-core');
const lazy = groups.find(group => group.name === 'lazy-code');

assert.ok(core, 'ngsw.json must contain the blinker-core asset group');
assert.strictEqual(core.installMode, 'prefetch');
assert.ok(lazy, 'ngsw.json must contain the lazy-code asset group');
assert.strictEqual(lazy.installMode, 'lazy');
assert.ok(
  !dataGroups.some(group => /^api(?:-|$)/.test(String(group && group.name || ''))),
  'Service Worker must not cache authentication, device-state, or account API responses'
);

const coreUrls = Array.isArray(core.urls) ? core.urls : [];
const lazyUrls = Array.isArray(lazy.urls) ? lazy.urls : [];
const coreScripts = coreUrls.filter(url => url.endsWith('.js'));
const unexpectedCoreScripts = coreScripts.filter(url => !/^\/(main|runtime|polyfills[^/]*|scripts)(?:\.[^/]+)?\.js$/.test(url));

assert.deepStrictEqual(
  unexpectedCoreScripts,
  [],
  `Lazy route chunks must not be prefetched: ${unexpectedCoreScripts.join(', ')}`
);
assert.ok(lazyUrls.some(url => url.endsWith('.js')), 'lazy-code must contain route chunks');

const mainUrl = coreScripts.find(url => /^\/main(?:\.[^/]+)?\.js$/.test(url));
assert.ok(mainUrl, 'blinker-core must contain the production main bundle');

const mainPath = path.join(root, mainUrl.slice(1));
const gzipPath = `${mainPath}.gz`;
assert.ok(fs.existsSync(mainPath), `Missing main bundle: ${mainPath}`);
assert.ok(fs.existsSync(gzipPath), `Missing precompressed main bundle: ${gzipPath}`);

const mainBytes = fs.statSync(mainPath).size;
const gzipBytes = fs.statSync(gzipPath).size;
assert.ok(gzipBytes < mainBytes, 'Precompressed main bundle must be smaller than its source');
assert.ok(
  mainBytes <= 6 * 1024 * 1024,
  `Production main bundle exceeds 6 MiB and may be unoptimized: ${mainBytes} bytes`
);
assert.ok(
  gzipBytes <= 2 * 1024 * 1024,
  `Production main gzip bundle exceeds 2 MiB: ${gzipBytes} bytes`
);

const prefetchGzipBytes = coreUrls.reduce((total, url) => {
  const filePath = path.join(root, url.replace(/^\//, ''));
  const compressedPath = `${filePath}.gz`;
  if (fs.existsSync(compressedPath)) return total + fs.statSync(compressedPath).size;
  if (fs.existsSync(filePath)) return total + fs.statSync(filePath).size;
  return total;
}, 0);

assert.ok(
  prefetchGzipBytes <= 3 * 1024 * 1024,
  `PWA first-install prefetch exceeds 3 MiB: ${prefetchGzipBytes} bytes`
);

console.log(
  `PWA build audit passed: ${coreUrls.length} core files, ${lazyUrls.length} lazy chunks, `
  + `${mainBytes} -> ${gzipBytes} main bytes, ${prefetchGzipBytes} prefetch bytes`
);
