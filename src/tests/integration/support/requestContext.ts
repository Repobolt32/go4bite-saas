/**
 * Mutable request context for integration tests that exercise Server Actions.
 *
 * Actions read the tenant from the proxy-set `x-go4bite-tenant` header and the
 * client IP from `x-forwarded-for` / `x-real-ip` via `next/headers`. Mock
 * `next/headers` once per test file so both read from this module-level state:
 *
 * ```ts
 * vi.mock('next/headers', async () => {
 *   const ctx = await import('../support/requestContext');
 *   return {
 *     headers: async () => ctx.createRequestHeaders(),
 *     cookies: async () => ctx.createCookieStore(),
 *   };
 * });
 * ```
 *
 * Rate limiting is per client IP, so give each fixture a distinct IP.
 */

export interface CookieRecord {
  name: string;
  value: string;
  options?: Record<string, unknown>;
}

const state: {
  cookies: Map<string, string>;
  headers: Map<string, string>;
} = {
  cookies: new Map(),
  headers: new Map(),
};

export function reset(): void {
  state.cookies.clear();
  state.headers.clear();
}

export function setCookie(name: string, value: string): void {
  state.cookies.set(name, value);
}

export function clearCookie(name: string): void {
  state.cookies.delete(name);
}

export function setHeader(name: string, value: string): void {
  state.headers.set(name.toLowerCase(), value);
}

export function clearHeader(name: string): void {
  state.headers.delete(name.toLowerCase());
}

/** Sets the proxy-set tenant header read by server actions. */
export function setTenant(tenantId: string): void {
  setHeader('x-go4bite-tenant', tenantId);
}

/** Sets the client IP used by per-IP rate limiters. */
export function setIp(ip: string): void {
  setHeader('x-forwarded-for', ip);
  setHeader('x-real-ip', ip);
}

function headersRecord(): Headers {
  const h = new Headers();
  for (const [k, v] of state.headers) h.set(k, v);
  if (!h.has('host')) h.set('host', 'localhost:3000');
  return h;
}

/** Fresh `Headers` snapshot for `await headers()`. */
export function createRequestHeaders(): Headers {
  return headersRecord();
}

/** Fresh cookie store snapshot for `await cookies()` (Next's async store shape). */
export function createCookieStore() {
  const store = {
    get(name: string) {
      const value = state.cookies.get(name);
      return value === undefined ? undefined : { name, value };
    },
    getAll() {
      return Array.from(state.cookies, ([name, value]) => ({ name, value }));
    },
    has(name: string) {
      return state.cookies.has(name);
    },
    set(
      nameOrRecord: string | ({ name: string; value: string } & Record<string, unknown>),
      value?: string,
    ) {
      if (typeof nameOrRecord === 'string') {
        state.cookies.set(nameOrRecord, String(value ?? ''));
      } else {
        state.cookies.set(nameOrRecord.name, nameOrRecord.value);
      }
    },
    delete(name: string) {
      state.cookies.delete(name);
    },
    get size() {
      return state.cookies.size;
    },
  };
  return store;
}
