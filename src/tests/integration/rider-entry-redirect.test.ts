import { describe, it, expect, vi, beforeEach } from 'vitest';
import { signRiderSession } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import bcrypt from 'bcryptjs';

const cookiesStore = new Map<string, string>();

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => {
      const val = cookiesStore.get(name);
      return val ? { name, value: val } : undefined;
    },
    set: (name: string, value: string) => {
      cookiesStore.set(name, value);
    },
  }),
  headers: async () => new Headers(),
}));

import RiderIndexPage from '@/app/rider/page';

describe('T2.2: Rider entry route location redirection integration', () => {
  const TAG = `rider_entry_${Date.now()}`;
  let riderId: string;
  let validToken: string;

  beforeEach(() => {
    cookiesStore.clear();
  });

  it('no session → Location /rider/login', async () => {
    try {
      await RiderIndexPage();
      expect.fail('Expected redirect to throw');
    } catch (err: unknown) {
      const digest = (err as { digest?: string }).digest || '';
      expect(digest).toContain('/rider/login');
    }
  });

  it('active rider session in cookie → Location /rider/dashboard', async () => {
    // 1. Seed active rider in database so token_version passes verification
    const { data: rider, error: riderErr } = await supabaseAdmin
      .from('riders')
      .insert({
        name: `Rider_${TAG}`,
        phone: `998${TAG.slice(-7)}`,
        username: `rider_${TAG}`,
        password_hash: await bcrypt.hash('secret123', 10),
        is_active: true,
        is_online: true,
        token_version: 0,
      })
      .select('id, name, phone')
      .single();

    if (riderErr || !rider) {
      throw new Error(`Failed to seed rider for integration test: ${riderErr?.message || 'No rider returned'}`);
    }
    riderId = rider.id;

    validToken = await signRiderSession(
      {
        id: riderId,
        name: rider.name,
        phone: rider.phone,
      },
      0
    );

    cookiesStore.set('rider_session', validToken);

    try {
      await RiderIndexPage();
      expect.fail('Expected redirect to throw');
    } catch (err: unknown) {
      const digest = (err as { digest?: string }).digest || '';
      expect(digest).toContain('/rider/dashboard');
    }

    // Cleanup
    await supabaseAdmin.from('riders').delete().eq('id', riderId);
  });
});

