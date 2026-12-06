import { NextResponse } from "next/server";
import { AdminNotConfiguredError, getAdminClient } from "@/lib/supabase-admin";
import { fail, readJson } from "@/lib/http";
import { getClientIp } from "@/lib/client-ip";
import { verifyTurnstile } from "@/lib/turnstile";
import { RATE_LIMITS, RateLimitUnavailableError, rateLimit } from "@/lib/rate-limit";
import { isValidSlug, validateRsvpBody } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/weddings/[slug]/rsvp
 *
 * Order: slug + body validation -> Turnstile -> wedding exists -> rate limit (5 / IP / hour / slug) -> insert.
 * The existence check comes BEFORE the counter so attackers can't create unbounded rate_limits rows by
 * posting to made-up slugs; Turnstile comes before both so only token-holders cost a DB read.
 * The insert uses the service-role client: the anon INSERT policy on rsvps is removed by
 * supabase/migrations/002_rate_limits.sql.
 */
export async function POST(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  if (!isValidSlug(slug)) return fail("Wedding not found.", 404);

  const parsed = await readJson(req, 20 * 1024);
  if (!parsed.ok) return fail(parsed.error, parsed.status);

  const v = validateRsvpBody(parsed.value);
  if (!v.ok) return fail(v.error);
  const rsvp = v.value;

  const ip = getClientIp(req.headers);
  const captcha = await verifyTurnstile((parsed.value as Record<string, unknown>).turnstileToken, ip);
  if (!captcha.ok) return fail(captcha.error, captcha.status);

  let admin;
  try {
    admin = getAdminClient();
  } catch (e) {
    console.error(e);
    // TODO: configure Supabase credentials (.env.local / Vercel env vars) — see .env.example
    return fail(e instanceof AdminNotConfiguredError ? e.message : "Server error.", 500);
  }

  const { data: wedding, error: findError } = await admin.from("weddings").select("id").eq("slug", slug).maybeSingle();
  if (findError) {
    console.error("RSVP wedding lookup failed:", findError);
    return fail("Could not send your RSVP. Please try again.", 500);
  }
  if (!wedding) return fail("Wedding not found.", 404);

  try {
    const { allowed } = await rateLimit(req, { scope: `rsvp:${slug}`, ...RATE_LIMITS.rsvp });
    if (!allowed) return fail("Too many RSVPs from your network for this wedding. Please try again later.", 429);
  } catch (e) {
    if (e instanceof RateLimitUnavailableError) {
      return fail("We can't process this right now. Please try again in a few minutes.", 503);
    }
    throw e;
  }

  const { error } = await admin.from("rsvps").insert({ wedding_id: wedding.id, ...rsvp });
  if (error) {
    console.error("RSVP insert failed:", error);
    return fail("Could not send your RSVP. Please try again.", 500);
  }
  return NextResponse.json({ ok: true });
}
