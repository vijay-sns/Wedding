import "server-only";
import { getAdminClient, getServiceRoleKey, isAdminConfigured } from "./supabase-admin";
import { getClientIp, hashIp } from "./client-ip";

/**
 * Per-IP fixed-window rate limiting, backed by Postgres (public.rate_limits + check_rate_limit(),
 * see supabase/migrations/002_rate_limits.sql) and called through the service-role client.
 *
 * Interface: `await rateLimit(req, { scope, limit, windowSeconds })` -> { allowed }.
 * Change the numbers in RATE_LIMITS below; nothing else needs to change.
 */

export const RATE_LIMITS = {
  /** POST /api/weddings — 3 publishes per IP per hour */
  publish: { limit: 3, windowSeconds: 60 * 60 },
  /** POST /api/weddings/[slug]/rsvp — 5 RSVPs per IP per hour, per wedding slug */
  rsvp: { limit: 5, windowSeconds: 60 * 60 },
} as const;

export type RateLimitResult = { allowed: boolean };
export type RateLimitOptions = { scope: string; limit: number; windowSeconds: number };

/**
 * FAIL-CLOSED (default, production): if the counter store errors (DB down, migration not run, bad key),
 * the request is REFUSED with a 503 by the route. Reason: this protects write endpoints from abuse and an
 * outage should not silently turn the protection off. Set RATE_LIMIT_FAIL_OPEN=true to flip this (not recommended).
 */
export class RateLimitUnavailableError extends Error {}

// ------------------------------------------------------------------ Postgres store (production)
async function checkPostgres(hash: string, o: RateLimitOptions): Promise<boolean> {
  const { data, error } = await getAdminClient().rpc("check_rate_limit", {
    p_key: hash,
    p_scope: o.scope,
    p_limit: o.limit,
    p_window_seconds: o.windowSeconds,
  });
  if (error || typeof data !== "boolean") {
    throw new RateLimitUnavailableError(error?.message ?? "unexpected check_rate_limit response");
  }
  return data;
}

// ------------------------------------------------------------------ in-memory store (LOCAL DEV ONLY)
/**
 * LOCAL DEV FALLBACK ONLY. Used when NODE_ENV !== "production" AND Supabase isn't configured.
 * Counters live in one process: on Vercel each serverless instance has its own map and it resets on cold
 * start, so this provides NO real protection there. It is never used in production builds.
 */
export function createMemoryStore(now: () => number = Date.now) {
  const hits = new Map<string, { count: number; expiresAt: number }>();
  return {
    check(hash: string, o: RateLimitOptions): boolean {
      const k = `${o.scope}|${hash}`;
      const t = now();
      for (const [key, v] of hits) if (v.expiresAt <= t) hits.delete(key); // keep the map small
      const cur = hits.get(k);
      if (!cur) {
        hits.set(k, { count: 1, expiresAt: t + o.windowSeconds * 1000 });
        return o.limit >= 1;
      }
      cur.count += 1;
      return cur.count <= o.limit;
    },
    clear: () => hits.clear(),
  };
}
const devStore = createMemoryStore();

// ------------------------------------------------------------------ public API
function hashSecret(): string {
  return process.env.RATE_LIMIT_SALT || getServiceRoleKey();
}

/** Counts one hit for (client IP, scope) and reports whether it is within the limit. */
export async function rateLimit(req: Request, o: RateLimitOptions): Promise<RateLimitResult> {
  const ip = getClientIp(req.headers);

  if (!isAdminConfigured()) {
    if (process.env.NODE_ENV === "production") {
      throw new RateLimitUnavailableError("Supabase service role is not configured"); // fail closed
    }
    // LOCAL DEV ONLY (see createMemoryStore). Hash with a fixed dev key; nothing is persisted.
    return { allowed: devStore.check(hashIp(ip, "dev-only-not-a-secret"), o) };
  }

  try {
    return { allowed: await checkPostgres(hashIp(ip, hashSecret()), o) };
  } catch (e) {
    console.error("Rate limiter unavailable:", e);
    if (process.env.RATE_LIMIT_FAIL_OPEN === "true") return { allowed: true };
    throw e instanceof RateLimitUnavailableError ? e : new RateLimitUnavailableError(String(e));
  }
}
