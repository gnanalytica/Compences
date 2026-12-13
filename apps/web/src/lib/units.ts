import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@compences/supabase';
import type { FlatRow } from '@compences/core';
import { friendlyDbError } from '@/lib/action-state';

/**
 * Adding flats to a society: the one path every list of flats goes through,
 * whether the committee typed a range, pasted a spreadsheet, or set the
 * society up from a builder's handover code.
 *
 * Runs on the caller's own session, so the units policy (committee only)
 * still decides; nothing here widens who may add flats.
 */

const labelKey = (block: string | null, number: string) =>
  `${(block ?? '').trim().toUpperCase()}|${number.trim().toUpperCase()}`;

/** Flats are written in batches of this many rows. */
const BATCH = 500;

/**
 * Inserts the flats that do not exist yet; re-running the same list is
 * harmless. A flat listed twice in `rows` is added once.
 */
export async function insertMissingFlats(
  supabase: SupabaseClient<Database>,
  communityId: string,
  rows: FlatRow[],
): Promise<{ error: string } | { added: number; skipped: number }> {
  const { data: existing, error: readError } = await supabase
    .from('units')
    .select('block, number')
    .eq('community_id', communityId)
    .limit(10000);
  if (readError) return { error: friendlyDbError(readError) };

  const have = new Set((existing ?? []).map((unit) => labelKey(unit.block, unit.number)));
  const fresh = rows.filter((row) => {
    const key = labelKey(row.block, row.number);
    if (have.has(key)) return false;
    have.add(key);
    return true;
  });

  for (let start = 0; start < fresh.length; start += BATCH) {
    const { error } = await supabase
      .from('units')
      .insert(
        fresh.slice(start, start + BATCH).map((row) => ({ ...row, community_id: communityId })),
      );
    if (error) return { error: friendlyDbError(error) };
  }
  return { added: fresh.length, skipped: rows.length - fresh.length };
}
