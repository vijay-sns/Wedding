/**
 * Server-side input validation for the publish + RSVP routes.
 *
 * Hand-written on purpose (no zod): the rules are small, the repo stays dependency-light, and every
 * limit lives in one place. These checks run BEFORE any rate-limit increment or database/storage
 * write, and are intentionally a little stricter than the database CHECK constraints
 * (e.g. names <= 80 chars here vs <= 100 in SQL), which stay as the last line of defence.
 *
 * No imports: this module is pure so it can be unit-tested with `npm run test:lib`.
 */

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const bad = <T = never>(error: string): Result<T> => ({ ok: false, error });

// ------------------------------------------------------------------ limits (single source of truth)
export const LIMITS = {
  slugMax: 90,
  namesMax: 10,
  nameMax: 80,
  venueMax: 200,
  storyMax: 5000,
  songUrlMax: 2000,
  eventsMax: 30,
  eventTitleMax: 150,
  eventLocationMax: 200,
  eventDescriptionMax: 1000,
  photosMax: 20,
  photoBytesMax: 10 * 1024 * 1024, // matches the bucket's file_size_limit
  guestNameMax: 200,
  emailMax: 254,
  messageMax: 2000,
  guestCountMax: 20,
} as const;

export const ALLOWED_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
  "image/avif",
] as const; // matches allowed_mime_types on the bucket in schema.sql

export const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const PHOTO_PATH_RE = /^[a-z0-9]+(-[a-z0-9]+)*\/[0-9]+-[A-Za-z0-9._-]{1,80}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// C0 control chars + DEL (NUL would make Postgres reject the whole statement). Line breaks/tabs
// are allowed only in multi-line fields.
// eslint-disable-next-line no-control-regex
const CTRL_SINGLE = /[\u0000-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const CTRL_MULTI = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

// ------------------------------------------------------------------ primitives
export function isValidSlug(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= LIMITS.slugMax && SLUG_RE.test(v);
}

export function isValidPhotoPath(v: unknown): v is string {
  return typeof v === "string" && PHOTO_PATH_RE.test(v);
}

/** Trimmed string within [min, max] with no control characters. Missing optional (min 0) -> "". */
function text(v: unknown, label: string, min: number, max: number, multiline = false): Result<string> {
  if (v === undefined || v === null) return min === 0 ? ok("") : bad(`${label} is required.`);
  if (typeof v !== "string") return bad(`${label} is invalid.`);
  const s = v.trim();
  if ((multiline ? CTRL_MULTI : CTRL_SINGLE).test(s)) return bad(`${label} contains invalid characters.`);
  if (s.length < min) return bad(`${label} is required.`);
  if (s.length > max) return bad(`${label} must be ${max.toLocaleString("en-GB")} characters or fewer.`);
  return ok(s);
}

export function isHttpUrl(v: string): string | null {
  try {
    const u = new URL(v);
    if (!/^https?:$/.test(u.protocol)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** Real calendar date, "YYYY-MM-DD", years 1900–2100. */
export function isIsoDate(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1900 || y > 2100) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/**
 * Event time -> timestamptz string.
 *  - "YYYY-MM-DDTHH:mm[:ss]"  (datetime-local): stored as wall-clock time at +00:00 (unchanged behaviour).
 *  - "YYYY-MM-DDTHH:mm[:ss[.fff]]Z" or with a "+hh:mm" offset: kept with its offset.
 */
export function wallClockToTimestamptz(v: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?$/.exec(v);
  if (!m || !isIsoDate(m[1])) return null;
  const [h, mi, s] = [Number(m[2]), Number(m[3]), Number(m[4] ?? 0)];
  if (h > 23 || mi > 59 || s > 59) return null;
  let offset = "+00:00";
  if (m[5] && m[5] !== "Z") {
    if (Number(m[5].slice(1, 3)) > 14 || Number(m[5].slice(4, 6)) > 59) return null;
    offset = m[5];
  }
  return `${m[1]}T${m[2]}:${m[3]}:${String(s).padStart(2, "0")}${offset}`;
}

// ------------------------------------------------------------------ publish
export type ValidEvent = { title: string; starts_at: string; location: string | null; description: string | null };
export type PhotoMeta = { name: string; type: string; size: number };

export type ValidWedding = {
  names: string[];
  date: string;
  venue: string | null;
  story: string | null;
  song_url: string | null;
  events: ValidEvent[];
  photos: PhotoMeta[];
};

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Validates the JSON body of POST /api/weddings (metadata + file descriptors; the files themselves are not sent). */
export function validatePublishBody(raw: unknown): Result<ValidWedding> {
  const b = asRecord(raw);
  if (!b) return bad("Invalid request.");

  // names: array of 1–10 trimmed strings, 1–80 chars. Blank rows (the form's empty extra inputs) are dropped.
  if (!Array.isArray(b.names)) return bad("Please enter at least one name.");
  if (b.names.length > LIMITS.namesMax * 2) return bad(`Please use at most ${LIMITS.namesMax} names.`);
  const names: string[] = [];
  for (const n of b.names) {
    if (typeof n !== "string") return bad("Names are invalid.");
    const r = text(n, "Name", 0, LIMITS.nameMax);
    if (!r.ok) return bad(r.error);
    if (r.value) names.push(r.value);
  }
  if (!names.length) return bad("Please enter at least one name.");
  if (names.length > LIMITS.namesMax) return bad(`Please use at most ${LIMITS.namesMax} names.`);

  const date = typeof b.date === "string" ? b.date.trim() : "";
  if (!isIsoDate(date)) return bad("Please choose a valid date.");

  const venue = text(b.venue, "Venue", 0, LIMITS.venueMax);
  if (!venue.ok) return bad(venue.error);
  const story = text(b.story, "Your story", 0, LIMITS.storyMax, true);
  if (!story.ok) return bad(story.error);

  let songUrl: string | null = null;
  const songRaw = text(b.song, "Song link", 0, LIMITS.songUrlMax);
  if (!songRaw.ok) return bad(songRaw.error);
  if (songRaw.value) {
    songUrl = isHttpUrl(songRaw.value);
    if (!songUrl || songUrl.length > LIMITS.songUrlMax) return bad("That doesn't look like a valid link.");
  }

  // events: array (<= 30) of { title, when | starts_at, location?, description? }
  const events: ValidEvent[] = [];
  if (b.events !== undefined && b.events !== null) {
    if (!Array.isArray(b.events)) return bad("Invalid events.");
    if (b.events.length > LIMITS.eventsMax) return bad(`Please add at most ${LIMITS.eventsMax} events.`);
    for (const item of b.events) {
      const e = asRecord(item);
      if (!e) return bad("Invalid events.");
      const title = text(e.title, "Event title", 1, LIMITS.eventTitleMax);
      if (!title.ok) return bad("Each event needs a title (150 characters or fewer).");
      const whenRaw = typeof e.when === "string" ? e.when : e.starts_at;
      const startsAt = typeof whenRaw === "string" ? wallClockToTimestamptz(whenRaw.trim()) : null;
      if (!startsAt) return bad("Each event needs a valid date and time.");
      const location = text(e.location, "Event location", 0, LIMITS.eventLocationMax);
      const description = text(e.description, "Event description", 0, LIMITS.eventDescriptionMax, true);
      if (!location.ok || !description.ok) return bad("An event's details are too long.");
      events.push({
        title: title.value,
        starts_at: startsAt,
        location: location.value || null,
        description: description.value || null,
      });
    }
  }

  // photos: descriptors of the files the browser will upload directly to Storage via signed URLs.
  if (!Array.isArray(b.photos) || b.photos.length === 0) return bad("Please add at least one photo.");
  if (b.photos.length > LIMITS.photosMax) return bad(`Please upload at most ${LIMITS.photosMax} photos.`);
  const photos: PhotoMeta[] = [];
  for (const item of b.photos) {
    const p = asRecord(item);
    if (!p) return bad("Invalid photos.");
    const name = typeof p.name === "string" ? p.name : "";
    const type = typeof p.type === "string" ? p.type.toLowerCase() : "";
    const size = p.size;
    if (name.length > 500) return bad("A photo's file name is too long.");
    if (!(ALLOWED_IMAGE_TYPES as readonly string[]).includes(type)) {
      return bad("Only JPG, PNG, WebP, GIF, HEIC or AVIF images can be uploaded.");
    }
    if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) return bad("Invalid photo size.");
    if (size > LIMITS.photoBytesMax) return bad(`"${name.slice(0, 60)}" is larger than 10 MB.`);
    photos.push({ name, type, size });
  }

  return ok({
    names,
    date,
    venue: venue.value || null,
    story: story.value || null,
    song_url: songUrl,
    events,
    photos,
  });
}

/** Storage-safe file name (same rules as the original route): [A-Za-z0-9._-], <= 80 chars. */
export function safeFilename(name: string): string {
  const cleaned = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[-.]+/, "")
    .slice(-80)
    .replace(/^[-.]+/, "");
  return cleaned || "photo";
}

/** `<slug>/<index>-<filename>` — always passes PHOTO_PATH_RE for a valid slug. */
export function buildPhotoPath(slug: string, index: number, fileName: string): string {
  return `${slug}/${index}-${safeFilename(fileName)}`;
}

// ------------------------------------------------------------------ RSVP
export type ValidRsvp = {
  guest_name: string;
  email: string | null;
  attending: boolean;
  guest_count: number;
  message: string | null;
};

export function validateRsvpBody(raw: unknown): Result<ValidRsvp> {
  const b = asRecord(raw);
  if (!b) return bad("Invalid request.");

  const guestName = text(b.guest_name, "Name", 1, LIMITS.guestNameMax);
  if (!guestName.ok) return bad("Please enter your name.");

  const email = text(b.email, "Email", 0, LIMITS.emailMax);
  if (!email.ok || (email.value && !EMAIL_RE.test(email.value))) return bad("That doesn't look like a valid email.");

  if (typeof b.attending !== "boolean") return bad("Please tell us if you can make it.");

  const countRaw = b.guest_count === undefined || b.guest_count === null ? 1 : b.guest_count;
  if (typeof countRaw !== "number" || !Number.isInteger(countRaw) || countRaw < 0 || countRaw > LIMITS.guestCountMax) {
    return bad(`Guest count must be between 0 and ${LIMITS.guestCountMax}.`);
  }

  const message = text(b.message, "Your message", 0, LIMITS.messageMax, true);
  if (!message.ok) return bad("Your message is too long or contains invalid characters.");

  return ok({
    guest_name: guestName.value,
    email: email.value || null,
    attending: b.attending,
    guest_count: b.attending ? countRaw : 0,
    message: message.value || null,
  });
}
