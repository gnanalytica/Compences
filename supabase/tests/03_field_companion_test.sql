-- ============================================================================
-- Compences · Field Companion test suite
-- ----------------------------------------------------------------------------
-- Runs after 02_rls_test.sql, into the same test.results, with fixtures of its
-- own (02 leaves its societies heavily changed). It proves what 1214.0200
-- promises:
--
--   · only the service role can call any of it
--   · a phone names one person in one society, or nobody
--   · every call re-checks the member, the phone and the role
--   · nothing leaks across societies
--   · staff run things; they do not suggest, sign up or volunteer
--   · a bill from chat is always pending, and is never approved without a copy
--   · a request id is answered once
-- ============================================================================

reset role;

-- ---------------------------------------------------------------------------
-- Fixtures: two linked societies
-- ---------------------------------------------------------------------------
-- Phones are from the 555-01xx range, which is reserved for fiction.
insert into auth.users (id, email, raw_user_meta_data) values
  ('f1000000-0000-4000-8000-000000000001', 'fc-rhea@example.com', '{"full_name":"Rhea Joshi"}'),
  ('f1000000-0000-4000-8000-000000000002', 'fc-sam@example.com',  '{"full_name":"Sam Pillai"}'),
  ('f1000000-0000-4000-8000-000000000003', 'fc-cora@example.com', '{"full_name":"Cora Dutta"}'),
  ('f1000000-0000-4000-8000-000000000004', 'fc-omar@example.com', '{"full_name":"Omar Siddiqui"}'),
  ('f1000000-0000-4000-8000-000000000005', 'fc-uma@example.com',  '{"full_name":"Uma Rao"}'),
  ('f1000000-0000-4000-8000-000000000006', 'fc-ved@example.com',  '{"full_name":"Ved Rao"}'),
  ('f1000000-0000-4000-8000-000000000007', 'fc-vera@example.com', '{"full_name":"Vera Lobo"}'),
  ('f1000000-0000-4000-8000-000000000008', 'fc-tina@example.com', '{"full_name":"Tina Bose"}');

update public.profiles set phone = case id
    when 'f1000000-0000-4000-8000-000000000001' then '+15555550101'
    when 'f1000000-0000-4000-8000-000000000002' then '+15555550102'
    when 'f1000000-0000-4000-8000-000000000003' then '+15555550103'
    when 'f1000000-0000-4000-8000-000000000004' then '+15555550104'
    -- Uma and Ved typed the same number.
    when 'f1000000-0000-4000-8000-000000000005' then '+15555550105'
    when 'f1000000-0000-4000-8000-000000000006' then '+15555550105'
    when 'f1000000-0000-4000-8000-000000000007' then '+15555550107'
    when 'f1000000-0000-4000-8000-000000000008' then '+15555550108'
  end
 where id::text like 'f1000000-%';

insert into public.communities (id, slug, join_code, name, created_by) values
  ('f2000000-0000-4000-8000-000000000001', 'fc-one', 'FCONE01', 'Field One Residency',
   'f1000000-0000-4000-8000-000000000003'),
  ('f2000000-0000-4000-8000-000000000002', 'fc-two', 'FCTWO02', 'Field Two Residency',
   'f1000000-0000-4000-8000-000000000007');

insert into public.memberships (id, community_id, user_id, role, status) values
  ('f3000000-0000-4000-8000-000000000001', 'f2000000-0000-4000-8000-000000000001',
   'f1000000-0000-4000-8000-000000000001', 'resident', 'active'),
  ('f3000000-0000-4000-8000-000000000002', 'f2000000-0000-4000-8000-000000000001',
   'f1000000-0000-4000-8000-000000000002', 'staff', 'active'),
  ('f3000000-0000-4000-8000-000000000004', 'f2000000-0000-4000-8000-000000000002',
   'f1000000-0000-4000-8000-000000000004', 'resident', 'active'),
  ('f3000000-0000-4000-8000-000000000005', 'f2000000-0000-4000-8000-000000000001',
   'f1000000-0000-4000-8000-000000000005', 'resident', 'active'),
  ('f3000000-0000-4000-8000-000000000006', 'f2000000-0000-4000-8000-000000000001',
   'f1000000-0000-4000-8000-000000000006', 'resident', 'active'),
  ('f3000000-0000-4000-8000-000000000008', 'f2000000-0000-4000-8000-000000000001',
   'f1000000-0000-4000-8000-000000000008', 'resident', 'active');

select id as cora from public.memberships
 where user_id = 'f1000000-0000-4000-8000-000000000003'
   and community_id = 'f2000000-0000-4000-8000-000000000001' \gset
select id as vera from public.memberships
 where user_id = 'f1000000-0000-4000-8000-000000000007'
   and community_id = 'f2000000-0000-4000-8000-000000000002' \gset

insert into public.units (id, community_id, block, number) values
  ('f4000000-0000-4000-8000-000000000001', 'f2000000-0000-4000-8000-000000000001', 'A', '101');
insert into public.unit_occupants (unit_id, membership_id, relation, is_primary) values
  ('f4000000-0000-4000-8000-000000000001', 'f3000000-0000-4000-8000-000000000001', 'owner', true);

-- Events: one published in each society, and a draft in the first.
insert into public.events (id, community_id, slug, name, starts_on, status, fund_target, description) values
  ('f5000000-0000-4000-8000-000000000001', 'f2000000-0000-4000-8000-000000000001',
   'fc-holi', 'Holi in the park', current_date + 30, 'published', 20000, 'Colours at ten.'),
  ('f5000000-0000-4000-8000-000000000002', 'f2000000-0000-4000-8000-000000000001',
   'fc-secret-plan', 'A plan still being drawn up', current_date + 60, 'draft', 0, null),
  ('f5000000-0000-4000-8000-000000000003', 'f2000000-0000-4000-8000-000000000002',
   'fc-other', 'The other society''s fair', current_date + 30, 'published', 5000, null);

insert into public.event_activities (id, event_id, community_id, name, capacity) values
  ('f6000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000001',
   'f2000000-0000-4000-8000-000000000001', 'Rangoli', 1),
  ('f6000000-0000-4000-8000-000000000003', 'f5000000-0000-4000-8000-000000000003',
   'f2000000-0000-4000-8000-000000000002', 'Tug of war', null);

insert into public.volunteer_roles (id, event_id, community_id, name, target_count) values
  ('f7000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000001',
   'f2000000-0000-4000-8000-000000000001', 'Water station', 2);

insert into public.event_tasks (id, event_id, community_id, name, assignee_id) values
  ('f8000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000001',
   'f2000000-0000-4000-8000-000000000001', 'Buy colours', 'f3000000-0000-4000-8000-000000000001');

insert into public.contributions (event_id, community_id, membership_id, amount, status) values
  ('f5000000-0000-4000-8000-000000000001', 'f2000000-0000-4000-8000-000000000001',
   'f3000000-0000-4000-8000-000000000001', 501, 'succeeded');
insert into public.contributions (event_id, community_id, membership_id, amount, status)
select 'f5000000-0000-4000-8000-000000000001', 'f2000000-0000-4000-8000-000000000001',
       :'cora', 1000, 'succeeded';

insert into public.announcements (community_id, title, body, audience) values
  ('f2000000-0000-4000-8000-000000000001', 'Water cut on Sunday', 'Tanks fill by noon.', 'all'),
  ('f2000000-0000-4000-8000-000000000001', 'Staff rota', 'Gate shifts change.', 'committee');

insert into public.polls (community_id, question) values
  ('f2000000-0000-4000-8000-000000000001', 'Paint the gate green?');

insert into public.listings (id, community_id, membership_id, kind, category, title, contact_phone) values
  ('f9000000-0000-4000-8000-000000000001', 'f2000000-0000-4000-8000-000000000001',
   'f3000000-0000-4000-8000-000000000008', 'offer', 'bakes', 'Tina''s 100% eggless cakes', '+15555550108'),
  ('f9000000-0000-4000-8000-000000000002', 'f2000000-0000-4000-8000-000000000001',
   'f3000000-0000-4000-8000-000000000005', 'offer', 'tuition', 'Maths tuition', '+15555550105');
-- Rhea has blocked Uma.
insert into public.member_blocks (community_id, blocker_id, blocked_id) values
  ('f2000000-0000-4000-8000-000000000001', 'f3000000-0000-4000-8000-000000000001',
   'f3000000-0000-4000-8000-000000000005');

-- ---------------------------------------------------------------------------
-- Linking
-- ---------------------------------------------------------------------------
set role service_role;
select test.raises(
  $q$select public.fc_store_link('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', 'fa000000-0000-4000-8000-000000000001',
       'Gnanalytica', repeat('ab', 32))$q$,
  'only the committee can link Field Companion');
select public.fc_store_link('f2000000-0000-4000-8000-000000000001', :'cora',
       'fa000000-0000-4000-8000-000000000001', 'Gnanalytica', repeat('ab', 32));
select public.fc_store_link('f2000000-0000-4000-8000-000000000002', :'vera',
       'fa000000-0000-4000-8000-000000000002', 'Gnanalytica', repeat('cd', 32));
select test.raises(
  format($q$select public.fc_store_link('f2000000-0000-4000-8000-000000000001', %L,
       'fa000000-0000-4000-8000-000000000009', 'Another', repeat('ef', 32))$q$, :'cora'),
  'a society has one live link at a time');
select test.eq(
  (select community_id from public.fc_link_lookup('fa000000-0000-4000-8000-000000000001')),
  'f2000000-0000-4000-8000-000000000001'::uuid,
  'a link id finds its own society');
select test.eq(
  (select count(*)::int from public.fc_link_lookup('fa000000-0000-4000-8000-0000000000ff')),
  0, 'an unknown link id finds nothing');
reset role;

-- ---------------------------------------------------------------------------
-- Who can call it
-- ---------------------------------------------------------------------------
select test.eq(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'fc\_%'
      and (has_function_privilege('anon', p.oid, 'EXECUTE')
           or has_function_privilege('authenticated', p.oid, 'EXECUTE'))),
  0, 'neither anon nor a signed-in member can call any Field Companion function');
select test.eq(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'fc\_%'
      and has_function_privilege('service_role', p.oid, 'EXECUTE')),
  -- 13 in 1214.0200, fc_flats (1214.0500), fc_act_seen and fc_complaints
  -- (1215.0100), fc_tasks (1215.0200).
  17, 'the service role can call all seventeen');
select test.eq(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app' and p.proname like 'fc\_%'
      and (has_function_privilege('anon', p.oid, 'EXECUTE')
           or has_function_privilege('authenticated', p.oid, 'EXECUTE'))),
  0, 'nor reach any of the helpers behind them');

select test.act_as('f1000000-0000-4000-8000-000000000003');
select test.raises(
  $q$select public.fc_identify('f2000000-0000-4000-8000-000000000001', '+15555550101')$q$,
  'even the committee cannot look a phone up from the app');
select test.raises($q$select * from public.fc_link_secrets$q$,
  'nor read the link''s secret');
select test.raises($q$select * from public.fc_requests$q$,
  'nor the requests Field Companion made');
select test.eq(test.visible('select 1 from public.fc_links'), 1::bigint,
  'the committee can see that their society is linked');
select test.act_as('f1000000-0000-4000-8000-000000000001');
select test.eq(test.visible('select 1 from public.fc_links'), 0::bigint,
  'a resident cannot');
select test.act_anon();
select test.raises(
  $q$select public.fc_identify('f2000000-0000-4000-8000-000000000001', '+15555550101')$q$,
  'and anon cannot call it at all');
reset role;

-- ---------------------------------------------------------------------------
-- Identify
-- ---------------------------------------------------------------------------
set role service_role;
select test.eq(
  public.fc_identify('f2000000-0000-4000-8000-000000000001', '+15555550101'),
  jsonb_build_object('people', jsonb_build_array(jsonb_build_object(
    'ref', 'm:f3000000-0000-4000-8000-000000000001', 'name', 'Rhea Joshi',
    'role', 'resident', 'flat', 'A-101', 'society', 'Field One Residency'))),
  'a phone names its member, their role, flat and society');
select test.eq(
  public.fc_identify('f2000000-0000-4000-8000-000000000001', '1 (555) 555-0101')
    -> 'people' -> 0 ->> 'ref',
  'm:f3000000-0000-4000-8000-000000000001',
  'however the number is written');
select test.eq(
  public.fc_identify('f2000000-0000-4000-8000-000000000001', '+15555550105'),
  '{"people": []}'::jsonb,
  'a phone two profiles claim names nobody');
select test.eq(
  public.fc_identify('f2000000-0000-4000-8000-000000000001', '+15555550104'),
  '{"people": []}'::jsonb,
  'a member of another society is nobody here');
select test.eq(
  public.fc_identify('f2000000-0000-4000-8000-000000000001', '+15555550199'),
  '{"people": []}'::jsonb,
  'an unknown phone is nobody');

-- The same number on two people in two different societies (one login for
-- work, one at home): each society finds its own member, and a call made
-- for one acts for that member only (1214.0400).
reset role;
insert into auth.users (id, email, raw_user_meta_data) values
  ('f1000000-0000-4000-8000-000000000009', 'fc-ira@example.com', '{"full_name":"Ira Menon"}');
update public.profiles set phone = '+15555550104'
 where id = 'f1000000-0000-4000-8000-000000000009';
insert into public.memberships (id, community_id, user_id, role, status) values
  ('f3000000-0000-4000-8000-000000000009', 'f2000000-0000-4000-8000-000000000001',
   'f1000000-0000-4000-8000-000000000009', 'committee', 'active');
set role service_role;
select test.eq(
  public.fc_identify('f2000000-0000-4000-8000-000000000001', '+15555550104')
    -> 'people' -> 0 ->> 'ref',
  'm:f3000000-0000-4000-8000-000000000009',
  'a phone also held in another society names this society''s member');
select test.eq(
  public.fc_identify('f2000000-0000-4000-8000-000000000002', '+15555550104')
    -> 'people' -> 0 ->> 'ref',
  'm:f3000000-0000-4000-8000-000000000004',
  'and the other society still finds its own');
select test.eq(
  jsonb_array_length(
    public.fc_identify('f2000000-0000-4000-8000-000000000001', '+15555550104') -> 'people'),
  1, 'and never the other society''s member');
select test.raises(
  $q$select public.fc_me('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000004', '+15555550104')$q$,
  'a call through this society cannot act for the other society''s member');
-- Ira leaves again, so the rest of this suite sees the societies it set up.
reset role;
delete from public.memberships where id = 'f3000000-0000-4000-8000-000000000009';
delete from auth.users where id = 'f1000000-0000-4000-8000-000000000009';
set role service_role;
select test.eq(
  public.fc_identify('f2000000-0000-4000-8000-000000000001', 'not a phone'),
  '{"people": []}'::jsonb,
  'and so is something that is not a phone');

-- ---------------------------------------------------------------------------
-- Every call re-checks who is asking
-- ---------------------------------------------------------------------------
select test.eq(
  public.fc_me('f2000000-0000-4000-8000-000000000001',
               'f3000000-0000-4000-8000-000000000001', '+15555550101') ->> 'appUrl',
  '/app/fc-one', 'a member gets their own profile, with the society''s address');
select test.raises(
  $q$select public.fc_me('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550102')$q$,
  'a member''s ref with somebody else''s phone is refused');
select test.raises(
  $q$select public.fc_me('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000004', '+15555550104')$q$,
  'a member of another society is refused');
select test.raises(
  $q$select public.fc_overview('f2000000-0000-4000-8000-000000000002',
       'f3000000-0000-4000-8000-000000000001', '+15555550101')$q$,
  'and so is a member asking through another society''s link');
select test.raises(
  $q$select public.fc_me('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000005', '+15555550105')$q$,
  'a phone two profiles claim acts for nobody');
reset role;
update public.memberships set status = 'suspended'
 where id = 'f3000000-0000-4000-8000-000000000008';
set role service_role;
select test.raises(
  $q$select public.fc_me('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000008', '+15555550108')$q$,
  'a suspended member is refused');
reset role;
update public.memberships set status = 'active'
 where id = 'f3000000-0000-4000-8000-000000000008';

-- ---------------------------------------------------------------------------
-- Reads
-- ---------------------------------------------------------------------------
set role service_role;
select test.eq(
  jsonb_array_length(public.fc_overview('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000001', '+15555550101') -> 'events'),
  1, 'the overview lists published events only, from this society only');
select test.eq(
  public.fc_overview('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000001', '+15555550101') -> 'events' -> 0 ->> 'raisedPaise',
  '150100', 'and works out what was raised, in paise, without the stats views');
select test.eq(
  public.fc_overview('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000001', '+15555550101') -> 'events' -> 0 ->> 'contributors',
  '2', 'and how many households gave');
select test.eq(
  jsonb_array_length(public.fc_overview('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000001', '+15555550101') -> 'notices'),
  1, 'a resident sees the notices for everybody, not the staff ones');
select test.eq(
  jsonb_array_length(public.fc_overview('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000002', '+15555550102') -> 'notices'),
  2, 'staff see both');

select test.eq(
  public.fc_event('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000001', '+15555550101', 'fc-holi') -> 'tasks' -> 'mine' -> 0 ->> 'title',
  'Buy colours', 'an event by slug, with the asker''s own tasks');
select test.raises(
  $q$select public.fc_event('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101', 'fc-secret-plan')$q$,
  'a resident cannot open a draft');
select test.eq(
  public.fc_event('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000002', '+15555550102', 'fc-secret-plan') -> 'event' ->> 'status',
  'draft', 'staff can');
select test.raises(
  $q$select public.fc_event('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101',
       'f5000000-0000-4000-8000-000000000003')$q$,
  'another society''s event is not found, by id');
select test.raises(
  $q$select public.fc_event('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101', 'fc-other')$q$,
  'or by slug');

select test.eq(
  jsonb_array_length(public.fc_mine('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000001', '+15555550101') -> 'contributions'),
  1, 'a member sees their own contribution and not their neighbour''s');

select test.eq(
  (select string_agg(x ->> 'title', ',')
     from jsonb_array_elements(public.fc_market('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101', null, null) -> 'listings') x),
  'Tina''s 100% eggless cakes', 'the market hides the listings of somebody the asker blocked');
select test.eq(
  jsonb_array_length(public.fc_market('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000002', '+15555550102', '100%', null) -> 'listings'),
  1, 'a search for a literal percent sign matches only what contains it');
select test.eq(
  jsonb_array_length(public.fc_market('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000002', '+15555550102', '_', null) -> 'listings'),
  0, 'and an underscore is not a wildcard either');

select test.eq(
  (select array_agg(k order by k) from jsonb_object_keys(
     public.fc_polls('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101') -> 'polls' -> 0) k),
  array['closesAt', 'id', 'question', 'url'],
  'a poll is listed with a link and nothing else: no tally, no options');

select test.raises(
  $q$select public.fc_todo('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101')$q$,
  'a resident has no to-do queue');
select test.ok(
  public.fc_todo('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000002', '+15555550102') ? 'items',
  'staff do');
select test.raises(
  $q$select public.fc_money('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000002', '+15555550102')$q$,
  'staff do not see the society''s money from chat');
select test.eq(
  public.fc_money('f2000000-0000-4000-8000-000000000001', :'cora', '+15555550103') ->> 'url',
  '/app/fc-one/money', 'the committee does');

-- ---------------------------------------------------------------------------
-- Shapes: exactly the keys contract v1 names, no more
-- ---------------------------------------------------------------------------
reset role;
create or replace function test.fc_keys(p jsonb)
returns text language sql immutable as $$
  select string_agg(k, ',' order by k collate "C") from jsonb_object_keys(p) k;
$$;
set role service_role;
select test.eq(test.fc_keys(public.fc_me('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000001', '+15555550101')),
  -- flats: added by 1215.0100 (suite contract §9.7), so a complaint can name one.
  'appUrl,flat,flats,name,ref,role,society,timezone', 'me has the contract''s keys');
select test.eq(test.fc_keys(public.fc_overview('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000001', '+15555550101')),
  'events,notices,openActivities,openPolls,openVolunteerRoles,society', 'so does the overview');
select test.eq(test.fc_keys(public.fc_overview('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000001', '+15555550101') -> 'events' -> 0),
  'availablePaise,contributors,endsOn,fundTargetPaise,id,kind,name,raisedPaise,readinessPct,slug,spentPaise,startsOn,status,url',
  'and each of its events');
select test.eq(test.fc_keys(public.fc_overview('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000001', '+15555550101') -> 'notices' -> 0),
  'audience,body,id,postedAt,title', 'and each of its notices');
select public.fc_event('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000001', '+15555550101', 'fc-holi') as holi \gset
select test.eq(test.fc_keys(:'holi'::jsonb),
  'activities,event,tasks,url,volunteerRoles', 'an event has the contract''s keys');
select test.eq(test.fc_keys(:'holi'::jsonb -> 'event'),
  'availablePaise,contributors,description,endsOn,fundTargetPaise,id,kind,name,raisedPaise,readinessPct,slug,spentPaise,startsOn,status,url',
  'its card adds the description');
select test.eq(test.fc_keys(:'holi'::jsonb -> 'tasks'), 'done,mine,total', 'its tasks');
select test.eq(test.fc_keys(:'holi'::jsonb -> 'tasks' -> 'mine' -> 0),
  'dueOn,id,status,title', 'the asker''s tasks');
select test.eq(test.fc_keys(:'holi'::jsonb -> 'activities' -> 0),
  'id,name,registered,spotsLeft,startsAt', 'its activities');
select test.eq(test.fc_keys(:'holi'::jsonb -> 'volunteerRoles' -> 0),
  'id,mine,name,needed,signedUp', 'its volunteer roles');
select public.fc_mine('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000001', '+15555550101') as mine \gset
select test.eq(test.fc_keys(:'mine'::jsonb),
  'activities,contributions,tasks,volunteering', 'mine has the contract''s keys');
select test.eq(test.fc_keys(:'mine'::jsonb -> 'contributions' -> 0),
  'amountPaise,date,eventName,receiptNo,status', 'and so does each contribution');
select test.eq((:'mine'::jsonb -> 'contributions' -> 0 ->> 'amountPaise')::bigint, 50100::bigint,
  'in paise');
select test.eq(test.fc_keys(:'mine'::jsonb -> 'tasks' -> 0),
  'dueOn,eventName,id,status,title', 'and each task');
select test.eq(test.fc_keys(public.fc_market('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000001', '+15555550101', null, null) -> 'listings' -> 0),
  'category,id,phone,price,rating,reviews,title,url,whatsapp', 'a listing has the contract''s keys');
select test.eq(test.fc_keys(public.fc_todo('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000002', '+15555550102')),
  'items,joinRequests,pendingContributions,pendingExpenses,reports', 'so does the to-do queue');
select test.eq(test.fc_keys(public.fc_money('f2000000-0000-4000-8000-000000000001', :'cora', '+15555550103')),
  'events,societyBalancePaise,url', 'and the money');
select test.eq(test.fc_keys(public.fc_money('f2000000-0000-4000-8000-000000000001', :'cora', '+15555550103')
    -> 'events' -> 0),
  'availablePaise,name,pendingExpensesPaise,raisedPaise,spentPaise', 'and each event in it');

-- ---------------------------------------------------------------------------
-- Writes
-- ---------------------------------------------------------------------------
select test.raises(
  $q$select public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000002', '+15555550102',
       'fb000000-0000-4000-8000-000000000001', 'suggest', '{"title":"More benches"}')$q$,
  'staff cannot make a suggestion');
select test.raises(
  $q$select public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000002', '+15555550102',
       'fb000000-0000-4000-8000-000000000002', 'register_activity',
       '{"activityId":"f6000000-0000-4000-8000-000000000001"}')$q$,
  'nor sign up for an activity');
select test.raises(
  $q$select public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000002', '+15555550102',
       'fb000000-0000-4000-8000-000000000003', 'volunteer',
       '{"volunteerRoleId":"f7000000-0000-4000-8000-000000000001"}')$q$,
  'nor volunteer');
select test.eq(
  (select count(*)::int from public.fc_requests
    where request_id in ('fb000000-0000-4000-8000-000000000001',
                         'fb000000-0000-4000-8000-000000000002',
                         'fb000000-0000-4000-8000-000000000003')),
  0, 'and a refused request leaves no trace to replay');

-- A suggestion, twice under one request id.
select public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101',
       'fb000000-0000-4000-8000-000000000010', 'suggest',
       '{"title":"Movie night","details":"On the terrace"}') as first_answer \gset
select test.eq(
  public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101',
       'fb000000-0000-4000-8000-000000000010', 'suggest',
       '{"title":"Movie night","details":"On the terrace"}'),
  :'first_answer'::jsonb, 'a repeated request id gets the first answer');
select test.eq(
  (select count(*)::int from public.activity_suggestions
    where community_id = 'f2000000-0000-4000-8000-000000000001' and name = 'Movie night'),
  1, 'and makes one suggestion, not two');
select test.eq(
  (select suggested_by::text || '/' || status::text from public.activity_suggestions
    where name = 'Movie night'),
  'f3000000-0000-4000-8000-000000000001/new',
  'in the asker''s name, waiting for the committee');
select test.raises(
  $q$select public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000008', '+15555550108',
       'fb000000-0000-4000-8000-000000000010', 'suggest', '{"title":"Movie night"}')$q$,
  'somebody else replaying that request id gets nothing');
select test.raises(
  $q$select public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101',
       'fb000000-0000-4000-8000-000000000011', 'suggest', $j${"title":""}$j$)$q$,
  'a suggestion needs a title');

-- Activities have room for one.
select test.eq(
  public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101',
       'fb000000-0000-4000-8000-000000000020', 'register_activity',
       '{"activityId":"f6000000-0000-4000-8000-000000000001"}') -> 'result' ->> 'activityName',
  'Rangoli', 'a resident signs up for an activity');
select test.raises(
  $q$select public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000008', '+15555550108',
       'fb000000-0000-4000-8000-000000000021', 'register_activity',
       '{"activityId":"f6000000-0000-4000-8000-000000000001"}')$q$,
  'a full activity takes nobody else');
select test.raises(
  $q$select public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101',
       'fb000000-0000-4000-8000-000000000022', 'register_activity',
       '{"activityId":"f6000000-0000-4000-8000-000000000003"}')$q$,
  'another society''s activity is not found');
select test.eq(
  public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101',
       'fb000000-0000-4000-8000-000000000023', 'volunteer',
       '{"volunteerRoleId":"f7000000-0000-4000-8000-000000000001"}') -> 'result' ->> 'roleName',
  'Water station', 'a resident volunteers');

-- Tasks
select test.raises(
  $q$select public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101',
       'fb000000-0000-4000-8000-000000000030', 'add_task',
       '{"eventId":"fc-holi","title":"Hire speakers"}')$q$,
  'a resident cannot add a task');
select test.ok(
  public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000002', '+15555550102',
       'fb000000-0000-4000-8000-000000000031', 'add_task',
       '{"eventId":"fc-holi","title":"Hire speakers","dueOn":"2027-03-01"}') -> 'result' ? 'id',
  'staff can');
select test.eq(
  public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101',
       'fb000000-0000-4000-8000-000000000032', 'update_task',
       '{"taskId":"f8000000-0000-4000-8000-000000000001","status":"done"}') -> 'result' ->> 'status',
  'done', 'the person a task is assigned to can mark it done');
select test.raises(
  $q$select public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000008', '+15555550108',
       'fb000000-0000-4000-8000-000000000033', 'update_task',
       '{"taskId":"f8000000-0000-4000-8000-000000000001","status":"todo"}')$q$,
  'a neighbour cannot');

-- Bills
select test.raises(
  $q$select public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101',
       'fb000000-0000-4000-8000-000000000040', 'file_expense',
       '{"eventId":"fc-holi","name":"Colours","amountPaise":250000}')$q$,
  'a resident cannot file a bill');
select test.raises(
  $q$select public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000002', '+15555550102',
       'fb000000-0000-4000-8000-000000000041', 'file_expense',
       '{"eventId":"fc-holi","name":"Colours","amountPaise":0}')$q$,
  'a bill of nothing is refused');
select test.raises(
  $q$select public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000002', '+15555550102',
       'fb000000-0000-4000-8000-000000000042', 'file_expense',
       '{"eventId":"fc-holi","name":"Colours","amountPaise":1000000000}')$q$,
  'and so is one of a crore');
select public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000002', '+15555550102',
       'fb000000-0000-4000-8000-000000000043', 'file_expense',
       '{"eventId":"fc-holi","name":"Colours","amountPaise":250050,"note":"From the market"}')
       -> 'result' ->> 'id' as chat_bill \gset
select test.eq(
  (select status::text || '/' || requested_by::text || '/' || amount::text || '/' || note
     from public.expenses where id = :'chat_bill'),
  'pending/f3000000-0000-4000-8000-000000000002/2500.50/From the market',
  'a bill from chat is pending, in the asker''s name, in rupees');
select public.fc_todo('f2000000-0000-4000-8000-000000000001', :'cora', '+15555550103') as cora_todo \gset
select test.eq(
  (select (i ->> 'amountPaise')::bigint from jsonb_array_elements(:'cora_todo'::jsonb -> 'items') i
    where i ->> 'kind' = 'bill_to_approve' and i ->> 'title' = 'Colours'),
  250050::bigint, 'the committee finds the bill in its to-do queue, in paise');
select test.eq(
  test.fc_keys((select i from jsonb_array_elements(:'cora_todo'::jsonb -> 'items') i limit 1)),
  'amountPaise,eventName,kind,subtitle,title,url', 'as an item with the contract''s keys');
select test.eq((:'cora_todo'::jsonb ->> 'pendingExpenses')::int, 1,
  'and counts it as one pending bill');
select test.eq(
  (select count(*)::int from jsonb_array_elements(
     public.fc_todo('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000002', '+15555550102') -> 'items') i
    where i ->> 'kind' = 'bill_to_approve'),
  0, 'staff, who filed it, are not asked to approve it');
reset role;

select test.act_as('f1000000-0000-4000-8000-000000000003');
select test.raises(
  format($q$select public.review_expense(%L, 'approved')$q$, :'chat_bill'),
  'the committee cannot approve a bill that has no copy yet');
select test.raises(
  $q$insert into public.expenses (event_id, community_id, name, amount, status, requested_by)
     values ('f5000000-0000-4000-8000-000000000001', 'f2000000-0000-4000-8000-000000000001',
             'Sneaky bill', 100, 'pending', app.my_membership_id('f2000000-0000-4000-8000-000000000001'))$q$,
  'and nobody else can file a bill without one');
reset role;
update public.expenses set vendor = 'Colour Mart', bill_url = 'fc-one/bill.jpg' where id = :'chat_bill';
select test.act_as('f1000000-0000-4000-8000-000000000003');
select test.eq(
  (select status::text from public.review_expense(:'chat_bill', 'approved')),
  'approved', 'once the photo is attached, the committee approves it in the app');
reset role;

-- A bill from before this rule, filed without a copy, is approved as before.
select set_config('app.bill_to_follow', 'on', false);
insert into public.expenses (id, event_id, community_id, name, amount, status, requested_by, created_at)
values ('fc000000-0000-4000-8000-000000000001', 'f5000000-0000-4000-8000-000000000001',
        'f2000000-0000-4000-8000-000000000001', 'Old tent bill', 300, 'pending',
        'f3000000-0000-4000-8000-000000000002', '2026-09-01 10:00+05:30');
select set_config('app.bill_to_follow', '', false);
select test.act_as('f1000000-0000-4000-8000-000000000003');
select test.eq(
  (select status::text from public.review_expense('fc000000-0000-4000-8000-000000000001', 'approved')),
  'approved', 'a bill filed before the rule is approved the way it always was');
reset role;

-- ---------------------------------------------------------------------------
-- Unlinking
-- ---------------------------------------------------------------------------
set role service_role;
select test.ok(public.fc_unlink('fa000000-0000-4000-8000-000000000001'),
  'a link can be ended');
select test.ok(not public.fc_unlink('fa000000-0000-4000-8000-000000000001'),
  'and ending it again is a no-op');
select test.eq(
  (select count(*)::int from public.fc_link_lookup('fa000000-0000-4000-8000-000000000001')),
  0, 'an ended link signs nothing');
select test.eq(
  public.fc_identify('f2000000-0000-4000-8000-000000000001', '+15555550101'),
  '{"people": []}'::jsonb, 'identifies nobody');
select test.raises(
  $q$select public.fc_me('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101')$q$,
  'and answers nothing');
reset role;
select test.eq(
  (select count(*)::int from public.fc_link_secrets s
     join public.fc_links l on l.id = s.link_id
    where l.fc_link_id = 'fa000000-0000-4000-8000-000000000001'),
  0, 'its secret is destroyed');

-- ---------------------------------------------------------------------------
-- The committee's card: link again, see it, audit it
-- ---------------------------------------------------------------------------
-- Admin → Integrations reads the link with the member's own session, and the
-- server action stores and ends it with the service role, writing an
-- audit_logs row each time.
select test.act_as('f1000000-0000-4000-8000-000000000002');
select test.eq(test.visible('select 1 from public.fc_links'), 0::bigint,
  'staff cannot see the society''s link either; the card is the committee''s');
reset role;

set role service_role;
select test.ok(
  public.fc_store_link('f2000000-0000-4000-8000-000000000001', :'cora',
    'fa000000-0000-4000-8000-000000000003', 'Gnanalytica', repeat('12', 32)) is not null,
  'once a link has ended, the committee can link again');
select test.eq(
  (select count(*)::int from public.fc_links
    where community_id = 'f2000000-0000-4000-8000-000000000001' and revoked_at is null),
  1, 'and there is again exactly one live link, the new one');
-- Refused for the role, not merely because the other society is linked.
do $$
begin
  perform public.fc_store_link('f2000000-0000-4000-8000-000000000002',
    (select id from public.memberships
      where user_id = 'f1000000-0000-4000-8000-000000000003'
        and community_id = 'f2000000-0000-4000-8000-000000000001'),
    'fa000000-0000-4000-8000-000000000004', 'Gnanalytica', repeat('34', 32));
  insert into test.results (label, passed, detail)
  values ('a committee member of one society cannot link another', false, 'it linked');
exception
  when insufficient_privilege then
    insert into test.results (label, passed, detail)
    values ('a committee member of one society cannot link another', true, sqlerrm);
  when others then
    insert into test.results (label, passed, detail)
    values ('a committee member of one society cannot link another', false, sqlstate || ' ' || sqlerrm);
end;
$$;
insert into public.audit_logs (community_id, actor_user_id, action, entity_type, entity_id, channel, metadata)
select 'f2000000-0000-4000-8000-000000000001', 'f1000000-0000-4000-8000-000000000003',
       'fc_link.linked', 'fc_link', l.id, 'web',
       jsonb_build_object('fc_link_id', l.fc_link_id, 'fc_org_name', l.fc_org_name)
  from public.fc_links l
 where l.fc_link_id = 'fa000000-0000-4000-8000-000000000003';
reset role;

select test.act_as('f1000000-0000-4000-8000-000000000003');
select test.eq(
  test.visible($q$select 1 from public.audit_logs where action = 'fc_link.linked'$q$), 1::bigint,
  'the committee sees who linked Field Companion');
select test.act_as('f1000000-0000-4000-8000-000000000001');
select test.eq(
  test.visible($q$select 1 from public.audit_logs where action = 'fc_link.linked'$q$), 0::bigint,
  'a resident does not');
select test.raises(
  $q$insert into public.audit_logs (community_id, action) values
       ('f2000000-0000-4000-8000-000000000001', 'fc_link.linked')$q$,
  'nor can a member write an audit row of their own');
reset role;

-- ---------------------------------------------------------------------------
-- Every answer fits Field Companion's checks
-- ---------------------------------------------------------------------------
-- Field Companion counts a string's length in UTF-16 units, as JavaScript
-- does, and turns down a whole answer when one string or list is over its
-- limit. So every text is cut by units, and every list stops in time.
create or replace function test.u16(p text)
returns integer
language sql
immutable
as $$
  select length(p) + length(regexp_replace(p, '[^\U00010000-\U0010FFFF]', '', 'g'));
$$;

select test.eq(app.fc_clip('Holi in the park', 300), 'Holi in the park',
  'text that fits is left alone');
select test.eq(app.fc_clip(null, 300), null::text, 'and nothing stays nothing');
select test.eq(test.u16(app.fc_clip(repeat('🪔', 600), 500)), 499,
  'six hundred lamps fit in 500 units, with the ellipsis');
select test.ok(app.fc_clip(repeat('🪔', 600), 500) like '%…',
  'and a cut text says it was cut');
select test.ok(test.u16(app.fc_clip(repeat('a', 498) || '🪔🪔', 500)) <= 500,
  'one emoji near the end cannot push a text over');
select test.eq(test.u16(app.fc_clip(repeat('x', 1500), 1000)), 1000, 'nor can plain length');

insert into public.announcements (community_id, title, body, audience) values
  ('f2000000-0000-4000-8000-000000000001', 'Diwali 🪔 ' || repeat('lights ', 60),
   repeat('🪔', 600), 'all');
insert into public.event_activities (event_id, community_id, name)
select 'f5000000-0000-4000-8000-000000000001', 'f2000000-0000-4000-8000-000000000001',
       'Stall ' || g
  from generate_series(1, 55) g;
insert into public.volunteer_roles (event_id, community_id, name, target_count)
select 'f5000000-0000-4000-8000-000000000001', 'f2000000-0000-4000-8000-000000000001',
       'Helper ' || g, 1
  from generate_series(1, 55) g;
-- Sixty tasks for Rhea on Holi, and one on the draft the residents cannot see.
insert into public.event_tasks (event_id, community_id, name, assignee_id)
select 'f5000000-0000-4000-8000-000000000001', 'f2000000-0000-4000-8000-000000000001',
       'Chore ' || g, 'f3000000-0000-4000-8000-000000000001'
  from generate_series(1, 60) g;
insert into public.event_tasks (id, event_id, community_id, name, assignee_id) values
  ('f8000000-0000-4000-8000-000000000009', 'f5000000-0000-4000-8000-000000000002',
   'f2000000-0000-4000-8000-000000000001', 'Book the surprise band',
   'f3000000-0000-4000-8000-000000000001');
update public.events set description = repeat('🎉', 1200)
 where id = 'f5000000-0000-4000-8000-000000000001';
-- Tina asks to move, with the longest note the app takes.
insert into public.unit_change_requests (community_id, membership_id, unit_id, note) values
  ('f2000000-0000-4000-8000-000000000001', 'f3000000-0000-4000-8000-000000000008',
   'f4000000-0000-4000-8000-000000000001', repeat('n', 300));

set role service_role;
select public.fc_overview('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000001', '+15555550101') as fit_overview \gset
select test.ok(
  (select bool_and(test.u16(n ->> 'body') <= 500 and test.u16(n ->> 'title') <= 300)
     from jsonb_array_elements(:'fit_overview'::jsonb -> 'notices') n),
  'every notice fits, however many emoji it has');
select public.fc_event('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000001', '+15555550101', 'fc-holi') as fit_event \gset
select test.ok(test.u16(:'fit_event'::jsonb -> 'event' ->> 'description') <= 1000,
  'so does an event''s description');
select test.eq(jsonb_array_length(:'fit_event'::jsonb -> 'activities'), 50,
  'an event lists at most 50 activities');
select test.eq(jsonb_array_length(:'fit_event'::jsonb -> 'volunteerRoles'), 50,
  'and at most 50 volunteer roles');
select test.eq(jsonb_array_length(:'fit_event'::jsonb -> 'tasks' -> 'mine'), 50,
  'and at most 50 of the asker''s tasks');
select test.eq((:'fit_event'::jsonb -> 'tasks' ->> 'total')::int,
  (select count(*)::int from public.event_tasks
    where event_id = 'f5000000-0000-4000-8000-000000000001'),
  'while the task counts still count them all');
select public.fc_mine('f2000000-0000-4000-8000-000000000001',
    'f3000000-0000-4000-8000-000000000001', '+15555550101') as fit_mine \gset
select test.eq(jsonb_array_length(:'fit_mine'::jsonb -> 'tasks'), 50,
  'mine lists at most 50 tasks');
select test.eq(jsonb_typeof(:'fit_mine'::jsonb -> 'contributions' -> 0 -> 'receiptNo'), 'string',
  'a receipt number is a string, as Field Companion reads it');
select test.eq(
  (select count(*)::int
     from public.event_tasks t
    where t.assignee_id = 'f3000000-0000-4000-8000-000000000001'
      and t.name = 'Book the surprise band'), 1,
  'Rhea is assigned a task on the draft');
select test.eq(
  (select count(*)::int
     from jsonb_array_elements(public.fc_mine('f2000000-0000-4000-8000-000000000001',
            'f3000000-0000-4000-8000-000000000001', '+15555550101') -> 'tasks') t
    where t ->> 'title' = 'Book the surprise band'), 0,
  'but is not told about it from chat while the event is still being drawn up');
select test.raises(
  $q$select public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000001', '+15555550101',
       'fb000000-0000-4000-8000-000000000090', 'update_task',
       '{"taskId":"f8000000-0000-4000-8000-000000000009","status":"done"}')$q$,
  'nor can they change it from chat');
select test.eq(
  public.fc_act('f2000000-0000-4000-8000-000000000001', :'cora', '+15555550103',
       'fb000000-0000-4000-8000-000000000091', 'update_task',
       '{"taskId":"f8000000-0000-4000-8000-000000000009","status":"in_progress"}')
       -> 'result' ->> 'status',
  'in_progress', 'the committee can');
select test.ok(
  (select bool_and(test.u16(i ->> 'title') <= 300 and test.u16(coalesce(i ->> 'subtitle', '')) <= 300)
     from jsonb_array_elements(public.fc_todo('f2000000-0000-4000-8000-000000000001', :'cora',
            '+15555550103') -> 'items') i),
  'a to-do item fits, even with the longest note a move request takes');
select test.ok(
  (select bool_or(i ->> 'kind' = 'flat_change')
     from jsonb_array_elements(public.fc_todo('f2000000-0000-4000-8000-000000000001', :'cora',
            '+15555550103') -> 'items') i),
  'and that move request is still in the queue');

-- A bill from chat is at most ₹10,00,000: 10,00,00,000 paise in the
-- contract's grouping, 100,000,000 written plainly.
select test.raises(
  $q$select public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000002', '+15555550102',
       'fb000000-0000-4000-8000-000000000092', 'file_expense',
       '{"eventId":"fc-holi","name":"Stage","amountPaise":100000001}')$q$,
  'a bill over ₹10 lakh is refused');
select test.ok(
  public.fc_act('f2000000-0000-4000-8000-000000000001',
       'f3000000-0000-4000-8000-000000000002', '+15555550102',
       'fb000000-0000-4000-8000-000000000093', 'file_expense',
       '{"eventId":"fc-holi","name":"Stage","amountPaise":100000000}') -> 'result' ? 'id',
  'one of exactly ₹10 lakh is filed');
reset role;

-- ---------------------------------------------------------------------------
-- Asking about a builder's handover code
-- ---------------------------------------------------------------------------
select test.act_as('f1000000-0000-4000-8000-000000000001');
select test.eq(
  (select count(*)::int from generate_series(1, 10) g where public.note_handover_attempt()),
  10, 'a founder may ask about a handover code ten times a minute');
select test.eq(public.note_handover_attempt(), false, 'and is told to wait after that');
select test.raises('select 1 from public.handover_attempts',
  'nobody reads the count but the server');
select test.act_as('f1000000-0000-4000-8000-000000000002');
select test.eq(public.note_handover_attempt(), true, 'each person has their own ten');
select test.act_anon();
select test.raises($q$select public.note_handover_attempt()$q$,
  'and somebody signed out has none');
reset role;
