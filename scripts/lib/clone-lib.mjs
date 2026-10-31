import crypto from 'node:crypto';

const SLUG_RE = /^[a-z0-9-]{3,40}$/;
const SKIP = new Set(['node_modules', '.next', '.git', 'release', 'onboarding', 'coverage', '.chrome-profile', '.planning', 'redirect-app']);

export function slugify(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

export function assertSlug(slug) {
  if (!SLUG_RE.test(slug)) throw new Error(`Invalid slug "${slug}" (expected ^[a-z0-9-]{3,40}$)`);
  return slug;
}

export function shouldSkipCopy(entryName) {
  return SKIP.has(entryName);
}

function xmlEscape(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function renamePackageJson(pkg, slug, restoName) {
  const out = JSON.parse(JSON.stringify(pkg));
  out.name = `go4bite-${slug}`;
  if (out.build) {
    out.build.appId = `com.${slug.replace(/-/g, '')}.dashboard`;
    out.build.productName = `${restoName} Dashboard`;
  }
  return out;
}

export function renameElectronPackage(pkg, slug) {
  const out = JSON.parse(JSON.stringify(pkg));
  out.name = `${slug}-dashboard`;
  return out;
}

export function renameStringsXml(xml, riderLabel) {
  const esc = xmlEscape(riderLabel);
  return xml
    .replace(/(<string name="app_name">)(.*?)(<\/string>)/, `$1${esc}$3`)
    .replace(/(<string name="title_activity_main">)(.*?)(<\/string>)/, `$1${esc}$3`);
}

function setLine(lines, key, value) {
  const idx = lines.findIndex(l => l.trimStart().startsWith(`${key}=`));
  const line = `${key}=${value}`;
  if (idx >= 0) lines[idx] = line;
  else lines.push(line);
}

export function composeCloneEnv(baseContent, input, generated) {
  const lines = String(baseContent).split(/\r?\n/);
  const host = input.deployUrl ? input.deployUrl.replace(/^https?:\/\//, '').replace(/\/$/, '') : '';
  setLine(lines, 'NEXT_PUBLIC_RESTO_NAME', input.name);
  setLine(lines, 'NEXT_PUBLIC_RESTO_TAGLINE', input.tagline);
  setLine(lines, 'NEXT_PUBLIC_RESTO_CITY', input.city);
  setLine(lines, 'NEXT_PUBLIC_RESTO_PHONE', input.phone);
  setLine(lines, 'NEXT_PUBLIC_RESTO_LAT', String(input.lat));
  setLine(lines, 'NEXT_PUBLIC_RESTO_LNG', String(input.lng));
  setLine(lines, 'NEXT_PUBLIC_RESTO_ID', input.slug);
  setLine(lines, 'NEXT_PUBLIC_ALLOWED_ORIGINS', host);
  setLine(lines, 'ADMIN_PASSWORD', input.adminPassword);
  setLine(lines, 'NEXT_PUBLIC_SUPABASE_URL', input.supabaseUrl);
  setLine(lines, 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', input.supabasePublishableKey);
  setLine(lines, 'SUPABASE_SECRET_KEY', input.supabaseSecretKey);
  setLine(lines, 'JWT_SECRET', generated.jwtSecret);
  setLine(lines, 'CRON_SECRET', generated.cronSecret);
  setLine(lines, 'NEXT_PUBLIC_ENABLE_COD', input.enableCod === false ? 'false' : 'true');
  setLine(lines, 'CAPACITOR_SERVER_URL', input.deployUrl ?? '');
  setLine(lines, 'NEXT_PUBLIC_CAPACITOR_SERVER_URL', input.deployUrl ?? '');
  setLine(lines, 'ELECTRON_SERVER_URL', input.deployUrl ?? 'http://localhost:3000');
  setLine(lines, 'NEXT_PUBLIC_RAZORPAY_KEY_ID', input.razorpayKeyId ?? '');
  setLine(lines, 'RAZORPAY_KEY_ID', input.razorpayKeyId ?? '');
  setLine(lines, 'RAZORPAY_KEY_SECRET', input.razorpayKeySecret ?? '');
  setLine(lines, 'RAZORPAY_WEBHOOK_SECRET', input.razorpayWebhookSecret ?? '');
  if (input.mapsKey) setLine(lines, 'GOOGLE_MAPS_API_KEY', input.mapsKey);
  setLine(lines, 'NEXT_PUBLIC_GOOGLE_MAPS_API_KEY', input.browserMapsKey ?? '');
  return lines.join('\n');
}

export function randomSecret(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}
