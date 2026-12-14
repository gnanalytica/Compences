-- ============================================================================
-- Compences · 1215.0100 · A resident can raise a complaint
-- ----------------------------------------------------------------------------
-- Suite contract §9.7. Until now a resident could only suggest; nothing here
-- modelled "the lift is stuck" or "water is leaking into B-304". A complaint
-- is the society's unit of work: it is raised (from WhatsApp through Field
-- Companion, or later from the app), numbered C-0001, C-0002, … per society,
-- assigned to somebody on the staff or the committee, and moved through
-- open → in progress → resolved → closed (or rejected).
--
--   · complaints, complaint_photos, complaint_events: readable by staff and
--     the committee, by whoever raised it, and by whoever lives in the flat it
--     is about. Nobody writes them directly; the functions below do, and each
--     checks the role and writes a line on the timeline.
--   · complaint-photos: a private bucket. A photo can be opened by whoever
--     can see its complaint.
--   · fc_act gains the action 'complain', and tells the action which request
--     it belongs to (app.fc_request), so photo paths are checked against the
--     request that stored them.
--   · fc_act_seen: asked before the photos are fetched, so a retry gets the
--     first answer even after the links to the photos have expired.
--   · fc_complaints: a member's own complaints, or (staff and committee) the
--     open ones.
--   · fc_todo lists open complaints nobody has taken, and those assigned to
--     the asker. fc_me lists the asker's flats, so Field Companion can say
--     which flat a complaint is about.
--   · raise_complaint, set_complaint_status, assign_complaint: the app's own
--     writes, for signed-in members.
--
-- Everything is additive: new types, tables, functions and a bucket, one new
-- column with a default (communities.complaint_seq), and fc_act, fc_todo and
-- fc_me replaced with bodies that answer exactly as before plus the new parts.
-- Field Companion reads answers leniently, so the new keys change nothing for
-- a Field Companion that does not know them yet.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
alter table public.communities add column complaint_seq integer not null default 0;

comment on column public.communities.complaint_seq is
  'The last complaint number given out in this society; app.next_complaint_number moves it on.';

create type public.complaint_status as enum ('open', 'in_progress', 'resolved', 'closed', 'rejected');
create type public.complaint_category as enum (
  'plumbing', 'electrical', 'lift', 'water', 'security', 'housekeeping',
  'parking', 'garden', 'structure', 'noise', 'other');

create table public.complaints (
  id            uuid primary key default extensions.gen_random_uuid(),
  community_id  uuid not null references public.communities (id) on delete cascade,
  number        integer not null,
  raised_by     uuid references public.memberships (id) on delete set null,
  area          text not null,
  unit_id       uuid references public.units (id) on delete set null,
  location      text,
  category      public.complaint_category not null default 'other',
  title         text not null,
  details       text,
  status        public.complaint_status not null default 'open',
  assignee_id   uuid references public.memberships (id) on delete set null,
  raised_via    text not null default 'app',
  fc_request_id uuid unique,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  resolved_at   timestamptz,
  closed_at     timestamptz,
  constraint complaints_number_key unique (community_id, number),
  constraint complaints_area check (area in ('flat', 'common')),
  -- A flat that is later removed leaves its complaints behind, about no flat.
  constraint complaints_flat_names_a_unit
    check (area = 'common' and unit_id is null or area = 'flat'),
  constraint complaints_location_length check (location is null or length(location) <= 120),
  constraint complaints_title_length check (length(btrim(title)) between 1 and 120),
  constraint complaints_details_length check (details is null or length(details) <= 2000),
  constraint complaints_raised_via check (raised_via in ('app', 'whatsapp'))
);

create index complaints_community_status_idx
  on public.complaints (community_id, status, created_at desc);
create index complaints_unit_idx on public.complaints (unit_id) where unit_id is not null;
create index complaints_raised_by_idx on public.complaints (raised_by) where raised_by is not null;
create index complaints_assignee_idx on public.complaints (assignee_id) where assignee_id is not null;

create trigger complaints_touch_updated_at
  before update on public.complaints
  for each row execute function app.touch_updated_at();

create table public.complaint_photos (
  id           uuid primary key default extensions.gen_random_uuid(),
  complaint_id uuid not null references public.complaints (id) on delete cascade,
  community_id uuid not null references public.communities (id) on delete cascade,
  storage_path text not null unique,
  mime_type    text not null,
  size_bytes   integer not null,
  sha256       text,
  fc_media_id  uuid,
  position     smallint not null,
  created_at   timestamptz not null default now(),
  constraint complaint_photos_position_key unique (complaint_id, position),
  constraint complaint_photos_mime check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  constraint complaint_photos_size check (size_bytes between 1 and 10485760),
  constraint complaint_photos_sha256 check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  constraint complaint_photos_position check (position between 0 and 3),
  constraint complaint_photos_path check (
    split_part(storage_path, '/', 1) = community_id::text
    and split_part(storage_path, '/', 2) = 'complaints')
);

create table public.complaint_events (
  id           uuid primary key default extensions.gen_random_uuid(),
  complaint_id uuid not null references public.complaints (id) on delete cascade,
  community_id uuid not null references public.communities (id) on delete cascade,
  at           timestamptz not null default clock_timestamp(),
  actor_id     uuid references public.memberships (id) on delete set null,
  kind         text not null,
  from_value   text,
  to_value     text,
  note         text,
  constraint complaint_events_kind check (kind in ('raised', 'status', 'assigned', 'note')),
  constraint complaint_events_note_length check (note is null or length(note) <= 1000)
);

create index complaint_events_complaint_idx on public.complaint_events (complaint_id, at);

-- ---------------------------------------------------------------------------
-- 2. Who can see a complaint
-- ---------------------------------------------------------------------------
-- Staff and the committee; whoever raised it; whoever lives in its flat now.
-- Used by the policies below, so it stays callable by signed-in members.
create function app.can_see_complaint(p_community uuid, p_raised_by uuid, p_unit uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select app.is_staff(p_community)
      or (p_raised_by is not null and p_raised_by = app.my_membership_id(p_community))
      or (p_unit is not null and exists (
            select 1 from public.unit_occupants o
             where o.unit_id = p_unit
               and o.moved_out_on is null
               and o.membership_id = app.my_membership_id(p_community)));
$$;
revoke execute on function app.can_see_complaint(uuid, uuid, uuid) from public, anon;
grant execute on function app.can_see_complaint(uuid, uuid, uuid) to authenticated, service_role;

alter table public.complaints enable row level security;
alter table public.complaint_photos enable row level security;
alter table public.complaint_events enable row level security;

-- Reading only. Every write goes through a function below.
revoke all on public.complaints, public.complaint_photos, public.complaint_events
  from anon, authenticated;
grant select on public.complaints, public.complaint_photos, public.complaint_events
  to authenticated;

create policy complaints_select_visible
  on public.complaints for select to authenticated
  using (app.can_see_complaint(community_id, raised_by, unit_id));

create policy complaint_photos_select_visible
  on public.complaint_photos for select to authenticated
  using (exists (select 1 from public.complaints c where c.id = complaint_id));

create policy complaint_events_select_visible
  on public.complaint_events for select to authenticated
  using (exists (select 1 from public.complaints c where c.id = complaint_id));

-- ---------------------------------------------------------------------------
-- 3. Photos
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('complaint-photos', 'complaint-photos', false, 10485760,
        array['image/jpeg', 'image/png', 'image/webp', 'image/heic'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- A photo opens for whoever can see its complaint (the complaints policy
-- decides, inside the subquery).
create policy complaint_photos_read_visible
  on storage.objects for select to authenticated
  using (
    bucket_id = 'complaint-photos'
    and exists (
      select 1
        from public.complaint_photos p
        join public.complaints c on c.id = p.complaint_id
       where p.storage_path = storage.objects.name)
  );

-- The app's raise form uploads into a folder of the member's own, which
-- raise_complaint then checks. Photos from WhatsApp are stored by the server.
create policy complaint_photos_upload_own
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'complaint-photos'
    and app.is_member(app.try_uuid((storage.foldername(name))[1]))
    and (storage.foldername(name))[2] = 'complaints'
    and (storage.foldername(name))[3]
        = 'web-' || app.my_membership_id(app.try_uuid((storage.foldername(name))[1]))::text
  );

-- ---------------------------------------------------------------------------
-- 4. Helpers
-- ---------------------------------------------------------------------------
-- The next number in a society. The row lock on the society serialises two
-- complaints raised at once. It never goes backwards, even if the counter
-- were ever reset by hand.
create function app.next_complaint_number(p_community uuid)
returns integer
language sql
volatile
security definer
set search_path = ''
as $$
  update public.communities c
     set complaint_seq = greatest(c.complaint_seq,
                                  coalesce((select max(x.number) from public.complaints x
                                             where x.community_id = p_community), 0)) + 1
   where c.id = p_community
  returning c.complaint_seq;
$$;

-- C-0012. Four digits at least; a society past C-9999 keeps counting.
create function app.complaint_label(p_number integer)
returns text
language sql
immutable
set search_path = ''
as $$
  select 'C-' || case when p_number < 10000 then lpad(p_number::text, 4, '0')
                      else p_number::text end;
$$;

-- The categories, read from the type, so the message lists them all.
create function app.complaint_category_of(p_value text)
returns public.complaint_category
language plpgsql
stable
set search_path = ''
as $$
declare
  v text := lower(btrim(coalesce(p_value, '')));
begin
  if v = '' then
    return 'other';
  end if;
  if v not in (select unnest(enum_range(null::public.complaint_category))::text) then
    raise exception 'The category is one of %',
      array_to_string(enum_range(null::public.complaint_category)::text[], ', ')
      using errcode = '22023';
  end if;
  return v::public.complaint_category;
end;
$$;

-- Everybody on the staff and the committee hears of a new complaint, except
-- whoever raised it.
create function app.notify_complaint_raised(p_complaint public.complaints)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.notify(
    p_complaint.community_id,
    array(select u from app.member_user_ids(p_complaint.community_id,
                                            array['staff', 'committee']::public.member_role[]) u
           where u is distinct from (select m.user_id from public.memberships m
                                      where m.id = p_complaint.raised_by)),
    'complaint_new',
    'Complaint ' || app.complaint_label(p_complaint.number) || ': ' || p_complaint.title,
    coalesce('Flat ' || app.flat_label(p_complaint.unit_id), p_complaint.location, 'Common area'),
    jsonb_build_object('screen', 'complaint', 'complaintId', p_complaint.id));
end;
$$;

-- The flats a member lives in now, the primary one first.
create function app.current_flats(p_membership uuid)
returns table (unit_id uuid, is_primary boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select o.unit_id, o.is_primary
    from public.unit_occupants o
   where o.membership_id = p_membership
     and o.moved_out_on is null
   order by o.is_primary desc, o.created_at;
$$;

-- ---------------------------------------------------------------------------
-- 5. A complaint from chat
-- ---------------------------------------------------------------------------
-- Photos arrive already stored by the server, under
-- {community}/complaints/{requestId}/, and are only recorded here.
create function app.fc_act_complain(p_me public.memberships, p_args jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_title    text := app.fc_text(p_args, 'title', 120, 'A title', true);
  v_details  text := app.fc_text(p_args, 'details', 2000, 'The details', false);
  v_location text := app.fc_text(p_args, 'location', 120, 'The place', false);
  v_area     text := p_args ->> 'area';
  v_category public.complaint_category := app.complaint_category_of(p_args ->> 'category');
  v_unit_arg text := nullif(btrim(coalesce(p_args ->> 'unitId', '')), '');
  v_unit     uuid;
  v_photos   jsonb := coalesce(p_args -> 'photos', '[]'::jsonb);
  v_request  text := nullif(current_setting('app.fc_request', true), '');
  v_prefix   text;
  v_photo    jsonb;
  v_path     text;
  v_size     numeric;
  v_number   integer;
  v_row      public.complaints;
  v_i        integer := 0;
begin
  if v_area is null or v_area not in ('flat', 'common') then
    raise exception 'The area is flat or common' using errcode = '22023';
  end if;
  if v_unit_arg is not null then
    v_unit := app.try_uuid(v_unit_arg);
    if v_unit is null then
      raise exception 'unitId must be a flat''s id' using errcode = '22023';
    end if;
  end if;

  if v_area = 'common' then
    if v_unit is not null then
      raise exception 'A common-area complaint names no flat' using errcode = '22023';
    end if;
  elsif app.fc_is_staff(p_me) then
    -- Staff and the committee speak for any flat, and must say which.
    if v_unit is null then
      raise exception 'Say which flat it is about' using errcode = '22023';
    end if;
    if not exists (select 1 from public.units u
                    where u.id = v_unit and u.community_id = p_me.community_id) then
      raise exception 'not_found' using errcode = 'P0002';
    end if;
  elsif v_unit is not null then
    -- A resident, about a flat they live in, and no other.
    if not exists (select 1 from app.current_flats(p_me.id) f where f.unit_id = v_unit) then
      raise exception 'not_found' using errcode = 'P0002';
    end if;
  else
    -- A resident without a flat named: their one flat, or their primary one.
    select f.unit_id into v_unit from app.current_flats(p_me.id) f
     where (select count(*) from app.current_flats(p_me.id)) = 1 or f.is_primary
     limit 1;
    if v_unit is null then
      raise exception 'Choose the flat' using errcode = '55000';
    end if;
  end if;

  if jsonb_typeof(v_photos) <> 'array' or jsonb_array_length(v_photos) > 4 then
    raise exception 'At most 4 photos' using errcode = '22023';
  end if;
  if jsonb_array_length(v_photos) > 0 then
    -- Set by fc_act for this request alone. Without it no path can be right.
    if v_request is null then
      raise exception 'The photos belong to no request' using errcode = '22023';
    end if;
    v_prefix := p_me.community_id::text || '/complaints/' || v_request || '/';
    for v_photo in select value from jsonb_array_elements(v_photos) loop
      v_path := v_photo ->> 'path';
      if v_path is null
         or left(v_path, length(v_prefix)) is distinct from v_prefix
         or position('/' in substr(v_path, length(v_prefix) + 1)) > 0
         or length(v_path) = length(v_prefix) then
        raise exception 'A photo is not where this request stored it' using errcode = '22023';
      end if;
      if (v_photo ->> 'mimeType') is null
         or (v_photo ->> 'mimeType') not in ('image/jpeg', 'image/png', 'image/webp') then
        raise exception 'A photo is a JPEG, PNG or WebP' using errcode = '22023';
      end if;
      if jsonb_typeof(v_photo -> 'sizeBytes') is distinct from 'number' then
        raise exception 'A photo''s size is required' using errcode = '22023';
      end if;
      v_size := (v_photo ->> 'sizeBytes')::numeric;
      if v_size <> trunc(v_size) or v_size < 1 or v_size > 10485760 then
        raise exception 'A photo is at most 10 MiB' using errcode = '22023';
      end if;
      if (v_photo ->> 'sha256') is null or (v_photo ->> 'sha256') !~ '^[0-9a-f]{64}$' then
        raise exception 'A photo''s sha256 is required' using errcode = '22023';
      end if;
      if (v_photo ->> 'fcMediaId') is not null and app.try_uuid(v_photo ->> 'fcMediaId') is null then
        raise exception 'fcMediaId must be a uuid' using errcode = '22023';
      end if;
    end loop;
  end if;

  v_number := app.next_complaint_number(p_me.community_id);
  insert into public.complaints (community_id, number, raised_by, area, unit_id, location,
                                 category, title, details, raised_via, fc_request_id)
  values (p_me.community_id, v_number, p_me.id, v_area, v_unit, v_location,
          v_category, v_title, v_details, 'whatsapp', app.try_uuid(v_request))
  returning * into v_row;

  for v_photo in select value from jsonb_array_elements(v_photos) loop
    insert into public.complaint_photos (complaint_id, community_id, storage_path, mime_type,
                                         size_bytes, sha256, fc_media_id, position)
    values (v_row.id, v_row.community_id, v_photo ->> 'path', v_photo ->> 'mimeType',
            (v_photo ->> 'sizeBytes')::integer, v_photo ->> 'sha256',
            app.try_uuid(v_photo ->> 'fcMediaId'), v_i);
    v_i := v_i + 1;
  end loop;

  insert into public.complaint_events (complaint_id, community_id, actor_id, kind, to_value)
  values (v_row.id, v_row.community_id, p_me.id, 'raised', 'open');

  perform app.notify_complaint_raised(v_row);

  return jsonb_build_object(
    'ok', true,
    'result', jsonb_build_object('id', v_row.id, 'number', app.complaint_label(v_row.number),
                                 'status', v_row.status, 'photos', v_i),
    'url', app.fc_base(p_me.community_id) || '/complaints/' || v_row.id);
end;
$$;

-- The one door for every write, as in 1214.0200, plus 'complain', and the
-- request id told to the action (for the photo paths).
create or replace function public.fc_act(
  p_community uuid, p_membership uuid, p_phone text,
  p_request_id uuid, p_action text, p_args jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me      public.memberships := app.fc_actor(p_community, p_membership, p_phone);
  v_row     uuid;
  v_prev    public.fc_requests;
  v_outcome jsonb;
  v_args    jsonb := coalesce(p_args, '{}'::jsonb);
begin
  if p_request_id is null then
    raise exception 'requestId is required' using errcode = '22023';
  end if;
  if p_action is null or p_action not in
     ('suggest', 'register_activity', 'volunteer', 'add_task', 'update_task', 'file_expense',
      'complain') then
    raise exception 'Unknown action' using errcode = '22023';
  end if;
  if jsonb_typeof(v_args) <> 'object' then
    raise exception 'The action''s fields must be an object' using errcode = '22023';
  end if;

  insert into public.fc_requests (request_id, community_id, membership_id, action)
  values (p_request_id, p_community, v_me.id, p_action)
  on conflict (request_id) do nothing
  returning id into v_row;

  if v_row is null then
    select r.* into v_prev from public.fc_requests r where r.request_id = p_request_id;
    if v_prev.community_id <> p_community
       or v_prev.membership_id is distinct from v_me.id
       or v_prev.action <> p_action
       or v_prev.outcome is null then
      raise exception 'That requestId was already used for another request'
        using errcode = '23505';
    end if;
    return v_prev.outcome;
  end if;

  perform set_config('app.fc_request', p_request_id::text, true);
  v_outcome := case p_action
    when 'suggest'           then app.fc_act_suggest(v_me, v_args)
    when 'register_activity' then app.fc_act_register_activity(v_me, v_args)
    when 'volunteer'         then app.fc_act_volunteer(v_me, v_args)
    when 'add_task'          then app.fc_act_add_task(v_me, v_args)
    when 'update_task'       then app.fc_act_update_task(v_me, v_args)
    when 'file_expense'      then app.fc_act_file_expense(v_me, v_args)
    when 'complain'          then app.fc_act_complain(v_me, v_args)
  end;
  perform set_config('app.fc_request', '', true);

  update public.fc_requests set outcome = v_outcome where id = v_row;
  return v_outcome;
end;
$$;

-- What fc_act answered the first time for this request, or null when it has
-- not seen it. Read-only, so the server asks it before fetching anything.
-- A request id that is somebody else's, or another action's, is a conflict.
create function public.fc_act_seen(
  p_community uuid, p_membership uuid, p_phone text, p_request_id uuid, p_action text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me   public.memberships := app.fc_actor(p_community, p_membership, p_phone);
  v_prev public.fc_requests;
begin
  if p_request_id is null then
    raise exception 'requestId is required' using errcode = '22023';
  end if;
  select r.* into v_prev from public.fc_requests r where r.request_id = p_request_id;
  if v_prev.id is null then
    return null;
  end if;
  if v_prev.community_id <> p_community
     or v_prev.membership_id is distinct from v_me.id
     or v_prev.action is distinct from p_action then
    raise exception 'That requestId was already used for another request' using errcode = '23505';
  end if;
  return v_prev.outcome;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Reads
-- ---------------------------------------------------------------------------
-- 'mine': the asker's own complaints and their flat's, newest first.
-- 'open': staff and the committee only; open and in progress, oldest first.
-- At most 20, and how many more there are.
create function public.fc_complaints(
  p_community uuid, p_membership uuid, p_phone text, p_scope text default 'mine')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me    public.memberships := app.fc_actor(p_community, p_membership, p_phone);
  v_scope text := coalesce(nullif(p_scope, ''), 'mine');
  v_base  text := app.fc_base(p_community);
  v_total integer;
  v_items jsonb;
begin
  if v_scope not in ('mine', 'open') then
    raise exception 'scope is mine or open' using errcode = '22023';
  end if;
  if v_scope = 'open' and not app.fc_is_staff(v_me) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;

  with picked as (
    select c.*
      from public.complaints c
     where c.community_id = p_community
       and case when v_scope = 'open'
                then c.status in ('open', 'in_progress')
                else c.raised_by = v_me.id
                     or c.unit_id in (select f.unit_id from app.current_flats(v_me.id) f)
           end
  ),
  page as (
    select p.*,
           row_number() over (order by
             case when v_scope = 'open' then p.created_at end asc,
             case when v_scope = 'mine' then p.created_at end desc,
             p.id) as n
      from picked p
  )
  select (select count(*)::integer from picked),
         coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'id', x.id,
           'number', app.complaint_label(x.number),
           'title', app.fc_clip(x.title, 120),
           'status', x.status,
           'area', x.area,
           'unit', app.fc_clip(app.flat_label(x.unit_id), 100),
           'location', app.fc_clip(x.location, 120),
           'category', x.category,
           'raisedAt', x.created_at,
           'assignee', (select app.fc_clip(coalesce(nullif(btrim(q.full_name), ''), 'Somebody'), 200)
                          from public.memberships m join public.profiles q on q.id = m.user_id
                         where m.id = x.assignee_id),
           'photos', (select count(*)::integer from public.complaint_photos ph
                       where ph.complaint_id = x.id),
           'url', v_base || case when v_scope = 'open' then '/admin/complaints/'
                                 else '/complaints/' end || x.id))
           order by x.n), '[]'::jsonb)
    into v_total, v_items
    from page x
   where x.n <= 20;

  return jsonb_build_object('complaints', v_items, 'more', greatest(v_total - 20, 0));
end;
$$;

-- As in 1214.0200, plus open complaints nobody has taken or the asker holds.
create or replace function public.fc_todo(p_community uuid, p_membership uuid, p_phone text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me        public.memberships := app.fc_actor(p_community, p_membership, p_phone);
  v_base      text := app.fc_base(p_community);
  v_committee boolean := v_me.role = 'committee';
  v_alone     boolean;
  v_result    jsonb;
begin
  if not app.fc_is_staff(v_me) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  v_alone := v_committee and (
    select count(*) from public.memberships m
     where m.community_id = p_community and m.status = 'active' and m.role = 'committee') = 1;

  with items (kind, title, subtitle, amount, event_name, url, created_at) as (
    select 'join_request'::text, r.claimed_name,
           coalesce('Flat ' || app.flat_label(r.unit_id), 'Works for the society'),
           null::numeric, null::text, v_base || '/people/requests', r.created_at
      from public.join_requests r
     where r.community_id = p_community and r.status = 'pending'

    union all
    select 'payment_to_confirm',
           coalesce(p.full_name, 'Flat ' || app.flat_label(c.unit_id), 'A resident'),
           concat_ws(' · ', 'Flat ' || app.flat_label(c.unit_id), 'Ref ' || c.reference),
           c.amount, e.name, v_base || '/admin/events/' || e.slug || '?tab=payments', c.created_at
      from public.contributions c
      join public.events e on e.id = c.event_id
      left join public.memberships m on m.id = c.membership_id
      left join public.profiles p on p.id = m.user_id
     where c.community_id = p_community and c.status = 'pending'
       and (v_alone or c.membership_id is distinct from v_me.id)

    union all
    select 'bill_to_approve', x.name,
           concat_ws(' · ', x.category, x.vendor,
             case when app.event_surplus(x.event_id) < x.amount
                  then 'takes the event ' || app.money(x.amount - app.event_surplus(x.event_id))
                       || ' over what it collected'
             end),
           x.amount, e.name, v_base || '/admin/events/' || e.slug || '?tab=bills', x.created_at
      from public.expenses x
      join public.events e on e.id = x.event_id
     where v_committee and x.community_id = p_community and x.status = 'pending'
       and (v_alone or coalesce(x.revised_by, x.requested_by) is distinct from v_me.id)

    union all
    select 'bill_sent_back', x.name, coalesce(x.review_note, 'Sent back for changes'),
           x.amount, e.name, v_base || '/admin/events/' || e.slug || '?tab=bills', x.updated_at
      from public.expenses x
      join public.events e on e.id = x.event_id
     where x.community_id = p_community and x.status = 'changes_requested'
       and x.requested_by = v_me.id

    union all
    select 'campaign_to_review', e.name, 'Target ' || app.money(e.fund_target),
           e.fund_target, e.name, v_base || '/events/' || e.slug, e.created_at
      from public.events e
     where v_committee and e.community_id = p_community and e.status = 'proposed'

    union all
    select 'suggestion_to_review', s.name, initcap(s.kind) || coalesce(' · ' || e.name, ''),
           null::numeric, e.name,
           case when e.slug is not null then v_base || '/events/' || e.slug || '#vote'
                else v_base || '/suggest' end,
           s.created_at
      from public.activity_suggestions s
      left join public.events e on e.id = s.event_id
     where v_committee and s.community_id = p_community and s.status = 'new'

    union all
    select 'flat_change', coalesce(p.full_name, 'A resident'),
           concat_ws(' · ',
             coalesce('Now at ' || app.flat_label(r.unit_id), 'No longer in a flat'),
             'was ' || app.flat_label(o.unit_id),
             r.note),
           null::numeric, null::text, v_base || '/people', r.created_at
      from public.unit_change_requests r
      join public.memberships m on m.id = r.membership_id
      left join public.profiles p on p.id = m.user_id
      left join public.unit_occupants o
             on o.membership_id = r.membership_id and o.moved_out_on is null
     where v_committee and r.community_id = p_community and r.status = 'pending'

    union all
    select 'overspent', e.name,
           'society balance ' || app.money(app.society_pool(p_community)),
           -app.event_surplus(e.id), e.name, v_base || '/events/' || e.slug || '#money',
           e.created_at
      from public.events e
     where v_committee and e.community_id = p_community
       and e.status <> 'cancelled'
       and app.event_surplus(e.id) < 0

    union all
    -- Reports, once per thing reported, and never one about the asker's own
    -- post (somebody else decides those) unless there is nobody else.
    select 'report_to_review',
           case g.subject_kind
             when 'listing' then 'Listing: ' || coalesce(g.excerpt, 'no longer there')
             else initcap(g.subject_kind) || ' reported'
           end,
           case when g.report_count > 1 then g.report_count || ' neighbours' end,
           null::numeric, null::text, v_base || '/admin/reports', g.first_at
      from (
        select (array_agg(r.subject_kind order by r.created_at))[1] as subject_kind,
               (array_agg(r.excerpt order by r.created_at))[1] as excerpt,
               count(*)::integer as report_count,
               min(r.created_at) as first_at
          from public.content_reports r
         where r.community_id = p_community
           and r.status = 'open'
           and (v_alone or r.author_id is distinct from v_me.id)
           and coalesce(r.listing_id, r.review_id, r.comment_id, r.member_id) is not null
         group by coalesce(r.listing_id, r.review_id, r.comment_id, r.member_id)
      ) g

    union all
    -- A complaint waiting for somebody: nobody has taken it, or it is the
    -- asker's to take up.
    select 'complaint_open', app.complaint_label(k.number) || ' · ' || k.title,
           concat_ws(' · ',
             coalesce('Flat ' || app.flat_label(k.unit_id), k.location, 'Common area'),
             initcap(k.category::text),
             case when k.assignee_id = v_me.id then 'Assigned to you' end),
           null::numeric, null::text, v_base || '/admin/complaints/' || k.id, k.created_at
      from public.complaints k
     where k.community_id = p_community
       and k.status = 'open'
       and (k.assignee_id is null or k.assignee_id = v_me.id)
  )
  select jsonb_build_object(
    'joinRequests', count(*) filter (where kind = 'join_request'),
    'pendingContributions', count(*) filter (where kind = 'payment_to_confirm'),
    'pendingExpenses', count(*) filter (where kind in ('bill_to_approve', 'bill_sent_back')),
    'reports', count(*) filter (where kind = 'report_to_review'),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
               'kind', i.kind,
               'title', app.fc_clip(coalesce(i.title, ''), 300),
               'subtitle', app.fc_clip(i.subtitle, 300),
               'amountPaise', case when i.amount is null then null else app.fc_paise(i.amount) end,
               'eventName', app.fc_clip(i.event_name, 300), 'url', i.url)
               order by i.created_at desc)
        -- The kinds that were here before complaints keep their places;
        -- complaints take the places left over (the list stays at 15).
        from (select * from items
               order by (kind = 'complaint_open'), created_at desc limit 15) i
    ), '[]'::jsonb))
  into v_result
  from items;

  return v_result;
end;
$$;

-- As in 1214.0200, plus the flats the asker lives in now, so Field Companion
-- can say which one a complaint is about.
create or replace function public.fc_me(p_community uuid, p_membership uuid, p_phone text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me public.memberships := app.fc_actor(p_community, p_membership, p_phone);
begin
  return (
    select jsonb_build_object(
             'ref', 'm:' || v_me.id,
             'name', app.fc_clip(coalesce(nullif(btrim(p.full_name), ''), 'A resident'), 200),
             'role', v_me.role,
             'flat', app.fc_flat(v_me.id),
             'society', app.fc_clip(c.name, 200),
             'timezone', app.fc_clip(c.timezone, 80),
             'appUrl', app.fc_base(c.id),
             'flats', coalesce((
               select jsonb_agg(jsonb_build_object(
                        'id', f.unit_id,
                        'label', app.fc_clip(app.flat_label(f.unit_id), 100)))
                 from (select * from app.current_flats(v_me.id) limit 20) f
             ), '[]'::jsonb))
      from public.profiles p, public.communities c
     where p.id = v_me.user_id and c.id = p_community
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. The app's own writes
-- ---------------------------------------------------------------------------
-- A complaint from the app. Photos are uploaded first, into the member's own
-- folder ({community}/complaints/web-{membership}/…); the storage object says
-- what each is.
create function public.raise_complaint(
  p_community uuid, p_area text, p_unit uuid, p_location text, p_category text,
  p_title text, p_details text, p_photo_paths text[] default '{}')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me       public.memberships;
  v_title    text := nullif(btrim(coalesce(p_title, '')), '');
  v_details  text := nullif(btrim(coalesce(p_details, '')), '');
  v_location text := nullif(btrim(coalesce(p_location, '')), '');
  v_category public.complaint_category := app.complaint_category_of(p_category);
  v_unit     uuid := p_unit;
  v_paths    text[] := coalesce(p_photo_paths, '{}');
  v_prefix   text;
  v_object   record;
  v_row      public.complaints;
  v_i        integer := 0;
begin
  select m.* into v_me from public.memberships m
   where m.id = app.my_membership_id(p_community)
     and m.role in ('resident', 'staff', 'committee');
  if v_me.id is null then
    raise exception 'Only members of this society can raise a complaint' using errcode = '42501';
  end if;
  if v_title is null or length(v_title) > 120 then
    raise exception 'A title is required, up to 120 characters' using errcode = '22023';
  end if;
  if length(v_details) > 2000 or length(v_location) > 120 then
    raise exception 'The details or the place are too long' using errcode = '22023';
  end if;
  if p_area is null or p_area not in ('flat', 'common') then
    raise exception 'The area is flat or common' using errcode = '22023';
  end if;

  if p_area = 'common' then
    v_unit := null;
  elsif app.fc_is_staff(v_me) then
    if v_unit is null or not exists (select 1 from public.units u
                                      where u.id = v_unit and u.community_id = p_community) then
      raise exception 'Choose the flat' using errcode = '22023';
    end if;
  elsif v_unit is not null then
    if not exists (select 1 from app.current_flats(v_me.id) f where f.unit_id = v_unit) then
      raise exception 'You can raise a complaint about your own flat only' using errcode = '42501';
    end if;
  else
    select f.unit_id into v_unit from app.current_flats(v_me.id) f
     where (select count(*) from app.current_flats(v_me.id)) = 1 or f.is_primary
     limit 1;
    if v_unit is null then
      raise exception 'Choose the flat' using errcode = '55000';
    end if;
  end if;

  if cardinality(v_paths) > 4 then
    raise exception 'At most 4 photos' using errcode = '22023';
  end if;

  insert into public.complaints (community_id, number, raised_by, area, unit_id, location,
                                 category, title, details, raised_via)
  values (p_community, app.next_complaint_number(p_community), v_me.id, p_area, v_unit,
          v_location, v_category, v_title, v_details, 'app')
  returning * into v_row;

  v_prefix := p_community::text || '/complaints/web-' || v_me.id::text || '/';
  for v_i in 1 .. cardinality(v_paths) loop
    if left(v_paths[v_i], length(v_prefix)) is distinct from v_prefix then
      raise exception 'A photo is not in your own folder' using errcode = '42501';
    end if;
    select o.name, o.metadata into v_object
      from storage.objects o
     where o.bucket_id = 'complaint-photos' and o.name = v_paths[v_i];
    if v_object.name is null then
      raise exception 'A photo was not uploaded' using errcode = 'P0002';
    end if;
    insert into public.complaint_photos (complaint_id, community_id, storage_path, mime_type,
                                         size_bytes, position)
    values (v_row.id, p_community, v_paths[v_i], v_object.metadata ->> 'mimetype',
            (v_object.metadata ->> 'size')::integer, v_i - 1);
  end loop;

  insert into public.complaint_events (complaint_id, community_id, actor_id, kind, to_value)
  values (v_row.id, p_community, v_me.id, 'raised', 'open');
  perform app.notify_complaint_raised(v_row);
  return v_row.id;
end;
$$;

-- Moves a complaint on. Staff and the committee may set any status; whoever
-- raised it may only close it. The same status again changes nothing.
create function public.set_complaint_status(p_complaint uuid, p_status text, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row    public.complaints;
  v_me     uuid;
  v_status public.complaint_status;
  v_note   text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select c.* into v_row from public.complaints c where c.id = p_complaint for update;
  if v_row.id is null or not app.can_see_complaint(v_row.community_id, v_row.raised_by, v_row.unit_id) then
    raise exception 'No such complaint' using errcode = 'P0002';
  end if;
  v_me := app.my_membership_id(v_row.community_id);
  if p_status is null
     or p_status not in (select unnest(enum_range(null::public.complaint_status))::text) then
    raise exception 'A complaint is open, in_progress, resolved, closed or rejected'
      using errcode = '22023';
  end if;
  v_status := p_status::public.complaint_status;
  if length(v_note) > 1000 then
    raise exception 'The note is longer than 1000 characters' using errcode = '22023';
  end if;
  -- raised_by is null once the raiser's membership is gone: then only staff
  -- and the committee may move it, never another occupant of the flat.
  if not app.is_staff(v_row.community_id)
     and not (coalesce(v_row.raised_by = v_me, false) and v_status = 'closed') then
    raise exception 'Only staff and the committee can change a complaint; you can close your own'
      using errcode = '42501';
  end if;
  if v_status = v_row.status then
    return;
  end if;

  update public.complaints
     set status = v_status,
         resolved_at = case when v_status = 'resolved' then now()
                            when v_status in ('open', 'in_progress') then null
                            else resolved_at end,
         closed_at = case when v_status in ('closed', 'rejected') then now() else null end
   where id = v_row.id;

  insert into public.complaint_events (complaint_id, community_id, actor_id, kind,
                                       from_value, to_value, note)
  values (v_row.id, v_row.community_id, v_me, 'status', v_row.status::text, v_status::text, v_note);
end;
$$;

-- Hands a complaint to somebody on the staff or the committee, or to nobody.
create function public.assign_complaint(p_complaint uuid, p_assignee uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.complaints;
begin
  select c.* into v_row from public.complaints c where c.id = p_complaint for update;
  if v_row.id is null or not app.is_staff(v_row.community_id) then
    raise exception 'Only staff and the committee assign complaints' using errcode = '42501';
  end if;
  if p_assignee is not null and not exists (
       select 1 from public.memberships m
        where m.id = p_assignee and m.community_id = v_row.community_id
          and m.status = 'active' and m.role in ('staff', 'committee')) then
    raise exception 'A complaint goes to somebody on the staff or the committee'
      using errcode = '22023';
  end if;
  if p_assignee is not distinct from v_row.assignee_id then
    return;
  end if;

  update public.complaints set assignee_id = p_assignee where id = v_row.id;
  insert into public.complaint_events (complaint_id, community_id, actor_id, kind,
                                       from_value, to_value)
  values (v_row.id, v_row.community_id, app.my_membership_id(v_row.community_id), 'assigned',
          v_row.assignee_id::text, p_assignee::text);
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Who may call what
-- ---------------------------------------------------------------------------
do $$
declare
  v_fn text;
begin
  -- Field Companion's, through the service role alone. fc_act, fc_todo and
  -- fc_me keep the grants they had.
  foreach v_fn in array array[
    'public.fc_act_seen(uuid,uuid,text,uuid,text)',
    'public.fc_complaints(uuid,uuid,text,text)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;

  -- The app's, for signed-in members; each checks the role itself.
  foreach v_fn in array array[
    'public.raise_complaint(uuid,text,uuid,text,text,text,text,text[])',
    'public.set_complaint_status(uuid,text,text)',
    'public.assign_complaint(uuid,uuid)'
  ] loop
    execute format('revoke execute on function %s from public, anon', v_fn);
    execute format('grant execute on function %s to authenticated, service_role', v_fn);
  end loop;

  -- Only ever called from the functions above.
  foreach v_fn in array array[
    'app.next_complaint_number(uuid)',
    'app.complaint_label(integer)',
    'app.complaint_category_of(text)',
    'app.notify_complaint_raised(public.complaints)',
    'app.current_flats(uuid)',
    'app.fc_act_complain(public.memberships,jsonb)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', v_fn);
  end loop;
end;
$$;
