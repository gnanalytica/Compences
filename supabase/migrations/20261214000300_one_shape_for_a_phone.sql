-- ============================================================================
-- Compences · 1214.0300 · One shape for a phone number
-- ----------------------------------------------------------------------------
-- Field Companion finds a resident by phone with plain equality:
-- profiles.phone = app.e164(<the WhatsApp sender>). So a member is only
-- findable if the number on their profile is exactly the one app.e164 makes
-- of what WhatsApp sends.
--
-- profiles.phone has been E.164-shaped since 0912.0200 (profiles_phone_e164),
-- so spaces and leading zeros were never stored there. Two gaps remain:
--
--   1. A trunk zero after the country code. "+91 0…" passes the check as
--      +910…, which is no Indian number and never equals what WhatsApp sends.
--
--   2. A trunk zero with no country code. The phone app's join form sent
--      "0…" as typed; request_to_join stores it as claimed_phone, and
--      adopt_claimed_phone (0917.0100) ran it through app.e164, which said
--      null, so that member's profile was quietly left without a phone. Old
--      builds still send it, so the fix has to be here, not only in the app.
--      This fixes requests filed from now on. Requests already filed are not
--      re-read: filling an empty profile is not this migration's job, and
--      those members are asked for a phone by the apps instead.
--
-- This widens app.e164 to read both, plus "00" for "+" and dots as separators,
-- and then rewrites the profiles whose stored number it now reads
-- differently. packages/core normalisePhone() is the same rule on the client;
-- supabase/tests/04_phone_test.sql and packages/core/test/phone.test.ts hold
-- the cases both must agree on.
--
-- Deliberately unchanged:
--
--   · Every input app.e164 already turned into a number still gives the same
--     number, except +910… / 910… (gap 1). In particular the branch that
--     gives a bare 8-15 digit number a "+" stays, because Field Companion may
--     send a sender without one.
--   · Nothing is rejected that was accepted. No NOT NULL, no unique index, no
--     new error from any function an installed app calls.
--   · auth.users is not touched. Sign-in is Google, Apple and email; nothing
--     signs in by phone.
-- ============================================================================

create or replace function app.e164(p_phone text)
returns text
language sql
immutable
set search_path = ''
as $$
  with cleaned as (
    select regexp_replace(coalesce(p_phone, ''), '[\s().-]', '', 'g') as raw
  ),
  prefixed as (
    -- 00 is how the international prefix is dialled from India.
    select case when raw ~ '^00' then '+' || substr(raw, 3) else raw end as digits
      from cleaned
  )
  select case
    -- An Indian mobile, 6-9 first: alone, after a trunk 0, after 91 or +91,
    -- or after +91 and a trunk 0. "+" straight before ten digits is another
    -- country's code and falls through to the next line.
    when digits ~ '^(\+?91)?0?[6-9][0-9]{9}$' then '+91' || right(digits, 10)
    -- Already international, with or without the plus.
    when digits ~ '^\+[1-9][0-9]{7,14}$'      then digits
    when digits ~ '^[1-9][0-9]{7,14}$'        then '+' || digits
    else null
  end
  from prefixed;
$$;

grant execute on function app.e164(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The numbers already stored
-- ---------------------------------------------------------------------------
-- Only a number app.e164 now reads as a different, valid number is changed;
-- anything it cannot read is left exactly as it is. And never onto a number
-- somebody else already has, or that two rows would both become: Field
-- Companion treats a phone two profiles share as nobody's, so a "fix" that
-- created a duplicate would make two people unfindable instead of one.
with candidates as (
  select p.id, app.e164(p.phone) as target
    from public.profiles p
   where p.phone is not null
     and app.e164(p.phone) is not null
     and app.e164(p.phone) <> p.phone
),
safe as (
  select c.id, c.target
    from candidates c
   where not exists (select 1 from public.profiles q where q.phone = c.target)
     and (select count(*) from candidates d where d.target = c.target) = 1
)
update public.profiles p
   set phone = s.target
  from safe s
 where p.id = s.id;
