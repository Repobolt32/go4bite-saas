export function recordsEqual<T>(a: T, b: T): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function listsEqualById<T extends { id: string }>(a: T[], b: T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  const byId = new Map(b.map((r) => [r.id, r]));
  for (const rec of a) {
    const other = byId.get(rec.id);
    if (!other || !recordsEqual(rec, other)) return false;
  }
  return true;
}

export function keyedMapsEqual<T>(a: Map<string, T>, b: Map<string, T>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [key, value] of a) {
    const other = b.get(key);
    if (!other || !recordsEqual(value, other)) return false;
  }
  return true;
}
