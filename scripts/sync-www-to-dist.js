const fs = require('fs');
const path = require('path');

const appDir = path.resolve(__dirname, '..');
const srcDir = path.join(appDir, 'www');
const outerDir = path.resolve(appDir, '..');
const distDir = path.join(outerDir, 'dist');

function assertInside(child, parent, label) {
  const relative = path.relative(parent, child);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`${label} is outside expected directory: ${child}`);
  }
}

function removePath(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch (error) {
    console.warn(`Skip removing locked path: ${target} (${error.code || error.message})`);
  }
}

function syncRecursive(src, dst) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });

    const sourceNames = new Set(fs.readdirSync(src));
    for (const name of fs.readdirSync(dst)) {
      if (!sourceNames.has(name)) {
        removePath(path.join(dst, name));
      }
    }

    for (const name of fs.readdirSync(src)) {
      syncRecursive(path.join(src, name), path.join(dst, name));
    }
    return;
  }

  if (fs.existsSync(dst) && fs.statSync(dst).isDirectory()) {
    removePath(dst);
  }
  fs.copyFileSync(src, dst);
}

if (!fs.existsSync(srcDir)) {
  throw new Error(`Build output not found: ${srcDir}`);
}

assertInside(srcDir, appDir, 'www');
assertInside(distDir, outerDir, 'dist');

fs.mkdirSync(distDir, { recursive: true });
syncRecursive(srcDir, distDir);

console.log(`Synced ${srcDir} -> ${distDir}`);
