-- ============================================================================
-- Compences · 1214.0500 · A flat keeps its Propalance id
-- ----------------------------------------------------------------------------
-- Suite contract v1, section 5 (the setup directory). When Propalance hands a
-- society its flats (an HO- code), each flat now carries Propalance's own id
-- for the unit. Compences keeps it on the flat, so the two products stay
-- matched by id, not by a tower and number that either side may rename.
--
-- Field Companion learns a society's flats, with those ids, through the
-- signed POST /api/fc/flats, which calls fc_flats below.
--
--   · units.propalance_unit_id: nullable, no default. Every flat that exists
--     today keeps null; only a handover fills it. Unique within a society
--     when set; two societies may hold the same id (a builder's test
--     project handed over twice), and any number of flats may hold none.
--   · fc_flats(p_community): the society's flats as {id, block, number,
--     propalanceUnitId?}, at most 1500, in a stable order. Like every fc_*
--     function, callable by the service role alone.
--
-- Deliberately unchanged: the units policies (who may see and change a flat
-- is decided as before), and every other column.
-- ============================================================================

alter table public.units add column propalance_unit_id uuid;

comment on column public.units.propalance_unit_id is
  'Propalance''s id for this unit, set when the flat came from a builder''s handover; null otherwise.';

create unique index units_community_propalance_unit_key
  on public.units (community_id, propalance_unit_id)
  where propalance_unit_id is not null;

-- The flats of a linked society, for Field Companion's setup directory.
-- 1500 keeps the answer under Field Companion's 256 KB cap on a Compences
-- answer even with long tower names. propalanceUnitId is left out, not
-- null, for a flat that has none; block is always there (null without one).
create function public.fc_flats(p_community uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('flats', coalesce((
    select jsonb_agg(
             jsonb_build_object('id', u.id, 'block', u.block, 'number', u.number)
             || case when u.propalance_unit_id is null then '{}'::jsonb
                     else jsonb_build_object('propalanceUnitId', u.propalance_unit_id) end
             order by coalesce(u.block, ''), u.number, u.id)
      from (select x.id, x.block, x.number, x.propalance_unit_id
              from public.units x
             where x.community_id = p_community
               and exists (select 1 from public.fc_links l
                            where l.community_id = p_community and l.revoked_at is null)
             order by coalesce(x.block, ''), x.number, x.id
             limit 1500) u
  ), '[]'::jsonb));
$$;

revoke execute on function public.fc_flats(uuid) from public, anon, authenticated;
grant execute on function public.fc_flats(uuid) to service_role;
