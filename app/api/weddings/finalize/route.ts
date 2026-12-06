import { NextResponse } from "next/server";
import { PHOTO_BUCKET } from "@/lib/supabase";
import { AdminNotConfiguredError, getAdminClient } from "@/lib/supabase-admin";
import { fail, readJson } from "@/lib/http";
import { verifyTicket } from "@/lib/ticket";
import { isValidPhotoPath, isValidSlug } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * STEP 2 of publishing: POST /api/weddings/finalize  { ticket }
 *
 * The ticket was minted by POST /api/weddings after Turnstile + rate limit + validation, so this step needs
 * neither. It only:
 *   - verifies the HMAC signature and expiry (30 min),
 *   - re-checks slug / photo-path patterns,
 *   - rejects replays (a photo path already attached to a wedding),
 *   - confirms every photo really exists in Storage,
 *   - calls publish_wedding() through the service-role client.
 */
export async function POST(req: Request) {
  const parsed = await readJson(req, 200_000);
  if (!parsed.ok) return fail(parsed.error, parsed.status);
  const raw = parsed.value as Record<string, unknown> | null;

  let t;
  try {
    t = verifyTicket(raw?.ticket);
  } catch (e) {
    console.error(e);
    // TODO: configure Supabase credentials (service role key is also the ticket-signing secret)
    return fail("Supabase is not configured. Add SUPABASE_SERVICE_ROLE_KEY to .env.local.", 500);
  }
  if (!t.ok) return fail("This publish request has expired. Please generate again.", 403);
  const { slug, paths, data } = t.payload;

  if (
    !isValidSlug(slug) ||
    !Array.isArray(paths) ||
    paths.length < 1 ||
    paths.length > 20 ||
    !paths.every((p) => isValidPhotoPath(p) && p.startsWith(`${slug}/`))
  ) {
    return fail("Invalid publish request.", 400);
  }

  let admin;
  try {
    admin = getAdminClient();
  } catch (e) {
    console.error(e);
    return fail(e instanceof AdminNotConfiguredError ? e.message : "Server error.", 500);
  }

  // Replay guard: a ticket can publish once. (Residual race between two simultaneous replays is
  // limited to a duplicate page with the same photos — still bounded by the 3/hour publish limit that issued the ticket.)
  const { data: existing, error: existsError } = await admin
    .from("weddings")
    .select("slug")
    .contains("photo_paths", [paths[0]])
    .limit(1);
  if (existsError) {
    console.error("Replay check failed:", existsError);
    return fail("Could not reach the database. Please try again.", 500);
  }
  if (existing && existing.length) return fail("This wedding site has already been published.", 409);

  // All photos must have been uploaded.
  const { data: listed, error: listError } = await admin.storage.from(PHOTO_BUCKET).list(slug, { limit: 100 });
  if (listError) {
    console.error("Storage list failed:", listError);
    return fail("Could not check your photos. Please try again.", 500);
  }
  const present = new Set((listed ?? []).map((o) => `${slug}/${o.name}`));
  if (!paths.every((p) => present.has(p))) {
    return fail("Some photos didn't finish uploading. Please try again.", 400);
  }

  const { data: finalSlug, error: rpcError } = await admin.rpc("publish_wedding", {
    p_slug: slug,
    p_names: data.names,
    p_event_date: data.date,
    p_venue: data.venue,
    p_story: data.story,
    p_song_url: data.song_url,
    p_photo_paths: paths,
    p_events: data.events,
  });
  if (rpcError || typeof finalSlug !== "string") {
    console.error("publish_wedding failed:", rpcError);
    return fail("Could not publish your wedding. Please try again.", 500);
  }

  return NextResponse.json({ slug: finalSlug });
}
