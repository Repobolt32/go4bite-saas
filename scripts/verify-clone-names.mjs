#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();

console.log('--- go4bite Clone Rename Verification ---');

// 1. package.json
const pkgPath = path.join(root, 'package.json');
let pkg;
try {
  pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
} catch (e) {
  console.error('❌ Failed to read package.json:', e.message);
  process.exit(1);
}

const pkgName = pkg.name || '';
const appId = pkg.build?.appId || '';
const productName = pkg.build?.productName || '';

console.log(`• package.json name:          "${pkgName}"`);
console.log(`• Electron build.appId:       "${appId}"`);
console.log(`• Electron build.productName: "${productName}"`);

// 2. Android strings.xml
const stringsPath = path.join(root, 'android/app/src/main/res/values/strings.xml');
let appName = null;
if (fs.existsSync(stringsPath)) {
  const content = fs.readFileSync(stringsPath, 'utf8');
  const match = content.match(/<string name="app_name">(.*?)<\/string>/);
  appName = match ? match[1] : null;
  console.log(`• Android strings.xml app_name: "${appName ?? 'NOT FOUND'}"`);
} else {
  console.log('• Android strings.xml: (not found / skipped)');
}

// 3. Validation summary
const isTemplateDefault = pkgName === 'Resto' || appId === 'com.Resto.dashboard' || appName === 'Resto Rider';

// 4. .env sanity (onboarding pipeline, spec §7)
const envPath = path.join(root, '.env');
let envProblems = [];
if (fs.existsSync(envPath)) {
  const env = Object.fromEntries(
    fs.readFileSync(envPath, 'utf8').split(/\r?\n/)
      .filter(l => l.includes('=') && !l.trimStart().startsWith('#'))
      .map(l => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
  );
  const need = ['NEXT_PUBLIC_RESTO_NAME', 'NEXT_PUBLIC_RESTO_ID', 'NEXT_PUBLIC_RESTO_LAT', 'NEXT_PUBLIC_RESTO_LNG', 'ADMIN_PASSWORD', 'NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SECRET_KEY'];
  for (const k of need) if (!env[k] || /your-|<RESTO|admin-password-here/.test(env[k])) envProblems.push(`${k} missing or placeholder`);
  if (env.NEXT_PUBLIC_RESTO_ID && !/^[a-z0-9-]{3,40}$/.test(env.NEXT_PUBLIC_RESTO_ID)) envProblems.push('NEXT_PUBLIC_RESTO_ID not slug-shaped');
  if (env.NEXT_PUBLIC_RESTO_NAME && env.NEXT_PUBLIC_RESTO_NAME !== pkgName) { /* informational only */ }
  console.log(`• .env: ${envProblems.length ? '❌ ' + envProblems.join('; ') : 'OK'}`);
} else {
  envProblems.push('.env not found');
}

const failed = envProblems.length > 0;
if (process.env.STRICT_CLONE_CHECK === 'true' && (isTemplateDefault || failed)) {
  console.error('\n❌ STRICT_CLONE_CHECK failed:', failed ? envProblems.join('; ') : 'template defaults detected');
  process.exit(1);
}

console.log('\n✅ Clone target names inspected successfully.');
if (isTemplateDefault) {
  console.log('ℹ️  Current state: Template defaults active. Customize before publishing production clone (see docs/archive/DEPLOY-CHECKLIST.md).');
} else {
  console.log('ℹ️  Current state: Custom clone names configured.');
}
