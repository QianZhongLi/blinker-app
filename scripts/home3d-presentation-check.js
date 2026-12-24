'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const THREE = require('three');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
function load(file, dependencies = {}) {
  const context = { exports: {}, Map, Date, performance, setTimeout, clearTimeout, TextDecoder,
    require: name => dependencies[name] || {} };
  vm.runInNewContext(ts.transpileModule(read(file), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, experimentalDecorators: true
  } }).outputText, context);
  return context.exports;
}
const rendering = load('src/app/core/functions/spatial-3d-rendering.ts');
const decorator = () => () => {};
const { ViewHomePage } = load('src/app/view/home/view-home.page.ts', {
  '@angular/core': { Component: decorator, Input: decorator, ViewChild: decorator },
  'src/app/core/functions/spatial-3d-rendering': rendering
});
const routes = [];
const view = { viewMode: '3d' };
const page = new ViewHomePage({}, { navigate: route => routes.push(route[0]) }, {}, view, {}, {}, {}, {});
for (const method of ['initHome3dBanner', 'destroyHome3dBanner', 'refreshSpaceBanner']) {
  page[method] = () => assert.fail(`In-place expansion must not call ${method}`);
}
assert.equal(page.isHome3dExpanded, false);
page.openSpaceView();
assert.equal(page.isHome3dExpanded, true);
page.openSpaceView();
assert.equal(page.isHome3dExpanded, true, 'a tap inside the expanded scene must not collapse it');
page.toggleHomeDeviceList();
assert.equal(page.isHome3dExpanded, false);
for (let i = 0; i < 20; i++) page.toggleHomeDeviceList();
assert.equal(page.isHome3dExpanded, false);
assert.equal(routes.length, 0, '3D expansion must not route to a new renderer');
let prevented = false;
page.onSpaceBannerKeydown({ key: 'Enter', preventDefault() { prevented = true; } });
assert.ok(prevented && page.isHome3dExpanded);
page.onSpaceBannerKeydown({ key: 'Escape', preventDefault() {} });
assert.equal(page.isHome3dExpanded, false);
page.suppressBannerClickUntil = Date.now() + 5000;
page.onSpaceBannerClick({ preventDefault() {}, stopPropagation() {} });
assert.equal(page.isHome3dExpanded, false, 'orbit/zoom gestures must not expand the scene');
view.viewMode = '2d'; page.openSpaceView();
view.viewMode = 'gis'; page.openSpaceView();
assert.deepEqual(routes, ['/home-2d', '/view/gis']);
assert.equal(page.isHome3dExpanded, false);

const camera = new THREE.PerspectiveCamera(34, 1, 0.01, 500);
camera.position.set(8, 10, 11);
camera.lookAt(new THREE.Vector3(0, 1, 0));
camera.updateMatrixWorld();
const pose = [...camera.position.toArray(), ...camera.quaternion.toArray()];
const projectedSize = (width, height) => {
  camera.aspect = width / height;
  camera.fov = rendering.spatialViewportFov(34, width, height);
  camera.updateProjectionMatrix();
  const left = new THREE.Vector3(-2, 1, 0).project(camera);
  const right = new THREE.Vector3(2, 1, 0).project(camera);
  return Math.abs(left.x - right.x) * width / 2;
};
const small = projectedSize(430, 190);
const large = projectedSize(430, 780);
assert.ok(Math.abs(large / small - 430 / 190) < 1e-8, 'model grows with available short edge');
assert.ok(Math.abs(projectedSize(430, 190) - small) < 1e-8, 'collapse must have no zoom drift');
assert.deepEqual([...camera.position.toArray(), ...camera.quaternion.toArray()], pose);
for (const [width, height] of [[320, 600], [390, 740], [800, 250], [0, 0]]) {
  const fov = rendering.spatialViewportFov(34, width, height);
  assert.ok(Number.isFinite(fov) && fov > 0 && fov < 180);
}
const sample = rendering.createSpatialSampleCorners();
assert.equal(sample.length, 8);
sample[0].x = -999;
assert.equal(rendering.createSpatialSampleCorners()[0].x, 120, 'sample edits must not mutate another scene');

const html = read('src/app/view/home/view-home.page.html');
assert.equal((html.match(/#home3dHost/g) || []).length, 1, 'only one renderer host');
assert.ok(html.includes('[hidden]="isHome3dExpanded"'), 'keep the device list mounted, including its scroll state');
assert.ok(html.includes('aria-controls="home-device-list"'), 'bottom list toggle must identify its target');
assert.ok(!html.includes('/floorplan-3d'), 'editing must remain separate from home viewing');
console.log('PASS: in-place 3D expansion, gestures, keyboard, list retention, camera framing, shared sample');

async function checkStorageProtection() {
  const { Floorplan3dPage } = load('src/app/sections/settings/floorplan-3d.ts', {
    '@angular/core': { Component: decorator, ViewChild: decorator, HostBinding: decorator, HostListener: decorator }, three: THREE
  });
  const layout = Object.create(Floorplan3dPage.prototype);
  let layoutUpdates = 0;
  Object.assign(layout, {
    compactLayout: true, narrowLayout: true, hostElement: { nativeElement: { clientWidth: 430 } },
    ngZone: { run: action => { layoutUpdates++; action(); } }
  });
  for (const [width, compact, narrow] of [[430, true, true], [320, true, true], [560, true, true],
    [561, true, false], [720, true, false], [721, false, false], [1200, false, false], [430, true, true]]) {
    layout.hostElement.nativeElement.clientWidth = width;
    layout.updatePageLayout();
    assert.equal(layout.compactLayout, compact);
    assert.equal(layout.narrowLayout, narrow);
  }
  assert.equal(layoutUpdates, 3, 'resizes within a layout band must not trigger repeated UI updates');
  layout.hostElement.nativeElement.clientWidth = 0;
  layout.updatePageLayout();
  assert.equal(layoutUpdates, 3, 'cached hidden pages must not change layout');
  let exited = 0;
  layout.exitCameraTourFullscreen = async () => { exited++; };
  layout.tourFullscreenActive = false;
  layout.onTourEscape();
  layout.tourFullscreenActive = true;
  layout.onTourEscape();
  await layout.back();
  assert.equal(exited, 2, 'Escape and back must exit the preview without routing away');
  const notices = [];
  layout.noticeService = { showToast: message => notices.push(message) };
  layout.cameraPath = [];
  await layout.playCameraTourFullscreen();
  layout.cameraPath = [{}, {}];
  await layout.playCameraTourFullscreen();
  assert.equal(notices.length, 2, 'fullscreen requires a complete path and a ready model');
  console.log('PASS: page-width breakpoints, fullscreen readiness, Escape and back');
  function editor() {
    const value = Object.create(Floorplan3dPage.prototype);
    Object.assign(value, {
      storageReadFailed: false, editUnlocked: true, notices: [],
      readStoredPlan: async () => null, readStoredGlb: async () => null,
      deleteStoredGlb: () => assert.fail('A read error must never delete a model'),
      openDatabase: () => assert.fail('Failed restores must not write back defaults'),
      writeStoredPlan: () => assert.fail('Failed restores must not save a default plan'),
      writeStoredGlb: () => assert.fail('Failed restores must not save a replacement model')
    });
    value.noticeService = { showToast: message => value.notices.push(message) };
    return value;
  }
  for (const failure of ['outline-read', 'glb-read', 'glb-corrupt', 'layout-read']) {
    const value = editor();
    if (failure === 'outline-read') value.readStoredPlan = async () => { throw new Error('Read failed'); };
    if (failure === 'glb-read') value.readStoredGlb = async () => { throw new Error('Read failed'); };
    if (failure === 'glb-corrupt') value.readStoredGlb = async () => ({ buffer: new ArrayBuffer(4) });
    if (failure === 'layout-read') {
      value.openDatabase = async () => { throw new Error('Read failed'); };
      await value.restoreDeviceLayout();
      value.openDatabase = () => assert.fail('Failed layout restore must not open a write transaction');
    } else await value.restorePlan();
    assert.equal(value.storageReadFailed, true, failure);
    await value.persistCurrentSpaceSilently();
    await value.writeStoredDeviceLayout();
    await value.savePlan();
    value.captureHomeBannerPreview();
    assert.equal(value.editUnlocked, true, 'failed save must keep editing unlocked');
    assert.ok(value.notices.length > 0);
  }
  const empty = editor();
  await empty.restorePlan();
  assert.equal(empty.storageReadFailed, false, 'missing data on first use is not an error');
  if (process.env.BLINKER_SPATIAL_BACKUP_FILE) {
    const backup = JSON.parse(fs.readFileSync(process.env.BLINKER_SPATIAL_BACKUP_FILE, 'utf8'));
    let validated = 0;
    for (const record of backup.records.filter(item => item.bufferBase64)) {
      const buffer = Uint8Array.from(Buffer.from(record.bufferBase64, 'base64')).buffer;
      const value = editor();
      value.readStoredGlb = async () => ({ ...record, buffer });
      await value.restorePlan();
      assert.equal(value.storageReadFailed, false, `Cannot restore ${record.name}`);
      assert.equal(value.glbBuffer.byteLength, record.byteLength);
      assert.equal(value.glbModelName, record.name);
      validated++;
    }
    assert.ok(validated > 0);
    console.log(`PASS: ${validated} recovered GLB records validate and restore`);
  }
  console.log('PASS: read errors preserve models, layouts, camera paths, previews and editable state');
}
checkStorageProtection().catch(error => { console.error(error); process.exitCode = 1; });
