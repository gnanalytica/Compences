-- ============================================================================
-- Compences · 1213.0100 · Who got in touch, how was it, and what a shop sells
-- ----------------------------------------------------------------------------
-- Three things the marketplace was missing once neighbours started using it:
--
--   1. A seller cannot tell whether anybody looks. Call and WhatsApp open the
--      phone and nothing comes back, so a listing nobody answers and a listing
--      twenty neighbours asked about look the same from the seller's side.
--      Now a tap on either is noted, and the seller sees how many neighbours
--      got in touch, this week and in all. Never who: a tap is not a message,
--      and a neighbour who thought better of it should not be chased.
--
--   2. Reviews only come from people who remember to leave one. A few days
--      after a neighbour gets in touch about something offered again and
--      again (an offer, a shop, a business), they are asked once how it was.
--
--   3. A shop is one listing with one price line, which suits a tutor and not
--      a kitchen with a menu. A shop now has items: a name, a price, a photo,
--      and whether it is available today.
--
-- What is noted about an enquiry is only that it happened: which listing, who
-- tapped, call or WhatsApp, when. What was said stays on the phone.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Enquiries
-- ---------------------------------------------------------------------------
-- One row per neighbour per listing. Tapping again moves last_at on; it does
-- not count twice, because "how many neighbours asked" is the number a seller
-- can do something with, and "how many taps" is not.

create table public.listing_enquiries (
  id            uuid primary key default extensions.gen_random_uuid(),
  community_id  uuid not null references public.communities (id) on delete cascade,
  listing_id    uuid not null references public.listings (id) on delete cascade,
  -- Who got in touch. Goes with their membership, as everything of theirs does.
  membership_id uuid not null references public.memberships (id) on delete cascade,
  channel       text not null,
  first_at      timestamptz not null default now(),
  last_at       timestamptz not null default now(),
  -- When they were asked how it was. Once, ever.
  prompted_at   timestamptz,
  constraint listing_enquiries_channel_known check (channel in ('call', 'whatsapp')),
  constraint listing_enquiries_once_each unique (listing_id, membership_id)
);

create index listing_enquiries_listing_idx on public.listing_enquiries (listing_id, last_at desc);
create index listing_enquiries_member_idx on public.listing_enquiries (membership_id);
create index listing_enquiries_to_prompt_idx
  on public.listing_enquiries (first_at) where prompted_at is null;

alter table public.listing_enquiries enable row level security;

-- A neighbour may see their own: it is how the listing page knows to ask them
-- how it was. Nobody else reads these rows, the seller included; the seller
-- gets counts from listing_enquiry_counts() below. Nobody writes them except
-- through record_listing_enquiry().
create policy listing_enquiries_select_own
  on public.listing_enquiries for select to authenticated
  using (membership_id = app.my_membership_id(community_id));

revoke all on public.listing_enquiries from anon;
revoke insert, update, delete, truncate on public.listing_enquiries from authenticated;

-- Noted when a neighbour taps Call or WhatsApp on a listing. Quietly does
-- nothing when there is nothing to note — their own listing, one they cannot
-- see, one that is off the board — because the tap has already opened the
-- phone and there is nobody to tell.
create or replace function public.record_listing_enquiry(p_listing_id uuid, p_channel text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_listing public.listings%rowtype;
  v_me      uuid;
begin
  if p_channel is null or p_channel not in ('call', 'whatsapp') then
    raise exception 'Unknown way of getting in touch: %', p_channel;
  end if;

  select * into v_listing from public.listings l where l.id = p_listing_id;
  if not found or v_listing.status <> 'active' then
    return;
  end if;

  v_me := app.my_membership_id(v_listing.community_id);
  if v_me is null or not app.is_member(v_listing.community_id) then
    return;
  end if;
  if v_listing.membership_id = v_me then
    return;
  end if;
  -- Somebody they blocked is hidden from them, so they cannot have tapped it.
  if v_listing.kind <> 'business'
     and v_listing.membership_id = any ((select app.my_blocked_ids())::uuid[]) then
    return;
  end if;

  insert into public.listing_enquiries (community_id, listing_id, membership_id, channel)
  values (v_listing.community_id, v_listing.id, v_me, p_channel)
  on conflict (listing_id, membership_id)
  do update set last_at = now(), channel = excluded.channel;
end;
$$;

revoke execute on function public.record_listing_enquiry(uuid, text) from public, anon;
grant execute on function public.record_listing_enquiry(uuid, text) to authenticated, service_role;

-- How many neighbours got in touch about each of the given listings, this
-- week and in all — for the listings the caller keeps up to date: their own,
-- and for staff and the committee the outside businesses. Anything else asked
-- for is simply not in the answer.
create or replace function public.listing_enquiry_counts(p_listing_ids uuid[])
returns table (listing_id uuid, this_week integer, total integer)
language sql
stable
security definer
set search_path = ''
as $$
  select l.id,
         (count(e.id) filter (where e.last_at > now() - interval '7 days'))::integer,
         count(e.id)::integer
    from public.listings l
    left join public.listing_enquiries e on e.listing_id = l.id
   where l.id = any (coalesce(p_listing_ids, '{}'::uuid[]))
     and (
       l.membership_id = app.my_membership_id(l.community_id)
       or (l.kind = 'business' and app.is_staff(l.community_id))
     )
   group by l.id;
$$;

revoke execute on function public.listing_enquiry_counts(uuid[]) from public, anon;
grant execute on function public.listing_enquiry_counts(uuid[]) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Asking how it was
-- ---------------------------------------------------------------------------
-- Once a day, everybody who got in touch about something reviewable at least
-- three days ago (and not more than a month ago) and has not reviewed it is
-- asked how it was — once per listing, ever. Not when the listing is off the
-- board, and not when either of them has blocked the other.
--
-- The notification opens the listing like any other ({screen: 'listing'}),
-- so the apps already on phones take it to the right place; `review` lets a
-- newer one go straight to the stars.

create or replace function app.send_review_prompts()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r       record;
  v_count integer := 0;
begin
  for r in
    select e.id, e.community_id, e.listing_id, l.title, l.kind, me.user_id
      from public.listing_enquiries e
      join public.listings l on l.id = e.listing_id
      join public.memberships me on me.id = e.membership_id
     where e.prompted_at is null
       and e.first_at <= now() - interval '3 days'
       and e.last_at > now() - interval '30 days'
       and l.status = 'active'
       and l.kind in ('offer', 'shop', 'business')
       and me.status = 'active'
       and l.membership_id <> e.membership_id
       and not exists (
         select 1 from public.listing_reviews rv
          where rv.listing_id = e.listing_id and rv.membership_id = e.membership_id
       )
       and (
         l.kind = 'business'
         or not exists (
           select 1 from public.member_blocks b
            where (b.blocker_id = e.membership_id and b.blocked_id = l.membership_id)
               or (b.blocker_id = l.membership_id and b.blocked_id = e.membership_id)
         )
       )
     order by e.first_at
     limit 500
  loop
    perform app.notify(
      r.community_id,
      array[r.user_id],
      'listing_review_prompt',
      'How was ' || r.title || '?',
      case when r.kind = 'business'
           then 'You got in touch a few days ago. If they did the job, a rating helps your neighbours choose.'
           else 'You got in touch a few days ago. If you bought from them, a rating helps your neighbours choose.'
      end,
      jsonb_build_object('screen', 'listing', 'listing_id', r.listing_id, 'review', true)
    );
    update public.listing_enquiries set prompted_at = now() where id = r.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke execute on function app.send_review_prompts() from public, anon, authenticated;
grant execute on function app.send_review_prompts() to service_role;

-- Ten in the morning in India, rather than whenever an enquiry turned three
-- days old: nobody wants to be asked about batter at midnight.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule(
      'compences-review-prompts',
      '30 4 * * *',
      'select app.send_review_prompts()'
    );
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- 3. What a shop sells
-- ---------------------------------------------------------------------------
-- Items belong to a shop listing and are seen wherever the shop is: a shop
-- the committee took down, or a seller somebody blocked, takes its items with
-- it, and reporting the shop covers them. Only the shop's owner changes them.

create table public.shop_items (
  id           uuid primary key default extensions.gen_random_uuid(),
  community_id uuid not null references public.communities (id) on delete cascade,
  listing_id   uuid not null references public.listings (id) on delete cascade,
  name         text not null,
  description  text,
  -- Free text, as on a listing: "₹120 a kg", "₹60 a plate", "On order".
  price_note   text,
  photo_path   text,
  -- Sold out today, or not made this week: stays on the menu, greyed.
  available    boolean not null default true,
  position     integer not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint shop_items_name_length check (length(btrim(name)) between 2 and 80),
  constraint shop_items_description_length check (description is null or length(description) <= 300),
  constraint shop_items_price_note_length check (price_note is null or length(price_note) <= 40)
);

create index shop_items_listing_idx on public.shop_items (listing_id, position, created_at);

create trigger shop_items_touch_updated_at
  before update on public.shop_items
  for each row execute function app.touch_updated_at();

-- Tidies what the owner typed, and holds the lines a policy cannot: an item
-- belongs to a shop, in that shop's society, and stays there; a shop holds a
-- menu, not a warehouse.
create or replace function app.guard_shop_item()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kind      text;
  v_community uuid;
begin
  new.name := btrim(new.name);
  new.description := nullif(btrim(coalesce(new.description, '')), '');
  new.price_note := nullif(btrim(coalesce(new.price_note, '')), '');
  new.photo_path := nullif(btrim(coalesce(new.photo_path, '')), '');

  if tg_op = 'UPDATE' then
    if new.listing_id is distinct from old.listing_id
       or new.community_id is distinct from old.community_id then
      raise exception 'An item cannot move to another shop';
    end if;
    return new;
  end if;

  select l.kind, l.community_id into v_kind, v_community
    from public.listings l where l.id = new.listing_id;
  if v_kind is distinct from 'shop' then
    raise exception 'Items belong to a shop';
  end if;
  new.community_id := v_community;

  if (select count(*) from public.shop_items i where i.listing_id = new.listing_id) >= 60 then
    raise exception 'A shop can list 60 items. Remove one you no longer sell first.';
  end if;
  return new;
end;
$$;

revoke execute on function app.guard_shop_item() from public, anon;

create trigger shop_items_guard
  before insert or update on public.shop_items
  for each row execute function app.guard_shop_item();

alter table public.shop_items enable row level security;

-- Wherever the shop is visible, its items are: the listing policy decides.
create policy shop_items_select_member
  on public.shop_items for select to authenticated
  using (
    app.is_member(community_id)
    and exists (select 1 from public.listings l where l.id = shop_items.listing_id)
  );

-- The shop's owner, while the committee has not taken it down, with a photo
-- from their own folder.
create policy shop_items_insert_owner
  on public.shop_items for insert to authenticated
  with check (
    exists (
      select 1 from public.listings l
       where l.id = shop_items.listing_id
         and l.kind = 'shop'
         and l.status <> 'removed'
         and l.membership_id = app.my_membership_id(l.community_id)
    )
    and (
      photo_path is null
      or photo_path like community_id::text || '/' || app.my_membership_id(community_id)::text || '/%'
    )
  );

create policy shop_items_update_owner
  on public.shop_items for update to authenticated
  using (
    exists (
      select 1 from public.listings l
       where l.id = shop_items.listing_id
         and l.status <> 'removed'
         and l.membership_id = app.my_membership_id(l.community_id)
    )
  )
  with check (
    exists (
      select 1 from public.listings l
       where l.id = shop_items.listing_id
         and l.status <> 'removed'
         and l.membership_id = app.my_membership_id(l.community_id)
    )
    and (
      photo_path is null
      or photo_path like community_id::text || '/' || app.my_membership_id(community_id)::text || '/%'
    )
  );

-- The owner, whatever state the shop is in; staff, as they may remove a review.
create policy shop_items_delete_owner_or_staff
  on public.shop_items for delete to authenticated
  using (
    app.is_staff(community_id)
    or exists (
      select 1 from public.listings l
       where l.id = shop_items.listing_id
         and l.membership_id = app.my_membership_id(l.community_id)
    )
  );

revoke all on public.shop_items from anon;
