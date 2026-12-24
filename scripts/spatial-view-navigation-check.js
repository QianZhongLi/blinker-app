const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = relativePath => fs.readFileSync(path.join(root, relativePath), 'utf8');
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const settings = read('src/app/sections/settings/settings.html');
const settingsTs = read('src/app/sections/settings/settings.ts');
const viewService = read('src/app/core/services/view.service.ts');
const homeHtml = read('src/app/view/home/view-home.page.html');
const homeTs = read('src/app/view/home/view-home.page.ts');
const gisHtml = read('src/app/view/gis/view-gis.page.html');
const gisTs = read('src/app/view/gis/view-gis.page.ts');
const geolocation = read('src/app/core/services/geolocation.service.ts');
const spatialAssetStore = read('src/app/core/services/spatial-asset-store.service.ts');
const productionEnvironment = read('src/environments/environment.prod.ts');
const directives = read('src/app/core/directives/directives.module.ts');

const labels = ['常规', '2D', '3D', '地图'];
let previousIndex = -1;
for (const label of labels) {
  const index = settings.indexOf(`>${label}</button>`);
  assert(index > previousIndex, `missing or misordered home view option: ${label}`);
  previousIndex = index;
}

assert(settings.includes('class="spatial-source-panel"'), 'contextual spatial source panel is missing');
assert(settings.includes('[routerLink]="[\'/floorplan-3d\']"'), 'settings 3D editor entry is missing');
assert(settings.includes("{ edit: '1', return: '/settings' }"), '3D editor must unlock explicitly and return to settings');
assert(settings.includes('[attr.aria-expanded]="spatialConfigExpanded"'), 'spatial source panel cannot collapse');
assert(settings.includes('*ngSwitchCase="\'2d\'"'), '2D image source controls are missing');
assert(settings.includes('*ngSwitchCase="\'3d\'"'), '3D model source controls are missing');
assert(settings.includes('accept=".glb,model/gltf-binary"'), 'settings GLB picker is missing');
assert(settings.includes('*ngSwitchCase="\'gis\'"'), 'map source controls are missing');
assert(settings.includes('[(ngModel)]="amapApiUrl"'), 'settings map API address is missing');
assert(settings.includes('[(ngModel)]="amapKey"'), 'settings map API Key is missing');
assert(settings.includes('[(ngModel)]="amapSecurityKey"'), 'settings map security key is missing');
assert(settings.includes("amapKeyVisible ? 'text' : 'password'"), 'settings API Key is not masked by default');
assert(settings.includes("amapSecurityKeyVisible ? 'text' : 'password'"), 'settings security key is not masked by default');
assert(settingsTs.includes("this.viewService.setViewMode(mode, false)"), 'settings view selection still navigates away');
assert(settingsTs.includes('this.spatialAssetStore.importGlb(storageId, file)'), 'settings GLB import does not share 3D storage');
assert(spatialAssetStore.includes("indexedDB.open('blinker-floorplan', 1)"), 'settings GLB import uses the wrong database');

assert(/mode === 'gis' \|\| mode === '2d' \|\| mode === '3d'/.test(viewService), '2D view mode is not restored');
assert(!/mode === '2d'[\s\S]{0,140}setItem\('blinker\.viewMode', '3d'\)/.test(viewService), '2D is still force-migrated to 3D');
assert(homeHtml.includes("viewService.viewMode==='2d'\" class=\"space-banner-image space-banner-2d"), 'home 2D background banner is missing');
assert(homeTs.includes("return '平面';"), '2D banner is not named 平面');
assert(homeTs.includes("this.router.navigate(['/home-2d'])"), '2D banner does not open the full-screen plane view');

assert(gisHtml.includes('(click)="back()"'), 'map page has no explicit home back action');
assert(gisHtml.includes('[(ngModel)]="amapApiUrl"'), 'map API address input is missing');
assert(gisHtml.includes('[(ngModel)]="amapKey"'), 'map API Key input is missing');
assert(gisHtml.includes('[(ngModel)]="amapSecurityKey"'), 'map security key input is missing');
assert(gisHtml.includes("apiKeyVisible ? 'text' : 'password'"), 'map API Key is not masked by default');
assert(gisHtml.includes("securityKeyVisible ? 'text' : 'password'"), 'map security key is not masked by default');
for (const option of ['dragging: true', 'scrollWheelZoom: true', 'touchZoom: true']) {
  assert(gisTs.includes(option), `map interaction option is missing: ${option}`);
}
assert(geolocation.includes("'blinker.map.amapConfig'"), 'local map configuration persistence is missing');
assert(geolocation.includes('script.src = this.amapApiUrl'), 'configured map API address is not used by the loader');
assert(geolocation.includes('securityKey: this.amapSecurityKey'), 'map security key is not exposed to the settings page');
assert(geolocation.includes('nextSecurityKey'), 'map security key is not persisted');
for (const key of ['amapApiUrl', 'amapKey', 'amapSecurityKey']) {
  assert(new RegExp(`${key}:\\s*''`).test(productionEnvironment), `production ${key} must be blank`);
}

assert(directives.includes('HorizontalScrollDirective'), 'shared horizontal scroll directive is not exported');
for (const relativePath of [
  'src/app/sections/settings/floorplan-3d.html',
  'src/app/sections/settings/home-background-picker.html',
  'src/app/view/home/components/room-list/room-list.html',
  'src/app/device/layouter2/widgets/widget-chart/widget-chart.html',
  'src/app/device/layouter2/background/background.component.html',
  'src/app/core/components/b-actcmd-list/b-actcmd-list.component.html',
  'src/app/device/layouter2/widget-buttonlist/widget-buttonlist.html'
]) {
  assert(read(relativePath).includes('horizontalScroll'), `desktop horizontal scrolling is missing: ${relativePath}`);
}

console.log('Spatial view navigation and horizontal scrolling checks passed.');
require('./home3d-presentation-check');
