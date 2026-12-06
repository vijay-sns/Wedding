import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { getServiceRoleKey } from "./supabase-admin";
import type { ValidWedding } from "./validate";

/**
 * Publish ticket: a signed, short-lived token issued by POST /api/weddings (after Turnstile, rate limit and
 * validation) and redeemed by POST /api/weddings/finalize. It carries the already-validated wedding data and
 * the exact storage paths the browser was allowed to upload, so the finalize step needs no captcha and cannot
 * be used to publish anything the first step did not approve.
 *
 * HMAC-SHA256 keyed with a subkey derived from SUPABASE_SERVICE_ROLE_KEY (server-only). The payload is signed,
 * not encrypted — it only contains what the user themselves submitted.
 */

export const TICKET_TTL_SECONDS = 30 * 60;

export type TicketPayload = {
  slug: string;
  paths: string[];
  data: Omit<ValidWedding, "photos">;
  exp: number; // unix seconds
};

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

function subkey(secret: string): Buffer {
  return createHmac("sha256", secret).update("publish-ticket-v1").digest();
}

export function signTicket(p: TicketPayload, secret = getServiceRoleKey()): string {
  const body = b64(JSON.stringify(p));
  const sig = b64(createHmac("sha256", subkey(secret)).update(body).digest());
  return `${body}.${sig}`;
}

export function verifyTicket(token: unknown, secret = getServiceRoleKey(), nowSeconds = Math.floor(Date.now() / 1000)):
  | { ok: true; payload: TicketPayload }
  | { ok: false } {
  if (typeof token !== "string" || token.length > 200_000) return { ok: false };
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return { ok: false };
  const expected = createHmac("sha256", subkey(secret)).update(body).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false };
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as TicketPayload;
    if (typeof payload.exp !== "number" || payload.exp < nowSeconds) return { ok: false };
    return { ok: true, payload };
  } catch {
    return { ok: false };
  }
}
