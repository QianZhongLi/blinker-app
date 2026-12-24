'use strict';
// Uses an isolated browser profile and a local-only demo account, never live devices/storage.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require(process.env.BLINKER_PLAYWRIGHT_PATH || 'playwright');
const sharp = require(process.env.BLINKER_SHARP_PATH || 'sharp');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'temp', 'home3d-qa');
fs.mkdirSync(output, { recursive: true });
const mime = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const fixtureModule = url.pathname.startsWith('/__test/three/');
  const base = path.join(root, fixtureModule ? 'node_modules/three' : 'www');
  let file = path.resolve(base, '.' + (fixtureModule ? url.pathname.slice('/__test/three'.length) : url.pathname));
  if (path.relative(base, file).startsWith('..')) { res.writeHead(403); return res.end(); }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) file = path.join(root, 'www/index.html');
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
async function pixels(page, selector = '.space-banner-three canvas') {
  const buffer = await page.locator(selector).screenshot();
  const { data, info } = await sharp(buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const colors = new Set();
  for (let i = 0; i < data.length; i += info.channels * 17) colors.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
  assert.ok(colors.size > 40, `Canvas is blank or missing the model (${colors.size} colors)`);
  return { data, info, colors: colors.size };
}
async function settleOrbit(page) {
  return page.evaluate(async () => {
    const context = document.querySelector('view-home').__ngContext__;
    const component = Array.isArray(context) && context.find(value => value && value.home3dControls);
    if (!component) throw new Error('Home component diagnostics unavailable');
    for (let i = 0; i < 180; i++) component.home3dControls.update();
    const camera = component.home3dCamera;
    const THREE = await import('/__test/three/build/three.module.js');
    const model = component.home3dScene.children.find(object => object.isGroup);
    const bounds = new THREE.Box3().setFromObject(model);
    camera.updateMatrixWorld();
    let extent = 0;
    for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        const point = new THREE.Vector3(x, y, z).project(camera);
        extent = Math.max(extent, Math.abs(point.x), Math.abs(point.y));
      }
    }
    return { position: camera.position.toArray(), quaternion: camera.quaternion.toArray(), fov: camera.fov,
      target: component.home3dControls.target.toArray(), aspect: camera.aspect, extent };
  });
}
function difference(a, b) {
  assert.equal(a.data.length, b.data.length, 'canvas dimensions must restore exactly');
  let delta = 0;
  for (let i = 0; i < a.data.length; i++) delta += Math.abs(a.data[i] - b.data[i]);
  return delta / a.data.length;
}
async function seedGlb(page, waypointCount = 0) {
  await page.addScriptTag({ type: 'importmap', content: JSON.stringify({
    imports: { three: '/__test/three/build/three.module.js' }
  }) });
  await page.evaluate(async count => {
    const THREE = await import('/__test/three/build/three.module.js');
    const { GLTFExporter } = await import('/__test/three/examples/jsm/exporters/GLTFExporter.js');
    const scene = new THREE.Scene();
    for (const [x, z, w, d, color] of [[0, 0, 8, 0.2, 0xe6e9ec], [-4, 2, 0.2, 4, 0x6da4ad],
      [4, 2, 0.2, 4, 0xe6e9ec], [0, 4, 4, 0.2, 0xdc9b6e]]) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(w, 2.8, d), new THREE.MeshStandardMaterial({ color }));
      wall.position.set(x, 1.4, z); scene.add(wall);
    }
    const buffer = await new Promise((resolve, reject) => new GLTFExporter().parse(scene, resolve, reject, { binary: true }));
    await new Promise((resolve, reject) => {
      const open = indexedDB.open('blinker-floorplan', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('plans', { keyPath: 'id' });
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result, tx = db.transaction('plans', 'readwrite');
        tx.objectStore('plans').put({ id: 'home-main-glb', name: 'qa-room.glb', buffer, scale: 1 });
        const cameraPath = Array.from({ length: count }, (_, i) => ({
          id: `qa-point-${i}`, px: 16 * Math.cos(i * 0.14), py: 15,
          pz: 16 * Math.sin(i * 0.14), tx: 0, ty: 1, tz: 2, fov: 36, durationMs: 1000
        }));
        tx.objectStore('plans').put({ id: 'home-main-devices', v: 6, placements: [], cameraPath,
          cameraView: { px: 12, py: 14, pz: 13, tx: 0, ty: 1, tz: 0, fov: 36 } });
        tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => reject(tx.error);
      };
    });
  }, waypointCount);
}
async function checkCameraPanel(page, label) {
  await page.locator('view-home ion-button[title="APP 设置"]').click();
  await page.waitForURL('**/settings');
  await page.getByRole('button', { name: '3D 模型编辑', exact: true }).click();
  await page.waitForURL('**/floorplan-3d?**');
  await page.locator('.three-host canvas').waitFor();
  await page.locator('.sidebar-item').filter({ hasText: '拍摄' }).click();
  await page.locator('.camera-waypoint').nth(19).waitFor({ state: 'attached' });
  await page.waitForTimeout(500);
  const scene = await page.locator('.three-host').boundingBox();
  const panel = await page.locator('.camera-path-panel').boundingBox();
  const app = await page.locator('ion-app').boundingBox();
  assert.ok(scene.width >= app.width * 0.95, 'model must use the phone frame width');
  assert.ok(scene.height >= app.height * 0.23, 'model must retain a usable height');
  assert.ok(scene.y + scene.height <= panel.y + 1, 'camera list must not cover the model');
  const scroll = page.locator('.camera-path-scroll');
  const scrollSize = await scroll.evaluate(el => ({ height: el.clientHeight, content: el.scrollHeight,
    width: el.clientWidth, contentWidth: el.scrollWidth }));
  assert.ok(scrollSize.height > 30 && scrollSize.content > scrollSize.height, 'long list must scroll independently');
  assert.ok(scrollSize.contentWidth <= scrollSize.width + 1, 'waypoints must fit without horizontal scrolling');
  await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
  const preview = page.locator('.path-commands button[title="全屏预览"]');
  const previewBounds = await preview.boundingBox();
  assert.ok(previewBounds.y + previewBounds.height <= app.y + app.height + 1,
    'fullscreen action must remain inside the frame');
  await pixels(page, '.three-host canvas');
  await page.screenshot({ path: path.join(output, `${label}-camera-panel.png`) });
  await page.evaluate(() => {
    window.__qaCanvas = document.querySelector('.three-host canvas');
    window.__qaCameraScroll = document.querySelector('.camera-path-scroll');
    const workspace = document.querySelector('.preview-workspace');
    window.__qaFullscreen = workspace.requestFullscreen;
    workspace.requestFullscreen = () => Promise.reject(new Error('QA unavailable fullscreen'));
  });
  await preview.click();
  await page.locator('page-floorplan-3d.tour-view').waitFor();
  await page.waitForTimeout(300);
  for (const selector of ['page-floorplan-3d > ion-header', '.camera-path-panel', '.unplaced-device-dock']) {
    assert.equal(await page.locator(selector).isVisible(), false, `${selector} must be hidden during preview`);
  }
  const fullScene = await page.locator('.three-host').boundingBox();
  assert.ok(Math.abs(fullScene.width - app.width) <= 2.1 && Math.abs(fullScene.height - app.height) <= 2.1,
    'fallback preview must fill the app, not the outer browser');
  const before = await pixels(page, '.three-host canvas');
  await page.waitForTimeout(700);
  const after = await pixels(page, '.three-host canvas');
  assert.ok(difference(before, after) > 0.1, 'camera tour must animate');
  await page.screenshot({ path: path.join(output, `${label}-camera-fullscreen.png`) });
  await page.keyboard.press('Escape');
  await page.locator('page-floorplan-3d.tour-view').waitFor({ state: 'detached' });
  await page.waitForTimeout(200);
  assert.ok(await page.evaluate(() => window.__qaCanvas === document.querySelector('.three-host canvas')
    && window.__qaCameraScroll === document.querySelector('.camera-path-scroll')),
  'preview must preserve the renderer and list');
  assert.ok(await scroll.evaluate(el => el.scrollTop > 100), 'return must preserve the list scroll position');
  assert.equal(await page.locator('.camera-waypoint').count(), 20);
  await page.evaluate(() => {
    document.querySelector('.preview-workspace').requestFullscreen = window.__qaFullscreen;
  });
  await preview.click();
  await page.waitForFunction(() => document.fullscreenElement === document.querySelector('.preview-workspace'));
  await page.waitForTimeout(300);
  const native = await page.locator('.three-host').boundingBox();
  const viewport = page.viewportSize();
  assert.ok(Math.abs(native.width - viewport.width) < 2 && Math.abs(native.height - viewport.height) < 2,
    'native fullscreen must fill the browser viewport');
  await pixels(page, '.three-host canvas');
  await page.locator('.tour-fullscreen-exit').click();
  await page.waitForFunction(() => !document.fullscreenElement);
  await page.locator('page-floorplan-3d.tour-view').waitFor({ state: 'detached' });
  await page.locator('.camera-panel-close').click();
  assert.equal(await page.locator('.camera-path-panel').count(), 0);
  await page.locator('.sidebar-item').filter({ hasText: '拍摄' }).click();
  assert.equal(await page.locator('.camera-waypoint').count(), 20);
  if (viewport.width === 1440) {
    // Exercise tablet/native-style full width in this isolated context, without the desktop shell.
    await page.evaluate(() => document.querySelector('.app-container').classList.remove('pc-mobile-view'));
    await page.waitForFunction(() => !document.querySelector('page-floorplan-3d').classList.contains('compact-layout'));
    const widePanel = await page.locator('.camera-path-panel').boundingBox();
    const wideScene = await page.locator('.three-host').boundingBox();
    assert.ok(widePanel.x + widePanel.width <= wideScene.x + 1 && wideScene.width > 720,
      'wide app surfaces must place the list beside the model');
    await preview.click();
    await page.waitForFunction(() => !!document.fullscreenElement);
    const wideFullscreen = await page.locator('.three-host').boundingBox();
    assert.ok(Math.abs(wideFullscreen.width - viewport.width) < 2,
      'wide editor must drop its side column during fullscreen');
    await page.locator('.tour-fullscreen-exit').click();
    await page.waitForFunction(() => !document.fullscreenElement);
  }
  return { scene, panel, scrollSize, fallbackFullscreen: fullScene, nativeFullscreen: native };
}
async function checkHeaderAndEditor(page, label) {
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    const image = await page.locator('view-home > ion-header').screenshot({
      path: path.join(output, `${label}-header-${colorScheme}.png`)
    });
    const { data, info } = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let bright = 0;
    for (let i = 0; i < data.length; i += info.channels) {
      if (Math.min(data[i], data[i + 1], data[i + 2]) > 200) bright++;
    }
    assert.ok(bright / (info.width * info.height) > 0.75,
      `Home header exposes a dark background in ${colorScheme} mode`);
    const titleColor = await page.locator('.app-connection-title span').evaluate(el => getComputedStyle(el).color);
    assert.ok(titleColor.match(/[\d.]+/g).slice(0, 3).every(value => Number(value) < 110),
      'Home title must remain dark on the light header');
  }
  await page.locator('view-home ion-button[title="APP 设置"]').click();
  await page.waitForURL('**/settings');
  const entry = page.getByRole('button', { name: '3D 模型编辑', exact: true });
  await entry.waitFor();
  // Editing remains discoverable in regular home mode and when source settings are collapsed.
  await page.getByRole('button', { name: '常规', exact: true }).click();
  await entry.scrollIntoViewIfNeeded();
  assert.ok(await entry.isVisible());
  assert.equal(await page.locator('.spatial-source-panel').count(), 0);
  await page.getByRole('button', { name: '3D', exact: true }).click();
  await entry.scrollIntoViewIfNeeded();
  const editorBounds = await entry.boundingBox();
  const sourceBounds = await page.locator('.spatial-source-panel').boundingBox();
  assert.ok(editorBounds.y + editorBounds.height <= sourceBounds.y + 1, 'editor must appear above the model picker');
  assert.ok(await page.locator('.spatial-storage-location').isVisible(), 'storage origin and room must be identifiable');
  await page.screenshot({ path: path.join(output, `${label}-settings.png`) });
  await entry.click();
  await page.waitForURL('**/floorplan-3d?**');
  assert.equal(new URL(page.url()).searchParams.get('edit'), '1');
  assert.equal(new URL(page.url()).searchParams.get('return'), '/settings');
  await page.locator('page-floorplan-3d .mode-band').waitFor();
  const save = page.locator('page-floorplan-3d button[title="保存并锁定"]');
  await save.waitFor();
  await page.screenshot({ path: path.join(output, `${label}-editor.png`) });
  await save.click();
  await page.locator('page-floorplan-3d button[title="解锁编辑"]').waitFor();
  assert.equal(await page.locator('page-floorplan-3d .mode-band').count(), 0);
  await page.locator('page-floorplan-3d button[title="返回"]').click();
  await page.waitForURL('**/settings');
  assert.ok(await entry.isVisible());
}
async function main() {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ channel: process.env.BLINKER_BROWSER_CHANNEL || 'chrome',
    headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const results = [];
  const uiOnly = process.env.BLINKER_HOME3D_UI_ONLY === '1';
  const cameraOnly = process.env.BLINKER_CAMERA_PANEL_QA === '1';
  try {
    for (const fixture of cameraOnly ? ['glb'] : ['sample', 'glb']) {
      for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 },
        { width: 320, height: 720 }, { width: 844, height: 390 }]) {
        if (uiOnly && ![1440, 320].includes(viewport.width)) continue;
        const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce', serviceWorkers: 'block' });
        const page = await context.newPage();
        try {
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.route('**/*', route => {
          const url = new URL(route.request().url());
          if (url.pathname === '/public/icon.json') {
            return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
          }
          if (url.origin !== origin || /^\/(api|user|device|dev)\//.test(url.pathname)) {
            return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
          }
          return route.continue();
        });
        await page.addInitScript(theme => {
          window.__BLINKER_DEMO__ = true;
          localStorage.setItem('blinker.viewMode', '3d');
          localStorage.setItem('blinker.appearance.theme', theme);
        }, fixture === 'sample' ? 'classic' : 'glass-ios26');
        await page.goto(`${origin}/view/home?ngsw-bypass=true`);
        if (fixture === 'glb') { await seedGlb(page, cameraOnly ? 20 : 0); await page.reload(); }
        await page.waitForSelector('.space-banner-three.ready canvas', { timeout: 60000 });
        await page.waitForSelector('deviceblock', { timeout: 30000 });
        await page.waitForTimeout(800);
        if (cameraOnly) {
          const camera = await checkCameraPanel(page, `camera-${viewport.width}`);
          assert.deepEqual(errors, []);
          results.push({ fixture, viewport, camera });
          console.log(`PASS: camera panel and fullscreen ${viewport.width}`);
          continue;
        }
        if (uiOnly) {
          await pixels(page);
          await checkHeaderAndEditor(page, `${fixture}-${viewport.width}`);
          assert.deepEqual(errors, []);
          results.push({ fixture, viewport, headerSchemes: ['light', 'dark'], editorEntry: 'pass' });
          console.log(`PASS: header and editor entry ${fixture} ${viewport.width}`);
          continue;
        }
        await page.evaluate(() => {
          window.__qaCanvas = document.querySelector('.space-banner-three canvas');
          window.__qaList = document.querySelector('deviceblock-zone');
        });
        const initial = await pixels(page);
        const banner = page.locator('.space-banner');
        const beforeBounds = await banner.boundingBox();
        // A real orbit gesture must change pixels, but must not open another page.
        await page.mouse.move(beforeBounds.x + beforeBounds.width * 0.45, beforeBounds.y + beforeBounds.height * 0.45);
        await page.mouse.down();
        await page.mouse.move(beforeBounds.x + beforeBounds.width * 0.49, beforeBounds.y + beforeBounds.height * 0.45, { steps: 12 });
        await page.mouse.up();
        await page.waitForTimeout(1200);
        assert.equal(await page.locator('.model-expanded').count(), 0, 'orbit must not expand the scene');
        const beforeCamera = await settleOrbit(page);
        const rotated = await pixels(page);
        assert.ok(difference(initial, rotated) > 0.1, 'orbit must move the rendered scene');
        await page.screenshot({ path: path.join(output, `${fixture}-${viewport.width}-compact.png`) });
        await banner.click();
        await page.waitForSelector('.model-expanded');
        await page.waitForTimeout(500);
        const expanded = await pixels(page);
        const expandedCamera = await settleOrbit(page);
        assert.ok(expandedCamera.extent < 1, `Model is cropped: ${expandedCamera.extent}`);
        const expandedBounds = await banner.boundingBox();
        assert.ok(expandedBounds.height > beforeBounds.height * 1.5, 'model host must grow');
        assert.equal(new URL(page.url()).pathname, '/view/home');
        assert.equal(await page.locator('#home-device-list').isVisible(), false);
        assert.equal(await page.locator('page-floorplan-3d').count(), 0, 'no editor may be created');
        assert.ok(await page.evaluate(() => window.__qaCanvas === document.querySelector('.space-banner-three canvas')));
        await page.screenshot({ path: path.join(output, `${fixture}-${viewport.width}-expanded.png`) });
        const listButton = page.locator('.space-view-toolbar button');
        const buttonBounds = await listButton.boundingBox();
        const appBounds = await page.locator('ion-app').boundingBox();
        assert.ok(buttonBounds.x >= appBounds.x && buttonBounds.y >= appBounds.y
          && buttonBounds.y + buttonBounds.height <= appBounds.y + appBounds.height + 1);
        await listButton.click();
        await page.waitForTimeout(500);
        const restored = await pixels(page);
        const afterCamera = await settleOrbit(page);
        await page.screenshot({ path: path.join(output, `${fixture}-${viewport.width}-restored.png`) });
        console.log(JSON.stringify({ fixture, viewport, beforeCamera, afterCamera, difference: difference(rotated, restored) }));
        assert.ok(difference(rotated, restored) < 1, 'camera/orbit/zoom must survive expand-collapse');
        assert.ok(await page.evaluate(() => window.__qaList === document.querySelector('deviceblock-zone')));
        assert.equal(await page.locator('#home-device-list').isVisible(), true);
        for (let i = 0; i < 4; i++) await listButton.click();
        assert.equal(await page.locator('.space-banner-three canvas').count(), 1);
        assert.ok(await page.evaluate(() => window.__qaCanvas === document.querySelector('.space-banner-three canvas')));
        assert.equal(await page.locator('.model-expanded').count(), 0);
        // Returning to the list retains operable controls, without touching hardware.
        const device = page.locator('deviceblock').first();
        assert.ok((await device.boundingBox()).width <= beforeBounds.width);
        assert.deepEqual(errors, []);
        results.push({ fixture, viewport, colors: [initial.colors, expanded.colors],
          modelExtent: expandedCamera.extent, restoredDifference: difference(rotated, restored) });
        } catch (error) {
          results.push({ fixture, viewport, error: error.message });
          console.error(`${fixture} ${viewport.width}: ${error.message}`);
          console.error(await page.locator('body').innerText().catch(() => page.url()));
          await page.screenshot({ path: path.join(output, `${fixture}-${viewport.width}-failure.png`) }).catch(() => {});
        } finally { await context.close(); }
      }
    }
    fs.writeFileSync(path.join(output, cameraOnly ? 'camera-panel-results.json'
      : uiOnly ? 'header-settings-results.json' : 'results.json'), JSON.stringify(results, null, 2));
    console.log(JSON.stringify(results, null, 2));
    assert.equal(results.filter(result => result.error).length, 0, 'Browser regression failures');
  } finally { await browser.close(); server.close(); }
}
main().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
