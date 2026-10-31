export const RESERVED_SLUGS = new Set([
  "admin",
  "api",
  "track",
  "checkout",
  "rider",
  "setup",
  "www",
  "app",
  "login",
  "assets",
  "_next",
  "favicon.ico",
  "robots.txt",
  "sitemap.xml",
  "manifest.webmanifest",
  "terms",
  "privacy",
]);

const SLUG_RE = /^[a-z0-9-]{3,40}$/;

export type RedirectResult =
  | { status: 302; location: string }
  | { status: 404; reason: string };

export function parseDeployments(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Record<string, string> = {};
  for (const [slug, origin] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof origin !== "string") continue;
    if (!isAllowedOrigin(origin)) continue;
    out[slug.toLowerCase()] = origin.replace(/\/+$/, "");
  }
  return out;
}

export function isAllowedOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  if (url.protocol !== "http:") return false;
  return url.hostname === "localhost" || url.hostname === "127.0.0.1";
}

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

export function resolveRedirect(
  pathname: string,
  search: string,
  deployments: Record<string, string> = parseDeployments(process.env.RESTO_DEPLOYMENTS),
): RedirectResult {
  if (!pathname.startsWith("/")) return { status: 404, reason: "invalid-path" };

  const withoutLeading = pathname.replace(/^\/+/, "");
  if (!withoutLeading) return { status: 404, reason: "root" };

  const rawSegments = withoutLeading.split("/");
  const first = decodeSegment(rawSegments[0]);
  if (first === null) return { status: 404, reason: "invalid-encoding" };

  const slug = first.toLowerCase();
  if (RESERVED_SLUGS.has(slug)) return { status: 404, reason: "reserved" };
  if (!SLUG_RE.test(slug)) return { status: 404, reason: "invalid-slug" };

  const restSegments = rawSegments.slice(1).map(decodeSegment);
  if (restSegments.some((s) => s === null || s === "." || s === ".." || s.includes("/") || s.includes("\\"))) {
    return { status: 404, reason: "invalid-path" };
  }

  const origin = deployments[slug] ?? `https://${slug}.go4bite.com`;
  if (!isAllowedOrigin(origin)) return { status: 404, reason: "invalid-origin" };

  const rest = restSegments.length
    ? "/" + restSegments.map((s) => encodeURIComponent(s as string)).join("/")
    : "/";
  const query = search.startsWith("?") ? search : "";

  return { status: 302, location: `${origin.replace(/\/+$/, "")}${rest}${query}` };
}
