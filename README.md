# Keepsake — wedding site generator (Next.js + Supabase)

Fill in the landing form → **Generate my wedding site** → a unique page is published at `/w/<slug>`
(e.g. `/w/lash-ananya-rohan`) with names, date, venue, story, photo gallery, schedule, song link and an RSVP form.
Many weddings can be hosted from one deployment.

Stack: Next.js (App Router, TypeScript), `@supabase/supabase-js`, Supabase Postgres + Storage.
**Only the publishable anon key is used — there is no service_role key anywhere in this project.**

## ✅ Definition of done (non-negotiable)

**ONE real wedding site must be created end-to-end** — real data entered through the generate flow, real photos
uploaded to Supabase Storage, and a live unique `/w/[slug]` URL rendering that wedding's page — **before any Vercel
deployment, paid hosting, or extra features are considered.** No simulated success counts (there are no mocks or
fallback data paths in this code; without real Supabase credentials, Generate shows an error).
The schema, security policies and publishing flow are **reviewed together with the owner before anything goes live.**

> Status: **build-verified only** (`npm run build` passes). **Not** yet verified end-to-end against a real Supabase project.

## Setup & local test checklist

Tick these off in order:

- [ ] **Supabase project created** and **keys in `.env.local`** (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`) — see "Supabase setup"
- [ ] **`supabase/schema.sql` run** in the Supabase SQL Editor (no errors)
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
   - **Never** copy or use the `service_role` / secret key.
6. Paste them into `.env.local`:
   ```
   NEXT_PUBLIC_SUPABASE_URL=https://abcdefgh.supabase.co
   NEXT_PUBLIC_SUPABASE_ANON_KEY=<your publishable key>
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

## Vercel — later, only after the local definition of done passes

**Do not deploy until the checklist above is fully ticked and the schema/security review is done.** Then: import the repo in
Vercel, set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` (optionally `NEXT_PUBLIC_SLUG_PREFIX`) in
Project Settings → Environment Variables, deploy. `vercel.json` raises the publish route's max duration to 60 s.

## How publishing works

1. Browser validates (≥1 photo, ≥1 name, date, optional URL, events need title + time) and POSTs `multipart/form-data` to `/api/weddings`.
2. The route re-validates everything server-side (counts, lengths, image type, 10 MB/file, ≤20 photos).
3. Slug: names → lowercase, accents stripped, non-alphanumerics → `-`, names joined with `-`, optional `NEXT_PUBLIC_SLUG_PREFIX` first.
   The route reads existing slugs with the same prefix and picks the first free of `base`, `base-2`, `base-3`, ….
4. Photos are uploaded (anon key) to bucket `wedding-photos` at `<slug>/<index>-<filename>`.
5. The route calls the database function `publish_wedding(...)` (anon key). In **one transaction** it validates input,
   inserts the `weddings` row (re-checking uniqueness, appending `-2`, `-3`… if another request raced), inserts `wedding_events`,
   and returns the final slug.
6. The client does `router.push('/w/<slug>')`. `app/w/[slug]/page.tsx` (server component) reads the wedding, events and public photo URLs
   with the anon key; `notFound()` for unknown slugs.
7. RSVPs POST to `/api/weddings/[slug]/rsvp`, which inserts into `rsvps` under the anon INSERT policy.

If anything fails before step 5, no wedding row exists (the form shows the error in its message area).

## 🔍 Pre-Go-Live Review (joint decisions — nothing below has been changed yet)

These items must be discussed and decided together **before any deployment**. They are documented only; no fixes have been applied.

1. **Abuse protection (anon key in the browser).** The public anon key ships to every visitor, so anyone can call `publish_wedding`, upload photos, or spam RSVPs — there is currently no rate limiting and no captcha. Real protection needs a server-side secret (e.g. a service role key or a captcha secret used only in API routes).
   - **Decide:** add rate limiting, a captcha, or both — and accept a server-side secret to support it.

2. **Orphaned photos on failed publish.** Photos upload before the wedding row is created. If publishing fails partway, those files stay in `wedding-photos/<slug>/` with no wedding row and no automatic cleanup (anon has no delete permission by design).
   - **Decide:** an automated cleanup strategy (e.g. scheduled job removing folders with no matching wedding) or accept manual cleanup in the Supabase dashboard.

3. **No owner accounts.** There is no per-wedding login. Editing a wedding and reading RSVPs happen only in the Supabase dashboard.
   - **Decide:** is per-wedding owner auth required for v1, or is a dashboard-only workflow acceptable?

4. **Vercel request size limit (~4.5 MB).** **Current state:** photos are sent from the browser to the Next.js route `/api/weddings`, which then uploads them to Supabase Storage. This works locally but **will fail on Vercel** for any submission over ~4.5 MB total (HTTP 413). The storage policy already allows direct browser uploads with the anon key, but the client does **not** use that path yet.
   - **Decide/confirm:** switch to direct browser-to-Supabase Storage uploads (form then sends only file paths to the API) before any Vercel deploy, and document the final path here.

5. **Timezones and HEIC photos.** Event times are stored exactly as typed, with no timezone conversion. HEIC/HEIF photos upload successfully but most browsers (everything except Safari) cannot display them.
   - **Decide:** are timezone handling and HEIC-to-JPEG conversion in scope for v1?

## Security model & things to review before going live

- **Anon can**: read `weddings`/`wedding_events`; call `publish_wedding()`; insert `rsvps`; upload new objects matching
  `<slug>/<n>-<filename>` to `wedding-photos`. **Anon cannot**: insert/update/delete `weddings`/`wedding_events` directly, read `rsvps`,
  list/overwrite/delete storage objects.
- **Spam/abuse (not solvable with anon-only)**: the anon key is public (it's in the browser bundle), so anyone can call
  `publish_wedding`, upload files (≤10 MB each, images only, but unlimited count) and post RSVPs. Before launch add rate limiting/CAPTCHA
  (e.g. Turnstile + Vercel WAF), or move writes behind a server-only secret (which would need a service role key — deliberately not used here).
- **Orphaned files**: no anon delete policy, so a failed publish can leave uploaded photos with no wedding row. Clean up manually / scheduled job.
- **No owners / no editing**: no accounts or edit links; edit or delete weddings in the Supabase dashboard.
- **RSVP privacy**: RSVPs (with guest emails) aren't readable through the API; view them in the Table Editor. Anyone can RSVP to any wedding, repeatedly.
- **Slug collisions**: handled in the route (probe) and atomically in `publish_wedding`. In a rare race the photo folder may differ from the final slug (paths are stored in the row, so it still works). Slugs are public and guessable.
- **Storage limits**: bucket is public (anyone with a file URL can view it), 10 MB/file; free tier has 1 GB. HEIC stores fine but most browsers can't display it in `<img>`.
- **Vercel request-body limit (~4.5 MB)**: photos are posted through a Next.js route, so serverless deployments reject larger bodies (HTTP 413).
  Fine locally; before deploying, upload photos directly from the browser to Storage (the anon INSERT policy already allows it) or compress client-side.
- **Event times** are stored as wall-clock times (no timezone conversion).
- `.env.local` is git-ignored; only publishable values belong there.
