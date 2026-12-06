# Keepsake — wedding site generator (Next.js + Supabase)

Fill in the landing form → **Generate my wedding site** → a unique page is published at `/w/<slug>`
(e.g. `/w/lash-ananya-rohan`) with names, date, venue, story, photo gallery, schedule, song link and an RSVP form.
Many weddings can be hosted from one deployment.

Stack: Next.js (App Router, TypeScript), `@supabase/supabase-js`, Supabase Postgres + Storage.
**Reads use the publishable anon key. All writes (publish, RSVP, photo upload URLs, rate-limit counters) go through API routes using a server-only `SUPABASE_SERVICE_ROLE_KEY` — see "Abuse protection" below.**

## ✅ Definition of done (non-negotiable)

**ONE real wedding site must be created end-to-end** — real data entered through the generate flow, real photos
uploaded to Supabase Storage, and a live unique `/w/[slug]` URL rendering that wedding's page — **before any Vercel
deployment, paid hosting, or extra features are considered.** No simulated success counts (there are no mocks or
fallback data paths in this code; without real Supabase credentials, Generate shows an error).
The schema, security policies and publishing flow are **reviewed together with the owner before anything goes live.**

> Status: **build-verified only** (`npm run build` passes). **Not** yet verified end-to-end against a real Supabase project.

## Setup & local test checklist

Tick these off in order:

- [ ] **Supabase project created** and **keys in `.env.local`** (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`) — see "Supabase setup"
- [ ] **Turnstile keys in `.env.local`** (Cloudflare test keys are fine locally) — see "Abuse protection"
- [ ] **`supabase/schema.sql` run**, then **`supabase/migrations/002_rate_limits.sql` run** in the Supabase SQL Editor (no errors)
- [ ] **`npm install`** done
- [ ] **`npm run dev`** running, http://localhost:3000 loads
- [ ] **Generate flow creates a wedding** with real data (check the new row in Table Editor → `weddings`)
- [ ] **Photos upload to Supabase Storage** (files under `<slug>/` in the `wedding-photos` bucket)
- [ ] **`/w/<slug>` renders correctly** (names, date, photos, schedule, song; RSVP adds a row to `rsvps`)
- [ ] **No console errors** — browser DevTools console and the terminal running `npm run dev`

## Supabase setup (do this yourself, in the dashboard)

1. Sign in at https://supabase.com/dashboard → **New project**.
2. Pick your organization; name it e.g. `wedding-sites`.
3. Generate a strong database password and save it in your password manager (the app doesn't use it).
4. Region: **South Asia (Mumbai)**. Plan: **Free**. Create the project and wait a minute or two.
5. **Project Settings → API**: copy
   - **Project URL** (like `https://abcdefgh.supabase.co`)
   - **Publishable key** (older dashboards: "anon public")
   - **Secret / `service_role` key**: copy it too, but ONLY into `SUPABASE_SERVICE_ROLE_KEY` (server-side; never `NEXT_PUBLIC_`, never committed).
6. Paste them into `.env.local`:
   ```
   NEXT_PUBLIC_SUPABASE_URL=https://abcdefgh.supabase.co
   NEXT_PUBLIC_SUPABASE_ANON_KEY=<your publishable key>
   SUPABASE_SERVICE_ROLE_KEY=<your secret / service_role key>
   ```
7. **SQL Editor → New query** → paste all of `supabase/schema.sql` → **Run**. It creates the tables, RLS policies,
   the `publish_wedding()` function, the public `wedding-photos` bucket and its upload policy. Safe to re-run.

## Run locally

Prerequisites: **Node.js 18.18+ (Node 20 LTS recommended)** and npm.

```bash
unzip tribute-next.zip -d tribute-next
cd tribute-next
npm install
# edit .env.local — replace the placeholder values (see "Supabase setup"); run schema.sql in Supabase once
npm run dev
```

Open http://localhost:3000, fill the form (≥1 photo, ≥1 name, a date), click **Generate my wedding site**, and you'll be
redirected to `http://localhost:3000/w/<slug>`. Restart `npm run dev` after editing `.env.local`.

## Abuse protection: rate limits & Turnstile

Writes are protected by three layers, in this order, on every request: **input validation → Cloudflare Turnstile → per-IP rate limit**.
`supabase/migrations/002_rate_limits.sql` also removes the anon key's ability to write directly, so these checks cannot be bypassed
by calling Supabase from the browser.

| Endpoint | Limit | Counter scope |
| --- | --- | --- |
| `POST /api/weddings` (start publishing) | **3 per IP per hour** | `publish` |
| `POST /api/weddings/[slug]/rsvp` | **5 per IP per hour, per wedding** | `rsvp:<slug>` |

Over the limit → HTTP 429. Counter-store outage → HTTP 503 (fails closed). Change numbers in `RATE_LIMITS` in `lib/rate-limit.ts`.

**Enable Turnstile**
1. Cloudflare dashboard → **Turnstile** → **Add widget**. Add your hostnames (`localhost` for local dev, your Vercel domain later). Mode: **Managed**.
2. Copy the **Site key** into `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and the **Secret key** into `TURNSTILE_SECRET_KEY` (`.env.local` / Vercel env vars).
3. **Local testing only:** Cloudflare's official *test* keys — site `1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA` (always pass). Never use them in production.
4. Restart `npm run dev`.

**Publish flow** (photos no longer pass through the app server, so Vercel's ~4.5 MB body limit doesn't apply):
`POST /api/weddings` (JSON metadata + Turnstile token → signed upload URLs + signed ticket) → browser uploads each photo straight to
Supabase Storage → `POST /api/weddings/finalize` (ticket → `publish_wedding()`).

## Vercel — later, only after the local definition of done passes

**Do not deploy until the checklist above is fully ticked and the schema/security review is done.** Then: import the repo in
Vercel, set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` (optionally `NEXT_PUBLIC_SLUG_PREFIX`, `RATE_LIMIT_SALT`) in
Project Settings → Environment Variables, deploy. `vercel.json` raises the publish route's max duration to 60 s.

## How publishing works

1. Browser validates (≥1 photo, ≥1 name, date, optional URL, events need title + time), gets a Turnstile token, and POSTs **JSON metadata
   + file descriptors (name/type/size, no file bytes)** to `/api/weddings`.
2. The route validates everything server-side (`lib/validate.ts`), verifies Turnstile, applies the 3/IP/hour rate limit, then picks a free slug
   (`base`, `base-2`, `base-3`, …) and returns one **signed upload URL per photo** plus a signed, 30-minute **ticket** carrying the validated data.
3. The browser uploads each photo directly to `wedding-photos/<slug>/<index>-<filename>` using its signed URL (no anon storage policy any more).
4. The browser POSTs the ticket to `/api/weddings/finalize`. The route verifies the signature/expiry, blocks replays, confirms every photo exists in
   Storage, then calls `publish_wedding(...)` with the service-role client. In **one transaction** it validates input, inserts the `weddings` row
   (re-checking uniqueness), inserts `wedding_events`, and returns the final slug.
5. The client does `router.push('/w/<slug>')`. `app/w/[slug]/page.tsx` (server component) reads the wedding, events and public photo URLs
   with the **anon** key (read-only); `notFound()` for unknown slugs.
6. RSVPs POST (with a Turnstile token) to `/api/weddings/[slug]/rsvp`, which validates, rate-limits (5/IP/hour/slug) and inserts into `rsvps`
   with the service-role client.

If anything fails before step 4, no wedding row exists (the form shows the error). Photos already uploaded stay in Storage (see Pre-Go-Live item 2).

## 🔍 Pre-Go-Live Review (joint decisions — nothing below has been changed yet)

These items must be discussed and decided together **before any deployment**. They are documented only; no fixes have been applied.

1. **Abuse protection (anon key in the browser).** *(Draft patch in this branch adds Turnstile, rate limits and a service-role write path — pending joint review.)* The public anon key ships to every visitor, so anyone can call `publish_wedding`, upload photos, or spam RSVPs — there is currently no rate limiting and no captcha. Real protection needs a server-side secret (e.g. a service role key or a captcha secret used only in API routes).
   - **Decide:** add rate limiting, a captcha, or both — and accept a server-side secret to support it.

2. **Orphaned photos on failed publish.** Photos upload before the wedding row is created. If publishing fails partway, those files stay in `wedding-photos/<slug>/` with no wedding row and no automatic cleanup (anon has no delete permission by design).
   - **Decide:** an automated cleanup strategy (e.g. scheduled job removing folders with no matching wedding) or accept manual cleanup in the Supabase dashboard.

3. **No owner accounts.** There is no per-wedding login. Editing a wedding and reading RSVPs happen only in the Supabase dashboard.
   - **Decide:** is per-wedding owner auth required for v1, or is a dashboard-only workflow acceptable?

4. **Vercel request size limit (~4.5 MB).** *(Draft patch in this branch switches to signed direct-to-Storage uploads — pending joint review.)* **Current state:** photos are sent from the browser to the Next.js route `/api/weddings`, which then uploads them to Supabase Storage. This works locally but **will fail on Vercel** for any submission over ~4.5 MB total (HTTP 413). The storage policy already allows direct browser uploads with the anon key, but the client does **not** use that path yet.
   - **Decide/confirm:** switch to direct browser-to-Supabase Storage uploads (form then sends only file paths to the API) before any Vercel deploy, and document the final path here.

5. **Timezones and HEIC photos.** Event times are stored exactly as typed, with no timezone conversion. HEIC/HEIF photos upload successfully but most browsers (everything except Safari) cannot display them.
   - **Decide:** are timezone handling and HEIC-to-JPEG conversion in scope for v1?

## Security model & things to review before going live

- **Anon can** (after `002_rate_limits.sql`): read `weddings`/`wedding_events` and fetch public photo URLs. **Anon cannot**: write anything,
  call `publish_wedding()`, insert `rsvps`, upload to Storage, read `rsvps` or `rate_limits`. All writes use the server-only service-role key
  inside API routes, behind validation + Turnstile + rate limits. **Never expose `SUPABASE_SERVICE_ROLE_KEY` to the browser.**
- **Remaining abuse surface**: a solved-captcha bot is still capped at 3 publishes/IP/hour and 5 RSVPs/IP/hour/wedding; limits are per IP
  (shared NATs share a quota; IPv6 is bucketed by /64). Photos uploaded but never published are not auto-deleted.
- **Orphaned files**: no anon delete policy, so a failed publish can leave uploaded photos with no wedding row. Clean up manually / scheduled job.
- **No owners / no editing**: no accounts or edit links; edit or delete weddings in the Supabase dashboard.
- **RSVP privacy**: RSVPs (with guest emails) aren't readable through the API; view them in the Table Editor. Anyone can RSVP to any wedding, repeatedly.
- **Slug collisions**: handled in the route (probe) and atomically in `publish_wedding`. In a rare race the photo folder may differ from the final slug (paths are stored in the row, so it still works). Slugs are public and guessable.
- **Storage limits**: bucket is public (anyone with a file URL can view it), 10 MB/file; free tier has 1 GB. HEIC stores fine but most browsers can't display it in `<img>`.
- **Vercel request-body limit (~4.5 MB)**: handled in the draft patch — photos upload straight from the browser to Storage via signed URLs; only small JSON hits the API routes.
- **Event times** are stored as wall-clock times (no timezone conversion).
- `.env.local` is git-ignored; it holds the service-role and Turnstile secret keys, so never commit or share it.
