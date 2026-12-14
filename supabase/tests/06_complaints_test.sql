-- ============================================================================
-- Compences · Complaints and open work test suite
-- ----------------------------------------------------------------------------
-- Proves what 1215.0100 and 1215.0200 promise (suite contract §9.7, and the
-- dispatch operations C1 and C2):
--
--   · a resident complains about their own flat, numbered per society
--   · photos are recorded only where this request stored them
--   · a request id is answered once, and fc_act_seen reads that answer
--   · staff speak for any flat or a common area; residents for their own
--   · residents see their own and their flat's complaints, nobody else's,
--     and nobody writes the tables directly
--   · fc_todo, fc_me and fc_complaints answer what the contract says
--   · the app's writes check the role and keep a timeline
--   · fc_tasks lists the open work and who can take it, for staff only
--   · assign_task hands it over, by phone, once, and says when it changed
--   · after both migrations fc_act still takes complain, assign_task and the
--     actions before them (amendment A2)
-- ============================================================================
reset role;

-- The error code a statement fails with, or null when it succeeds (and then
-- its work stays done).
create or replace function test.state_of(p_sql text)
returns text
language plpgsql
as $$
begin
  execute p_sql;
  return null;
exception when others then
  return sqlstate;
end;
$$;
grant execute on function test.state_of(text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Fixtures: two linked societies
-- ---------------------------------------------------------------------------
-- Phones are from the 555-01xx range, which is reserved for fiction.
insert into auth.users (id, email, raw_user_meta_data) values
  ('e1000000-0000-4000-8000-000000000001', 'cp-rita@example.com',  '{"full_name":"Rita Menon"}'),
  ('e1000000-0000-4000-8000-000000000002', 'cp-sunil@example.com', '{"full_name":"Sunil Das"}'),
  ('e1000000-0000-4000-8000-000000000003', 'cp-kavya@example.com', '{"full_name":"Kavya Iyer"}'),
  ('e1000000-0000-4000-8000-000000000004', 'cp-neel@example.com',  '{"full_name":"Neel Shah"}'),
  ('e1000000-0000-4000-8000-000000000005', 'cp-mira@example.com',  '{"full_name":"Mira Kapoor"}'),
  ('e1000000-0000-4000-8000-000000000006', 'cp-tara@example.com',  '{"full_name":"Tara Menon"}'),
  ('e1000000-0000-4000-8000-000000000007', 'cp-owen@example.com',  '{"full_name":"Owen Paul"}'),
  ('e1000000-0000-4000-8000-000000000008', 'cp-dev@example.com',   '{"full_name":"Dev Rao"}');

update public.profiles set phone = '+1555555013' || right(id::text, 1)
 where id::text like 'e1000000-%';

-- Kavya and Owen found the two societies, so each is on its committee.
insert into public.communities (id, slug, join_code, name, created_by) values
  ('e2000000-0000-4000-8000-000000000001', 'cp-one', 'CPONE01', 'Complaint One Towers',
   'e1000000-0000-4000-8000-000000000003'),
  ('e2000000-0000-4000-8000-000000000002', 'cp-two', 'CPTWO02', 'Complaint Two Towers',
   'e1000000-0000-4000-8000-000000000007');

insert into public.memberships (id, community_id, user_id, role, status) values
  ('e3000000-0000-4000-8000-000000000001', 'e2000000-0000-4000-8000-000000000001',
   'e1000000-0000-4000-8000-000000000001', 'resident', 'active'),
  ('e3000000-0000-4000-8000-000000000002', 'e2000000-0000-4000-8000-000000000001',
   'e1000000-0000-4000-8000-000000000002', 'staff', 'active'),
  ('e3000000-0000-4000-8000-000000000004', 'e2000000-0000-4000-8000-000000000001',
   'e1000000-0000-4000-8000-000000000004', 'resident', 'active'),
  ('e3000000-0000-4000-8000-000000000005', 'e2000000-0000-4000-8000-000000000001',
   'e1000000-0000-4000-8000-000000000005', 'resident', 'active'),
  ('e3000000-0000-4000-8000-000000000006', 'e2000000-0000-4000-8000-000000000001',
   'e1000000-0000-4000-8000-000000000006', 'resident', 'active'),
  ('e3000000-0000-4000-8000-000000000008', 'e2000000-0000-4000-8000-000000000001',
   'e1000000-0000-4000-8000-000000000008', 'staff', 'active');

select id as kavya from public.memberships
 where user_id = 'e1000000-0000-4000-8000-000000000003'
   and community_id = 'e2000000-0000-4000-8000-000000000001' \gset
select id as owen from public.memberships
 where user_id = 'e1000000-0000-4000-8000-000000000007'
   and community_id = 'e2000000-0000-4000-8000-000000000002' \gset

\set one '''e2000000-0000-4000-8000-000000000001'''
\set two '''e2000000-0000-4000-8000-000000000002'''
\set rita '''e3000000-0000-4000-8000-000000000001'''
\set sunil '''e3000000-0000-4000-8000-000000000002'''
\set neel '''e3000000-0000-4000-8000-000000000004'''
\set mira '''e3000000-0000-4000-8000-000000000005'''
\set tara '''e3000000-0000-4000-8000-000000000006'''
\set dev '''e3000000-0000-4000-8000-000000000008'''

-- A-1: Rita (primary) and Tara. A-2: Neel. B-1 and B-2: Mira, primary in
-- neither. C-1 in the other society.
insert into public.units (id, community_id, block, number) values
  ('e4000000-0000-4000-8000-000000000001', 'e2000000-0000-4000-8000-000000000001', 'A', '1'),
  ('e4000000-0000-4000-8000-000000000002', 'e2000000-0000-4000-8000-000000000001', 'A', '2'),
  ('e4000000-0000-4000-8000-000000000003', 'e2000000-0000-4000-8000-000000000001', 'B', '1'),
  ('e4000000-0000-4000-8000-000000000004', 'e2000000-0000-4000-8000-000000000001', 'B', '2'),
  ('e4000000-0000-4000-8000-000000000005', 'e2000000-0000-4000-8000-000000000002', 'C', '1');
insert into public.unit_occupants (unit_id, membership_id, relation, is_primary) values
  ('e4000000-0000-4000-8000-000000000001', 'e3000000-0000-4000-8000-000000000001', 'owner', true),
  ('e4000000-0000-4000-8000-000000000001', 'e3000000-0000-4000-8000-000000000006', 'family', false),
  ('e4000000-0000-4000-8000-000000000002', 'e3000000-0000-4000-8000-000000000004', 'owner', true),
  ('e4000000-0000-4000-8000-000000000003', 'e3000000-0000-4000-8000-000000000005', 'owner', false),
  ('e4000000-0000-4000-8000-000000000004', 'e3000000-0000-4000-8000-000000000005', 'tenant', false);

insert into public.fc_links (community_id, fc_link_id, fc_org_name) values
  ('e2000000-0000-4000-8000-000000000001', 'e8000000-0000-4000-8000-000000000001', 'Field Org'),
  ('e2000000-0000-4000-8000-000000000002', 'e8000000-0000-4000-8000-000000000002', 'Field Org');

-- Work for the board: a live event with an open task and a done one, and a
-- finished event whose task is still marked todo.
insert into public.events (id, community_id, slug, name, starts_on, status, fund_target) values
  ('e5000000-0000-4000-8000-000000000001', 'e2000000-0000-4000-8000-000000000001',
   'cp-diwali', 'Diwali lights', current_date + 20, 'published', 0),
  ('e5000000-0000-4000-8000-000000000002', 'e2000000-0000-4000-8000-000000000001',
   'cp-old-fair', 'Last year''s fair', current_date - 300, 'completed', 0);
insert into public.event_tasks (id, event_id, community_id, name, status) values
  ('e6000000-0000-4000-8000-000000000001', 'e5000000-0000-4000-8000-000000000001',
   'e2000000-0000-4000-8000-000000000001', 'Hang the lights', 'todo'),
  ('e6000000-0000-4000-8000-000000000002', 'e5000000-0000-4000-8000-000000000001',
   'e2000000-0000-4000-8000-000000000001', 'Buy the lights', 'done'),
  ('e6000000-0000-4000-8000-000000000003', 'e5000000-0000-4000-8000-000000000002',
   'e2000000-0000-4000-8000-000000000001', 'Take the stalls down', 'todo');

-- A photo as fc_act expects it, under a request's own folder.
create or replace function test.cp_photo(p_request text, p_index integer, p_community text default 'e2000000-0000-4000-8000-000000000001')
returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'path', p_community || '/complaints/' || p_request || '/' || p_index || '.jpg',
    'mimeType', 'image/jpeg', 'sizeBytes', 2048, 'sha256', repeat('ab', 32),
    'fcMediaId', 'e9000000-0000-4000-8000-00000000000' || p_index);
$$;
grant execute on function test.cp_photo(text, integer, text) to service_role;

-- ---------------------------------------------------------------------------
-- A resident complains about their flat
-- ---------------------------------------------------------------------------
set role service_role;
select public.fc_act(:one, :rita, '+15555550131', 'ea000000-0000-4000-8000-000000000001',
  'complain', jsonb_build_object(
    'area', 'flat', 'category', 'plumbing', 'title', 'Water leaking from the ceiling',
    'details', 'Since this morning, in the kitchen.',
    'photos', jsonb_build_array(test.cp_photo('ea000000-0000-4000-8000-000000000001', 0),
                                test.cp_photo('ea000000-0000-4000-8000-000000000001', 1))))
  as first \gset
reset role;

select test.eq(:'first'::jsonb #>> '{result,number}', 'C-0001',
  'the first complaint in a society is C-0001');
select test.eq(:'first'::jsonb #>> '{result,status}', 'open', 'a complaint starts open');
select test.eq((:'first'::jsonb #>> '{result,photos}')::int, 2, 'it says how many photos it kept');
select test.eq(:'first'::jsonb ->> 'url',
  '/app/cp-one/complaints/' || (:'first'::jsonb #>> '{result,id}'),
  'the answer links to the complaint');
select (:'first'::jsonb #>> '{result,id}') as c1 \gset

select test.eq(
  (select unit_id from public.complaints where id = :'c1'),
  'e4000000-0000-4000-8000-000000000001'::uuid,
  'without a unitId, a resident''s one flat is used');
select test.eq(
  (select raised_via || '/' || fc_request_id from public.complaints where id = :'c1'),
  'whatsapp/ea000000-0000-4000-8000-000000000001',
  'it is marked as raised on WhatsApp, with its request id');
select test.eq(
  (select string_agg(storage_path || ':' || position, ',' order by position)
     from public.complaint_photos where complaint_id = :'c1'),
  'e2000000-0000-4000-8000-000000000001/complaints/ea000000-0000-4000-8000-000000000001/0.jpg:0,'
  || 'e2000000-0000-4000-8000-000000000001/complaints/ea000000-0000-4000-8000-000000000001/1.jpg:1',
  'its photos are recorded in order, where they were stored');
select test.eq(
  (select string_agg(kind || ':' || to_value, ',') from public.complaint_events
    where complaint_id = :'c1'),
  'raised:open', 'its timeline starts with raised');
select test.eq(
  (select string_agg(p.full_name, ',' order by p.full_name)
     from public.notifications n join public.profiles p on p.id = n.user_id
    where n.data ->> 'complaintId' = :'c1' and n.kind = 'complaint_new'),
  'Dev Rao,Kavya Iyer,Sunil Das', 'the staff and the committee hear of it, and nobody else');
select test.eq(
  (select title from public.notifications
    where data ->> 'complaintId' = :'c1' limit 1),
  'Complaint C-0001: Water leaking from the ceiling', 'the notice names the complaint');

set role service_role;
select test.eq(
  public.fc_act(:one, :rita, '+15555550131', 'ea000000-0000-4000-8000-000000000002',
    'complain', '{"area":"flat","title":"Lift B stuck","category":"lift"}') #>> '{result,number}',
  'C-0002', 'the second is C-0002');
select test.eq(
  public.fc_act(:two, :'owen', '+15555550137', 'ea000000-0000-4000-8000-000000000003',
    'complain', '{"area":"common","location":"Gate","title":"Gate light out"}') #>> '{result,number}',
  'C-0001', 'another society counts from C-0001');

-- ---------------------------------------------------------------------------
-- The same request id
-- ---------------------------------------------------------------------------
select test.eq(
  public.fc_act(:one, :rita, '+15555550131', 'ea000000-0000-4000-8000-000000000001',
    'complain', '{"area":"flat","title":"Something else"}'),
  :'first'::jsonb, 'the same request id answers the first answer again');
select test.eq(
  public.fc_act_seen(:one, :rita, '+15555550131', 'ea000000-0000-4000-8000-000000000001', 'complain'),
  :'first'::jsonb, 'fc_act_seen returns that answer before anything is fetched');
select test.eq(
  public.fc_act_seen(:one, :rita, '+15555550131', 'ea000000-0000-4000-8000-0000000000ff', 'complain'),
  null::jsonb, 'fc_act_seen says nothing for a request it has not seen');
select test.eq(
  test.state_of($q$select public.fc_act_seen('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131',
    'ea000000-0000-4000-8000-000000000001', 'suggest')$q$),
  '23505', 'fc_act_seen calls the same id for another action a conflict');
select test.eq(
  test.state_of($q$select public.fc_act_seen('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000006', '+15555550136',
    'ea000000-0000-4000-8000-000000000001', 'complain')$q$),
  '23505', 'and the same id from somebody else');
select test.eq(
  test.state_of($q$select public.fc_act_seen('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550199',
    'ea000000-0000-4000-8000-000000000001', 'complain')$q$),
  '42501', 'fc_act_seen checks the member and the phone');
select test.eq(
  test.state_of($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131',
    'ea000000-0000-4000-8000-000000000001', 'suggest', '{"title":"x"}')$q$),
  '23505', 'the same request id with suggest is a conflict');
reset role;
select test.eq((select count(*)::int from public.complaints
                 where community_id = 'e2000000-0000-4000-8000-000000000001'), 2,
  'a repeated request raised nothing more');

-- ---------------------------------------------------------------------------
-- Which flat, and what a resident may not do
-- ---------------------------------------------------------------------------
set role service_role;
select test.eq(
  test.state_of($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131',
    'ea000000-0000-4000-8000-000000000010', 'complain',
    '{"area":"flat","unitId":"e4000000-0000-4000-8000-000000000002","title":"Not mine"}')$q$),
  'P0002', 'a resident naming another family''s flat is told it is not found');
select test.eq(
  test.state_of($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131',
    'ea000000-0000-4000-8000-000000000011', 'complain',
    '{"area":"flat","unitId":"e4000000-0000-4000-8000-000000000005","title":"Elsewhere"}')$q$),
  'P0002', 'and so is a flat of another society');
select test.eq(
  test.state_of($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000005', '+15555550135',
    'ea000000-0000-4000-8000-000000000012', 'complain', '{"area":"flat","title":"Tap"}')$q$),
  '55000', 'two flats and neither primary: choose the flat');
select test.ok(
  public.fc_act(:one, :mira, '+15555550135', 'ea000000-0000-4000-8000-000000000013', 'complain',
    '{"area":"flat","unitId":"e4000000-0000-4000-8000-000000000004","title":"Tap"}') ->> 'ok' = 'true',
  'naming one of their flats, they may');
select test.eq(
  test.state_of($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131',
    'ea000000-0000-4000-8000-000000000014', 'complain',
    '{"area":"common","unitId":"e4000000-0000-4000-8000-000000000001","title":"Both"}')$q$),
  '22023', 'a common-area complaint names no flat');
select test.eq(
  test.state_of($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131',
    'ea000000-0000-4000-8000-000000000015', 'complain',
    '{"area":"flat","title":"Odd","category":"ghosts"}')$q$),
  '22023', 'an unknown category is refused');
select test.eq(
  test.state_of($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131',
    'ea000000-0000-4000-8000-000000000016', 'complain', '{"area":"flat","title":"   "}')$q$),
  '22023', 'a title is required');
select test.eq(
  test.state_of($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131',
    'ea000000-0000-4000-8000-000000000017', 'complain', '{"area":"roof","title":"x"}')$q$),
  '22023', 'the area is flat or common');
reset role;
select test.eq(
  (select count(*)::int from public.fc_requests
    where request_id in ('ea000000-0000-4000-8000-000000000010',
                         'ea000000-0000-4000-8000-000000000012')),
  0, 'a refused complaint leaves no request behind, so it can be sent again');

-- ---------------------------------------------------------------------------
-- Photos only where this request stored them
-- ---------------------------------------------------------------------------
set role service_role;
select test.eq(
  test.state_of(format($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131',
    'ea000000-0000-4000-8000-000000000020', 'complain', %L)$q$,
    jsonb_build_object('area', 'flat', 'title', 'x',
      'photos', jsonb_build_array(test.cp_photo('ea000000-0000-4000-8000-000000000001', 3))))),
  '22023', 'a photo stored for another request is refused');
select test.eq(
  test.state_of(format($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131',
    'ea000000-0000-4000-8000-000000000021', 'complain', %L)$q$,
    jsonb_build_object('area', 'flat', 'title', 'x',
      'photos', jsonb_build_array(test.cp_photo('ea000000-0000-4000-8000-000000000021', 0,
                                                'e2000000-0000-4000-8000-000000000002'))))),
  '22023', 'so is one in another society''s folder');
select test.eq(
  test.state_of(format($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131',
    'ea000000-0000-4000-8000-000000000022', 'complain', %L)$q$,
    jsonb_build_object('area', 'flat', 'title', 'x',
      'photos', jsonb_build_array(test.cp_photo('ea000000-0000-4000-8000-000000000022', 0)
        || jsonb_build_object('path', 'e2000000-0000-4000-8000-000000000001/complaints/'
                                      || 'ea000000-0000-4000-8000-000000000022/x/../0.jpg'))))),
  '22023', 'and one in a folder under it');
select test.eq(
  test.state_of(format($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131',
    'ea000000-0000-4000-8000-000000000023', 'complain', %L)$q$,
    jsonb_build_object('area', 'flat', 'title', 'x',
      'photos', jsonb_build_array(test.cp_photo('ea000000-0000-4000-8000-000000000023', 0)
        || '{"mimeType":"application/pdf"}'::jsonb)))),
  '22023', 'a photo is an image');
select test.eq(
  test.state_of(format($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131',
    'ea000000-0000-4000-8000-000000000024', 'complain', %L)$q$,
    jsonb_build_object('area', 'flat', 'title', 'x',
      'photos', jsonb_build_array(test.cp_photo('ea000000-0000-4000-8000-000000000024', 0)
        || '{"sizeBytes":10485761}'::jsonb)))),
  '22023', 'of at most 10 MiB');
select test.eq(
  test.state_of(format($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131',
    'ea000000-0000-4000-8000-000000000025', 'complain', %L)$q$,
    jsonb_build_object('area', 'flat', 'title', 'x',
      'photos', (select jsonb_agg(test.cp_photo('ea000000-0000-4000-8000-000000000025', i))
                   from generate_series(0, 4) i)))),
  '22023', 'and four at most');
reset role;
-- Outside fc_act no request is set, so even a path of the right shape fails.
select test.eq(
  test.state_of(format($q$select app.fc_act_complain(m, %L)
       from public.memberships m where m.id = 'e3000000-0000-4000-8000-000000000002'$q$,
    jsonb_build_object('area', 'common', 'title', 'x',
      'photos', jsonb_build_array(test.cp_photo('', 0))))),
  '22023', 'outside fc_act, no photo path is right');

-- ---------------------------------------------------------------------------
-- Staff complain for any flat, or a common area
-- ---------------------------------------------------------------------------
set role service_role;
select public.fc_act(:one, :sunil, '+15555550132', 'ea000000-0000-4000-8000-000000000030',
  'complain', '{"area":"common","location":"Lift B, 3rd floor","title":"Lift B stuck","category":"lift"}')
  as staffc \gset
select test.ok((:'staffc'::jsonb ->> 'ok')::boolean, 'staff complain about a common area');
select test.eq(
  test.state_of($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000002', '+15555550132',
    'ea000000-0000-4000-8000-000000000031', 'complain', '{"area":"flat","title":"x"}')$q$),
  '22023', 'staff complaining about a flat must name it');
select test.ok(
  public.fc_act(:one, :sunil, '+15555550132', 'ea000000-0000-4000-8000-000000000032', 'complain',
    '{"area":"flat","unitId":"e4000000-0000-4000-8000-000000000002","title":"Seepage"}') ->> 'ok' = 'true',
  'and may name any flat of the society');
reset role;
select test.eq(
  (select count(*)::int from public.notifications n
    where n.data ->> 'complaintId' = :'staffc'::jsonb #>> '{result,id}'
      and n.user_id = 'e1000000-0000-4000-8000-000000000002'),
  0, 'whoever raised it is not told of it');

-- ---------------------------------------------------------------------------
-- Reads
-- ---------------------------------------------------------------------------
set role service_role;
select public.fc_complaints(:one, :rita, '+15555550131', 'mine') as mine \gset
select test.eq(
  (select string_agg(x ->> 'number', ',') from jsonb_array_elements(:'mine'::jsonb -> 'complaints') x),
  'C-0002,C-0001', 'mine: a resident''s own, newest first');
select test.eq(
  (select string_agg(k, ',' order by k collate "C")
     from jsonb_object_keys(:'mine'::jsonb #> '{complaints,1}') k),
  'area,category,id,number,photos,raisedAt,status,title,unit,url',
  'a complaint has the contract''s keys, the empty ones left out');
select test.eq(:'mine'::jsonb #>> '{complaints,1,unit}', 'A-1', 'it names the flat');
select test.eq((:'mine'::jsonb #>> '{complaints,1,photos}')::int, 2, 'and counts the photos');
select test.eq((:'mine'::jsonb ->> 'more')::int, 0, 'and says how many more there are');
select test.eq(
  (select count(*)::int from jsonb_array_elements(
     public.fc_complaints(:one, :tara, '+15555550136', null) -> 'complaints')),
  2, 'mine includes the flat''s complaints, raised by somebody else in it');
select test.eq(
  (select string_agg(x ->> 'title', ',') from jsonb_array_elements(
     public.fc_complaints(:one, :neel, '+15555550134', 'mine') -> 'complaints') x),
  'Seepage', 'and never another flat''s');
select test.eq(
  test.state_of($q$select public.fc_complaints('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131', 'open')$q$),
  '42501', 'a resident asking for the open complaints is refused');
select test.eq(
  test.state_of($q$select public.fc_complaints('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000002', '+15555550132', 'all')$q$),
  '22023', 'the scope is mine or open');
select public.fc_complaints(:one, :sunil, '+15555550132', 'open') as open \gset
select test.eq(
  (select string_agg(x ->> 'number', ',') from jsonb_array_elements(:'open'::jsonb -> 'complaints') x),
  'C-0001,C-0002,C-0003,C-0004,C-0005', 'open: every open complaint, oldest first');
select test.eq(:'open'::jsonb #>> '{complaints,3,location}', 'Lift B, 3rd floor',
  'a common-area complaint says where');
select test.ok(:'open'::jsonb #>> '{complaints,0,url}' like '/app/cp-one/admin/complaints/%',
  'staff are linked to the admin page');

select test.ok(
  exists (select 1 from jsonb_array_elements(
            public.fc_todo(:one, :sunil, '+15555550132') -> 'items') i
           where i ->> 'kind' = 'complaint_open' and i ->> 'title' like 'C-0001 · %'),
  'fc_todo lists an open complaint for staff');
select test.eq(
  public.fc_me(:one, :rita, '+15555550131') -> 'flats',
  '[{"id":"e4000000-0000-4000-8000-000000000001","label":"A-1"}]'::jsonb,
  'fc_me lists the flats, so a complaint can name one');
select test.eq(
  jsonb_array_length(public.fc_me(:one, :mira, '+15555550135') -> 'flats'), 2,
  'all of them');
select test.eq(public.fc_me(:one, :sunil, '+15555550132') -> 'flats', '[]'::jsonb,
  'and none for somebody without a flat');
reset role;

-- ---------------------------------------------------------------------------
-- Who can see a complaint, and its photos
-- ---------------------------------------------------------------------------
insert into storage.objects (bucket_id, name)
select 'complaint-photos', storage_path from public.complaint_photos where complaint_id = :'c1';

select test.act_as('e1000000-0000-4000-8000-000000000001');
select test.eq(test.visible($q$select id from public.complaints$q$), 2::bigint,
  'a resident sees their own complaints');
select test.eq(test.visible($q$select id from storage.objects where bucket_id = 'complaint-photos'$q$),
  2::bigint, 'and their photos');
select test.eq(test.visible($q$select id from public.complaint_events$q$), 2::bigint,
  'and their timelines');
reset role;
select test.act_as('e1000000-0000-4000-8000-000000000006');
select test.eq(test.visible($q$select id from public.complaints$q$), 2::bigint,
  'whoever lives in the flat sees its complaints');
reset role;
select test.act_as('e1000000-0000-4000-8000-000000000004');
select test.eq(test.visible($q$select id from public.complaints$q$), 1::bigint,
  'a resident cannot see another flat''s complaint');
select test.eq(test.visible($q$select id from public.complaint_photos$q$), 0::bigint,
  'nor its photos');
select test.eq(test.visible($q$select id from storage.objects where bucket_id = 'complaint-photos'$q$),
  0::bigint, 'nor open them in storage');
select test.raises(
  $q$insert into public.complaints (community_id, number, area, title)
     values ('e2000000-0000-4000-8000-000000000001', 99, 'common', 'Mine now')$q$,
  'nobody writes complaints directly');
select test.raises(
  format($q$update public.complaints set status = 'closed' where id = %L$q$, :'c1'),
  'nor changes one');
select test.raises(
  format($q$insert into public.complaint_events (complaint_id, community_id, kind)
            values (%L, 'e2000000-0000-4000-8000-000000000001', 'note')$q$, :'c1'),
  'nor writes its timeline');
select test.raises(
  format($q$insert into public.complaint_photos (complaint_id, community_id, storage_path,
              mime_type, size_bytes, position)
            values (%L, 'e2000000-0000-4000-8000-000000000001',
                    'e2000000-0000-4000-8000-000000000001/complaints/x/9.jpg', 'image/jpeg', 1, 3)$q$,
         :'c1'),
  'nor adds a photo');
select test.raises(
  $q$insert into storage.objects (bucket_id, name)
     values ('complaint-photos', 'e2000000-0000-4000-8000-000000000001/complaints/web-e3000000-0000-4000-8000-000000000001/x.jpg')$q$,
  'nor uploads into somebody else''s folder');
reset role;
select test.act_as('e1000000-0000-4000-8000-000000000002');
select test.eq(test.visible($q$select id from public.complaints$q$), 5::bigint,
  'staff see every complaint of their society');
reset role;
select test.act_as('e1000000-0000-4000-8000-000000000007');
select test.eq(test.visible($q$select id from public.complaints$q$), 1::bigint,
  'and nothing of another society');
reset role;
select test.ok(
  not has_function_privilege('authenticated', 'app.fc_act_complain(public.memberships,jsonb)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app.fc_act_assign_task(public.memberships,jsonb)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.raise_complaint(uuid,text,uuid,text,text,text,text,text[])', 'EXECUTE')
  and has_function_privilege('authenticated', 'public.raise_complaint(uuid,text,uuid,text,text,text,text,text[])', 'EXECUTE'),
  'chat''s actions are the service role''s; the app''s are for signed-in members');

-- ---------------------------------------------------------------------------
-- The app's own writes
-- ---------------------------------------------------------------------------
select test.act_as('e1000000-0000-4000-8000-000000000001');
select test.eq(
  test.state_of(format($q$select public.set_complaint_status(%L, 'resolved', null)$q$, :'c1')),
  '42501', 'whoever raised it may not mark it resolved');
select test.eq(
  test.state_of(format($q$select public.assign_complaint(%L, 'e3000000-0000-4000-8000-000000000002')$q$, :'c1')),
  '42501', 'nor assign it');
select public.raise_complaint('e2000000-0000-4000-8000-000000000001', 'common', null, 'Pool',
  'garden', 'Hedge overgrown', null, '{}') as webc \gset
reset role;
select test.eq(
  (select raised_via || '/' || area || '/' || app.complaint_label(number) || '/' || category
     from public.complaints where id = :'webc'),
  'app/common/C-0006/garden', 'a member raises one from the app');

-- A photo uploaded into her own folder first, then the complaint that names it.
select test.act_as('e1000000-0000-4000-8000-000000000001');
insert into storage.objects (bucket_id, name, metadata) values
  ('complaint-photos',
   'e2000000-0000-4000-8000-000000000001/complaints/web-e3000000-0000-4000-8000-000000000001/door.jpg',
   '{"mimetype":"image/jpeg","size":4096}');
select public.raise_complaint('e2000000-0000-4000-8000-000000000001', 'flat', null, null,
  'security', 'Door lock broken', null,
  array['e2000000-0000-4000-8000-000000000001/complaints/web-e3000000-0000-4000-8000-000000000001/door.jpg'])
  as webp \gset
select test.eq(test.visible(format(
    $q$select 1 from public.complaint_photos where complaint_id = %L$q$, :'webp')), 1::bigint,
  'a photo from the app is recorded with its complaint, and she can see it');
reset role;
select test.eq(
  (select mime_type || '/' || size_bytes || '/' || position from public.complaint_photos
    where complaint_id = :'webp'),
  'image/jpeg/4096/0', 'with the type and size storage gave it');
select test.eq(
  (select unit_id from public.complaints where id = :'webp'),
  'e4000000-0000-4000-8000-000000000001'::uuid, 'and her flat, when she names none');

select test.act_as('e1000000-0000-4000-8000-000000000004');
select test.eq(
  test.state_of($q$select public.raise_complaint('e2000000-0000-4000-8000-000000000001', 'flat',
    'e4000000-0000-4000-8000-000000000001', null, null, 'Not my flat', null, '{}')$q$),
  '42501', 'but only about their own flat');
select test.eq(
  test.state_of($q$select public.raise_complaint('e2000000-0000-4000-8000-000000000001', 'common',
    null, null, null, 'With a stranger''s photo', null,
    array['e2000000-0000-4000-8000-000000000001/complaints/ea000000-0000-4000-8000-000000000001/0.jpg'])$q$),
  '42501', 'and with photos from their own folder only');
select test.eq(
  test.state_of(format($q$select public.set_complaint_status(%L, 'closed', null)$q$, :'c1')),
  'P0002', 'a complaint they cannot see does not exist for them');
reset role;

select test.act_as('e1000000-0000-4000-8000-000000000002');
select public.assign_complaint(:'c1', :dev);
select public.assign_complaint(:'c1', :dev);
select public.set_complaint_status(:'c1', 'in_progress', 'Plumber called');
select test.eq(
  test.state_of(format($q$select public.assign_complaint(%L, 'e3000000-0000-4000-8000-000000000004')$q$, :'c1')),
  '22023', 'a complaint goes to staff or the committee only');
select test.eq(
  test.state_of(format($q$select public.set_complaint_status(%L, 'fixed', null)$q$, :'c1')),
  '22023', 'and has one of the five statuses');
reset role;
select test.eq(
  (select string_agg(kind || ':' || coalesce(to_value, '') || ':' || coalesce(note, ''), ','
                     order by at)
     from public.complaint_events where complaint_id = :'c1'),
  'raised:open:,assigned:e3000000-0000-4000-8000-000000000008:,status:in_progress:Plumber called',
  'assigning and moving it on are on its timeline, once each');

select test.act_as('e1000000-0000-4000-8000-000000000001');
select public.set_complaint_status(:'c1', 'closed', 'Fixed, thanks');
reset role;
select test.eq(
  (select status::text || '/' || (closed_at is not null) from public.complaints where id = :'c1'),
  'closed/true', 'whoever raised it may close it');

-- ---------------------------------------------------------------------------
-- C1: the open work, for staff
-- ---------------------------------------------------------------------------
set role service_role;
select public.fc_tasks(:one, :sunil, '+15555550132', 'open') as board \gset
select test.eq(
  (select string_agg(x ->> 'kind' || ':' || (x ->> 'title'), ',' order by x ->> 'title')
     from jsonb_array_elements(:'board'::jsonb -> 'tasks') x),
  'complaint:C-0002 · Lift B stuck,complaint:C-0003 · Tap,complaint:C-0004 · Lift B stuck,'
  || 'complaint:C-0005 · Seepage,complaint:C-0006 · Hedge overgrown,'
  || 'complaint:C-0007 · Door lock broken,task:Hang the lights',
  'tasks lists open complaints and open tasks, not done work or an event that is over');
select test.eq(
  (select x ->> 'eventName' || '/' || coalesce(x ->> 'assigneeRef', 'nobody') || '/'
          || (x ->> 'url')
     from jsonb_array_elements(:'board'::jsonb -> 'tasks') x where x ->> 'kind' = 'task'),
  'Diwali lights/nobody/' || '/app/cp-one/admin/events/cp-diwali',
  'a task names its event and who holds it');
select test.eq(
  (select string_agg(k, ',' order by k collate "C")
     from jsonb_object_keys(:'board'::jsonb #> '{tasks,0}') k),
  'assigneeName,assigneePhone,assigneeRef,dueOn,eventId,eventName,id,kind,place,status,title,updatedAt,url',
  'an item has the contract''s keys, and a place');
select test.eq(
  (select string_agg(split_part(x ->> 'title', ' · ', 1) || '@' || coalesce(x ->> 'place', '-'), ','
                     order by x ->> 'title')
     from jsonb_array_elements(:'board'::jsonb -> 'tasks') x),
  'C-0002@A-1,C-0003@B-2,C-0004@Lift B, 3rd floor,C-0005@A-2,C-0006@Pool,C-0007@A-1,'
  || 'Hang the lights@-',
  'a complaint''s place is its flat, or where it is; a task has none');
select test.eq(
  (select string_agg(x ->> 'name' || ':' || (x ->> 'role') || ':' || (x ->> 'phone'), ','
                     order by x ->> 'name')
     from jsonb_array_elements(:'board'::jsonb -> 'people') x),
  'Dev Rao:staff:+15555550138,Kavya Iyer:committee:+15555550133,Sunil Das:staff:+15555550132',
  'people are the staff and the committee, with their phones');
select test.ok(not (:'board'::jsonb ? 'next'), 'one page holds it all');
select test.eq(
  jsonb_array_length(public.fc_tasks(:one, :sunil, '+15555550132', 'open',
    (select max(x ->> 'id')::uuid from jsonb_array_elements(:'board'::jsonb -> 'tasks') x)) -> 'tasks'),
  0, 'after the last id there is nothing');
select test.eq(
  test.state_of($q$select public.fc_tasks('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131', 'open')$q$),
  '42501', 'a resident asking for tasks is refused');
select test.eq(
  test.state_of($q$select public.fc_tasks('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000002', '+15555550132', 'closed')$q$),
  '22023', 'the state is open');

-- ---------------------------------------------------------------------------
-- C2: hand it to somebody
-- ---------------------------------------------------------------------------
select public.fc_act(:one, :sunil, '+15555550132', 'eb000000-0000-4000-8000-000000000001',
  'assign_task', '{"itemKind":"task","taskId":"e6000000-0000-4000-8000-000000000001",
                   "assigneePhone":"+15555550138","expectAssigneeRef":null}') as assigned \gset
select test.eq(:'assigned'::jsonb -> 'result',
  '{"taskId":"e6000000-0000-4000-8000-000000000001","assigneeRef":"m:e3000000-0000-4000-8000-000000000008"}'::jsonb,
  'a task goes to the person the phone names');
select test.eq(:'assigned'::jsonb ->> 'url', '/app/cp-one/admin/events/cp-diwali',
  'with a link to its event');
select test.eq(
  public.fc_act(:one, :sunil, '+15555550132', 'eb000000-0000-4000-8000-000000000001',
    'assign_task', '{"taskId":"e6000000-0000-4000-8000-000000000001","assigneePhone":"+15555550133"}'),
  :'assigned'::jsonb, 'the same request id answers the first answer again');
select test.eq(
  test.state_of($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000002', '+15555550132',
    'eb000000-0000-4000-8000-000000000002', 'assign_task',
    '{"taskId":"e6000000-0000-4000-8000-000000000001","assigneePhone":"+15555550133","expectAssigneeRef":null}')$q$),
  '23505', 'somebody holding it since the board was read is a conflict');
select test.ok(
  public.fc_act(:one, :sunil, '+15555550132', 'eb000000-0000-4000-8000-000000000003', 'assign_task',
    '{"taskId":"e6000000-0000-4000-8000-000000000001","assigneePhone":"+15555550138",
      "expectAssigneeRef":"m:e3000000-0000-4000-8000-000000000008"}') ->> 'ok' = 'true',
  'assigning the person who holds it is fine, and changes nothing');
select test.eq(
  test.state_of($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000002', '+15555550132',
    'eb000000-0000-4000-8000-000000000004', 'assign_task',
    '{"taskId":"e6000000-0000-4000-8000-000000000001","assigneePhone":"+15555550131"}')$q$),
  '22023', 'a resident''s phone names nobody who can take it');
select test.eq(
  test.state_of($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000002', '+15555550132',
    'eb000000-0000-4000-8000-000000000005', 'assign_task',
    '{"taskId":"e6000000-0000-4000-8000-000000000001","assigneePhone":"+15555550137"}')$q$),
  '22023', 'nor does another society''s');
select test.eq(
  test.state_of($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000002', '+15555550132',
    'eb000000-0000-4000-8000-000000000006', 'assign_task',
    '{"taskId":"e6000000-0000-4000-8000-000000000003","assigneePhone":"+15555550138"}')$q$),
  '55000', 'an event that is over keeps its tasks as they are');
select test.eq(
  test.state_of($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000001', '+15555550131',
    'eb000000-0000-4000-8000-000000000007', 'assign_task',
    '{"taskId":"e6000000-0000-4000-8000-000000000001","assigneePhone":"+15555550138"}')$q$),
  '42501', 'a resident cannot assign');
select test.eq(
  test.state_of(format($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000002', '+15555550132',
    'eb000000-0000-4000-8000-000000000008', 'assign_task', %L)$q$,
    jsonb_build_object('itemKind', 'complaint', 'taskId', :'c1', 'assigneePhone', '+15555550133'))),
  '55000', 'a closed complaint is not assigned any more');

select (:'mine'::jsonb #>> '{complaints,0,id}') as c2 \gset
select test.eq(
  public.fc_act(:one, :sunil, '+15555550132', 'eb000000-0000-4000-8000-000000000009', 'assign_task',
    jsonb_build_object('itemKind', 'complaint', 'taskId', :'c2', 'assigneePhone', '+15555550133',
                       'expectAssigneeRef', null)) #>> '{result,assigneeRef}',
  'm:' || :'kavya', 'a complaint goes to somebody too');
select test.ok(
  public.fc_act(:one, :sunil, '+15555550132', 'eb000000-0000-4000-8000-000000000010', 'assign_task',
    jsonb_build_object('itemKind', 'complaint', 'taskId', :'c2', 'assigneePhone', '+15555550133',
                       'expectAssigneeRef', 'm:' || :'kavya')) ->> 'ok' = 'true',
  'and again to the same person');
select test.eq(
  test.state_of(format($q$select public.fc_act('e2000000-0000-4000-8000-000000000001',
    'e3000000-0000-4000-8000-000000000002', '+15555550132',
    'eb000000-0000-4000-8000-000000000011', 'assign_task', %L)$q$,
    jsonb_build_object('itemKind', 'complaint', 'taskId', :'c2', 'assigneePhone', '+15555550138',
                       'expectAssigneeRef', null))),
  '23505', 'a stale board gets a conflict for a complaint too');
reset role;
select test.eq(
  (select string_agg(kind || ':' || coalesce(from_value, '-') || '>' || to_value, ',' order by at)
     from public.complaint_events where complaint_id = :'c2'),
  'raised:->open,assigned:->' || :'kavya',
  'the complaint''s timeline has one assigned line');
select test.eq(
  (select assignee_id from public.event_tasks where id = 'e6000000-0000-4000-8000-000000000001'),
  'e3000000-0000-4000-8000-000000000008'::uuid, 'the task is held by the person named');

-- ---------------------------------------------------------------------------
-- A2: after both migrations, every action still goes through fc_act
-- ---------------------------------------------------------------------------
set role service_role;
select test.eq(
  public.fc_act(:one, :neel, '+15555550134', 'ec000000-0000-4000-8000-000000000001', 'complain',
    jsonb_build_object('area', 'flat', 'title', 'Bathroom tap drips',
      'photos', jsonb_build_array(test.cp_photo('ec000000-0000-4000-8000-000000000001', 0))))
    #>> '{result,photos}',
  '1', 'fc_act still takes complain, with photos checked against its request');
select test.ok(
  public.fc_act(:one, :neel, '+15555550134', 'ec000000-0000-4000-8000-000000000002', 'suggest',
    '{"title":"A reading corner"}') ->> 'ok' = 'true',
  'and the actions before it');
reset role;
select test.eq(
  (select string_agg(a, ',' order by a)
     from unnest(array['suggest', 'register_activity', 'volunteer', 'add_task', 'update_task',
                       'file_expense', 'complain', 'assign_task']) a
    where position(quote_literal(a) in pg_get_functiondef(
            'public.fc_act(uuid,uuid,text,uuid,text,jsonb)'::regprocedure)) > 0),
  'add_task,assign_task,complain,file_expense,register_activity,suggest,update_task,volunteer',
  'fc_act names every action, complain and assign_task included');
select test.ok(
  position('set_config(''app.fc_request''' in pg_get_functiondef(
    'public.fc_act(uuid,uuid,text,uuid,text,jsonb)'::regprocedure)) > 0,
  'and still tells the action its request id');
select test.eq(app.complaint_label(12345), 'C-12345', 'a society past C-9999 keeps counting');

-- ---------------------------------------------------------------------------
-- A complaint whose raiser has gone
-- ---------------------------------------------------------------------------
-- When the raiser's membership is deleted, raised_by is set null. Another
-- occupant of the flat still sees the complaint, but may not close it.
select test.act_as('e1000000-0000-4000-8000-000000000001');
select public.raise_complaint('e2000000-0000-4000-8000-000000000001', 'flat', null, null,
  'water', 'No water since morning', null, '{}') as orphan \gset
reset role;
update public.complaints set raised_by = null where id = :'orphan';
select test.act_as('e1000000-0000-4000-8000-000000000006');
select test.eq(test.visible(format($q$select 1 from public.complaints where id = %L$q$, :'orphan')),
  1::bigint, 'the flat''s other occupant sees a complaint whose raiser has gone');
select test.eq(
  test.state_of(format($q$select public.set_complaint_status(%L, 'closed', null)$q$, :'orphan')),
  '42501', 'but may not close it, since she did not raise it');
reset role;
select test.eq((select status::text from public.complaints where id = :'orphan'), 'open',
  'and it stays open');
select test.act_as('e1000000-0000-4000-8000-000000000002');
select public.set_complaint_status(:'orphan', 'closed', 'Raiser has left');
reset role;
select test.eq((select status::text from public.complaints where id = :'orphan'), 'closed',
  'staff still may');

-- ---------------------------------------------------------------------------
-- fc_todo keeps at most 15 items, and complaints never push the others out
-- ---------------------------------------------------------------------------
-- A day old, so every open complaint above is newer than these.
insert into auth.users (id, email, raw_user_meta_data)
select ('e1000000-0000-4000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid,
       'cp-joiner-' || n || '@example.com', jsonb_build_object('full_name', 'Joiner ' || n)
  from generate_series(1, 15) n;
insert into public.join_requests (community_id, user_id, claimed_name, created_at)
select 'e2000000-0000-4000-8000-000000000001',
       ('e1000000-0000-4000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid,
       'Joiner ' || n, now() - interval '1 day'
  from generate_series(1, 14) n;

set role service_role;
select public.fc_todo(:one, :sunil, '+15555550132') as todo14 \gset
select test.eq(
  (select count(*) filter (where i ->> 'kind' = 'join_request') || '/'
          || count(*) filter (where i ->> 'kind' = 'complaint_open') || '/' || count(*)
     from jsonb_array_elements(:'todo14'::jsonb -> 'items') i),
  '14/1/15', 'with 14 other items, one place is left for the newest open complaint');
select test.eq(:'todo14'::jsonb #>> '{items,0,kind}', 'complaint_open',
  'and the list is still newest first');
reset role;

insert into public.join_requests (community_id, user_id, claimed_name, created_at)
values ('e2000000-0000-4000-8000-000000000001', 'e1000000-0000-4000-8000-000000000115',
        'Joiner 15', now() - interval '1 day');
set role service_role;
select public.fc_todo(:one, :sunil, '+15555550132') as todo15 \gset
select test.eq(
  (select count(*) filter (where i ->> 'kind' = 'join_request') || '/'
          || count(*) filter (where i ->> 'kind' = 'complaint_open') || '/' || count(*)
     from jsonb_array_elements(:'todo15'::jsonb -> 'items') i),
  '15/0/15', 'with 15, the items are what they were before complaints, newer complaints or not');
select test.eq((:'todo15'::jsonb ->> 'joinRequests')::int, 15, 'and the counts are unchanged');
reset role;

delete from public.join_requests where user_id::text like 'e1000000-0000-4000-8000-0000000001%';
delete from auth.users where id::text like 'e1000000-0000-4000-8000-0000000001%';
