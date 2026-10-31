#!/usr/bin/env node
import path from 'node:path';
import process from 'node:process';
import readline from 'node:readline';
import * as dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import { createClient } from '@supabase/supabase-js';
import { assertSlug } from './lib/clone-lib.mjs';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const [slugArg] = process.argv.slice(2);

function fail(message) {
  console.error(`❌ ${message}`);
  process.exit(1);
}

if (!slugArg) fail('Usage: npm run reset-password -- <slug>');

let slug;
try {
  slug = assertSlug(slugArg);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

const restoId = process.env.NEXT_PUBLIC_RESTO_ID;
if (!restoId) {
  fail('NEXT_PUBLIC_RESTO_ID is not set — run this from a restaurant clone directory.');
}
if (restoId !== slug) {
  fail(`Slug mismatch: this deployment is "${restoId}", not "${slug}". Refusing to touch another restaurant's credentials.`);
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const secretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl) fail('NEXT_PUBLIC_SUPABASE_URL is missing in .env');
if (!secretKey) fail('SUPABASE_SECRET_KEY is missing in .env');

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: false,
    });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function readPassword() {
  const fromEnv = process.env.NEW_ADMIN_PASSWORD;
  if (fromEnv) return fromEnv;
  if (!process.stdin.isTTY) {
    fail('No TTY for a password prompt — set NEW_ADMIN_PASSWORD instead.');
  }
  const first = await askHidden('New admin password: ');
  const second = await askHidden('Confirm new admin password: ');
  if (first !== second) fail('Passwords do not match.');
  return first;
}

const password = await readPassword();
if (typeof password !== 'string' || password.length < 8) {
  fail('Password must be at least 8 characters.');
}

const passwordHash = await bcrypt.hash(password, 10);
const supabase = createClient(supabaseUrl, secretKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const { error } = await supabase
  .from('owner_credentials')
  .upsert({ id: 'owner', password_hash: passwordHash, updated_at: new Date().toISOString() }, { onConflict: 'id' });

if (error) fail(`Could not update owner_credentials: ${error.message}`);

console.log(`✅ Admin password reset for "${slug}". Log in at /admin/login with the new password.`);
