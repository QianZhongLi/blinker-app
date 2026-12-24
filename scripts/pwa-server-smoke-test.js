'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const appRoot = path.resolve(__dirname, '..');
const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'blinker-pwa-server-'));
const mainName = 'main.12345678.js';
const mainText = `console.log('pwa-smoke');\n${'const value = 12345678;\n'.repeat(400)}`;

function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(error => error ? reject(error) : resolve(address.port));
    });
  });
}

function request(port, pathname, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: pathname,
      method,
      headers
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({
        statusCode: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks)
      }));
    });
    req.once('error', reject);
    req.setTimeout(2000, () => req.destroy(new Error('PWA smoke request timed out')));
    req.end();
  });
}

async function waitUntilReady(port, child) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`PWA server exited before listening (code ${child.exitCode})`);
    }
    try {
      const response = await request(port, '/');
      if (response.statusCode === 200) return;
    } catch (_error) {
      // The server normally needs one or two event-loop turns to listen.
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('PWA server did not become ready');
}

async function main() {
  fs.writeFileSync(
    path.join(fixtureRoot, 'index.html'),
    `<!doctype html><html><body><script src="${mainName}"></script></body></html>`,
    'utf8'
  );
  fs.writeFileSync(path.join(fixtureRoot, mainName), mainText, 'utf8');

  const compression = spawnSync(
    process.execPath,
    [path.join(__dirname, 'precompress-pwa.js'), fixtureRoot],
    { cwd: appRoot, encoding: 'utf8' }
  );
  assert.strictEqual(compression.status, 0, compression.stderr || compression.stdout);
  const gzipPath = path.join(fixtureRoot, `${mainName}.gz`);
  assert.ok(fs.existsSync(gzipPath), 'precompression must create the gzip representation');
  assert.ok(fs.statSync(gzipPath).size < Buffer.byteLength(mainText), 'gzip must reduce the bundle');

  const port = await getFreePort();
  const child = spawn(process.execPath, [path.join(__dirname, 'serve-pwa.js')], {
    cwd: appRoot,
    env: {
      ...process.env,
      BLINKER_PWA_ROOT: fixtureRoot,
      BLINKER_PWA_PORT: String(port),
      PWA_TRAFFIC_STATE_FILE: path.join(fixtureRoot, 'traffic.json'),
      PWA_TRAFFIC_PERSIST_INTERVAL_MS: '3600000'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverOutput = '';
  child.stdout.on('data', chunk => { serverOutput += chunk.toString(); });
  child.stderr.on('data', chunk => { serverOutput += chunk.toString(); });

  try {
    await waitUntilReady(port, child);

    const deepLink = await request(port, '/device/fixture');
    assert.strictEqual(deepLink.statusCode, 200);
    assert.match(deepLink.body.toString('utf8'), new RegExp(mainName.replace('.', '\\.')));
    assert.match(String(deepLink.headers['cache-control']), /no-store/);

    const firstBundle = await request(port, `/${mainName}`, { 'Accept-Encoding': 'br, gzip; q=1.0' });
    assert.strictEqual(firstBundle.statusCode, 200);
    assert.strictEqual(firstBundle.headers['content-encoding'], 'gzip');
    assert.match(String(firstBundle.headers['cache-control']), /immutable/);
    assert.ok(firstBundle.headers.etag, 'cacheable assets must include an ETag');
    assert.ok(firstBundle.headers['last-modified'], 'cacheable assets must include Last-Modified');
    assert.strictEqual(firstBundle.headers.vary, 'Accept-Encoding');
    assert.deepStrictEqual(firstBundle.body, fs.readFileSync(gzipPath));

    const identityBundle = await request(port, `/${mainName}`, {
      'Accept-Encoding': 'gzip;q=0, identity;q=1'
    });
    assert.strictEqual(identityBundle.statusCode, 200);
    assert.strictEqual(identityBundle.headers['content-encoding'], undefined);
    assert.strictEqual(identityBundle.headers.vary, 'Accept-Encoding');
    assert.strictEqual(identityBundle.body.toString('utf8'), mainText);

    const cachedBundle = await request(port, `/${mainName}`, {
      'Accept-Encoding': 'gzip',
      'If-None-Match': firstBundle.headers.etag
    });
    assert.strictEqual(cachedBundle.statusCode, 304);
    assert.strictEqual(cachedBundle.body.length, 0);

    const headBundle = await request(port, `/${mainName}`, {}, 'HEAD');
    assert.strictEqual(headBundle.statusCode, 200);
    assert.strictEqual(Number(headBundle.headers['content-length']), Buffer.byteLength(mainText));
    assert.strictEqual(headBundle.body.length, 0);

    const updatedMainText = `${mainText}\nconsole.log('updated');\n`;
    const sourcePath = path.join(fixtureRoot, mainName);
    fs.writeFileSync(sourcePath, updatedMainText, 'utf8');
    const newerTime = new Date(Date.now() + 2000);
    fs.utimesSync(sourcePath, newerTime, newerTime);
    const staleGzipFallback = await request(port, `/${mainName}`, { 'Accept-Encoding': 'gzip' });
    assert.strictEqual(staleGzipFallback.statusCode, 200);
    assert.strictEqual(staleGzipFallback.headers['content-encoding'], undefined);
    assert.strictEqual(staleGzipFallback.body.toString('utf8'), updatedMainText);
  } finally {
    child.kill('SIGTERM');
    await Promise.race([
      new Promise(resolve => child.once('exit', resolve)),
      new Promise(resolve => setTimeout(resolve, 2000))
    ]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }

  console.log('PWA static server smoke tests passed');
}

main()
  .catch(error => {
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
  })
  .finally(() => {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  });
