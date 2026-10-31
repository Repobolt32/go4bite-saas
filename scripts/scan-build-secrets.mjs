import fs from 'node:fs';
import path from 'node:path';

const staticDir = path.resolve('.next/static');

if (!fs.existsSync(staticDir)) {
  console.error('Missing .next/static — run `npm run build` before the secret scan.');
  process.exit(1);
}

const SECRET_ENV_VARS = [
  'SUPABASE_SECRET_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'JWT_SECRET',
  'CRON_SECRET',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
  'GOOGLE_MAPS_API_KEY',
  'FCM_PRIVATE_KEY',
  'RESEND_API_KEY',
  'TWILIO_AUTH_TOKEN',
  'TURNSTILE_SECRET',
  'E2E_VERIFICATION_SECRET',
  'SETUP_TOKEN',
  'ADMIN_PASSWORD',
];

const GENERIC_NEEDLES = [
  '-----BEGIN PRIVATE KEY-----',
  '-----BEGIN RSA PRIVATE KEY-----',
  '"type": "service_account"',
];

const needles = [];
for (const name of SECRET_ENV_VARS) {
  const value = process.env[name];
  if (value && value.length >= 8 && !/^<.*>$/.test(value)) {
    needles.push({ label: name, value });
  }
}

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

const findings = [];
for (const file of walk(staticDir)) {
  const content = fs.readFileSync(file, 'utf8');
  for (const needle of needles) {
    if (content.includes(needle.value)) {
      findings.push({ file: path.relative(process.cwd(), file), label: needle.label });
    }
  }
  for (const needle of GENERIC_NEEDLES) {
    if (content.includes(needle)) {
      findings.push({ file: path.relative(process.cwd(), file), label: needle });
    }
  }
}

if (findings.length > 0) {
  console.error('Secret material found in .next/static:');
  for (const finding of findings) {
    console.error(`  ${finding.file} <- ${finding.label}`);
  }
  process.exit(1);
}

console.log(`Scanned ${staticDir} for ${needles.length} secret values and ${GENERIC_NEEDLES.length} generic markers — clean.`);
