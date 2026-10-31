import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { isEnvFile, copyDirSync } = require('../../../../scripts/copy-standalone.js') as {
  isEnvFile: (name: string) => boolean;
  copyDirSync: (src: string, dst: string) => void;
};

describe('HUNT-016 — Electron artifact must not ship .env files', () => {
  it('package.json files + asarUnpack contain an env exclusion', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf-8')) as {
      build: { files: string[]; asarUnpack: string[]; extraResources?: unknown };
    };
    expect(pkg.build.files).toContain('!**/.env*');
    expect(pkg.build.asarUnpack).toContain('!**/.env*');
  });

  it('no extraResources copies .env into the installer (SEC-7/C1)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf-8')) as {
      build: { extraResources?: unknown };
    };
    const extra = pkg.build.extraResources;
    if (extra !== undefined) {
      expect(JSON.stringify(extra)).not.toMatch(/\.env\b/);
    }
  });

  it('electron main never reads .env from the packaged resources dir (SEC-7/C1)', () => {
    const main = fs.readFileSync(path.resolve('electron/main.js'), 'utf-8');
    expect(main).not.toMatch(/resourcesPath[^)\n]*\.env/);
  });

  it('isEnvFile matches every .env* variant, nothing else', () => {
    for (const name of ['.env', '.env.local', '.env.production', '.env.development']) {
      expect(isEnvFile(name)).toBe(true);
    }
    for (const name of ['server.js', 'env.js', '.envrc', 'config.json', '.next']) {
      expect(isEnvFile(name)).toBe(false);
    }
  });

  it('copyDirSync skips .env* entries including nested ones', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hunt016-'));
    try {
      const src = path.join(tmp, 'src');
      const nested = path.join(src, 'nested');
      fs.mkdirSync(nested, { recursive: true });
      fs.writeFileSync(path.join(src, '.env'), 'SECRET=1');
      fs.writeFileSync(path.join(src, '.env.local'), 'SECRET=2');
      fs.writeFileSync(path.join(src, 'server.js'), 'console.log(1)');
      fs.writeFileSync(path.join(nested, '.env.production'), 'SECRET=3');
      fs.writeFileSync(path.join(nested, 'app.js'), 'console.log(2)');

      const dst = path.join(tmp, 'dst');
      copyDirSync(src, dst);

      expect(fs.existsSync(path.join(dst, '.env'))).toBe(false);
      expect(fs.existsSync(path.join(dst, '.env.local'))).toBe(false);
      expect(fs.existsSync(path.join(dst, 'nested', '.env.production'))).toBe(false);
      expect(fs.existsSync(path.join(dst, 'server.js'))).toBe(true);
      expect(fs.existsSync(path.join(dst, 'nested', 'app.js'))).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
