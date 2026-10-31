export function formatFriendlyId(
  friendlyId: string | null | undefined,
  id: string
): string {
  if (typeof friendlyId === 'string') {
    const trimmed = friendlyId.trim();
    if (trimmed.length > 0) {
      return `#${trimmed.replace(/^#+/, '')}`;
    }
  }
  return `#${id.slice(0, 8)}`;
}
