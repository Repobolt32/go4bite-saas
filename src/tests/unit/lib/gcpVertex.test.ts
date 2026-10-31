import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { writeFileSync, mkdtempSync, mkdirSync, rmSync, existsSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  isVertexConfigured,
  resolveAdcPath,
  getVertexProjectId,
  resolveVertexAuth,
  resetVertexTokenCache,
} from '@/lib/gcpVertex';

let saved: Record<string, string | undefined>;
const KEYS = [
  'GOOGLE_GENAI_USE_VERTEXAI',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
  'GCLOUD_PROJECT',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'APPDATA',
] as const;

let dir: string;
let adcFile: string;

const authorizedUserAdc = {
  type: 'authorized_user',
  client_id: 'cid',
  client_secret: 'csec',
  refresh_token: 'rtok',
  quota_project_id: 'quota-proj',
};

beforeEach(() => {
  saved = {};
  for (const k of KEYS) saved[k] = process.env[k];
  for (const k of KEYS) delete process.env[k];
  resetVertexTokenCache();
  dir = mkdtempSync(path.join(tmpdir(), 'adc-'));
  adcFile = path.join(dir, 'adc.json');
  writeFileSync(adcFile, JSON.stringify(authorizedUserAdc));
  process.env.GOOGLE_APPLICATION_CREDENTIALS = adcFile;
});

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

describe('isVertexConfigured', () => {
  it('is off unless the flag is explicitly true', () => {
    expect(isVertexConfigured()).toBe(false);
    process.env.GOOGLE_GENAI_USE_VERTEXAI = 'false';
    expect(isVertexConfigured()).toBe(false);
    process.env.GOOGLE_GENAI_USE_VERTEXAI = 'true';
    expect(isVertexConfigured()).toBe(true);
    process.env.GOOGLE_GENAI_USE_VERTEXAI = '1';
    expect(isVertexConfigured()).toBe(true);
  });
});

describe('resolveAdcPath', () => {
  it('prefers GOOGLE_APPLICATION_CREDENTIALS when the file exists', () => {
    expect(resolveAdcPath()).toBe(adcFile);
  });
  it('ignores a GOOGLE_APPLICATION_CREDENTIALS path that does not exist', () => {
    process.env.GOOGLE_APPLICATION_CREDENTIALS = path.join(dir, 'nope.json');
    expect(resolveAdcPath()).toBeNull();
  });
  it('falls back to the gcloud ADC location', () => {
    const gdir = path.join(dir, 'gcloud');
    const target = path.join(gdir, 'application_default_credentials.json');
    process.env.APPDATA = dir;
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    // isolate from host's real homedir gcloud config
    const hostAdc = path.join(homedir(), '.config', 'gcloud', 'application_default_credentials.json');
    const hostBackup = hostAdc + '.host-bak';
    const hadHost = existsSync(hostAdc);
    if (hadHost) renameSync(hostAdc, hostBackup);
    try {
      expect(resolveAdcPath()).toBeNull();
      mkdirSync(gdir, { recursive: true });
      writeFileSync(target, JSON.stringify(authorizedUserAdc));
      expect(resolveAdcPath()).toBe(target);
    } finally {
      if (hadHost) renameSync(hostBackup, hostAdc);
    }
  });
});

describe('getVertexProjectId', () => {
  it('prefers GOOGLE_CLOUD_PROJECT, then GCLOUD_PROJECT, then ADC quota project', () => {
    process.env.GOOGLE_CLOUD_PROJECT = 'explicit-a';
    process.env.GCLOUD_PROJECT = 'explicit-b';
    expect(getVertexProjectId()).toBe('explicit-a');
    delete process.env.GOOGLE_CLOUD_PROJECT;
    expect(getVertexProjectId()).toBe('explicit-b');
    delete process.env.GCLOUD_PROJECT;
    expect(getVertexProjectId()).toBe('quota-proj');
  });
});

describe('resolveVertexAuth', () => {
  it('exchanges the ADC refresh token for an access token and caches it', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'tok-1', expires_in: 3600 }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = await resolveVertexAuth();
    const second = await resolveVertexAuth();

    expect(first).toEqual({ token: 'tok-1', project: 'quota-proj', location: 'us-central1' });
    expect(second.token).toBe('tok-1');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0][0])).toContain('oauth2.googleapis.com');
  });

  it('uses GOOGLE_CLOUD_LOCATION and GOOGLE_CLOUD_PROJECT when set', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'tok-2', expires_in: 3600 }),
    }));
    process.env.GOOGLE_CLOUD_PROJECT = 'proj-x';
    process.env.GOOGLE_CLOUD_LOCATION = 'asia-south1';

    expect(await resolveVertexAuth()).toEqual({ token: 'tok-2', project: 'proj-x', location: 'asia-south1' });
  });

  it('throws an actionable error when no project can be resolved', async () => {
    writeFileSync(adcFile, JSON.stringify({ type: 'authorized_user' }));
    await expect(resolveVertexAuth()).rejects.toThrow(/GOOGLE_CLOUD_PROJECT/);
  });

  it('reports a failed token exchange', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 400, text: async () => 'invalid_grant' }));
    await expect(resolveVertexAuth()).rejects.toThrow(/400/);
  });
});
