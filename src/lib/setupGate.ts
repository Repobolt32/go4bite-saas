/**
 * S4-06: the setup-token gate is retired.
 *
 * Provisioning is platform-operator-only (`/platform` → `provisionTenant`), so
 * there is no environment or token under which the legacy setup path is
 * allowed. Keeping these helpers fail-closed means any stale caller cannot
 * resurrect the old arbitrary-database-write path.
 */

export function setupEnvAllowed(): boolean {
  return false;
}

export function verifySetupToken(_provided: string): boolean {
  return false;
}
