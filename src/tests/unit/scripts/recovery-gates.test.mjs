import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  runPhoneOnlyRecoveryGate,
  runWhatsAppOnlyRecoveryGate,
} from '../../../../scripts/lib/recovery-gates.mjs';

// Assembled at runtime so this file does not itself trip the no-backdoor gate
// that the repository runs over everything under src/.
const PHONE_ONLY_ACTION = ['recover', 'Orders', 'ByPhone'].join('');

const roots = [];

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'recovery-gates-'));
  roots.push(root);
  for (const [rel, text] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  return root;
}

afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true });
});

describe('phone-only recovery static gate', () => {
  it('fails when the retired action is reintroduced anywhere under src/', () => {
    const root = fixture({
      'src/app/actions/trackActions.ts': `export async function ${PHONE_ONLY_ACTION}(phone: string) { return phone; }`,
      'src/tests/unit/actions/trackActions.test.ts': `import { ${PHONE_ONLY_ACTION} } from '@/app/actions/trackActions';`,
    });

    expect(runPhoneOnlyRecoveryGate(root).sort()).toEqual([
      'src/app/actions/trackActions.ts',
      'src/tests/unit/actions/trackActions.test.ts',
    ]);
  });

  it('passes when no reference to the retired action remains', () => {
    const root = fixture({
      'src/app/actions/trackActions.ts': 'export async function getOrdersByPhone() {}',
      'docs/ORDER-RECOVERY.md': 'Find my orders',
    });

    expect(runPhoneOnlyRecoveryGate(root)).toEqual([]);
  });

  it('passes on the repository itself', () => {
    expect(runPhoneOnlyRecoveryGate(process.cwd())).toEqual([]);
  });
});

describe('WhatsApp-only recovery static gate', () => {
  it('fails on SMS, MSG91, or DLT language in recovery source, docs, or migrations', () => {
    const root = fixture({
      'src/lib/orderRecovery.ts': '// sends an SMS fallback when WhatsApp fails',
      'docs/ORDER-RECOVERY.md': 'Use the MSG91 provider for delivery',
      'supabase/migrations/20261214000000_order_recovery.sql': '-- DLT registration required',
    });

    expect(runWhatsAppOnlyRecoveryGate(root).sort()).toEqual([
      'docs/ORDER-RECOVERY.md',
      'src/lib/orderRecovery.ts',
      'supabase/migrations/20261214000000_order_recovery.sql',
    ]);
  });

  it('flags a generic doc that names the recovery feature in its content', () => {
    const root = fixture({
      'docs/DEPLOYMENT.md': 'RECOVERY_OTP_ENABLED=false\nNo SMS is needed.',
    });

    expect(runWhatsAppOnlyRecoveryGate(root)).toEqual(['docs/DEPLOYMENT.md']);
  });

  it('ignores channel language outside the recovery surface', () => {
    const root = fixture({
      'src/lib/smsGateway.ts': 'export const SMS = true;',
    });

    expect(runWhatsAppOnlyRecoveryGate(root)).toEqual([]);
  });

  it('excludes recovery tests, which may assert that no second channel exists', () => {
    const root = fixture({
      'src/tests/unit/recovery/no-sms-fallback.test.ts': "it('has no SMS fallback', () => {});",
    });

    expect(runWhatsAppOnlyRecoveryGate(root)).toEqual([]);
  });

  it('passes on the repository itself', () => {
    expect(runWhatsAppOnlyRecoveryGate(process.cwd())).toEqual([]);
  });

  it('is wired into verify:static through check-static-gates.mjs', () => {
    const script = readFileSync(join(process.cwd(), 'scripts/check-static-gates.mjs'), 'utf8');
    expect(script).toContain('runPhoneOnlyRecoveryGate');
    expect(script).toContain('runWhatsAppOnlyRecoveryGate');
  });
});
