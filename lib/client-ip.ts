import { createHmac } from "node:crypto";
import { isIP } from "node:net";

/**
 * Client IP for rate limiting.
 *
 * On Vercel, `x-real-ip` and `x-forwarded-for` are set by the platform from the real TCP peer
 * (client-sent values are overwritten), so they can be trusted there. On any OTHER host or proxy,
 * these headers are client-controlled and per-IP limits become trivially bypassable — only deploy
 * behind a proxy that sets them. Locally there are no such headers; everything shares the "unknown" bucket.
 */
export function getClientIp(headers: Headers): string {
  const candidates = [headers.get("x-real-ip"), headers.get("x-forwarded-for")?.split(",")[0]];
  for (const c of candidates) {
    const ip = c?.trim();
    if (ip && isIP(ip)) return normaliseIp(ip);
  }
  return "unknown";
}

/** IPv4-mapped IPv6 -> IPv4; other IPv6 -> its /64 prefix (one subscriber can rotate the lower 64 bits freely). */
export function normaliseIp(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  if (isIP(ip) !== 6) return ip;
  const groups = expandIpv6(ip);
  return groups.slice(0, 4).join(":") + "::/64";
}

function expandIpv6(ip: string): string[] {
  const noZone = ip.split("%")[0].toLowerCase();
  const [head, tail] = noZone.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined && tail ? tail.split(":") : [];
  const missing = 8 - h.length - t.length;
  const all = tail === undefined ? h : [...h, ...Array(Math.max(missing, 0)).fill("0"), ...t];
  return all.map((g) => g.replace(/^0+(?=.)/, "").padStart(4, "0"));
}

/**
 * Keyed hash of the IP (HMAC-SHA256, hex). The raw IP is never stored. A keyed hash (not a plain SHA-256)
 * because the IPv4 space is small enough to brute-force an unkeyed hash from a leaked table.
 * `secret` should be server-only (RATE_LIMIT_SALT, falling back to the service-role key).
 */
export function hashIp(ip: string, secret: string): string {
  return createHmac("sha256", secret).update(`rl-ip:${ip}`).digest("hex");
}
