'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const root = path.resolve(process.argv[2] || path.resolve(__dirname, '..', '..', 'dist'));
const compressibleExtensions = new Set([
  '.css', '.html', '.js', '.json', '.svg', '.txt', '.webmanifest', '.xml'
]);
const minimumBytes = 1024;

if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
  throw new Error(`PWA build directory does not exist: ${root}`);
}

let sourceBytes = 0;
let gzipBytes = 0;
let writtenFiles = 0;
let skippedFiles = 0;

function visit(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const sourcePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      visit(sourcePath);
      continue;
    }
    if (!entry.isFile() || entry.name.endsWith('.gz')) continue;

    const extension = path.extname(entry.name).toLowerCase();
    const sourceStat = fs.statSync(sourcePath);
    if (!compressibleExtensions.has(extension) || sourceStat.size < minimumBytes) {
      skippedFiles += 1;
      continue;
    }

    const gzipPath = `${sourcePath}.gz`;
    if (fs.existsSync(gzipPath)) {
      const gzipStat = fs.statSync(gzipPath);
      if (gzipStat.mtimeMs + 1 >= sourceStat.mtimeMs && gzipStat.size < sourceStat.size) {
        sourceBytes += sourceStat.size;
        gzipBytes += gzipStat.size;
        skippedFiles += 1;
        continue;
      }
    }

    const compressed = zlib.gzipSync(fs.readFileSync(sourcePath), { level: 9 });
    if (compressed.length >= sourceStat.size) {
      fs.rmSync(gzipPath, { force: true });
      skippedFiles += 1;
      continue;
    }

    fs.writeFileSync(gzipPath, compressed);
    const sourceTime = sourceStat.mtime;
    fs.utimesSync(gzipPath, sourceTime, sourceTime);
    sourceBytes += sourceStat.size;
    gzipBytes += compressed.length;
    writtenFiles += 1;
  }
}

visit(root);

const savedPercent = sourceBytes > 0
  ? ((1 - gzipBytes / sourceBytes) * 100).toFixed(1)
  : '0.0';
console.log(
  `Precompressed ${writtenFiles} PWA files in ${root}; `
  + `${sourceBytes} -> ${gzipBytes} bytes (${savedPercent}% saved), ${skippedFiles} skipped.`
);
