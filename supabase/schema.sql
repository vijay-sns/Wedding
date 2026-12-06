-- Keepsake · Supabase schema (weddings) — designed for the PUBLISHABLE ANON KEY ONLY.
-- Run in the Supabase SQL Editor. Safe to re-run.
--
-- Security model (no service_role key anywhere in the app):
--   weddings / wedding_events : anon can SELECT only. Rows are created ONLY through the
--                               publish_wedding() function (SECURITY DEFINER, validates input).
--   rsvps                     : anon can INSERT (validated by policy); nobody can SELECT via the API.
--   storage 'wedding-photos'  : public bucket (served by URL), anon can INSERT objects whose path matches
--                               <slug>/<index>-<filename>; no update/delete/list for anon.

create extension if not exists pgcrypto;

-- ------------------------------------------------------------- weddings
create table if not exists public.weddings (
  id          uuid primary key default gen_random_uuid(),
  slug        text unique not null
              check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 90),
  names       text[] not null
              check (cardinality(names) between 1 and 10),
  event_date  date not null,
  venue       text check (char_length(venue) <= 200),
  story       text check (char_length(story) <= 5000),
  song_url    text check (song_url ~* '^https?://' and char_length(song_url) <= 2000),
  photo_paths text[] default '{}'
              check (cardinality(photo_paths) <= 20),
  created_at  timestamptz default now()
);

-- ------------------------------------------------------- wedding_events
create table if not exists public.wedding_events (
  id          uuid primary key default gen_random_uuid(),
  wedding_id  uuid not null references public.weddings(id) on delete cascade,
  title       text not null check (char_length(title) between 1 and 150),
  starts_at   timestamptz,
  location    text check (char_length(location) <= 200),
  description text check (char_length(description) <= 1000),
  sort        int not null default 0
);
create index if not exists wedding_events_wedding_idx on public.wedding_events (wedding_id, sort);

-- ----------------------------------------------------------------- rsvps
create table if not exists public.rsvps (
  id          uuid primary key default gen_random_uuid(),
  wedding_id  uuid not null references public.weddings(id) on delete cascade,
  guest_name  text not null check (char_length(guest_name) between 1 and 200),
  email       text check (char_length(email) <= 254),
  attending   boolean not null,
  guest_count int not null default 1 check (guest_count between 0 and 20),
  message     text check (char_length(message) <= 2000),
  created_at  timestamptz default now()
);
create index if not exists rsvps_wedding_idx on public.rsvps (wedding_id, created_at desc);

-- ------------------------------------------------------------------ RLS
alter table public.weddings       enable row level security;
alter table public.wedding_events enable row level security;
alter table public.rsvps          enable row level security;

drop policy if exists "Weddings are publicly readable" on public.weddings;
create policy "Weddings are publicly readable"
  on public.weddings for select to anon, authenticated using (true);

drop policy if exists "Wedding events are publicly readable" on public.wedding_events;
create policy "Wedding events are publicly readable"
  on public.wedding_events for select to anon, authenticated using (true);

-- Deliberately NO insert/update/delete policies on weddings or wedding_events:
-- the only way to create them with the anon key is publish_wedding() below.

-- RSVPs: anyone can submit for an existing wedding. Not readable via the API (guest emails stay private).
drop policy if exists "Anyone can RSVP" on public.rsvps;
create policy "Anyone can RSVP"
  on public.rsvps for insert to anon, authenticated
  with check (exists (select 1 from public.weddings w where w.id = wedding_id));

-- ------------------------------------------------------ publish_wedding()
-- Atomically creates a wedding and its events. Picks p_slug, or p_slug-2, p_slug-3, … if taken.
-- SECURITY DEFINER so anon doesn't need INSERT rights on the tables; all input is validated here.
create or replace function public.publish_wedding(
  p_slug        text,
  p_names       text[],
  p_event_date  date,
  p_venue       text,
  p_story       text,
  p_song_url    text,
  p_photo_paths text[],
  p_events      jsonb
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_candidate text;
  v_id        uuid;
  v_path      text;
  v_name      text;
begin
  if p_slug is null or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or char_length(p_slug) > 80 then
    raise exception 'invalid slug';
  end if;
  if p_names is null or cardinality(p_names) not between 1 and 10 then
    raise exception 'between 1 and 10 names required';
  end if;
  foreach v_name in array p_names loop
    if char_length(btrim(v_name)) not between 1 and 100 then
      raise exception 'invalid name';
    end if;
  end loop;
  if p_event_date is null then raise exception 'date required'; end if;
  if p_photo_paths is null or cardinality(p_photo_paths) not between 1 and 20 then
    raise exception 'between 1 and 20 photos required';
  end if;
  foreach v_path in array p_photo_paths loop
    -- must look like what the storage INSERT policy allows: <slug>/<index>-<filename>
    if v_path !~ '^[a-z0-9]+(-[a-z0-9]+)*/[0-9]+-[A-Za-z0-9._-]{1,80}$' then
      raise exception 'invalid photo path';
    end if;
  end loop;
  if p_events is null or jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events) > 20 then
    raise exception 'invalid events';
  end if;

  for i in 1..50 loop
    v_candidate := case when i = 1 then p_slug else p_slug || '-' || i end;
    begin
      insert into public.weddings (slug, names, event_date, venue, story, song_url, photo_paths)
      values (v_candidate, p_names, p_event_date, nullif(btrim(p_venue), ''), nullif(btrim(p_story), ''),
              nullif(btrim(p_song_url), ''), p_photo_paths)
      returning id into v_id;
      exit;
    exception when unique_violation then
      v_id := null; -- slug taken (race): try the next suffix
    end;
  end loop;
  if v_id is null then raise exception 'could not allocate slug'; end if;

  insert into public.wedding_events (wedding_id, title, starts_at, location, description, sort)
  select v_id,
         btrim(e.value->>'title'),
         nullif(e.value->>'starts_at', '')::timestamptz,
         nullif(btrim(e.value->>'location'), ''),
         nullif(btrim(e.value->>'description'), ''),
         (e.ordinality - 1)::int
  from jsonb_array_elements(p_events) with ordinality as e(value, ordinality);

  return v_candidate;
end;
$$;

revoke all on function public.publish_wedding(text, text[], date, text, text, text, text[], jsonb) from public;
grant execute on function public.publish_wedding(text, text[], date, text, text, text, text[], jsonb)
  to anon, authenticated;

-- -------------------------------------------------------------- storage
-- Public bucket: photos are served by URL without any SELECT policy (so anon cannot list the bucket).
-- 10 MB per file, image types only (enforced by Storage itself).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'wedding-photos', 'wedding-photos', true, 10485760,
  array['image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif','image/avif']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Anon may upload NEW objects (no upsert/overwrite, no delete) only under <slug>/<index>-<filename>.
drop policy if exists "Wedding photos are publicly readable" on storage.objects;
drop policy if exists "Anyone can upload wedding photos" on storage.objects;
create policy "Anyone can upload wedding photos"
  on storage.objects for insert to anon, authenticated
  with check (
    bucket_id = 'wedding-photos'
    and name ~ '^[a-z0-9]+(-[a-z0-9]+)*/[0-9]+-[A-Za-z0-9._-]{1,80}$'
  );
