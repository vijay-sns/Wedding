-- 002_rate_limits.sql  (REVIEW DRAFT — not applied anywhere)
--
-- Run in the Supabase SQL Editor AFTER supabase/schema.sql. Safe to re-run.
-- supabase/schema.sql itself is intentionally left untouched.
--
-- WHY: schema.sql let the public anon key (shipped to every browser) call publish_wedding(),
-- INSERT into rsvps and INSERT into the wedding-photos bucket. Anyone could therefore bypass the
-- Next.js API routes and skip Turnstile + rate limits by talking to Supabase directly.
-- After this migration, ALL writes are performed by the API routes using a server-only
-- SUPABASE_SERVICE_ROLE_KEY (which bypasses RLS). The anon key keeps READ-ONLY access to
-- weddings / wedding_events (the public /w/[slug] page) and public photo URLs.
--
-- ORDER MATTERS: deploy the app code that uses the service-role key together with (or just before)
-- running this migration; the OLD app build stops being able to publish/RSVP once this has run.

-- ------------------------------------------------------------------------------------------
-- 1) publish_wedding(): no longer callable with the anon / authenticated roles
-- ------------------------------------------------------------------------------------------
-- NB: on Supabase, new functions are granted to anon/authenticated by default privileges, so
-- "revoke ... from public" alone is NOT enough — the roles must be revoked explicitly.
revoke all on function public.publish_wedding(text, text[], date, text, text, text, text[], jsonb)
  from public, anon, authenticated;
grant execute on function public.publish_wedding(text, text[], date, text, text, text, text[], jsonb)
  to service_role;

-- ------------------------------------------------------------------------------------------
-- 2) rsvps: no anon/authenticated inserts
-- ------------------------------------------------------------------------------------------
drop policy if exists "Anyone can RSVP" on public.rsvps;
-- Belt and braces: even if someone re-adds a policy later, the role has no table privilege.
revoke insert, update, delete, truncate on public.rsvps           from anon, authenticated;
revoke insert, update, delete, truncate on public.weddings        from anon, authenticated;
revoke insert, update, delete, truncate on public.wedding_events  from anon, authenticated;
-- (anon keeps SELECT on weddings + wedding_events via the existing RLS read policies; rsvps stays unreadable.)

-- ------------------------------------------------------------------------------------------
-- 3) Storage: no anon/authenticated uploads to wedding-photos
-- ------------------------------------------------------------------------------------------
-- The bucket stays PUBLIC, so photos are still served by URL. Uploads now happen only through
-- signed upload URLs that the server issues (createSignedUploadUrl, service role) after the
-- Turnstile + rate-limit checks. Storage still enforces the 10 MB / image-mime limits on them.
drop policy if exists "Anyone can upload wedding photos" on storage.objects;

-- ------------------------------------------------------------------------------------------
-- 4) Rate-limit counters (Postgres, fixed window)
-- ------------------------------------------------------------------------------------------
-- ip_hash : HMAC-SHA256 of the client IP (never the raw IP), hex
-- scope   : 'publish'  or  'rsvp:<slug>'
create table if not exists public.rate_limits (
  ip_hash      text        not null,
  scope        text        not null check (char_length(scope) <= 200),
  count        int         not null default 0,
  window_start timestamptz not null default now(),
  expires_at   timestamptz not null,
  primary key (ip_hash, scope)
);
create index if not exists rate_limits_expires_idx on public.rate_limits (expires_at);

-- RLS on, and NO policies and NO grants for API roles: only service_role (and the SECURITY DEFINER
-- function below) can touch this table.
alter table public.rate_limits enable row level security;
revoke all on public.rate_limits from public, anon, authenticated;

-- Atomically counts one hit and says whether it is still within the limit.
--   returns true  -> allowed (this hit is #1..p_limit within the current window)
--   returns false -> over the limit (the hit is still counted)
-- One INSERT ... ON CONFLICT DO UPDATE statement => race-free under concurrency (row lock on the PK).
-- Expired windows are reset in the same statement. Expired rows of other keys are deleted on each call
-- (cheap: indexed on expires_at). For a busy site, swap for the pg_cron job at the bottom.
create or replace function public.check_rate_limit(
  p_key            text,
  p_scope          text,
  p_limit          int,
  p_window_seconds int
) returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_count int;
begin
  if p_key is null or p_key = '' or p_scope is null or p_scope = ''
     or p_limit is null or p_limit < 1
     or p_window_seconds is null or p_window_seconds < 1 then
    raise exception 'invalid rate limit arguments';
  end if;

  delete from public.rate_limits where expires_at < now();

  insert into public.rate_limits as r (ip_hash, scope, count, window_start, expires_at)
  values (p_key, p_scope, 1, now(), now() + make_interval(secs => p_window_seconds))
  on conflict (ip_hash, scope) do update
    set count        = case when r.expires_at <= now() then 1 else r.count + 1 end,
        window_start = case when r.expires_at <= now() then now() else r.window_start end,
        expires_at   = case when r.expires_at <= now()
                            then now() + make_interval(secs => p_window_seconds)
                            else r.expires_at end
  returning r.count into v_count;

  return v_count <= p_limit;
end;
$$;

revoke all on function public.check_rate_limit(text, text, int, int) from public, anon, authenticated;
grant execute on function public.check_rate_limit(text, text, int, int) to service_role;

-- ------------------------------------------------------------------------------------------
-- OPTIONAL alternative/addition to delete-on-read: scheduled cleanup with pg_cron
-- (Database -> Extensions -> enable "pg_cron", then run:)
--
-- select cron.schedule(
--   'purge-rate-limits', '*/15 * * * *',
--   $$ delete from public.rate_limits where expires_at < now() $$
-- );
-- -- and, if you use it, you may remove the DELETE line from check_rate_limit().
