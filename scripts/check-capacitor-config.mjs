import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_CONFIG_PATH = resolve(
  process.cwd(),
  'android',
  'app',
  'src',
  'main',
  'assets',
  'capacitor.config.json',
);

/**
 * Verifies that the synced Capacitor Android config points to a valid https production URL
 * and never to localhost.
 *
 * @param {string} [filePath]
 * @param {{ allowMissing?: boolean }} [options]
 */
export function verifyCapacitorConfig(
  filePath = DEFAULT_CONFIG_PATH,
  { allowMissing = false } = {},
) {
  const resolvedPath = resolve(filePath);
  if (!existsSync(resolvedPath)) {
    if (allowMissing) {
      return { skipped: true, reason: 'Config file not present (allowed by --allow-missing)' };
    }
    throw new Error(
      `Capacitor config not found at ${resolvedPath}. Run 'npm run cap:sync' with CAPACITOR_SERVER_URL set.`,
    );
  }

  let config;
  try {
    const raw = readFileSync(resolvedPath, 'utf8');
    config = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Failed to parse Capacitor config at ${resolvedPath}: ${err.message}`);
  }

  const serverUrl = config.server?.url;
  if (!serverUrl || typeof serverUrl !== 'string') {
    throw new Error(
      `Capacitor config at ${resolvedPath} is missing server.url: ${JSON.stringify(config.server)}`,
    );
  }

  if (!serverUrl.startsWith('https://') || /localhost|127\.0\.0\.1/.test(serverUrl)) {
    throw new Error(
      `Capacitor config at ${resolvedPath} has invalid server.url: "${serverUrl}". Expected https:// and non-localhost.`,
    );
  }

  return { valid: true, url: serverUrl };
}

// CLI runner
const isDirectRun =
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const args = process.argv.slice(2);
  const allowMissing = args.includes('--allow-missing');
  const customPath = args.find((arg) => !arg.startsWith('--'));
  const targetPath = customPath ? resolve(customPath) : DEFAULT_CONFIG_PATH;

  try {
    const result = verifyCapacitorConfig(targetPath, { allowMissing });
    if (result.skipped) {
      console.log(`SKIP: ${result.reason}`);
    } else {
      console.log(`PASS: Capacitor config server.url is valid (${result.url})`);
    }
    process.exit(0);
  } catch (err) {
    console.error(`FAIL: ${err.message}`);
    process.exit(1);
  }
}

