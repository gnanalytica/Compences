-- ============================================================================
-- Compences · 1215.0200 · Staff see and assign the open work
-- ----------------------------------------------------------------------------
-- Field Companion's dispatch board (batch 2, operations C1 and C2) shows the
-- society's open work next to everything else a team has to do, and lets a
-- lead hand it to somebody.
--
--   · fc_tasks (C1): the open event tasks (todo, in progress, blocked, on an
--     event that is not over) and the open complaints (open, in progress),
--     200 to a page in id order, with who holds each and, for a complaint,
--     its place (the flat, or where it is); and the staff and the
--     committee who can be given one, with their phones, so Field Companion
--     can match them to its own people. Staff and the committee only.
--   · fc_act action 'assign_task' (C2): hands a task or a complaint to one
--     person on the staff or the committee, named by phone. It says "conflict"
--     when somebody else changed the assignee since the board was read
--     (expectAssigneeRef), refuses an event that is over or a complaint that
--     is done, and assigning the person who already holds it changes nothing.
--     A complaint's timeline gets an 'assigned' line.
--
-- fc_act is replaced again, and keeps every action 1215.0100 allowed,
-- 'complain' included, and the request id it tells the action. The SQL test
-- suite runs a complaint and an assignment after both migrations.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. C1: the open work
-- ---------------------------------------------------------------------------
create function public.fc_tasks(
  p_community uuid, p_membership uuid, p_phone text, p_state text, p_after uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me     public.memberships := app.fc_actor(p_community, p_membership, p_phone);
  v_base   text := app.fc_base(p_community);
  v_tasks  jsonb;
  v_last   uuid;
  v_more   boolean;
  v_people jsonb;
begin
  if not app.fc_is_staff(v_me) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_state is distinct from 'open' then
    raise exception 'state is open' using errcode = '22023';
  end if;

  with work as (
    select t.id, 'task'::text as kind, e.id as event_id, e.name as event_name,
           t.name as title, null::text as place, t.status::text as status, t.due_on,
           t.assignee_id, t.updated_at, v_base || '/admin/events/' || e.slug as url
      from public.event_tasks t
      join public.events e on e.id = t.event_id
     where t.community_id = p_community
       and t.status in ('todo', 'in_progress', 'blocked')
       and e.status not in ('completed', 'cancelled')
    union all
    -- A complaint's place is its flat's label, or where in the society it is.
    select c.id, 'complaint', null::uuid, null::text,
           app.complaint_label(c.number) || ' · ' || c.title,
           coalesce(app.flat_label(c.unit_id), c.location), c.status::text, null::date,
           c.assignee_id, c.updated_at, v_base || '/admin/complaints/' || c.id
      from public.complaints c
     where c.community_id = p_community
       and c.status in ('open', 'in_progress')
  ),
  page as (
    select w.* from work w
     where p_after is null or w.id > p_after
     order by w.id
     limit 201
  ),
  kept as (
    select p.*, row_number() over (order by p.id) as n from page p
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', k.id,
           'kind', k.kind,
           'eventId', k.event_id,
           'eventName', app.fc_clip(k.event_name, 200),
           'title', app.fc_clip(k.title, 200),
           'place', app.fc_clip(k.place, 200),
           'status', k.status,
           'dueOn', k.due_on,
           'assigneeRef', case when m.id is not null then 'm:' || m.id end,
           'assigneeName', case when m.id is not null
                                then app.fc_clip(coalesce(nullif(btrim(q.full_name), ''), 'Somebody'), 200)
                           end,
           'assigneePhone', q.phone,
           'updatedAt', k.updated_at,
           'url', k.url) order by k.n) filter (where k.n <= 200), '[]'::jsonb),
         (array_agg(k.id order by k.n desc) filter (where k.n <= 200))[1],
         count(*) > 200
    into v_tasks, v_last, v_more
    from kept k
    left join public.memberships m on m.id = k.assignee_id
    left join public.profiles q on q.id = m.user_id;

  -- Who can be given a task: the staff and the committee, with a phone to be
  -- named by.
  select coalesce(jsonb_agg(jsonb_build_object(
           'ref', 'm:' || x.id,
           'name', app.fc_clip(coalesce(nullif(btrim(x.full_name), ''), 'Somebody'), 200),
           'phone', x.phone,
           'role', x.role) order by x.full_name, x.id), '[]'::jsonb)
    into v_people
    from (select m.id, m.role, p.full_name, p.phone
            from public.memberships m
            join public.profiles p on p.id = m.user_id
           where m.community_id = p_community
             and m.status = 'active'
             and m.role in ('staff', 'committee')
             and p.phone is not null
           order by p.full_name, m.id
           limit 200) x;

  return jsonb_build_object('tasks', v_tasks, 'people', v_people)
         || case when v_more then jsonb_build_object('next', v_last) else '{}'::jsonb end;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. C2: hand a task or a complaint to somebody
-- ---------------------------------------------------------------------------
create function app.fc_act_assign_task(p_me public.memberships, p_args jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_kind     text := coalesce(nullif(p_args ->> 'itemKind', ''), 'task');
  v_id       uuid := app.try_uuid(p_args ->> 'taskId');
  v_phone    text := app.e164(p_args ->> 'assigneePhone');
  v_expect   text;
  v_expected uuid;
  v_to       uuid;
  v_found    integer;
  v_task     public.event_tasks;
  v_event    public.events;
  v_complain public.complaints;
  v_held     uuid;
  v_url      text;
begin
  if not app.fc_is_staff(p_me) then
    raise exception 'Only staff and the committee assign work' using errcode = '42501';
  end if;
  if v_kind not in ('task', 'complaint') then
    raise exception 'itemKind is task or complaint' using errcode = '22023';
  end if;
  if v_phone is null then
    raise exception 'assigneePhone is required' using errcode = '22023';
  end if;
  -- expectAssigneeRef, when sent, is who the board showed holding it: an
  -- m: ref, or null for nobody.
  if p_args ? 'expectAssigneeRef' then
    v_expect := p_args ->> 'expectAssigneeRef';
    if v_expect is not null then
      v_expected := app.try_uuid(substr(v_expect, 3));
      if left(v_expect, 2) <> 'm:' or v_expected is null then
        raise exception 'expectAssigneeRef is m:<membership id> or null' using errcode = '22023';
      end if;
    end if;
  end if;

  -- The phone must name exactly one person on the staff or the committee.
  select count(*)::integer, min(m.id::text)::uuid into v_found, v_to
    from public.memberships m
    join public.profiles p on p.id = m.user_id
   where m.community_id = p_me.community_id
     and m.status = 'active'
     and m.role in ('staff', 'committee')
     and p.phone = v_phone;
  if v_found <> 1 then
    raise exception 'That phone is not one person on the staff or the committee here'
      using errcode = '22023';
  end if;

  if v_kind = 'task' then
    select t.* into v_task from public.event_tasks t
     where t.id = v_id and t.community_id = p_me.community_id
     for update;
    if v_task.id is null then
      raise exception 'not_found' using errcode = 'P0002';
    end if;
    select e.* into v_event from public.events e where e.id = v_task.event_id;
    if v_event.status in ('completed', 'cancelled') then
      raise exception '% is over; its tasks stay as they are', v_event.name using errcode = '55000';
    end if;
    v_held := v_task.assignee_id;
    v_url := app.fc_base(p_me.community_id) || '/admin/events/' || v_event.slug;
  else
    select c.* into v_complain from public.complaints c
     where c.id = v_id and c.community_id = p_me.community_id
     for update;
    if v_complain.id is null then
      raise exception 'not_found' using errcode = 'P0002';
    end if;
    if v_complain.status not in ('open', 'in_progress') then
      raise exception 'Complaint % is %; it is not assigned any more',
        app.complaint_label(v_complain.number), replace(v_complain.status::text, '_', ' ')
        using errcode = '55000';
    end if;
    v_held := v_complain.assignee_id;
    v_url := app.fc_base(p_me.community_id) || '/admin/complaints/' || v_complain.id;
  end if;

  if p_args ? 'expectAssigneeRef' and v_held is distinct from v_expected then
    raise exception 'Somebody changed who holds it since you looked' using errcode = '23505';
  end if;

  if v_held is distinct from v_to then
    if v_kind = 'task' then
      update public.event_tasks set assignee_id = v_to where id = v_task.id;
    else
      update public.complaints set assignee_id = v_to where id = v_complain.id;
      insert into public.complaint_events (complaint_id, community_id, actor_id, kind,
                                           from_value, to_value)
      values (v_complain.id, v_complain.community_id, p_me.id, 'assigned',
              v_held::text, v_to::text);
    end if;
  end if;

  return jsonb_build_object('ok', true,
                            'result', jsonb_build_object('taskId', v_id, 'assigneeRef', 'm:' || v_to),
                            'url', v_url);
end;
$$;

-- The one door for every write: every action of 1215.0100, 'complain'
-- included, plus 'assign_task', and the request id told to the action.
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
      'complain', 'assign_task') then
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
    when 'assign_task'       then app.fc_act_assign_task(v_me, v_args)
  end;
  perform set_config('app.fc_request', '', true);

  update public.fc_requests set outcome = v_outcome where id = v_row;
  return v_outcome;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Who may call what
-- ---------------------------------------------------------------------------
revoke execute on function public.fc_tasks(uuid, uuid, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.fc_tasks(uuid, uuid, text, text, uuid) to service_role;
revoke execute on function app.fc_act_assign_task(public.memberships, jsonb)
  from public, anon, authenticated;
