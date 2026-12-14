-- ============================================================================
-- Compences · Propalance unit ids test suite
-- ----------------------------------------------------------------------------
-- Proves what 1214.0500 promises:
--
--   · any number of flats may have no Propalance id
--   · an id names one flat in a society, but two societies may share one
--   · fc_flats answers the linked society's flats, ids only where set, in id
--     order, and nothing for a society that is not linked
--   · its pages hold every flat once, and each stays under Field Companion's
--     256 KB cap even with long multi-byte tower and flat names
--   · only the service role can call fc_flats
-- ============================================================================
reset role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('f5000000-0000-4000-8000-000000000001', 'dir-asha@example.com', '{"full_name":"Asha Iyer"}');

insert into public.communities (id, slug, join_code, name, created_by) values
  ('f6000000-0000-4000-8000-000000000001', 'dir-one', 'DIRONE1', 'Directory One',
   'f5000000-0000-4000-8000-000000000001'),
  ('f6000000-0000-4000-8000-000000000002', 'dir-two', 'DIRTWO2', 'Directory Two',
   'f5000000-0000-4000-8000-000000000001');

-- Asha founded both, so she is on the committee of each.
insert into public.fc_links (community_id, fc_link_id, fc_org_name) values
  ('f6000000-0000-4000-8000-000000000001', 'f8000000-0000-4000-8000-000000000001', 'Builder Org');

insert into public.units (id, community_id, block, number, propalance_unit_id) values
  ('f9000000-0000-4000-8000-000000000003', 'f6000000-0000-4000-8000-000000000001', 'B', '101',
   'fa000000-0000-4000-8000-000000000003'),
  ('f9000000-0000-4000-8000-000000000001', 'f6000000-0000-4000-8000-000000000001', 'A', '102',
   'fa000000-0000-4000-8000-000000000001'),
  ('f9000000-0000-4000-8000-000000000002', 'f6000000-0000-4000-8000-000000000001', 'A', '101', null),
  ('f9000000-0000-4000-8000-000000000004', 'f6000000-0000-4000-8000-000000000001', null, 'G1', null),
  -- The same Propalance id in another society.
  ('f9000000-0000-4000-8000-000000000005', 'f6000000-0000-4000-8000-000000000002', 'A', '101',
   'fa000000-0000-4000-8000-000000000001');

-- ---------------------------------------------------------------------------
-- The column
-- ---------------------------------------------------------------------------
select test.eq(
  (select count(*)::int from public.units
    where community_id = 'f6000000-0000-4000-8000-000000000001' and propalance_unit_id is null),
  2, 'many flats in one society may have no Propalance id');
select test.eq(
  (select count(*)::int from public.units
    where propalance_unit_id = 'fa000000-0000-4000-8000-000000000001'),
  2, 'two societies may hold the same Propalance id');
select test.raises(
  $q$insert into public.units (community_id, block, number, propalance_unit_id)
     values ('f6000000-0000-4000-8000-000000000001', 'C', '101',
             'fa000000-0000-4000-8000-000000000003')$q$,
  'one society cannot give the same Propalance id to two flats');

-- ---------------------------------------------------------------------------
-- fc_flats
-- ---------------------------------------------------------------------------
select test.eq(
  public.fc_flats('f6000000-0000-4000-8000-000000000001'),
  jsonb_build_object('flats', jsonb_build_array(
    jsonb_build_object('id', 'f9000000-0000-4000-8000-000000000001', 'block', 'A', 'number', '102',
                       'propalanceUnitId', 'fa000000-0000-4000-8000-000000000001'),
    jsonb_build_object('id', 'f9000000-0000-4000-8000-000000000002', 'block', 'A', 'number', '101'),
    jsonb_build_object('id', 'f9000000-0000-4000-8000-000000000003', 'block', 'B', 'number', '101',
                       'propalanceUnitId', 'fa000000-0000-4000-8000-000000000003'),
    jsonb_build_object('id', 'f9000000-0000-4000-8000-000000000004', 'block', null, 'number', 'G1'))),
  'fc_flats lists the society''s flats in id order, with the Propalance id only where set, and no next');
select test.eq(
  public.fc_flats('f6000000-0000-4000-8000-000000000001', 'f9000000-0000-4000-8000-000000000002'),
  jsonb_build_object('flats', jsonb_build_array(
    jsonb_build_object('id', 'f9000000-0000-4000-8000-000000000003', 'block', 'B', 'number', '101',
                       'propalanceUnitId', 'fa000000-0000-4000-8000-000000000003'),
    jsonb_build_object('id', 'f9000000-0000-4000-8000-000000000004', 'block', null, 'number', 'G1'))),
  'after names where the page starts');
select test.eq(
  public.fc_flats('f6000000-0000-4000-8000-000000000002'),
  '{"flats": []}'::jsonb,
  'a society that is not linked gets no flats');

-- 1600 more short flats: the pages stop at 500 and hold every flat once.
insert into public.units (community_id, block, number)
  select 'f6000000-0000-4000-8000-000000000001', 'Z', lpad(n::text, 4, '0')
    from generate_series(1, 1600) n;

create temp table flat_pages as
  with recursive pages(n, page) as (
    select 1, public.fc_flats('f6000000-0000-4000-8000-000000000001')
    union all
    select p.n + 1, public.fc_flats('f6000000-0000-4000-8000-000000000001', (p.page ->> 'next')::uuid)
      from pages p
     where p.page ? 'next' and p.n < 100
  )
  select n, page from pages;

select test.eq(
  (select jsonb_array_length(page -> 'flats') from flat_pages where n = 1),
  500, 'a page holds at most 500 flats');
select test.eq(
  (select count(*)::int from flat_pages), 4, '1604 flats come in four pages');
select test.ok(
  not (select page ? 'next' from flat_pages order by n desc limit 1),
  'the last page has no next');
select test.eq(
  (select count(distinct f ->> 'id')::int
     from flat_pages, jsonb_array_elements(page -> 'flats') f),
  (select count(*)::int from public.units
    where community_id = 'f6000000-0000-4000-8000-000000000001'),
  'walking the pages gives every flat once');
select test.eq(
  (select count(*)::int from flat_pages, jsonb_array_elements(page -> 'flats') f),
  (select count(*)::int from public.units
    where community_id = 'f6000000-0000-4000-8000-000000000001'),
  'and no flat twice');
drop table flat_pages;

-- Long names in Devanagari (3 bytes a character): the pages stop by size.
delete from public.units
 where community_id = 'f6000000-0000-4000-8000-000000000001' and block = 'Z';
insert into public.units (community_id, block, number)
  select 'f6000000-0000-4000-8000-000000000001',
         repeat('टावर', 50), repeat('फ्लैट', 40) || n::text
    from generate_series(1, 1600) n;

create temp table flat_pages as
  with recursive pages(n, page) as (
    select 1, public.fc_flats('f6000000-0000-4000-8000-000000000001')
    union all
    select p.n + 1, public.fc_flats('f6000000-0000-4000-8000-000000000001', (p.page ->> 'next')::uuid)
      from pages p
     where p.page ? 'next' and p.n < 100
  )
  select n, page from pages;

select test.ok(
  (select max(octet_length(page::text)) from flat_pages) < 262144,
  'every page of long multi-byte names stays under 256 KB');
select test.ok(
  (select jsonb_array_length(page -> 'flats') from flat_pages where n = 1) < 500,
  'such a page stops by size before 500 flats');
select test.eq(
  (select count(distinct f ->> 'id')::int
     from flat_pages, jsonb_array_elements(page -> 'flats') f),
  1604, 'and walking them still gives every flat once');
select test.eq(
  (select count(*)::int from flat_pages, jsonb_array_elements(page -> 'flats') f),
  1604, 'and none twice');
drop table flat_pages;

-- A flat whose names alone pass the budget still comes, one to a page, so a
-- walk always ends. (The label index refuses much longer names.)
insert into public.units (id, community_id, block, number) values
  ('ffffffff-0000-4000-8000-000000000001', 'f6000000-0000-4000-8000-000000000001',
   'Huge', repeat('x', 210000)),
  ('ffffffff-0000-4000-8000-000000000002', 'f6000000-0000-4000-8000-000000000001',
   'Huge', 'after');
select test.eq(
  jsonb_array_length(public.fc_flats('f6000000-0000-4000-8000-000000000001',
                                     'ffffffff-0000-4000-8000-000000000000') -> 'flats'),
  1, 'a page always holds at least one flat');
select test.eq(
  public.fc_flats('f6000000-0000-4000-8000-000000000001',
                  'ffffffff-0000-4000-8000-000000000000') ->> 'next',
  'ffffffff-0000-4000-8000-000000000001', 'and points past it');
delete from public.units where id in ('ffffffff-0000-4000-8000-000000000001',
                                      'ffffffff-0000-4000-8000-000000000002');

-- ---------------------------------------------------------------------------
-- Who can call it
-- ---------------------------------------------------------------------------
select test.ok(
  not has_function_privilege('anon', 'public.fc_flats(uuid, uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.fc_flats(uuid, uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.fc_flats(uuid, uuid)', 'EXECUTE'),
  'only the service role can call fc_flats');

-- ---------------------------------------------------------------------------
-- The founder writes it through the units policies, as a handover does
-- ---------------------------------------------------------------------------
insert into auth.users (id, email, raw_user_meta_data) values
  ('f5000000-0000-4000-8000-000000000002', 'dir-ben@example.com', '{"full_name":"Ben Rao"}');
insert into public.memberships (community_id, user_id, role, status) values
  ('f6000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000002',
   'resident', 'active');

select test.act_as('f5000000-0000-4000-8000-000000000001');
insert into public.units (community_id, block, number, propalance_unit_id) values
  ('f6000000-0000-4000-8000-000000000001', 'H', '1', 'fa000000-0000-4000-8000-000000000009');
select test.eq(
  (select propalance_unit_id from public.units
    where community_id = 'f6000000-0000-4000-8000-000000000001' and block = 'H' and number = '1'),
  'fa000000-0000-4000-8000-000000000009'::uuid,
  'the committee adds a flat with its Propalance id from its own session');
reset role;

select test.act_as('f5000000-0000-4000-8000-000000000002');
select test.raises(
  $q$insert into public.units (community_id, block, number, propalance_unit_id)
     values ('f6000000-0000-4000-8000-000000000001', 'H', '2',
             'fa000000-0000-4000-8000-000000000010')$q$,
  'a resident cannot add a flat, with or without a Propalance id');
reset role;

select test.act_as('f5000000-0000-4000-8000-000000000001');
select test.raises(
  $q$select public.fc_flats('f6000000-0000-4000-8000-000000000001')$q$,
  'even the committee cannot list flats through fc_flats from the app');
reset role;
