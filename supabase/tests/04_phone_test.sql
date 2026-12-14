-- ============================================================================
-- Compences · phone number test suite
-- ----------------------------------------------------------------------------
-- Proves what 1214.0300 promises:
--
--   · app.e164 reads a trunk 0, "00" and dots, and agrees with
--     packages/core normalisePhone() on the cases both are given
--   · every number app.e164 produced before still comes out the same, apart
--     from +910… which was never a real number
--   · the stored-number fix changes only what it can read, and never onto a
--     number somebody else has
-- ============================================================================
reset role;

-- ---------------------------------------------------------------------------
-- The rule (mirrors packages/core/test/phone.test.ts)
-- ---------------------------------------------------------------------------
select test.eq(app.e164(typed), '+919845010101', 'one mobile typed as ' || typed)
  from unnest(array[
    '9845010101', '98450 10101', '098450 10101', '09845010101',
    '+91 98450 10101', '+91-98450-10101', '+91 (0) 98450 10101', '+9109845010101',
    '919845010101', '91 98450 10101', '0091 98450 10101', '98450.10101'
  ]) typed;

select test.eq(app.e164('+1 555 555 0101'), '+15555550101', 'an international number is kept');
select test.eq(app.e164('001 555 555 0101'), '+15555550101', '00 is the international prefix');
select test.eq(app.e164('+9845010101'), '+9845010101',
  'a plus and ten digits is another country, not an Indian mobile missing 91');
select test.eq(app.e164(unsure), null::text, 'nothing is guessed from ' || coalesce(unsure, 'null'))
  from unnest(array['', '12345', '0919845010101', '+0 12345678', 'not a phone', null]) unsure;
-- The one place the database is looser than the forms, kept on purpose:
-- Field Companion may send a sender's number without its plus.
select test.eq(app.e164('15555550101'), '+15555550101',
  'a bare international number still gets a plus here (normalisePhone says null)');

-- ---------------------------------------------------------------------------
-- Nothing that used to work reads differently now
-- ---------------------------------------------------------------------------
-- The body app.e164 had from 0917.0100 to 1214.0300, verbatim.
create function test.e164_before(p_phone text)
returns text
language sql
immutable
set search_path = ''
as $$
  with cleaned as (
    select regexp_replace(coalesce(p_phone, ''), '[\s()-]', '', 'g') as digits
  )
  select case
    when digits ~ '^[6-9][0-9]{9}$'      then '+91' || digits
    when digits ~ '^\+[1-9][0-9]{7,14}$' then digits
    when digits ~ '^[1-9][0-9]{7,14}$'   then '+' || digits
    else null
  end
  from cleaned;
$$;

select test.eq(app.e164(typed), test.e164_before(typed), 'unchanged for ' || typed)
  from unnest(array[
    '9845010101', '98450 10101', '(98450) 10101', '+919845010101', '+91 98450-10101',
    '919845010101', '+15555550101', '15555550101', '5555550101', '12345678',
    '+442071838750', '442071838750', '+9845010101', '123456789012345'
  ]) typed;

-- ...and the one deliberate difference.
select test.eq(test.e164_before('+9109845010101'), '+9109845010101',
  'before: a trunk 0 after +91 was kept');
select test.eq(app.e164('+9109845010101'), '+919845010101', 'now: it is dropped');

-- ---------------------------------------------------------------------------
-- The numbers already stored
-- ---------------------------------------------------------------------------
insert into auth.users (id, email, raw_user_meta_data) values
  ('f4000000-0000-4000-8000-000000000001', 'ph-ari@example.com',  '{"full_name":"Ari"}'),
  ('f4000000-0000-4000-8000-000000000002', 'ph-bo@example.com',   '{"full_name":"Bo"}'),
  ('f4000000-0000-4000-8000-000000000003', 'ph-cy@example.com',   '{"full_name":"Cy"}'),
  ('f4000000-0000-4000-8000-000000000004', 'ph-di@example.com',   '{"full_name":"Di"}'),
  ('f4000000-0000-4000-8000-000000000005', 'ph-ed@example.com',   '{"full_name":"Ed"}'),
  ('f4000000-0000-4000-8000-000000000006', 'ph-flo@example.com',  '{"full_name":"Flo"}'),
  ('f4000000-0000-4000-8000-000000000007', 'ph-gus@example.com',  '{"full_name":"Gus"}');

update public.profiles set phone = case id
    -- Fixable, and nobody else has the fixed number.
    when 'f4000000-0000-4000-8000-000000000001' then '+9109845010102'
    -- Fixable, but the fixed number is already somebody else's.
    when 'f4000000-0000-4000-8000-000000000002' then '+9109845010103'
    when 'f4000000-0000-4000-8000-000000000003' then '+919845010103'
    -- Already right.
    when 'f4000000-0000-4000-8000-000000000004' then '+15555550104'
    -- No phone at all.
    when 'f4000000-0000-4000-8000-000000000005' then null
    -- Both would become the same number: neither is touched.
    when 'f4000000-0000-4000-8000-000000000006' then '+9109845010106'
    when 'f4000000-0000-4000-8000-000000000007' then '+9109845010106'
  end
 where id::text like 'f4000000-%';

select test.eq((select count(*)::int from public.profiles where phone = '+9109845010106'), 2,
  'two profiles hold the same unfixed number');

-- Run the migration again, from its own file: it must be safe to repeat, and
-- this is the update exactly as it ships.
\ir ../migrations/20261214000300_one_shape_for_a_phone.sql
reset role;

select test.eq((select phone from public.profiles where id = 'f4000000-0000-4000-8000-000000000001'),
  '+919845010102', 'a trunk 0 after +91 is removed');
select test.eq((select phone from public.profiles where id = 'f4000000-0000-4000-8000-000000000002'),
  '+9109845010103', 'but not onto a number another profile already has');
select test.eq((select phone from public.profiles where id = 'f4000000-0000-4000-8000-000000000003'),
  '+919845010103', 'and that other profile keeps its own');
select test.eq((select phone from public.profiles where id = 'f4000000-0000-4000-8000-000000000004'),
  '+15555550104', 'a number already right is left alone');
select test.eq((select phone from public.profiles where id = 'f4000000-0000-4000-8000-000000000005'),
  null::text, 'no phone stays no phone: nothing is made up');
select test.eq((select count(*)::int from public.profiles where phone = '+9109845010106'), 2,
  'two rows that would land on one number are both left as they were');
select test.eq((select count(*)::int from public.profiles where phone = '+919845010106'), 0,
  'and neither takes it');

-- A join request typed with a trunk 0 now reaches the profile (0917.0100's
-- trigger runs it through app.e164, which used to say null).
select test.eq(app.e164('098450 10107'), '+919845010107',
  'a phone typed with a trunk 0 at join is now read');

drop function test.e164_before(text);
