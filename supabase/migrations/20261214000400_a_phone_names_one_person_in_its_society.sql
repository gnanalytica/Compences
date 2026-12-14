-- ============================================================================
-- Compences · 1214.0400 · A phone names one person in its own society
-- ----------------------------------------------------------------------------
-- Field Companion finds a member by the phone a WhatsApp message came from
-- (fc_identify), and every later call checks that phone again (app.fc_actor).
-- Both refused a phone that more than one profile held anywhere, in any
-- society. That rule now turns real people away:
--
--   · since 1214.0300 and the apps' "add your mobile" step, someone with two
--     logins (a work account in one society, a personal one in another) types
--     the same number into both, and is then nobody everywhere;
--   · a phone held in another society says nothing about who is writing to
--     this one: fc_identify only ever answers with members of p_community.
--
-- So the count is now of profiles that hold the phone AND belong to the
-- linked society (a membership in any status, so a suspended or pending
-- second account still makes the phone ambiguous there). Two profiles in the
-- same society with one phone still name nobody, as before.
--
-- Deliberately unchanged: everything else in both functions, their grants,
-- and that only the service role can call fc_identify.
-- ============================================================================

create or replace function public.fc_identify(p_community uuid, p_phone text)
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
     or (select count(*)
           from public.profiles q
          where q.phone = v_phone
            and exists (select 1 from public.memberships qm
                         where qm.user_id = q.id
                           and qm.community_id = p_community)) <> 1 then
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

-- Who is asking. The membership must be active in this society, the
-- society's link live, the member's profile phone still the phone the
-- message came from, and nobody else in this society may claim that phone.
-- The role is read here, fresh, every time. Platform staff get no special
-- treatment: a chat acts only as the person writing it.
create or replace function app.fc_actor(p_community uuid, p_membership uuid, p_phone text)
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
     and (select count(*)
            from public.profiles q
           where q.phone = v_phone
             and exists (select 1 from public.memberships qm
                          where qm.user_id = q.id
                            and qm.community_id = p_community)) = 1 then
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
