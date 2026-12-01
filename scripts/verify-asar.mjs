import asar from '@electron/asar';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const asarPath = path.resolve('release/win-unpacked/resources/app.asar');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'asar-verify-'));

try {
  asar.extractAll(asarPath, tmpDir);
  console.log('Extracted to', tmpDir);

  const mainPath = path.join(tmpDir, 'electron', 'main.js');
  const mainContent = fs.readFileSync(mainPath, 'utf8');

  // Check local requires: require('./...')
  const requireRegex = /require\(['"](\.[^'"]+)['"]\)/g;
  let match;
  const requires = [];
  while ((match = requireRegex.exec(mainContent)) !== null) {
    requires.push(match[1]);
  }
  console.log('Local requires found:', requires);

  for (const req of requires) {
    const targetBase = path.resolve(tmpDir, 'electron', req);
    const candidates = [
      targetBase,
      targetBase + '.js',
      targetBase + '.json',
      path.join(targetBase, 'index.js'),
    ];
    const exists = candidates.some((c) => fs.existsSync(c));
    console.log(`Checking require('${req}') -> ${exists ? 'OK' : 'MISSING'}`);
    if (!exists) throw new Error(`Missing module for require('${req}')`);
  }

  // Check loadFile targets
  const splashPath = path.join(tmpDir, 'electron', 'splash.html');
  const bellPath = path.join(tmpDir, 'electron', 'bell.html');
  if (!fs.existsSync(splashPath)) throw new Error('Missing splash.html');
  if (!fs.existsSync(bellPath)) throw new Error('Missing bell.html');
  console.log('splash.html and bell.html both exist OK');

  // Confirm no .env* exists
  const allFiles = asar.listPackage(asarPath);
  const envFiles = allFiles.filter((f) => /\.env/i.test(f));
  console.log('Env files in asar count:', envFiles.length);
  if (envFiles.length > 0) throw new Error(`Found .env files in asar: ${envFiles.join(', ')}`);

  console.log('ALL ASAR VERIFICATIONS PASSED');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

