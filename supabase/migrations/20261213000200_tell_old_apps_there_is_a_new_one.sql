-- Telling people on an old copy of the app that there is a newer one.
--
-- Until now every phone reported the same version ("1.0.0"), because that is
-- the version name and it never changes; the build number that does change
-- (Play 13, App Store 4, ...) was never recorded. So nobody could tell who was
-- behind. This migration adds:
--
--   1. public.app_releases: the newest build in each store, and the oldest
--      build that still works. The app reads it, signed in or not, and shows a
--      gentle "there is a newer version" card when it is behind, or a full
--      screen "please update" when it is older than the oldest that works.
--   2. device_push_tokens.native_build: the build each phone is running,
--      written by the app with its push token.
--   3. app.send_update_push(platform): one push per person, per release, to
--      people whose phone on that platform is on an older build. Run by hand
--      once a release is live in the store.

-- ---------------------------------------------------------------------------
-- 1. What is in the stores
-- ---------------------------------------------------------------------------
create table public.app_releases (
  platform       text primary key check (platform in ('ios', 'android')),
  -- The newest build people can install from the store.
  latest_build   integer not null check (latest_build > 0),
  -- Builds below this no longer work (say, after a change the old app cannot
  -- read) and are asked to update before going on. 0: every build still works.
  minimum_build  integer not null default 0 check (minimum_build >= 0),
  updated_at     timestamptz not null default now(),
  constraint app_releases_minimum_not_ahead check (minimum_build <= latest_build)
);

comment on table public.app_releases is
  'Newest and oldest-supported native build per store. Bump latest_build once a release is live, then run app.send_update_push(platform).';

create trigger app_releases_touch
  before update on public.app_releases
  for each row execute function app.touch_updated_at();

alter table public.app_releases enable row level security;

-- Read before sign-in too: an app too old to sign in still has to be told.
create policy app_releases_read on public.app_releases
  for select to anon, authenticated using (true);

-- Only the service role (and the dashboard) changes what is in the stores.
revoke insert, update, delete, truncate, references, trigger
  on public.app_releases from anon, authenticated;
grant select on public.app_releases to anon, authenticated;

-- What is live today: Play build 13 and App Store build 4. Nobody is told to
-- update until these are raised for a newer build.
insert into public.app_releases (platform, latest_build, minimum_build) values
  ('android', 13, 0),
  ('ios', 4, 0);

-- ---------------------------------------------------------------------------
-- 2. Which build each phone runs
-- ---------------------------------------------------------------------------
-- Written by the app next to its push token. Empty for every phone that
-- registered before this, which all count as older than anything released
-- after it.
alter table public.device_push_tokens
  add column native_build integer check (native_build > 0);

-- ---------------------------------------------------------------------------
-- 3. Telling them
-- ---------------------------------------------------------------------------
-- One inbox row per person behind on that platform, already marked read so it
-- does not sit in their unread count after they update. The push dispatcher
-- sends an 'app_update' row only to that person's phones on that platform
-- that are still behind (apps/web/.../push-dispatch/route.ts), so an updated
-- iPhone is not nagged because an old tablet is.
--
-- Each person is told once per release: running it twice, or for a release
-- they were already told about, sends nothing new.
create or replace function app.send_update_push(p_platform text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_latest integer;
  v_store  text;
  v_count  integer;
begin
  if p_platform is null or p_platform not in ('ios', 'android') then
    raise exception 'Platform must be ios or android';
  end if;

  select latest_build into v_latest from public.app_releases where platform = p_platform;
  if v_latest is null then
    raise exception 'No release recorded for %', p_platform;
  end if;

  v_store := case p_platform when 'ios' then 'the App Store' else 'Google Play' end;

  insert into public.notifications (community_id, user_id, kind, title, body, data, read_at)
  select distinct
         null::uuid,
         t.user_id,
         'app_update',
         'Compences has an update',
         'A newer version is in ' || v_store || '. Update to get the latest from your society.',
         jsonb_build_object('screen', 'app_update', 'platform', p_platform, 'build', v_latest),
         now()
    from public.device_push_tokens t
   where t.platform = p_platform
     and coalesce(t.native_build, 0) < v_latest
     and not exists (
       select 1 from public.notifications n
        where n.user_id = t.user_id
          and n.kind = 'app_update'
          and n.data ->> 'platform' = p_platform
          and (n.data ->> 'build')::integer >= v_latest
     );

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke execute on function app.send_update_push(text) from public, anon, authenticated;
grant execute on function app.send_update_push(text) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Registering a phone
-- ---------------------------------------------------------------------------
-- The app used to upsert its row directly. When a phone changed hands between
-- accounts (sign out, sign in as someone else), the row still belonged to the
-- first account, the row policy hid it from the second, and the upsert failed
-- quietly: pushes kept going to the old account, and the build never updated.
-- A token is one app on one phone, so whoever is signed in on it now owns it.
create or replace function public.register_push_token(
  p_token        text,
  p_platform     text,
  p_app_version  text,
  p_native_build integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
begin
  if v_user is null then
    raise exception 'Sign in to get notifications';
  end if;
  if p_token is null or p_token !~ '^Expo(nent)?PushToken\[[^\]]+\]$' then
    raise exception 'Not a push token';
  end if;
  if p_platform is null or p_platform not in ('ios', 'android') then
    raise exception 'Platform must be ios or android';
  end if;

  insert into public.device_push_tokens (user_id, token, platform, app_version, native_build, last_seen_at)
  values (v_user, p_token, p_platform, left(p_app_version, 40), nullif(p_native_build, 0), now())
  on conflict (token) do update
     set user_id      = excluded.user_id,
         platform     = excluded.platform,
         app_version  = excluded.app_version,
         native_build = excluded.native_build,
         last_seen_at = excluded.last_seen_at;
end;
$$;

revoke execute on function public.register_push_token(text, text, text, integer) from public, anon;
grant execute on function public.register_push_token(text, text, text, integer) to authenticated, service_role;
