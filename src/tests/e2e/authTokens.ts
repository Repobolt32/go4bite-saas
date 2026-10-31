import { hkdfSync } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { SignJWT } from 'jose';

const JWT_ISSUER = 'go4bite';
const JWT_SALT = 'go4bite-jwt-v2';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

function roleSecret(role: 'admin' | 'rider'): Uint8Array {
  const override = process.env[role === 'admin' ? 'JWT_ADMIN_SECRET' : 'JWT_RIDER_SECRET'];
  if (override) return new TextEncoder().encode(override);

  const base = process.env.JWT_SECRET;
  if (!base) throw new Error('JWT_SECRET is required to mint E2E session tokens');

  return new Uint8Array(
    hkdfSync(
      'sha256',
      new TextEncoder().encode(base),
      new TextEncoder().encode(JWT_SALT),
      new TextEncoder().encode(`go4bite:${role}`),
      32
    )
  );
}

async function adminTokenVersion(): Promise<number> {
  const { data } = await supabase
    .from('admin_session_state')
    .select('token_version')
    .eq('id', 'global')
    .maybeSingle();
  const row = data as { token_version?: number } | null;
  return typeof row?.token_version === 'number' ? row.token_version : 0;
}

async function riderTokenVersion(riderId: string): Promise<number> {
  const { data } = await supabase
    .from('riders')
    .select('token_version')
    .eq('id', riderId)
    .maybeSingle();
  const row = data as { token_version?: number } | null;
  return typeof row?.token_version === 'number' ? row.token_version : 0;
}

export async function mintAdminToken(): Promise<string> {
  return new SignJWT({ role: 'admin', token_version: await adminTokenVersion() })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience('go4bite:admin')
    .setIssuedAt()
    .setExpirationTime('24h')
    .sign(roleSecret('admin'));
}

export async function mintRiderToken(rider: {
  id: string;
  name: string;
  phone: string;
}): Promise<string> {
  return new SignJWT({
    id: rider.id,
    name: rider.name,
    phone: rider.phone,
    role: 'rider',
    token_version: await riderTokenVersion(rider.id),
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience('go4bite:rider')
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(roleSecret('rider'));
}
