-- ============================================================================
-- Compences · 1214.0200 · A society can talk to Field Companion
-- ----------------------------------------------------------------------------
-- Field Companion is the WhatsApp assistant. A society's committee links it
-- by typing a one-time code from Field Companion into Admin → Integrations;
-- from then on residents, staff and the committee can ask it what is coming
-- up, what they gave, what the market has, and do the small, low-stakes
-- things a chat is good for: suggest something, sign up, add a task, file a
-- bill for the committee to look at.
--
-- What a chat can never do is the point of the design:
--
--   · move money or approve anything. Approvals, payments and votes end in a
--     link to the app. A bill filed from chat is always pending.
--   · vote. Polls are listed with a link, never with a tally or a ballot.
--   · act for anybody but the person writing. Every call names a membership
--     AND the sender's phone; both are re-checked here, on every call, along
--     with the role, read fresh. A mismatch is a refusal, never a guess.
--   · see another society. The society comes from the link that signed the
--     request, never from anything the request says.
--
-- Field Companion calls Compences with the service role (see
-- apps/web/src/app/api/fc). The service role is blind to the stats views and
-- every auth.uid() helper, so nothing here reads them: each function takes
-- the society and the actor explicitly and works the figures out itself, with
-- the same arithmetic event_stats and todo_items use. Every function is
-- callable by service_role alone.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The link
-- ---------------------------------------------------------------------------
-- One live link per society. Unlinking keeps the row (who linked it, when it
-- ended) and destroys the secret.
create table public.fc_links (
  id           uuid primary key default extensions.gen_random_uuid(),
  community_id uuid not null references public.communities (id) on delete cascade,
  -- Field Companion's id for the link; it travels in x-cp-link.
  fc_link_id   uuid not null,
  fc_org_name  text not null,
  linked_by    uuid references public.memberships (id) on delete set null,
  linked_at    timestamptz not null default now(),
  revoked_at   timestamptz,
  constraint fc_links_org_name_length check (length(btrim(fc_org_name)) between 1 and 200)
);

create unique index fc_links_one_live_per_community
  on public.fc_links (community_id) where revoked_at is null;
create unique index fc_links_fc_link_id on public.fc_links (fc_link_id);

-- The committee can see that the society is linked, and to which
-- organisation. Nobody writes the table but the service role.
alter table public.fc_links enable row level security;
revoke all on public.fc_links from anon, authenticated;
grant select on public.fc_links to authenticated;
create policy fc_links_select_committee
  on public.fc_links for select to authenticated
  using (app.is_committee(community_id));

-- The shared secret both sides sign with. Like api_key_secrets: RLS on and no
-- policy at all, so only the service role reads it.
create table public.fc_link_secrets (
  link_id uuid primary key references public.fc_links (id) on delete cascade,
  secret  text not null,
  constraint fc_link_secrets_shape check (secret ~ '^[0-9a-f]{64}$')
);
alter table public.fc_link_secrets enable row level security;
revoke all on public.fc_link_secrets from anon, authenticated;

-- Every write from chat carries a request id. A retry of the same request
-- gets the stored answer instead of a second suggestion, task or bill.
create table public.fc_requests (
  id            uuid primary key default extensions.gen_random_uuid(),
  request_id    uuid not null,
  community_id  uuid not null references public.communities (id) on delete cascade,
  membership_id uuid references public.memberships (id) on delete set null,
  action        text not null,
  outcome       jsonb,
  created_at    timestamptz not null default now()
);
create unique index fc_requests_request_id on public.fc_requests (request_id);
alter table public.fc_requests enable row level security;
revoke all on public.fc_requests from anon, authenticated;

-- A bill filed from chat may carry a line of explanation for the committee.
alter table public.expenses add column note text;
alter table public.expenses
  add constraint expenses_note_length check (note is null or length(note) <= 500);

-- ---------------------------------------------------------------------------
-- 2. A bill from chat: the copy follows, and nothing is approved without it
-- ---------------------------------------------------------------------------
-- 0930.0100 made every new bill name its vendor and carry a copy. A bill
-- filed from WhatsApp has neither yet: the person filing it gets a link to
-- the bill's page, where they attach the photo. So the one function below
-- that files those bills may insert a pending bill without them, by setting
-- a flag that lasts only for its own transaction; nothing a client sends can
-- set it. And the rule the committee asked for moves to where it matters: no
-- bill is approved until it names its vendor and carries its copy.
--
-- That approval check covers bills filed from this migration on. Bills on the
-- books before it were filed under the old rules (some before 0930.0100, with
-- no copy at all), and 0930.0100 deliberately left them as they were; a bill
-- among them still pending, or revised later, is approved as it always was.
create or replace function app.bill_has_vendor_and_copy()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and new.status = 'pending'
     and coalesce(current_setting('app.bill_to_follow', true), '') = 'on' then
    return new;
  end if;
  if coalesce(btrim(new.vendor), '') = '' then
    raise exception 'Name the vendor this bill is from'
      using errcode = '23514';
  end if;
  if coalesce(btrim(new.bill_url), '') = '' then
    raise exception 'Attach a photo or PDF of the bill'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace function app.approved_bill_has_vendor_and_copy()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.created_at < timestamptz '2026-12-13 00:00:00+05:30' then
    return new;
  end if;
  if coalesce(btrim(new.vendor), '') = '' then
    raise exception 'Name the vendor before approving this bill'
      using errcode = '23514';
  end if;
  if coalesce(btrim(new.bill_url), '') = '' then
    raise exception 'Attach a photo or PDF of the bill before approving it'
      using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke execute on function app.approved_bill_has_vendor_and_copy() from public, anon;

create trigger expenses_approved_has_vendor_and_copy
  before update of status on public.expenses
  for each row
  when (new.status = 'approved' and old.status is distinct from 'approved')
  execute function app.approved_bill_has_vendor_and_copy();

-- ---------------------------------------------------------------------------
-- 3. Small helpers
-- ---------------------------------------------------------------------------
-- Rupees to paise, as a whole number, so nothing downstream does float maths.
create function app.fc_paise(p_amount numeric)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select round(coalesce(p_amount, 0) * 100)::bigint;
$$;

-- Text cut to fit Field Companion. It checks every string's length the way
-- JavaScript counts it, in UTF-16 units, and turns down a whole answer when
-- one string is over. Postgres counts characters, and a character past U+FFFF
-- (most emoji) is two units, so left(x, n) can still be too long. This cuts by
-- units, ends a cut text with "…", and leaves text that fits alone.
create function app.fc_clip(p_text text, p_cap integer)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_keep integer;
  v_text text;
  v_over integer;
begin
  -- Even all emoji, half the cap fits; and a text with more characters than
  -- the cap cannot fit at all.
  if p_text is null or length(p_text) * 2 <= p_cap then
    return p_text;
  end if;
  if length(p_text) <= p_cap
     and length(p_text)
         + length(regexp_replace(p_text, '[^\U00010000-\U0010FFFF]', '', 'g')) <= p_cap then
    return p_text;
  end if;
  -- Room for the ellipsis. A character is one unit or two, so dropping half
  -- the overshoot (rounded up) never drops more than needed; a few rounds at
  -- most.
  v_keep := p_cap - 1;
  loop
    v_text := left(p_text, v_keep);
    v_over := length(v_text)
              + length(regexp_replace(v_text, '[^\U00010000-\U0010FFFF]', '', 'g'))
              - (p_cap - 1);
    exit when v_over <= 0;
    v_keep := v_keep - greatest((v_over + 1) / 2, 1);
  end loop;
  return rtrim(v_text) || '…';
end;
$$;

-- The society's web address in the app, as a path; the API adds the origin.
create function app.fc_base(p_community uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select '/app/' || c.slug from public.communities c where c.id = p_community;
$$;

-- The flat a member lives in now: the primary one if they have several.
create function app.fc_flat(p_membership uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select app.fc_clip(app.flat_label(o.unit_id), 100)
    from public.unit_occupants o
   where o.membership_id = p_membership
     and o.moved_out_on is null
   order by o.is_primary desc, o.created_at
   limit 1;
$$;

-- Today, in the society's own timezone.
create function app.fc_today(p_community uuid)
returns date
language sql
stable
set search_path = ''
as $$
  select (now() at time zone coalesce(c.timezone, 'Asia/Kolkata'))::date
    from public.communities c where c.id = p_community;
$$;

-- An event by id or by slug, within one society only.
create function app.fc_find_event(p_community uuid, p_event text)
returns public.events
language sql
stable
set search_path = ''
as $$
  select e.*
    from public.events e
   where e.community_id = p_community
     and (e.id = app.try_uuid(p_event) or e.slug = lower(btrim(coalesce(p_event, ''))))
   limit 1;
$$;

-- Who is asking. The membership must be active in this society, the
-- society's link live, the member's profile phone still the phone the
-- message came from, and nobody else's profile may claim that phone. The
-- role is read here, fresh, every time. Platform staff get no special
-- treatment: a chat acts only as the person writing it.
create function app.fc_actor(p_community uuid, p_membership uuid, p_phone text)
returns public.memberships
language plpgsql
stable
set search_path = ''
as $$
declare
  v_phone text := app.e164(p_phone);
  v_me    public.memberships;
begin
  if v_phone is not null
     and exists (select 1 from public.fc_links l
                  where l.community_id = p_community and l.revoked_at is null)
     and (select count(*) from public.profiles q where q.phone = v_phone) = 1 then
    select m.* into v_me
      from public.memberships m
      join public.profiles p on p.id = m.user_id
     where m.id = p_membership
       and m.community_id = p_community
       and m.status = 'active'
       and m.role in ('resident', 'staff', 'committee')
       and p.phone = v_phone;
  end if;

  if v_me.id is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  return v_me;
end;
$$;

create function app.fc_is_staff(p_me public.memberships)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_me.role in ('staff', 'committee');
$$;

-- Residents and the committee take part; staff run things.
create function app.fc_participates(p_me public.memberships)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_me.role in ('resident', 'committee');
$$;

-- An event as a card: the figures event_stats shows, worked out here for one
-- event, without event_stats (which the service role cannot read).
create function app.fc_event_card(p_event uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', e.id,
    'slug', e.slug,
    'name', app.fc_clip(e.name, 300),
    'kind', e.kind,
    'status', e.status,
    'startsOn', e.starts_on,
    'endsOn', e.ends_on,
    'fundTargetPaise', case when e.fund_target > 0 then app.fc_paise(e.fund_target) end,
    'raisedPaise', app.fc_paise(f.raised),
    'contributors', coalesce(f.contributors, 0),
    'spentPaise', app.fc_paise(x.spent),
    'availablePaise',
      app.fc_paise(coalesce(f.raised, 0) + mv.carried_in - mv.moved_out - coalesce(x.spent, 0)),
    'readinessPct',
      case when t.total = 0 then null
           else round(t.done::numeric / t.total::numeric * 100)::integer end,
    'url', app.fc_base(e.community_id) || '/events/' || e.slug
  )
  from public.events e
  cross join lateral (
    select sum(c.amount) filter (where c.status = 'succeeded') as raised,
           count(distinct coalesce('unit:' || c.unit_id::text, 'member:' || c.membership_id::text))
             filter (where c.status = 'succeeded') as contributors
      from public.contributions c
     where c.event_id = e.id
  ) f
  cross join lateral (
    select sum(x2.amount) filter (where x2.status = 'approved') as spent
      from public.expenses x2
     where x2.event_id = e.id
  ) x
  cross join lateral (
    select coalesce(sum(m.amount) filter (where m.to_event_id = e.id), 0) as carried_in,
           coalesce(sum(m.amount) filter (where m.from_event_id = e.id), 0) as moved_out
      from public.fund_movements m
     where m.to_event_id = e.id or m.from_event_id = e.id
  ) mv
  cross join lateral (
    select count(*) as total, count(*) filter (where t2.status = 'done') as done
      from public.event_tasks t2
     where t2.event_id = e.id
  ) t
  where e.id = p_event;
$$;

-- Polls a member may see listed: open ones, not tied to an event they could
-- not see.
create function app.fc_open_polls(p_me public.memberships)
returns setof public.polls
language sql
stable
set search_path = ''
as $$
  select p.*
    from public.polls p
    left join public.events e on e.id = p.event_id
   where p.community_id = p_me.community_id
     and p.status = 'voting'
     and (p.closes_at is null or p.closes_at > now())
     and (e.id is null or e.status not in ('draft', 'proposed') or app.fc_is_staff(p_me));
$$;

-- ---------------------------------------------------------------------------
-- 4. Reads
-- ---------------------------------------------------------------------------

-- The link a signed request names, with its secret. Only a live link.
create function public.fc_link_lookup(p_fc_link uuid)
returns table (community_id uuid, community_slug text, secret text)
language sql
stable
security definer
set search_path = ''
as $$
  select l.community_id, c.slug, s.secret
    from public.fc_links l
    join public.fc_link_secrets s on s.link_id = l.id
    join public.communities c on c.id = l.community_id
   where l.fc_link_id = p_fc_link
     and l.revoked_at is null;
$$;

-- Who a phone belongs to in this society. Phones are typed by residents and
-- nothing stops two profiles typing the same one; when they have, the phone
-- names nobody, because guessing would let one neighbour be another.
create function public.fc_identify(p_community uuid, p_phone text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_phone text := app.e164(p_phone);
begin
  if v_phone is null
     or not exists (select 1 from public.fc_links l
                     where l.community_id = p_community and l.revoked_at is null)
     or (select count(*) from public.profiles q where q.phone = v_phone) <> 1 then
    return jsonb_build_object('people', '[]'::jsonb);
  end if;

  -- Field Companion takes at most 20 people for a phone.
  return jsonb_build_object('people', coalesce((
    select jsonb_agg(jsonb_build_object(
             'ref', 'm:' || x.id,
             'name', app.fc_clip(coalesce(nullif(btrim(x.full_name), ''), 'A resident'), 200),
             'role', x.role,
             'flat', app.fc_flat(x.id),
             'society', app.fc_clip(x.society, 200))
             order by x.created_at)
      from (select m.id, m.role, m.created_at, p.full_name, c.name as society
              from public.memberships m
              join public.profiles p on p.id = m.user_id
              join public.communities c on c.id = m.community_id
             where m.community_id = p_community
               and m.status = 'active'
               and m.role in ('resident', 'staff', 'committee')
               and p.phone = v_phone
             order by m.created_at
             limit 20) x
  ), '[]'::jsonb));
end;
$$;

create function public.fc_me(p_community uuid, p_membership uuid, p_phone text)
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
             'appUrl', app.fc_base(c.id))
      from public.profiles p, public.communities c
     where p.id = v_me.user_id and c.id = p_community
  );
end;
$$;

create function public.fc_overview(p_community uuid, p_membership uuid, p_phone text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me    public.memberships := app.fc_actor(p_community, p_membership, p_phone);
  v_today date := app.fc_today(p_community);
begin
  return jsonb_build_object(
    'society', (select app.fc_clip(c.name, 200) from public.communities c where c.id = p_community),
    'events', coalesce((
      select jsonb_agg(app.fc_event_card(e.id) order by e.starts_on, e.name)
        from (select e2.id, e2.starts_on, e2.name
                from public.events e2
               where e2.community_id = p_community
                 and e2.status = 'published'
                 and coalesce(e2.ends_on, e2.starts_on) >= v_today
               order by e2.starts_on, e2.name
               limit 10) e
    ), '[]'::jsonb),
    -- What the role may read, exactly as announcements_select_audience lets
    -- the app show it.
    'notices', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', a.id,
               'title', app.fc_clip(a.title, 300),
               'body', app.fc_clip(a.body, 500),
               'postedAt', a.published_at,
               'audience', a.audience) order by a.published_at desc)
        from (select a2.*
                from public.announcements a2
               where a2.community_id = p_community
                 and app.audience_matches(a2.audience, v_me.role)
                 and a2.published_at <= now()
                 and (a2.expires_at is null or a2.expires_at > now())
               order by a2.published_at desc
               limit 5) a
    ), '[]'::jsonb),
    'openActivities', (
      select count(*)::integer
        from public.event_activities a
        join public.events e on e.id = a.event_id
       where a.community_id = p_community
         and a.is_open
         and e.status = 'published'
         and coalesce(e.ends_on, e.starts_on) >= v_today),
    'openVolunteerRoles', (
      select count(*)::integer
        from public.volunteer_roles r
        join public.events e on e.id = r.event_id
       where r.community_id = p_community
         and e.status = 'published'
         and coalesce(e.ends_on, e.starts_on) >= v_today
         and (select count(*) from public.event_volunteers v where v.role_id = r.id)
             < r.target_count),
    'openPolls', (select count(*)::integer from app.fc_open_polls(v_me))
  );
end;
$$;

-- One event. Drafts and proposals are for staff and the committee only.
create function public.fc_event(p_community uuid, p_membership uuid, p_phone text, p_event text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me    public.memberships := app.fc_actor(p_community, p_membership, p_phone);
  v_event public.events := app.fc_find_event(p_community, p_event);
  v_today date := app.fc_today(p_community);
begin
  if v_event.id is null
     or (v_event.status in ('draft', 'proposed') and not app.fc_is_staff(v_me)) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  -- Every list stops at 50, Field Companion's limit; the counts do not.
  return jsonb_build_object(
    'event', app.fc_event_card(v_event.id)
             || jsonb_build_object('description', app.fc_clip(v_event.description, 1000)),
    'tasks', jsonb_build_object(
      'total', (select count(*)::integer from public.event_tasks t
                 where t.event_id = v_event.id),
      'done', (select count(*)::integer from public.event_tasks t
                where t.event_id = v_event.id and t.status = 'done'),
      'mine', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', t.id, 'title', app.fc_clip(t.name, 300), 'status', t.status,
                 'dueOn', t.due_on)
                 order by t.due_on nulls last, t.position, t.created_at)
          from (select t2.*
                  from public.event_tasks t2
                 where t2.event_id = v_event.id
                   and t2.assignee_id = v_me.id
                   and t2.status <> 'done'
                 order by t2.due_on nulls last, t2.position, t2.created_at
                 limit 50) t
      ), '[]'::jsonb)),
    'activities', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', a.id,
               'name', app.fc_clip(a.name, 300),
               'startsAt', (select min(d) from unnest(a.practice_dates) d where d >= v_today),
               'registered', exists (select 1 from public.activity_participants ap
                                      where ap.activity_id = a.id and ap.membership_id = v_me.id),
               'spotsLeft', case when a.capacity is null then null
                                 else greatest(a.capacity - (
                                        select count(*) from public.activity_participants ap
                                         where ap.activity_id = a.id), 0)::integer end)
               order by a.position, a.name)
        from (select a2.*
                from public.event_activities a2
               where a2.event_id = v_event.id
               order by a2.position, a2.name
               limit 50) a
    ), '[]'::jsonb),
    'volunteerRoles', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', r.id,
               'name', app.fc_clip(r.name, 300),
               'needed', r.target_count,
               'signedUp', (select count(*) from public.event_volunteers v
                             where v.role_id = r.id)::integer,
               'mine', exists (select 1 from public.event_volunteers v
                                where v.role_id = r.id and v.membership_id = v_me.id))
               order by r.position, r.name)
        from (select r2.*
                from public.volunteer_roles r2
               where r2.event_id = v_event.id
               order by r2.position, r2.name
               limit 50) r
    ), '[]'::jsonb),
    'url', app.fc_base(p_community) || '/events/' || v_event.slug
  );
end;
$$;

-- What is the asker's own: their contributions (never a neighbour's), their
-- open tasks, what they signed up for. Each list stops at Field Companion's
-- limit: 10 contributions, 50 of the rest. A task on an event still being
-- drawn up is listed only for staff and the committee, who can see the event.
create function public.fc_mine(p_community uuid, p_membership uuid, p_phone text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me    public.memberships := app.fc_actor(p_community, p_membership, p_phone);
  v_today date := app.fc_today(p_community);
  v_tz    text := (select c.timezone from public.communities c where c.id = p_community);
begin
  return jsonb_build_object(
    'contributions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'eventName', app.fc_clip(c.event_name, 300),
               'amountPaise', app.fc_paise(c.amount),
               'status', c.status,
               'date', (c.paid_at at time zone v_tz)::date,
               -- A string, as the app writes it; the column is a number.
               'receiptNo', case when c.status = 'succeeded' then c.receipt_no::text end)
               order by c.paid_at desc)
        from (select c2.*, e.name as event_name
                from public.contributions c2
                join public.events e on e.id = c2.event_id
               where c2.community_id = p_community
                 and c2.membership_id = v_me.id
               order by c2.paid_at desc
               limit 10) c
    ), '[]'::jsonb),
    'tasks', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', t.id, 'eventName', app.fc_clip(t.event_name, 300),
               'title', app.fc_clip(t.name, 300),
               'status', t.status, 'dueOn', t.due_on)
               order by t.due_on nulls last, t.starts_on, t.created_at)
        from (select t2.*, e.name as event_name, e.starts_on
                from public.event_tasks t2
                join public.events e on e.id = t2.event_id
               where t2.community_id = p_community
                 and t2.assignee_id = v_me.id
                 and t2.status <> 'done'
                 and e.status not in ('completed', 'cancelled')
                 and (e.status not in ('draft', 'proposed') or app.fc_is_staff(v_me))
               order by t2.due_on nulls last, e.starts_on, t2.created_at
               limit 50) t
    ), '[]'::jsonb),
    'activities', coalesce((
      select jsonb_agg(jsonb_build_object('eventName', app.fc_clip(a.event_name, 300),
                                          'name', app.fc_clip(a.name, 300))
               order by a.starts_on, a.name)
        from (select a2.name, e.name as event_name, e.starts_on
                from public.event_activities a2
                join public.events e on e.id = a2.event_id
               where a2.community_id = p_community
                 and coalesce(e.ends_on, e.starts_on) >= v_today
                 and e.status = 'published'
                 and exists (select 1 from public.activity_participants ap
                              where ap.activity_id = a2.id and ap.membership_id = v_me.id)
               order by e.starts_on, a2.name
               limit 50) a
    ), '[]'::jsonb),
    'volunteering', coalesce((
      select jsonb_agg(jsonb_build_object('eventName', app.fc_clip(r.event_name, 300),
                                          'role', app.fc_clip(r.name, 300))
               order by r.starts_on, r.name)
        from (select r2.name, e.name as event_name, e.starts_on
                from public.volunteer_roles r2
                join public.events e on e.id = r2.event_id
               where r2.community_id = p_community
                 and coalesce(e.ends_on, e.starts_on) >= v_today
                 and e.status = 'published'
                 and exists (select 1 from public.event_volunteers v
                              where v.role_id = r2.id and v.membership_id = v_me.id)
               order by e.starts_on, r2.name
               limit 50) r
    ), '[]'::jsonb)
  );
end;
$$;

-- The market: what is on offer now, minus anybody the asker has blocked.
-- The phone is the one the seller typed onto their listing to be called on.
create function public.fc_market(
  p_community uuid, p_membership uuid, p_phone text,
  p_query text default null, p_category text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me    public.memberships := app.fc_actor(p_community, p_membership, p_phone);
  v_today date := app.fc_today(p_community);
  v_query text := left(nullif(btrim(coalesce(p_query, '')), ''), 100);
  v_like  text;
begin
  if v_query is not null then
    v_like := '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  return jsonb_build_object('listings', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', l.id,
             'title', app.fc_clip(l.title, 300),
             'category', app.fc_clip(l.category, 100),
             'price', app.fc_clip(l.price_note, 100),
             'rating', l.rating,
             'reviews', l.reviews,
             -- E.164 by constraint, so well inside Field Companion's 40.
             'phone', case when length(l.contact_phone) <= 40 then l.contact_phone end,
             'whatsapp', l.on_whatsapp,
             'url', app.fc_base(p_community) || '/market/' || l.id)
             order by l.rating desc nulls last, l.created_at desc)
      from (
        select l2.*, rv.rating, coalesce(rv.reviews, 0) as reviews
          from public.listings l2
          left join lateral (
            select round(avg(r.rating), 1) as rating, count(*)::integer as reviews
              from public.listing_reviews r where r.listing_id = l2.id
          ) rv on true
         where l2.community_id = p_community
           and l2.status = 'active'
           and l2.closed_at is null
           and (l2.available_until is null or l2.available_until >= v_today)
           and (l2.kind = 'business' or not exists (
                 select 1 from public.member_blocks b
                  where b.blocker_id = v_me.id and b.blocked_id = l2.membership_id))
           and (p_category is null or l2.category = p_category)
           and (v_like is null
                or l2.title ilike v_like escape '\'
                or l2.description ilike v_like escape '\')
         order by rv.rating desc nulls last, l2.created_at desc
         limit 10
      ) l
  ), '[]'::jsonb));
end;
$$;

-- Open polls, with a link. No tallies and no ballots: a secret ballot is cast
-- in the app or not at all.
create function public.fc_polls(p_community uuid, p_membership uuid, p_phone text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me   public.memberships := app.fc_actor(p_community, p_membership, p_phone);
  v_base text := app.fc_base(p_community);
begin
  return jsonb_build_object('polls', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', p.id,
             'question', app.fc_clip(p.question, 500),
             'closesAt', p.closes_at,
             'url', case when e.slug is not null then v_base || '/events/' || e.slug
                         else v_base || '/feed' end)
             order by p.closes_at nulls last, p.created_at desc)
      from (select * from app.fc_open_polls(v_me) order by closes_at nulls last limit 10) p
      left join public.events e on e.id = p.event_id
  ), '[]'::jsonb));
end;
$$;

-- What is waiting on the asker: the same queue todo_items() builds for the
-- app, worked out for an explicit member instead of the signed-in one.
create function public.fc_todo(p_community uuid, p_membership uuid, p_phone text)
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
        from (select * from items order by created_at desc limit 15) i
    ), '[]'::jsonb))
  into v_result
  from items;

  return v_result;
end;
$$;

-- The society's money, for the committee: the balance kept for the society
-- and where each live event stands.
create function public.fc_money(p_community uuid, p_membership uuid, p_phone text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me    public.memberships := app.fc_actor(p_community, p_membership, p_phone);
  v_today date := app.fc_today(p_community);
begin
  if v_me.role <> 'committee' then
    raise exception 'not_allowed' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'societyBalancePaise', app.fc_paise(app.society_pool(p_community)),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object(
               'name', app.fc_clip(e.name, 300),
               'raisedPaise', (card ->> 'raisedPaise')::bigint,
               'spentPaise', (card ->> 'spentPaise')::bigint,
               'pendingExpensesPaise', app.fc_paise((
                 select sum(x.amount) from public.expenses x
                  where x.event_id = e.id and x.status = 'pending')),
               'availablePaise', (card ->> 'availablePaise')::bigint)
               order by e.starts_on desc)
        from (select e2.*, app.fc_event_card(e2.id) as card
                from public.events e2
               where e2.community_id = p_community
                 and (e2.status = 'published'
                      or (e2.status = 'completed'
                          and coalesce(e2.ends_on, e2.starts_on) >= v_today - 90))
               order by e2.starts_on desc
               limit 10) e
    ), '[]'::jsonb),
    'url', app.fc_base(p_community) || '/money'
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Writes
-- ---------------------------------------------------------------------------
-- Each returns {ok, result, url}. url is a path; the API adds the origin.

create function app.fc_text(p_args jsonb, p_key text, p_max integer, p_label text, p_required boolean)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := nullif(btrim(coalesce(p_args ->> p_key, '')), '');
begin
  if v is null and p_required then
    raise exception '% is required', p_label using errcode = '22023';
  end if;
  if length(v) > p_max then
    raise exception '% is longer than % characters', p_label, p_max using errcode = '22023';
  end if;
  return v;
end;
$$;

create function app.fc_act_suggest(p_me public.memberships, p_args jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_title   text := app.fc_text(p_args, 'title', 80, 'A title', true);
  v_details text := app.fc_text(p_args, 'details', 1000, 'The details', false);
  v_id      uuid;
begin
  if not app.fc_participates(p_me) then
    raise exception 'Staff run the society''s events; suggestions come from residents and the committee'
      using errcode = '42501';
  end if;

  insert into public.activity_suggestions (community_id, name, description, kind, status, suggested_by)
  values (p_me.community_id, v_title, v_details, 'idea', 'new', p_me.id)
  returning id into v_id;

  return jsonb_build_object('ok', true, 'result', jsonb_build_object('id', v_id),
                            'url', app.fc_base(p_me.community_id) || '/suggest');
end;
$$;

create function app.fc_act_register_activity(p_me public.memberships, p_args jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_activity public.event_activities;
  v_event    public.events;
begin
  if not app.fc_participates(p_me) then
    raise exception 'Staff run activities; they do not sign up for them' using errcode = '42501';
  end if;

  select a.* into v_activity
    from public.event_activities a
   where a.id = app.try_uuid(p_args ->> 'activityId')
     and a.community_id = p_me.community_id
   for update;
  if v_activity.id is null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  select e.* into v_event from public.events e where e.id = v_activity.event_id;
  if v_event.status <> 'published' then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  -- Already in: saying so again changes nothing.
  if not exists (select 1 from public.activity_participants ap
                  where ap.activity_id = v_activity.id
                    and ap.membership_id = p_me.id
                    and ap.participant_name is null) then
    if not v_activity.is_open then
      raise exception 'Sign-ups for % are closed', v_activity.name using errcode = '55000';
    end if;
    if v_activity.capacity is not null
       and (select count(*) from public.activity_participants ap
             where ap.activity_id = v_activity.id) >= v_activity.capacity then
      raise exception '% is full', v_activity.name using errcode = '55000';
    end if;
    insert into public.activity_participants (activity_id, membership_id, channel)
    values (v_activity.id, p_me.id, 'whatsapp');
  end if;

  return jsonb_build_object('ok', true,
                            'result', jsonb_build_object('activityName', v_activity.name),
                            'url', app.fc_base(p_me.community_id) || '/events/' || v_event.slug);
end;
$$;

create function app.fc_act_volunteer(p_me public.memberships, p_args jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_role  public.volunteer_roles;
  v_event public.events;
begin
  if not app.fc_participates(p_me) then
    raise exception 'Staff run the event; volunteering is for residents and the committee'
      using errcode = '42501';
  end if;

  select r.* into v_role
    from public.volunteer_roles r
   where r.id = app.try_uuid(p_args ->> 'volunteerRoleId')
     and r.community_id = p_me.community_id;
  if v_role.id is null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  select e.* into v_event from public.events e where e.id = v_role.event_id;
  if v_event.status <> 'published' then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  insert into public.event_volunteers (role_id, membership_id, channel)
  values (v_role.id, p_me.id, 'whatsapp')
  on conflict (role_id, membership_id) do nothing;

  return jsonb_build_object('ok', true,
                            'result', jsonb_build_object('roleName', v_role.name),
                            'url', app.fc_base(p_me.community_id) || '/events/' || v_event.slug);
end;
$$;

create function app.fc_act_add_task(p_me public.memberships, p_args jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_event public.events := app.fc_find_event(p_me.community_id, p_args ->> 'eventId');
  v_title text := app.fc_text(p_args, 'title', 120, 'A title', true);
  v_due   date := nullif(p_args ->> 'dueOn', '')::date;
  v_id    uuid;
begin
  if not app.fc_is_staff(p_me) then
    raise exception 'Only staff and the committee add tasks' using errcode = '42501';
  end if;
  if v_event.id is null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_event.status in ('completed', 'cancelled') then
    raise exception '% is over; it takes no new tasks', v_event.name using errcode = '55000';
  end if;

  insert into public.event_tasks (event_id, community_id, name, due_on, position)
  values (v_event.id, p_me.community_id, v_title, v_due,
          coalesce((select max(t.position) + 1 from public.event_tasks t
                     where t.event_id = v_event.id), 0))
  returning id into v_id;

  return jsonb_build_object('ok', true, 'result', jsonb_build_object('id', v_id),
                            'url', app.fc_base(p_me.community_id) || '/admin/events/' || v_event.slug);
end;
$$;

create function app.fc_act_update_task(p_me public.memberships, p_args jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_task    public.event_tasks;
  v_status  text := p_args ->> 'status';
  v_slug    text;
  v_estatus text;
begin
  if v_status is null or v_status not in ('todo', 'in_progress', 'done', 'blocked') then
    raise exception 'A task is todo, in_progress, done or blocked' using errcode = '22023';
  end if;

  select t.* into v_task
    from public.event_tasks t
   where t.id = app.try_uuid(p_args ->> 'taskId')
     and t.community_id = p_me.community_id
   for update;
  if v_task.id is null then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if not (app.fc_is_staff(p_me) or v_task.assignee_id = p_me.id) then
    raise exception 'Only the person it is assigned to, staff or the committee can update this task'
      using errcode = '42501';
  end if;
  select e.slug, e.status into v_slug, v_estatus from public.events e where e.id = v_task.event_id;
  -- An event still being drawn up is for staff and the committee only.
  if v_estatus in ('draft', 'proposed') and not app.fc_is_staff(p_me) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  update public.event_tasks
     set status = v_status::public.task_status
   where id = v_task.id;

  return jsonb_build_object('ok', true,
                            'result', jsonb_build_object('title', v_task.name, 'status', v_status),
                            'url', app.fc_base(p_me.community_id) || '/events/' || v_slug);
end;
$$;

-- A bill from chat. Always pending, always filed in the asker's name, and the
-- answer is the page where the photo of the bill goes and where the committee
-- approves it — never here.
create function app.fc_act_file_expense(p_me public.memberships, p_args jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_event  public.events := app.fc_find_event(p_me.community_id, p_args ->> 'eventId');
  v_name   text := app.fc_text(p_args, 'name', 120, 'What the bill is for', true);
  v_vendor text := app.fc_text(p_args, 'vendor', 140, 'The vendor', false);
  v_note   text := app.fc_text(p_args, 'note', 500, 'The note', false);
  v_paise  numeric;
  v_id     uuid;
  v_url    text;
begin
  if not app.fc_is_staff(p_me) then
    raise exception 'Only staff and the committee file bills' using errcode = '42501';
  end if;
  if jsonb_typeof(p_args -> 'amountPaise') is distinct from 'number' then
    raise exception 'The amount is required, in paise' using errcode = '22023';
  end if;
  v_paise := (p_args ->> 'amountPaise')::numeric;
  -- At most ₹10,00,000 (10,00,00,000 paise in the contract's Indian grouping).
  if v_paise <> trunc(v_paise) or v_paise <= 0 or v_paise > 100000000 then
    raise exception 'The amount must be a whole number of paise, more than 0 and at most ₹10,00,000'
      using errcode = '22023';
  end if;
  if v_event.id is null or v_event.status in ('draft', 'proposed', 'cancelled') then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if v_event.status = 'completed' then
    raise exception 'This event is closed; its ledger cannot be changed' using errcode = '55000';
  end if;

  perform set_config('app.bill_to_follow', 'on', true);
  insert into public.expenses (event_id, community_id, name, amount, vendor, note, status, requested_by)
  values (v_event.id, p_me.community_id, v_name, v_paise / 100, v_vendor, v_note, 'pending', p_me.id)
  returning id into v_id;
  perform set_config('app.bill_to_follow', '', true);

  v_url := app.fc_base(p_me.community_id) || '/admin/events/' || v_event.slug || '?tab=bills';
  return jsonb_build_object('ok', true,
                            'result', jsonb_build_object('id', v_id, 'url', v_url),
                            'url', v_url);
end;
$$;

-- The one door for every write. A request id seen before returns what it
-- returned the first time, and only to the same person asking the same thing.
create function public.fc_act(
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
     ('suggest', 'register_activity', 'volunteer', 'add_task', 'update_task', 'file_expense') then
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

  v_outcome := case p_action
    when 'suggest'           then app.fc_act_suggest(v_me, v_args)
    when 'register_activity' then app.fc_act_register_activity(v_me, v_args)
    when 'volunteer'         then app.fc_act_volunteer(v_me, v_args)
    when 'add_task'          then app.fc_act_add_task(v_me, v_args)
    when 'update_task'       then app.fc_act_update_task(v_me, v_args)
    when 'file_expense'      then app.fc_act_file_expense(v_me, v_args)
  end;

  update public.fc_requests set outcome = v_outcome where id = v_row;
  return v_outcome;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Linking and unlinking
-- ---------------------------------------------------------------------------
-- Stores a link the committee made by entering Field Companion's code. The
-- caller has already checked the session; this checks the role again.
create function public.fc_store_link(
  p_community uuid, p_actor uuid, p_fc_link uuid, p_org_name text, p_secret text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not exists (select 1 from public.memberships m
                  where m.id = p_actor and m.community_id = p_community
                    and m.status = 'active' and m.role = 'committee') then
    raise exception 'Only the committee can link Field Companion' using errcode = '42501';
  end if;

  insert into public.fc_links (community_id, fc_link_id, fc_org_name, linked_by)
  values (p_community, p_fc_link, btrim(p_org_name), p_actor)
  returning id into v_id;
  insert into public.fc_link_secrets (link_id, secret) values (v_id, p_secret);
  return v_id;
end;
$$;

-- Ends a link, from either side. The secret goes; the record stays.
create function public.fc_unlink(p_fc_link uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  update public.fc_links
     set revoked_at = now()
   where fc_link_id = p_fc_link and revoked_at is null
  returning id into v_id;
  if v_id is null then
    return false;
  end if;
  delete from public.fc_link_secrets where link_id = v_id;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Who may call what
-- ---------------------------------------------------------------------------
-- The service role, and nobody else. Revoked from anon and authenticated by
-- name as well as from PUBLIC, because Supabase's default privileges grant
-- them explicitly.
do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'public.fc_link_lookup(uuid)',
    'public.fc_identify(uuid,text)',
    'public.fc_me(uuid,uuid,text)',
    'public.fc_overview(uuid,uuid,text)',
    'public.fc_event(uuid,uuid,text,text)',
    'public.fc_mine(uuid,uuid,text)',
    'public.fc_market(uuid,uuid,text,text,text)',
    'public.fc_polls(uuid,uuid,text)',
    'public.fc_todo(uuid,uuid,text)',
    'public.fc_money(uuid,uuid,text)',
    'public.fc_act(uuid,uuid,text,uuid,text,jsonb)',
    'public.fc_store_link(uuid,uuid,uuid,text,text)',
    'public.fc_unlink(uuid)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;

  -- The helpers are only ever called from the functions above.
  foreach v_fn in array array[
    'app.fc_paise(numeric)',
    'app.fc_clip(text,integer)',
    'app.fc_base(uuid)',
    'app.fc_flat(uuid)',
    'app.fc_today(uuid)',
    'app.fc_find_event(uuid,text)',
    'app.fc_actor(uuid,uuid,text)',
    'app.fc_is_staff(public.memberships)',
    'app.fc_participates(public.memberships)',
    'app.fc_event_card(uuid)',
    'app.fc_open_polls(public.memberships)',
    'app.fc_text(jsonb,text,integer,text,boolean)',
    'app.fc_act_suggest(public.memberships,jsonb)',
    'app.fc_act_register_activity(public.memberships,jsonb)',
    'app.fc_act_volunteer(public.memberships,jsonb)',
    'app.fc_act_add_task(public.memberships,jsonb)',
    'app.fc_act_update_task(public.memberships,jsonb)',
    'app.fc_act_file_expense(public.memberships,jsonb)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', v_fn);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. A builder's handover code, asked about at most ten times a minute
-- ---------------------------------------------------------------------------
-- Founding a society from a builder's handover code asks Propalance, which
-- limits callers by IP. Every Compences request reaches it from the same few
-- server addresses, so one signed-in person trying codes in a loop would use
-- up everybody's share. This counts each person's asks here, before
-- Propalance is called. Only who asked and when is kept, never the code.
create table public.handover_attempts (
  id           uuid primary key default extensions.gen_random_uuid(),
  user_id      uuid not null references public.profiles (id) on delete cascade,
  attempted_at timestamptz not null default now()
);
create index handover_attempts_user_time on public.handover_attempts (user_id, attempted_at desc);
alter table public.handover_attempts enable row level security;
revoke all on public.handover_attempts from anon, authenticated;

-- True when the signed-in person may ask Propalance about a code now, and
-- counts the ask; false once they have asked ten times in the last minute,
-- or when nobody is signed in.
create function public.note_handover_attempt()
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null then
    return false;
  end if;
  -- One person's asks, one at a time, so two at once cannot both slip under.
  perform pg_advisory_xact_lock(hashtextextended('handover_attempts:' || v_uid::text, 0));
  if (select count(*) from public.handover_attempts a
       where a.user_id = v_uid and a.attempted_at > now() - interval '1 minute') >= 10 then
    return false;
  end if;
  delete from public.handover_attempts a
   where a.user_id = v_uid and a.attempted_at < now() - interval '1 day';
  insert into public.handover_attempts (user_id) values (v_uid);
  return true;
end;
$$;
revoke execute on function public.note_handover_attempt() from public, anon;
grant execute on function public.note_handover_attempt() to authenticated, service_role;
