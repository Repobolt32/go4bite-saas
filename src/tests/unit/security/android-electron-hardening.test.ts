import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('HUNT-024 — Android/Electron hardening (static criteria)', () => {
  it('AndroidManifest denies backup + cleartext and references a network security config', () => {
    const manifest = fs.readFileSync(
      path.resolve('android/app/src/main/AndroidManifest.xml'),
      'utf-8'
    );
    expect(manifest).toMatch(/android:allowBackup\s*=\s*"false"/);
    expect(manifest).toMatch(/android:usesCleartextTraffic\s*=\s*"false"/);
    expect(manifest).toContain('android:networkSecurityConfig="@xml/network_security_config"');
  });

  it('network security config denies cleartext by default', () => {
    const config = fs.readFileSync(
      path.resolve('android/app/src/main/res/xml/network_security_config.xml'),
      'utf-8'
    );
    expect(config).toMatch(/<base-config\s+cleartextTrafficPermitted\s*=\s*"false"/);
  });

  it('Electron sandbox switches are dev-gated and renderers run sandboxed', () => {
    const main = fs.readFileSync(path.resolve('electron/main.js'), 'utf-8');
    // No unconditional sandbox or GPU disable at top level
    const lines = main.split('\n');
    // No sandbox/GPU disable at column 0 (top level); gated ones are indented inside if (isDev)
    for (const line of lines) {
      if (
        line.startsWith("app.commandLine.appendSwitch('no-sandbox');") ||
        line.startsWith("app.commandLine.appendSwitch('disable-gpu-sandbox');") ||
        line.startsWith("app.disableHardwareAcceleration();") ||
        line.startsWith("app.commandLine.appendSwitch('disable-gpu');") ||
        line.startsWith("app.commandLine.appendSwitch('disable-software-rasterizer');")
      ) {
        throw new Error(`unconditional GPU/sandbox disable found: ${line}`);
      }
    }
    // Ensure GPU flags live inside the isDev block
    expect(main).toMatch(/if\s*\(\s*isDev\s*\)\s*\{[^}]*disableHardwareAcceleration/s);
    expect(main).toMatch(/if\s*\(\s*isDev\s*\)\s*\{[^}]*no-sandbox/s);
    const sandboxCount = (main.match(/sandbox:\s*true/g) ?? []).length;
    expect(sandboxCount).toBeGreaterThanOrEqual(2);
  });
});
