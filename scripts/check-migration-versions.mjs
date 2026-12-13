#!/usr/bin/env node
// Fail on new duplicate migration version prefixes.
//
// The Supabase CLI keys supabase_migrations.schema_migrations on the numeric
// filename prefix. Two files with the same prefix collide on the ledger's
// primary key. Three such pairs exist today; they are tracked for a
// human-approved rename. This guard stops a fourth from landing silently.
import { readdirSync } from "node:fs";

const MIGRATIONS_DIR = "supabase/migrations";
const KNOWN_DUPLICATES = new Set([
  "20260918000000",
  "20260920000000",
  "20260920000001",
]);

const files = readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith(".sql"))
  .sort();

const byVersion = new Map();
let malformed = false;

for (const file of files) {
  const match = /^(\d{8,14})_.*\.sql$/.exec(file);
  if (!match) {
    console.error(
      `Migration filename is not <numeric version>_<name>.sql: ${file}`,
    );
    malformed = true;
    continue;
  }
  const version = match[1];
  const group = byVersion.get(version) ?? [];
  group.push(file);
  byVersion.set(version, group);
}

let duplicate = false;

for (const [version, group] of byVersion) {
  if (group.length < 2) continue;
  if (KNOWN_DUPLICATES.has(version)) {
    console.warn(
      `Known duplicate migration version ${version}: ${group.join(", ")}. ` +
        "Tracked for a human-approved rename; CI uses a disposable workdir.",
    );
    continue;
  }
  console.error(`Duplicate migration version ${version}: ${group.join(", ")}`);
  duplicate = true;
}

if (malformed || duplicate) {
  if (duplicate) {
    console.error(
      "Give every migration a unique version prefix before merging.",
    );
  }
  process.exit(1);
}

console.log(
  `Migration versions OK (${files.length} files, ${byVersion.size} versions).`,
);
