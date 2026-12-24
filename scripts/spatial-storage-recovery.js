'use strict';
// Inspect a copy of only the specified APP origins. Never launch Chromium on a live profile.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.BLINKER_PLAYWRIGHT_PATH || 'playwright');
const root = path.resolve(__dirname, '..');
const source = path.join(process.env.APPDATA, 'Codex/web/Codex/Default/Partitions/codex-browser-app/IndexedDB');
const output = path.join(root, 'temp', `spatial-recovery-${Date.now()}`);
const profile = path.join(output, 'inspection-profile');
const origins = ['localhost', '127.0.0.1', '127.0.0.5'];
fs.mkdirSync(path.join(profile, 'Default/IndexedDB'), { recursive: true });
for (const host of origins) {
  for (const suffix of ['leveldb', 'blob']) {
    const name = `http_${host}_8080.indexeddb.${suffix}`;
    if (fs.existsSync(path.join(source, name))) {
      fs.cpSync(path.join(source, name), path.join(profile, 'Default/IndexedDB', name), {
        recursive: true, filter: file => path.basename(file) !== 'LOCK'
      });
    }
  }
}
async function main() {
  const browser = await chromium.launchPersistentContext(profile, {
    channel: 'chrome', headless: true, serviceWorkers: 'block'
  });
  const results = [];
  try {
    await browser.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Local model inspection</title>' }));
    const page = await browser.newPage();
    for (const host of origins) {
      await page.goto(`http://${host}:8080/`);
      const records = await page.evaluate(async () => {
        if (!(await indexedDB.databases()).some(db => db.name === 'blinker-floorplan')) return [];
        return new Promise((resolve, reject) => {
          const open = indexedDB.open('blinker-floorplan');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const req = db.transaction('plans', 'readonly').objectStore('plans').getAll();
            req.onerror = () => { db.close(); reject(req.error); };
            req.onsuccess = () => {
              const values = req.result.map(record => {
                if (!(record.buffer instanceof ArrayBuffer)) return record;
                const bytes = new Uint8Array(record.buffer);
                let binary = '';
                for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
                return { ...record, buffer: undefined, bufferBase64: btoa(binary), byteLength: bytes.length };
              });
              db.close(); resolve(values);
            };
          };
        });
      });
      const summary = records.map(record => ({ id: record.id, name: record.name, bytes: record.byteLength,
        updatedAt: record.updatedAt || record.plan?.updatedAt, placements: record.placements?.length,
        cameraPoints: record.cameraPath?.length, hasSavedCamera: !!record.cameraView }));
      if (records.length) {
        fs.writeFileSync(path.join(output, `${host}-spatial-backup.json`), JSON.stringify({
          format: 'blinker-spatial-backup-v1', origin: `http://${host}:8080`, records
        }));
      }
      results.push({ host, records: summary });
    }
    fs.writeFileSync(path.join(output, 'summary.json'), JSON.stringify(results, null, 2));
    console.log(JSON.stringify({ output, results }, null, 2));
  } finally {
    await browser.close();
    const expected = path.join(output, 'inspection-profile');
    if (profile !== expected || !profile.startsWith(path.join(root, 'temp') + path.sep)) throw new Error('Unexpected temporary profile path');
    fs.rmSync(profile, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
