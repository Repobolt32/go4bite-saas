import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const EXPIRY_MARGIN_MS = 60_000;

interface AdcFile {
  type?: string;
  client_id?: string;
  client_secret?: string;
  refresh_token?: string;
  quota_project_id?: string;
}

let cachedToken: { value: string; expiresAt: number } | null = null;

export function isVertexConfigured(): boolean {
  const flag = (process.env.GOOGLE_GENAI_USE_VERTEXAI || '').toLowerCase();
  return flag === 'true' || flag === '1';
}

export function resolveAdcPath(): string | null {
  const explicit = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (explicit) return existsSync(explicit) ? explicit : null;

  const candidates = [
    process.env.APPDATA && path.join(process.env.APPDATA, 'gcloud', 'application_default_credentials.json'),
    path.join(homedir(), '.config', 'gcloud', 'application_default_credentials.json'),
  ].filter((p): p is string => Boolean(p));
  return candidates.find((p) => existsSync(p)) ?? null;
}

function readAdc(): AdcFile {
  const file = resolveAdcPath();
  if (!file) {
    throw new Error('No gcloud Application Default Credentials found. Run: gcloud auth application-default login');
  }
  try {
    return JSON.parse(readFileSync(/*turbopackIgnore: true*/ file, 'utf8')) as AdcFile;
  } catch {
    throw new Error(`Could not read Application Default Credentials at ${file}.`);
  }
}

export function getVertexProjectId(): string | null {
  const explicit = process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT;
  if (explicit) return explicit;
  try {
    return readAdc().quota_project_id ?? null;
  } catch {
    return null;
  }
}

export function resetVertexTokenCache(): void {
  cachedToken = null;
}

async function refreshAccessToken(adc: AdcFile): Promise<{ value: string; expiresAt: number }> {
  if (!adc.refresh_token || !adc.client_id || !adc.client_secret) {
    throw new Error('Application Default Credentials are not an authorized user. Run: gcloud auth application-default login');
  }
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: adc.refresh_token,
      client_id: adc.client_id,
      client_secret: adc.client_secret,
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Google token refresh failed (${res.status}): ${detail.slice(0, 200)}`);
  }
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) throw new Error('Google token refresh returned no access token.');
  return {
    value: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  };
}

export interface VertexAuth {
  token: string;
  project: string;
  location: string;
}

export async function resolveVertexAuth(): Promise<VertexAuth> {
  const project = getVertexProjectId();
  if (!project) throw new Error('GOOGLE_CLOUD_PROJECT is not set and no quota project exists in ADC.');

  if (!cachedToken || cachedToken.expiresAt < Date.now() + EXPIRY_MARGIN_MS) {
    cachedToken = await refreshAccessToken(readAdc());
  }

  return {
    token: cachedToken.value,
    project,
    location: process.env.GOOGLE_CLOUD_LOCATION || 'us-central1',
  };
}
