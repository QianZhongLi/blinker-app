const fs = require('fs');
const path = require('path');

const widgetPath = path.resolve(
  __dirname,
  '..',
  'src',
  'app',
  'device',
  'layouter2',
  'widgets',
  'widget-video',
  'widget-video.ts'
);
const source = fs.readFileSync(widgetPath, 'utf8');

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

assert(!/import\s+Hls\s+from\s+['"]hls\.js['"]/.test(source), 'HLS must not be a static main-bundle import');
assert(/import\(['"]hls\.js['"]\)/.test(source), 'Video widget must dynamically import HLS');
assert(source.includes('hlsLoadGeneration'), 'Async HLS loading must invalidate stale refreshes');
assert(source.includes('destroyHls()'), 'Video widget must destroy the previous HLS instance');

console.log('PWA HLS loading OK: player code is lazy and stale loads are guarded.');
