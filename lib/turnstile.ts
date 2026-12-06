import "server-only";

/**
 * Cloudflare Turnstile server-side verification.
 * https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
 *
 * Tokens are single-use, expire after 300 s and MUST be verified server-side; the widget alone proves nothing.
 * Fails CLOSED: a missing/placeholder secret or a Cloudflare outage rejects the request rather than skipping the check.
 *
 * // TODO: configure Turnstile — set TURNSTILE_SECRET_KEY (server) and NEXT_PUBLIC_TURNSTILE_SITE_KEY (browser).
 */

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const PLACEHOLDER = /^(your-|YOUR-|changeme)/;

export type TurnstileResult =
  | { ok: true }
  | { ok: false; status: 400 | 403 | 500 | 503; error: string };

export async function verifyTurnstile(token: unknown, remoteIp: string): Promise<TurnstileResult> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret || PLACEHOLDER.test(secret)) {
    console.error("TURNSTILE_SECRET_KEY is not configured");
    return { ok: false, status: 500, error: "Verification is not configured. // TODO: configure Turnstile keys" };
  }
  if (typeof token !== "string" || !token || token.length > 2048) {
    return { ok: false, status: 400, error: "Please complete the verification and try again." };
  }

  const body = new URLSearchParams({ secret, response: token });
  if (remoteIp && remoteIp !== "unknown") body.set("remoteip", remoteIp);

  try {
    const res = await fetch(VERIFY_URL, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`siteverify HTTP ${res.status}`);
    const data = (await res.json()) as { success?: boolean; "error-codes"?: string[] };
    if (data.success === true) return { ok: true };
    console.warn("Turnstile rejected:", data["error-codes"]);
    return { ok: false, status: 403, error: "Verification failed. Please try again." };
  } catch (e) {
    console.error("Turnstile verification unavailable:", e);
    return { ok: false, status: 503, error: "Could not verify you right now. Please try again in a moment." };
  }
}
