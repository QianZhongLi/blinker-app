'use strict';

const fs = require('fs');
const http = require('http');
const httpProxy = require('http-proxy');
const path = require('path');

// The active APP build synchronizes from 6APP/blinker-app/www to 6APP/dist.
const root = path.resolve(
  process.env.BLINKER_PWA_ROOT
    || path.resolve(__dirname, '..', '..', 'dist')
);
const host = process.env.BLINKER_PWA_HOST || '127.0.0.1';
const port = Number(process.env.BLINKER_PWA_PORT || 8080);
const workspaceRoot = path.resolve(__dirname, '..', '..', '..');
const serviceRoot = path.join(workspaceRoot, '5server', 'diandeng-service-3.0.0');
const trafficStateFile = path.resolve(
  process.env.PWA_TRAFFIC_STATE_FILE
    || (fs.existsSync(serviceRoot)
      ? path.join(serviceRoot, 'data', 'traffic-diagnostics', 'pwa-static.json')
      : path.join(__dirname, '..', 'data', 'pwa-traffic-stats.json'))
);
const trafficPersistIntervalMs = Math.max(
  1000,
  Number(process.env.PWA_TRAFFIC_PERSIST_INTERVAL_MS || 5 * 60 * 1000)
);
const trafficHistoryMaxPoints = Math.max(
  12,
  Number(process.env.PWA_TRAFFIC_HISTORY_MAX_POINTS || 31 * 24 * 12)
);
const trafficHistoryResponsePoints = Math.max(
  12,
  Number(process.env.PWA_TRAFFIC_HISTORY_RESPONSE_POINTS || 48 * 12)
);
const traffic = {
  startedAt: Date.now(),
  requests: 0,
  responseBodyBytes: 0,
  history: [],
  lastSavedAt: 0,
  nextSaveAt: 0
};
const resetPath = '/_blinker/reset-pwa';
const xiaozhiProxyPrefix = '/__xiaozhi';
const xiaozhiBridgeTarget = process.env.XIAOZHI_BRIDGE_TARGET || 'http://127.0.0.1:8094';
const xiaozhiProxy = httpProxy.createProxyServer({
  target: xiaozhiBridgeTarget,
  changeOrigin: true,
  ws: true
});

xiaozhiProxy.on('error', (error, _request, responseOrSocket) => {
  console.warn(`[xiaozhi-proxy] ${error.message}`);
  if (responseOrSocket && typeof responseOrSocket.writeHead === 'function') {
    if (!responseOrSocket.headersSent) {
      responseOrSocket.writeHead(502, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
      });
    }
    if (!responseOrSocket.writableEnded) {
      responseOrSocket.end(JSON.stringify({ ok: false, error: 'xiaozhi_bridge_unavailable' }));
    }
    return;
  }
  if (responseOrSocket && typeof responseOrSocket.destroy === 'function') {
    responseOrSocket.destroy();
  }
});

const indexPath = path.join(root, 'index.html');
if (!fs.existsSync(indexPath) || !fs.statSync(indexPath).isFile()) {
  throw new Error(`Current APP build is incomplete: ${indexPath}`);
}
const indexHtml = fs.readFileSync(indexPath, 'utf8');
// Angular 12 emitted main.<hash>.js; the current builder emits main-<hash>.js.
// Accept both names so the stable static server can host either APP build.
const mainReference = indexHtml.match(/\bmain(?:[.-][A-Za-z0-9_-]+)?\.js\b/i);
if (!mainReference || !fs.existsSync(path.join(root, mainReference[0]))) {
  throw new Error(`Current APP index references a missing main bundle: ${mainReference ? mainReference[0] : 'none'}`);
}

function nonNegativeNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function trafficHistoryPoint() {
  return {
    at: Date.now(),
    pwa: traffic.responseBodyBytes
  };
}

function loadTrafficState() {
  if (!fs.existsSync(trafficStateFile)) return;
  try {
    const state = JSON.parse(fs.readFileSync(trafficStateFile, 'utf8'));
    if (state.version !== 1) throw new Error('unsupported PWA traffic state version');
    traffic.startedAt = nonNegativeNumber(state.startedAt) || Date.now();
    traffic.requests = nonNegativeNumber(state.requests);
    traffic.responseBodyBytes = nonNegativeNumber(state.responseBodyBytes);
    traffic.lastSavedAt = nonNegativeNumber(state.savedAt);
    traffic.history = (Array.isArray(state.history) ? state.history : [])
      .map(value => ({
        at: nonNegativeNumber(value && value.at),
        pwa: nonNegativeNumber(value && value.pwa)
      }))
      .filter(value => value.at > 0)
      .sort((left, right) => left.at - right.at)
      .slice(-trafficHistoryMaxPoints);
  } catch (error) {
    const corruptFile = `${trafficStateFile}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(trafficStateFile, corruptFile);
    } catch (_renameError) {
      // Keep serving the APP even when a damaged file cannot be renamed.
    }
    console.warn(`[pwa-traffic] state load failed: ${error.message}`);
  }
}

function persistTrafficState(addHistoryPoint = true) {
  if (addHistoryPoint) {
    traffic.history.push(trafficHistoryPoint());
    traffic.history = traffic.history.slice(-trafficHistoryMaxPoints);
  }
  const savedAt = Date.now();
  const tempFile = `${trafficStateFile}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(trafficStateFile), { recursive: true });
    fs.writeFileSync(tempFile, `${JSON.stringify({
      version: 1,
      startedAt: traffic.startedAt,
      savedAt,
      requests: traffic.requests,
      responseBodyBytes: traffic.responseBodyBytes,
      history: traffic.history
    })}\n`, 'utf8');
    fs.renameSync(tempFile, trafficStateFile);
    traffic.lastSavedAt = savedAt;
    traffic.nextSaveAt = savedAt + trafficPersistIntervalMs;
  } catch (error) {
    try {
      if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
    } catch (_cleanupError) {
      // A later atomic save uses a new temporary file.
    }
    console.warn(`[pwa-traffic] state save failed: ${error.message}`);
  }
}

loadTrafficState();
traffic.nextSaveAt = Date.now() + trafficPersistIntervalMs;
if (!fs.existsSync(trafficStateFile)) persistTrafficState(false);
const trafficPersistenceTimer = setInterval(
  () => persistTrafficState(true),
  trafficPersistIntervalMs
);
trafficPersistenceTimer.unref();

const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.glb': 'model/gltf-binary',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

function sendJson(response, value) {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  response.end(body);
}

function sendPwaReset(response, nextPath) {
  const safeNext = typeof nextPath === 'string' && nextPath.startsWith('/') && !nextPath.startsWith('//')
    ? nextPath
    : '/view/home';
  const encodedNext = JSON.stringify(safeNext);
  const body = Buffer.from(`<!doctype html>
<html lang="zh-cmn-Hans"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>正在更新 BlinkerAPP</title></head><body style="font-family:sans-serif;padding:32px;color:#333">
<p>正在清理旧版 PWA 缓存并载入最新版本...</p>
<script>
(async function () {
  try {
    if ('serviceWorker' in navigator) {
      var registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map(function (registration) { return registration.unregister(); }));
    }
    if ('caches' in window) {
      var names = await caches.keys();
      await Promise.all(names.map(function (name) { return caches.delete(name); }));
    }
    sessionStorage.removeItem('blinker-local-cache-cleaned');
  } finally {
    var next = ${encodedNext};
    var joiner = next.indexOf('?') >= 0 ? '&' : '?';
    location.replace(next + joiner + 'ngsw-bypass=true&cacheReset=' + Date.now());
  }
})();
</script></body></html>`);
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Clear-Site-Data': '"cache"',
    'Access-Control-Allow-Origin': '*'
  });
  response.end(body);
}

function trafficSnapshot() {
  const responseHistory = traffic.history
    .slice(-trafficHistoryResponsePoints)
    .concat(trafficHistoryPoint());
  return {
    enabled: true,
    startedAt: traffic.startedAt,
    sampledAt: Date.now(),
    meaning: 'Current PWA development static-server responses.',
    totals: {
      requests: traffic.requests,
      responseBodyBytes: traffic.responseBodyBytes,
      totalBytes: traffic.responseBodyBytes
    },
    byCategory: [],
    persistence: {
      enabled: true,
      intervalMs: trafficPersistIntervalMs,
      cumulativeSince: traffic.startedAt,
      lastSavedAt: traffic.lastSavedAt || null,
      nextSaveAt: traffic.nextSaveAt || null,
      retainedPoints: traffic.history.length,
      maxRetainedPoints: trafficHistoryMaxPoints,
      history: responseHistory
    }
  };
}

function resolveFile(requestUrl) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(requestUrl, 'http://localhost').pathname);
  } catch (_error) {
    return null;
  }
  const relative = pathname.replace(/^[/\\]+/, '');
  let candidate = path.resolve(root, relative || 'index.html');
  if (candidate !== root && !candidate.startsWith(root + path.sep)) return null;
  if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
    candidate = path.join(candidate, 'index.html');
  }
  if (!fs.existsSync(candidate) && !path.extname(pathname)) {
    candidate = path.join(root, 'index.html');
  }
  return candidate;
}

function acceptsContentEncoding(header, expectedEncoding) {
  let wildcardQuality;
  for (const entry of String(header || '').split(',')) {
    const [rawName, ...parameters] = entry.trim().split(';');
    const name = rawName.trim().toLowerCase();
    if (!name) continue;
    const qualityParameter = parameters
      .map(value => value.trim())
      .find(value => /^q\s*=/i.test(value));
    const quality = qualityParameter
      ? Number(qualityParameter.split('=')[1])
      : 1;
    const accepted = Number.isFinite(quality) && quality > 0;
    if (name === expectedEncoding) return accepted;
    if (name === '*') wildcardQuality = accepted;
  }
  return wildcardQuality === true;
}

function rewriteXiaozhiProxyPath(requestUrl) {
  const url = new URL(requestUrl, 'http://localhost');
  url.pathname = url.pathname.slice(xiaozhiProxyPrefix.length) || '/';
  return `${url.pathname}${url.search}`;
}

const server = http.createServer((request, response) => {
  const requestUrl = new URL(request.url, 'http://localhost');
  const pathname = requestUrl.pathname;
  if (pathname === xiaozhiProxyPrefix || pathname.startsWith(`${xiaozhiProxyPrefix}/`)) {
    request.url = rewriteXiaozhiProxyPath(request.url);
    xiaozhiProxy.web(request, response);
    return;
  }
  if (pathname === '/_blinker/traffic') {
    sendJson(response, trafficSnapshot());
    return;
  }
  if (pathname === resetPath) {
    sendPwaReset(response, requestUrl.searchParams.get('next'));
    return;
  }
  if (pathname === '/_blinker/traffic/reset' && request.method === 'POST') {
    traffic.startedAt = Date.now();
    traffic.requests = 0;
    traffic.responseBodyBytes = 0;
    traffic.history = [];
    persistTrafficState(true);
    sendJson(response, { reset: true, at: Date.now() });
    return;
  }
  if (!['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(405, { 'Content-Length': 0 });
    response.end();
    return;
  }

  const sourceFile = resolveFile(request.url);
  if (!sourceFile || !fs.existsSync(sourceFile) || !fs.statSync(sourceFile).isFile()) {
    response.writeHead(404, { 'Content-Length': 0 });
    response.end();
    return;
  }

  const acceptsGzip = acceptsContentEncoding(request.headers['accept-encoding'], 'gzip');
  const gzipFile = `${sourceFile}.gz`;
  const sourceStat = fs.statSync(sourceFile);
  const gzipStat = fs.existsSync(gzipFile) ? fs.statSync(gzipFile) : null;
  // fs.utimes can round sub-millisecond timestamps on Windows.
  const gzipIsCurrent = gzipStat && gzipStat.mtimeMs + 1 >= sourceStat.mtimeMs;
  const servedFile = acceptsGzip && gzipIsCurrent ? gzipFile : sourceFile;
  const stat = fs.statSync(servedFile);
  const name = path.basename(sourceFile).toLowerCase();
  const noStore = sourceFile === path.join(root, 'index.html')
    || ['ngsw.json', 'ngsw-worker.js', 'safety-worker.js', 'manifest.webmanifest'].includes(name);
  const hashedAsset = /\.[0-9a-f]{8,}\./i.test(name);
  const cacheControl = noStore
    ? 'no-store, no-cache, must-revalidate'
    : hashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache, must-revalidate';
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': contentTypes[path.extname(sourceFile).toLowerCase()] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': cacheControl,
    ETag: etag,
    'Last-Modified': stat.mtime.toUTCString(),
    'Access-Control-Allow-Origin': '*'
  };
  if (gzipIsCurrent) {
    headers.Vary = 'Accept-Encoding';
  }
  if (servedFile === gzipFile) {
    headers['Content-Encoding'] = 'gzip';
  }

  const ifNoneMatch = String(request.headers['if-none-match'] || '');
  const ifModifiedSince = Date.parse(String(request.headers['if-modified-since'] || ''));
  const notModified = !noStore && (
    ifNoneMatch.split(',').map(value => value.trim()).some(value => value === '*' || value === etag)
    || (!ifNoneMatch && Number.isFinite(ifModifiedSince)
      && Math.floor(stat.mtimeMs / 1000) <= Math.floor(ifModifiedSince / 1000))
  );
  if (notModified) {
    const notModifiedHeaders = { ...headers };
    delete notModifiedHeaders['Content-Length'];
    response.writeHead(304, notModifiedHeaders);
    traffic.requests += 1;
    response.end();
    return;
  }

  response.writeHead(200, headers);
  traffic.requests += 1;
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  traffic.responseBodyBytes += stat.size;
  fs.createReadStream(servedFile).on('error', () => response.destroy()).pipe(response);
});

server.keepAliveTimeout = 5000;
server.headersTimeout = 10000;
server.on('upgrade', (request, socket, head) => {
  let pathname = '';
  try {
    pathname = new URL(request.url, 'http://localhost').pathname;
  } catch (_error) {
    socket.destroy();
    return;
  }
  if (pathname !== xiaozhiProxyPrefix && !pathname.startsWith(`${xiaozhiProxyPrefix}/`)) {
    socket.destroy();
    return;
  }
  request.url = rewriteXiaozhiProxyPath(request.url);
  xiaozhiProxy.ws(request, socket, head);
});
server.listen(port, host, () => {
  console.log(`Blinker PWA serving ${root} at http://${host}:${port}`);
  console.log(`Xiaozhi bridge proxy ${xiaozhiProxyPrefix} -> ${xiaozhiBridgeTarget}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    clearInterval(trafficPersistenceTimer);
    persistTrafficState(true);
    server.close(() => process.exit(0));
  });
}
