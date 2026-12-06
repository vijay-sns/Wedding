import { NextResponse } from "next/server";
import { getAnonClient, PHOTO_BUCKET } from "@/lib/supabase";
import { buildBaseSlug } from "@/lib/slug";
import { isHttpUrl, isIsoDate, wallClockToTimestamptz } from "@/lib/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_PHOTOS = 20;
const MAX_FILE_BYTES = 10 * 1024 * 1024; // matches bucket file_size_limit
const MAX_NAMES = 10;
const MAX_EVENTS = 20;
const MAX_SLUG_PROBE = 50;

function fail(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

function safeFilename(name: string): string {
  const cleaned = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[-.]+/, "")
    .slice(-80);
  return cleaned || "photo";
}

type EventInput = { title?: unknown; when?: unknown; location?: unknown; description?: unknown };

export async function POST(req: Request) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fail("Invalid form submission.");
  }

  const names = form
    .getAll("names")
    .filter((v): v is string => typeof v === "string")
    .map((n) => n.trim())
    .filter(Boolean);
  const date = String(form.get("date") ?? "").trim();
  const songRaw = String(form.get("song") ?? "").trim();
  const venue = String(form.get("venue") ?? "").trim();
  const story = String(form.get("story") ?? "").trim();
  const photos = form.getAll("photos").filter((v): v is File => typeof v !== "string" && v.size > 0);

  if (!names.length) return fail("Please enter at least one name.");
  if (names.length > MAX_NAMES) return fail(`Please use at most ${MAX_NAMES} names.`);
  if (names.some((n) => n.length > 100)) return fail("Names must be 100 characters or fewer.");
  if (!isIsoDate(date)) return fail("Please choose a valid date.");
  let songUrl: string | null = null;
  if (songRaw) {
    songUrl = isHttpUrl(songRaw);
    if (!songUrl) return fail("That doesn't look like a valid link.");
  }
  if (venue.length > 200) return fail("Venue must be 200 characters or fewer.");
  if (story.length > 5000) return fail("Your story must be 5,000 characters or fewer.");

  // Events: JSON array of { title, when: "YYYY-MM-DDTHH:mm", location }
  const events: { title: string; starts_at: string; location: string | null; description: string | null; sort: number }[] = [];
  const eventsRaw = form.get("events");
  if (typeof eventsRaw === "string" && eventsRaw.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(eventsRaw);
    } catch {
      return fail("Invalid events.");
    }
    if (!Array.isArray(parsed)) return fail("Invalid events.");
    if (parsed.length > MAX_EVENTS) return fail(`Please add at most ${MAX_EVENTS} events.`);
    for (let i = 0; i < parsed.length; i++) {
      const e = (parsed[i] ?? {}) as EventInput;
      const title = typeof e.title === "string" ? e.title.trim() : "";
      const when = typeof e.when === "string" ? wallClockToTimestamptz(e.when) : null;
      const location = typeof e.location === "string" ? e.location.trim() : "";
      const description = typeof e.description === "string" ? e.description.trim() : "";
      if (!title || title.length > 150) return fail("Each event needs a title (150 characters or fewer).");
      if (!when) return fail("Each event needs a valid date and time.");
      if (location.length > 200 || description.length > 1000) return fail("An event's details are too long.");
      events.push({ title, starts_at: when, location: location || null, description: description || null, sort: i });
    }
  }

  if (!photos.length) return fail("Please add at least one photo.");
  if (photos.length > MAX_PHOTOS) return fail(`Please upload at most ${MAX_PHOTOS} photos.`);
  for (const p of photos) {
    if (!p.type.startsWith("image/")) return fail("Only image files can be uploaded.");
    if (p.size > MAX_FILE_BYTES) return fail(`"${p.name}" is larger than 10 MB.`);
  }

  let supabase;
  try {
    supabase = getAnonClient();
  } catch (e) {
    console.error(e);
    // TODO: configure Supabase credentials (.env.local / Vercel env vars) — see .env.example
    return fail("Supabase is not configured. Add your project URL and anon key to .env.local.", 500);
  }

  // 1) Pick the first free slug: base, base-2, base-3, … (public read via anon key + RLS).
  const base = buildBaseSlug(names, process.env.NEXT_PUBLIC_SLUG_PREFIX);
  const { data: taken, error: takenError } = await supabase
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

  // 2) Upload photos to <slug>/<index>-<filename> (anon INSERT policy on storage.objects, see schema.sql).
  //    There is no anon delete policy, so a failed upload can leave orphaned files; no DB row is created in that case.
  const paths: string[] = [];
  for (let i = 0; i < photos.length; i++) {
    const file = photos[i];
    const path = `${slug}/${i}-${safeFilename(file.name)}`;
    const { error } = await supabase.storage
      .from(PHOTO_BUCKET)
      .upload(path, Buffer.from(await file.arrayBuffer()), {
        contentType: file.type || "application/octet-stream",
        upsert: false,
      });
    if (error) {
      console.error("Photo upload failed:", error);
      return fail("Could not upload your photos. Please try again.", 500);
    }
    paths.push(path);
  }

  // 3) Create the wedding + events atomically via the publish_wedding() database function
  //    (SECURITY DEFINER, executable by anon, validates all input). It re-checks slug uniqueness and
  //    appends -2, -3… if another request took the slug in the meantime. Returns the final slug.
  const { data: finalSlug, error: rpcError } = await supabase.rpc("publish_wedding", {
    p_slug: slug,
    p_names: names,
    p_event_date: date,
    p_venue: venue || null,
    p_story: story || null,
    p_song_url: songUrl,
    p_photo_paths: paths,
    p_events: events.map((e) => ({
      title: e.title,
      starts_at: e.starts_at,
      location: e.location,
      description: e.description,
    })),
  });
  if (rpcError || typeof finalSlug !== "string") {
    console.error("publish_wedding failed:", rpcError);
    return fail("Could not publish your wedding. Please try again.", 500);
  }

  return NextResponse.json({ slug: finalSlug });
}
