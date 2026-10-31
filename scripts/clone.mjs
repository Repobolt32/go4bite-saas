#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { assertSlug, renamePackageJson, renameElectronPackage, renameStringsXml, composeCloneEnv, shouldSkipCopy, randomSecret } from './lib/clone-lib.mjs';

const [slug, ...rest] = process.argv.slice(2);
const dryRun = rest.includes('--dry-run');
const noInstall = rest.includes('--no-install');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

if (!slug) { console.error('Usage: npm run clone -- <slug> [--dry-run] [--no-install]'); process.exit(1); }
assertSlug(slug);

const jsonPath = path.join(root, 'onboarding', `${slug}.json`);
if (!fs.existsSync(jsonPath)) {
  console.error(`❌ onboarding/${slug}.json not found — run http://localhost:3000/setup first.`);
  process.exit(1);
}
const input = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));

const dest = path.resolve(root, '..', `go4bite-${slug}`);
if (fs.existsSync(dest)) { console.error(`❌ ${dest} already exists — remove it or pick another slug.`); process.exit(1); }

console.log(`--- Clone: ${input.name} → ${dest}`);

if (dryRun) {
  console.log('[dry-run] would copy tree, rewrite package.json / electron/package.json / strings.xml, write .env, npm install, verify');
  process.exit(0);
}

// 1. copy tree
fs.cpSync(root, dest, {
  recursive: true,
  filter: (src) => {
    const rel = path.relative(root, src);
    if (!rel) return true;
    const first = rel.split(path.sep)[0];
    if (first && shouldSkipCopy(first)) return false;
    if (rel.startsWith('android' + path.sep + '.gradle') || rel.startsWith('android' + path.sep + 'app' + path.sep + 'build')) return false;
    if (path.basename(src).startsWith('.env')) return false; // .env is composed below
    return true;
  },
});

// 2. brand renames
const pkgPath = path.join(dest, 'package.json');
fs.writeFileSync(pkgPath, JSON.stringify(renamePackageJson(JSON.parse(fs.readFileSync(pkgPath, 'utf8')), slug, input.name), null, 2));

const elPkgPath = path.join(dest, 'electron', 'package.json');
if (fs.existsSync(elPkgPath)) {
  fs.writeFileSync(elPkgPath, JSON.stringify(renameElectronPackage(JSON.parse(fs.readFileSync(elPkgPath, 'utf8')), slug), null, 2));
}

const stringsPath = path.join(dest, 'android', 'app', 'src', 'main', 'res', 'values', 'strings.xml');
if (fs.existsSync(stringsPath)) {
  fs.writeFileSync(stringsPath, renameStringsXml(fs.readFileSync(stringsPath, 'utf8'), `${input.name} Rider`));
}

// 3. compose .env (base = template .env if present, else .env.example)
const baseEnvPath = fs.existsSync(path.join(root, '.env')) ? path.join(root, '.env') : path.join(root, '.env.example');
const env = composeCloneEnv(fs.readFileSync(baseEnvPath, 'utf8'), input, { jwtSecret: randomSecret(), cronSecret: randomSecret(24) });
fs.writeFileSync(path.join(dest, '.env'), env.replace(/\n{3,}/g, '\n\n'), 'utf8');
console.log('• .env written');

// 4. install + verify
if (!noInstall) {
  console.log('• npm install (this is the slow step)…');
  execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install'], { cwd: dest, stdio: 'inherit' });
}
console.log('• verifying clone…');
execFileSync(process.execPath, [path.join(dest, 'scripts', 'verify-clone-names.mjs')], {
  cwd: dest, stdio: 'inherit', env: { ...process.env, STRICT_CLONE_CHECK: 'true' },
});

console.log(`
✅ Clone ready: ${dest}
Next:
  1. cd ${path.relative(process.cwd(), dest) || dest}
  2. npm run dev            # smoke-test /admin + checkout
  3. Deploy to Vercel, set NEXT_PUBLIC_ALLOWED_ORIGINS / CAPACITOR_SERVER_URL / NEXT_PUBLIC_CAPACITOR_SERVER_URL / ELECTRON_SERVER_URL to the deploy URL (already written if you supplied it)
  4. Open the customer link, place a COD test order
`);
