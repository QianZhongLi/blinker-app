'use strict';

const fs = require('fs');
const path = require('path');

const appDir = path.resolve(__dirname, '..');
const srcDir = path.join(appDir, 'www');
const outerDir = path.resolve(appDir, '..');
const distDir = path.join(outerDir, 'dist');
const stageDir = path.join(outerDir, `.dist-next-${process.pid}-${Date.now()}`);
const previousDir = path.join(outerDir, `.dist-previous-${process.pid}-${Date.now()}`);
const retryableRenameErrors = new Set(['EACCES', 'EBUSY', 'ENOTEMPTY', 'EPERM']);

function assertInside(child, parent, label) {
  const relative = path.relative(parent, child);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`${label} is outside expected directory: ${child}`);
  }
}

function wait(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function renameWithRetry(source, destination, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      fs.renameSync(source, destination);
      return;
    } catch (error) {
      if (!retryableRenameErrors.has(error.code) || Date.now() >= deadline) throw error;
      wait(50);
    }
  }
}

function removePath(target, strict = false) {
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  } catch (error) {
    if (strict) throw error;
    console.warn(`Deferred cleanup for locked path: ${target} (${error.code || error.message})`);
  }
}

function cleanAbandonedDeployments() {
  for (const name of fs.readdirSync(outerDir)) {
    if (!/^\.dist-(?:next|previous)-/.test(name)) continue;
    const target = path.join(outerDir, name);
    const ageMs = Date.now() - fs.statSync(target).mtimeMs;
    if (ageMs >= 60 * 60 * 1000) removePath(target);
  }
}

if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
  throw new Error(`Build output not found: ${srcDir}`);
}

assertInside(srcDir, appDir, 'www');
assertInside(distDir, outerDir, 'dist');
assertInside(stageDir, outerDir, 'staging directory');
assertInside(previousDir, outerDir, 'previous directory');

cleanAbandonedDeployments();
fs.cpSync(srcDir, stageDir, { recursive: true, force: true, errorOnExist: false });

let previousMoved = false;
try {
  if (fs.existsSync(distDir)) {
    renameWithRetry(distDir, previousDir);
    previousMoved = true;
  }
  renameWithRetry(stageDir, distDir);
} catch (error) {
  removePath(stageDir);
  if (previousMoved && !fs.existsSync(distDir) && fs.existsSync(previousDir)) {
    renameWithRetry(previousDir, distDir);
  }
  throw error;
}

if (previousMoved) removePath(previousDir);
console.log(`Atomically deployed ${srcDir} -> ${distDir}`);
