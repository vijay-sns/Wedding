import { NextResponse } from "next/server";
import { PHOTO_BUCKET } from "@/lib/supabase";
import { AdminNotConfiguredError, getAdminClient } from "@/lib/supabase-admin";
import { buildBaseSlug } from "@/lib/slug";
import { fail, readJson } from "@/lib/http";
import { getClientIp } from "@/lib/client-ip";
import { verifyTurnstile } from "@/lib/turnstile";
import { RATE_LIMITS, RateLimitUnavailableError, rateLimit } from "@/lib/rate-limit";
import { signTicket, TICKET_TTL_SECONDS } from "@/lib/ticket";
import { buildPhotoPath, validatePublishBody } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 256 * 1024; // metadata only — photos never pass through this route
const MAX_SLUG_PROBE = 50;
// publish_wedding() accepts slugs up to 80 chars; leave room for the "-NN" collision suffix.
const MAX_BASE_SLUG = 74;

/**
 * STEP 1 of publishing: POST /api/weddings  (JSON, no files)
 *
 * Order of checks (cheapest / side-effect-free first, every write last):
 *   1. body size + JSON parse         (no side effects)
 *   2. server-side validation         (no side effects; typos don't burn quota or a Turnstile token)
 *   3. Cloudflare Turnstile siteverify (proves a human/browser; bots without a token never reach the counter)
 *   4. rate limit (3 / IP / hour)     (increments only for requests that passed 1–3)
 *   5. slug probe + signed upload URLs + signed publish ticket  (service role)
 * Nothing is written to the database in this step; the browser then uploads photos straight to Storage
 * (bypassing Vercel's ~4.5 MB body limit) and calls POST /api/weddings/finalize with the ticket.
 */
export async function POST(req: Request) {
  const parsed = await readJson(req, MAX_BODY_BYTES);
  if (!parsed.ok) return fail(parsed.error, parsed.status);

  const v = validatePublishBody(parsed.value);
  if (!v.ok) return fail(v.error);
  const wedding = v.value;

  const ip = getClientIp(req.headers);
  const captcha = await verifyTurnstile((parsed.value as Record<string, unknown>).turnstileToken, ip);
  if (!captcha.ok) return fail(captcha.error, captcha.status);

  try {
    const { allowed } = await rateLimit(req, { scope: "publish", ...RATE_LIMITS.publish });
    if (!allowed) return fail("You've created too many wedding sites recently. Please try again later.", 429);
  } catch (e) {
    if (e instanceof RateLimitUnavailableError) {
      return fail("We can't process this right now. Please try again in a few minutes.", 503);
    }
    throw e;
  }

  let admin;
  try {
    admin = getAdminClient();
  } catch (e) {
    console.error(e);
    // TODO: configure Supabase credentials (.env.local / Vercel env vars) — see .env.example
    return fail(e instanceof AdminNotConfiguredError ? e.message : "Server error.", 500);
  }

  // Pick the first free slug: base, base-2, base-3, … (publish_wedding() re-checks atomically at finalize).
  const base = buildBaseSlug(wedding.names, process.env.NEXT_PUBLIC_SLUG_PREFIX)
    .slice(0, MAX_BASE_SLUG)
    .replace(/-+$/g, "");
  const { data: taken, error: takenError } = await admin
    .from("weddings")
    .select("slug")
    .like("slug", `${base}%`)
    .limit(1000);
  if (takenError) {
    console.error("Slug lookup failed:", takenError);
    return fail("Could not reach the database. Please try again.", 500);
  }
  const used = new Set((taken ?? []).map((r: { slug: string }) => r.slug));
  let slug = "";
  for (let n = 1; n <= MAX_SLUG_PROBE; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    if (!used.has(candidate)) {
      slug = candidate;
      break;
    }
  }
  if (!slug) return fail("Could not find a free link for your wedding. Please try again.", 500);

  // Signed upload URLs: one per photo, valid for a single object path, issued only after steps 1–4.
  // Storage itself still enforces the bucket's 10 MB limit and image-only MIME types.
  const uploads: { path: string; signedUrl: string; type: string }[] = [];
  for (let i = 0; i < wedding.photos.length; i++) {
    const path = buildPhotoPath(slug, i, wedding.photos[i].name);
    const { data, error } = await admin.storage.from(PHOTO_BUCKET).createSignedUploadUrl(path);
    if (error || !data) {
      console.error("createSignedUploadUrl failed:", error);
      return fail("Could not prepare your photo upload. Please try again.", 500);
    }
    uploads.push({ path, signedUrl: data.signedUrl, type: wedding.photos[i].type });
  }

  const { photos: _photos, ...data } = wedding;
  void _photos;
  const ticket = signTicket({
    slug,
    paths: uploads.map((u) => u.path),
    data,
    exp: Math.floor(Date.now() / 1000) + TICKET_TTL_SECONDS,
  });

  return NextResponse.json({ slug, uploads, ticket });
}
