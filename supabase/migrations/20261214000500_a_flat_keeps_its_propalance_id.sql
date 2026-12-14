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
--     today keeps null; a handover fills it. The committee may also write it
--     (the units policies are unchanged), so it is the society's claim, not
--     proof: Field Companion matches it only against units its own
--     Propalance link sent. Unique within a society
--     when set; two societies may hold the same id (a builder's test
--     project handed over twice), and any number of flats may hold none.
--   · fc_flats(p_community, p_after): one page of the society's flats as
--     {flats: [{id, block, number, propalanceUnitId?}], next?}, in id order.
--     A page holds at most 500 flats and about 200 KB, so it stays under
--     Field Companion's 256 KB cap on a Compences answer whatever the tower
--     names are; `next` is there when more remain, and is the `p_after` for
--     the next page. Like every fc_* function, callable by the service role
--     alone.
--
-- Deliberately unchanged: the units policies (who may see and change a flat
-- is decided as before), and every other column.
--
-- Deploy order: apply this before the web app that writes the column and
-- calls fc_flats goes live; that code fails without it.
-- ============================================================================

alter table public.units add column propalance_unit_id uuid;

comment on column public.units.propalance_unit_id is
  'Propalance''s id for this unit, as the builder''s handover gave it; null otherwise. The committee may also write it, so it is a claim, not proof.';

create unique index units_community_propalance_unit_key
  on public.units (community_id, propalance_unit_id)
  where propalance_unit_id is not null;

-- One page of a linked society's flats, for Field Companion's setup
-- directory. Paged by id, so a flat renamed, added or removed between pages
-- neither repeats nor shifts the rest. A page stops at 500 flats, or once the
-- flats in it reach 200,000 bytes as jsonb text (which is longer than the
-- compact JSON the route sends), and always holds at least one flat, so
-- walking the pages ends. propalanceUnitId is left out, not null, for a flat
-- that has none; block is always there (null without one).
create function public.fc_flats(p_community uuid, p_after uuid default null)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with page as (
    select x.id,
           jsonb_build_object('id', x.id, 'block', x.block, 'number', x.number)
           || case when x.propalance_unit_id is null then '{}'::jsonb
                   else jsonb_build_object('propalanceUnitId', x.propalance_unit_id) end as flat
      from public.units x
     where x.community_id = p_community
       and (p_after is null or x.id > p_after)
       and exists (select 1 from public.fc_links l
                    where l.community_id = p_community and l.revoked_at is null)
     order by x.id
     limit 501
  ),
  sized as (
    select p.id, p.flat,
           row_number() over w as n,
           sum(octet_length(p.flat::text) + 1) over w as bytes
      from page p
    window w as (order by p.id rows between unbounded preceding and current row)
  ),
  kept as (
    select s.id, s.flat, s.n
      from sized s
     where s.n <= 500 and (s.n = 1 or s.bytes <= 200000)
  )
  select jsonb_build_object('flats',
           coalesce((select jsonb_agg(k.flat order by k.n) from kept k), '[]'::jsonb))
         || case when (select count(*) from sized) > (select count(*) from kept)
                 then jsonb_build_object('next', (select k.id from kept k order by k.n desc limit 1))
                 else '{}'::jsonb end;
$$;

revoke execute on function public.fc_flats(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fc_flats(uuid, uuid) to service_role;
