import { unitLabel } from '@compences/core';
import { getSupabase } from '@/lib/supabase/server';
import { fileUrls } from '@/lib/storage';
import type { ComplaintCategory, ComplaintEvent, ComplaintStatus } from './complaint-bits';

/**
 * Reading complaints for the web pages, always with the viewer's own session:
 * row-level security decides which complaints, photos and timelines come
 * back (staff and the committee see the society's; anybody else, their own
 * and their flat's). Nothing here writes.
 */

export type ComplaintRow = {
  id: string;
  number: number;
  title: string;
  details: string | null;
  status: ComplaintStatus;
  category: ComplaintCategory;
  area: string;
  location: string | null;
  unit_id: string | null;
  raised_by: string | null;
  raised_via: string;
  assignee_id: string | null;
  created_at: string;
  updated_at: string;
  flat: string | null;
};

const COLUMNS =
  'id, number, title, details, status, category, area, location, unit_id, raised_by, raised_via, assignee_id, created_at, updated_at';

/** The flats' labels, by id. */
async function flatLabels(ids: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (!wanted.length) return new Map();
  const supabase = await getSupabase();
  const { data } = await supabase.from('units').select('id, block, number').in('id', wanted);
  return new Map((data ?? []).map((unit) => [unit.id, unitLabel(unit)]));
}

/** Complaints of the society, newest first, as the viewer may see them. */
export async function listComplaints(
  communityId: string,
  filter: {
    statuses?: ComplaintStatus[];
    assignee?: string | 'nobody';
    /** The viewer's own and their flats' only, even for staff. */
    mine?: { membershipId: string; unitIds: string[] };
  } = {},
): Promise<ComplaintRow[]> {
  const supabase = await getSupabase();
  let query = supabase
    .from('complaints')
    .select(COLUMNS)
    .eq('community_id', communityId)
    .order('created_at', { ascending: false })
    .limit(200);
  if (filter.statuses?.length) query = query.in('status', filter.statuses);
  if (filter.assignee === 'nobody') query = query.is('assignee_id', null);
  else if (filter.assignee) query = query.eq('assignee_id', filter.assignee);
  if (filter.mine) {
    const flats = filter.mine.unitIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
    query = query.or(
      [
        `raised_by.eq.${filter.mine.membershipId}`,
        ...(flats.length ? [`unit_id.in.(${flats.join(',')})`] : []),
      ].join(','),
    );
  }
  const { data, error } = await query;
  if (error) {
    console.error('[complaints] could not list', error.code);
    return [];
  }
  const flats = await flatLabels(data.map((row) => row.unit_id));
  return data.map((row) => ({
    ...row,
    flat: row.unit_id ? (flats.get(row.unit_id) ?? null) : null,
  }));
}

export type Person = { id: string; name: string; role: string; active: boolean };

/**
 * Everybody in the society by membership id, for names on the page, and who
 * among them can be given a complaint (active staff and committee).
 */
export async function societyPeople(communityId: string): Promise<Map<string, Person>> {
  const supabase = await getSupabase();
  const { data } = await supabase
    .from('memberships')
    .select('id, role, status, profiles(full_name)')
    .eq('community_id', communityId);
  return new Map(
    (data ?? []).map((row) => [
      row.id,
      {
        id: row.id,
        name: row.profiles?.full_name?.trim() || 'A member',
        role: row.role,
        active: row.status === 'active',
      },
    ]),
  );
}

export const canTake = (person: Person) =>
  person.active && (person.role === 'staff' || person.role === 'committee');

export type ComplaintDetail = ComplaintRow & {
  photos: { path: string; url: string | null }[];
  events: ComplaintEvent[];
};

/** One complaint with its photos (as short-lived links) and timeline, or null. */
export async function loadComplaint(
  communityId: string,
  id: string,
): Promise<ComplaintDetail | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const supabase = await getSupabase();
  const { data: row } = await supabase
    .from('complaints')
    .select(COLUMNS)
    .eq('community_id', communityId)
    .eq('id', id)
    .maybeSingle();
  if (!row) return null;

  const [{ data: photos }, { data: events }, flats] = await Promise.all([
    supabase
      .from('complaint_photos')
      .select('storage_path, position')
      .eq('complaint_id', id)
      .order('position'),
    supabase
      .from('complaint_events')
      .select('id, at, kind, actor_id, from_value, to_value, note')
      .eq('complaint_id', id)
      .order('at'),
    flatLabels([row.unit_id]),
  ]);
  const paths = (photos ?? []).map((photo) => photo.storage_path);
  const urls = await fileUrls('complaint-photos', paths);

  return {
    ...row,
    flat: row.unit_id ? (flats.get(row.unit_id) ?? null) : null,
    photos: paths.map((path) => ({ path, url: urls.get(path) ?? null })),
    events: events ?? [],
  };
}
