import { describe, expect, it, vi } from 'vitest';
import type { FlatRow } from '@compences/core';
import { insertMissingFlats } from '@/lib/units';

const COMMUNITY = '0b6c4c1e-1111-4a2b-8c3d-4e5f6a7b8c9d';

const flat = (block: string | null, number: string): FlatRow => ({
  block,
  number,
  floor: null,
  bedrooms: null,
  area_sqft: null,
});

/** Just enough of the Supabase client for the units table. */
function fakeClient(existing: { block: string | null; number: string }[], failInsert = false) {
  const inserts: unknown[][] = [];
  const eq = vi.fn(() => ({ limit: async () => ({ data: existing, error: null }) }));
  const client = {
    from: (table: string) => {
      expect(table).toBe('units');
      return {
        select: () => ({ eq }),
        insert: async (rows: unknown[]) => {
          inserts.push(rows);
          return { error: failInsert ? { code: '42501', message: 'denied' } : null };
        },
      };
    },
  };
  return { client: client as never, inserts, eq };
}

describe('adding flats, the one path every list goes through', () => {
  it('adds only the flats the society does not have, ignoring case', async () => {
    const { client, inserts, eq } = fakeClient([{ block: 'A', number: '101' }]);
    const result = await insertMissingFlats(client, COMMUNITY, [
      flat('a', '101'),
      flat('A', '102'),
    ]);
    expect(eq).toHaveBeenCalledWith('community_id', COMMUNITY);
    expect(result).toEqual({ added: 1, skipped: 1 });
    expect(inserts).toEqual([[{ ...flat('A', '102'), community_id: COMMUNITY }]]);
  });

  it('adds a flat listed twice once', async () => {
    const { client, inserts } = fakeClient([]);
    const result = await insertMissingFlats(client, COMMUNITY, [
      flat('B', '1'),
      flat('b', '1'),
      flat(null, '1'),
    ]);
    expect(result).toEqual({ added: 2, skipped: 1 });
    expect(inserts[0]).toHaveLength(2);
  });

  it('writes a handed-over flat’s Propalance unit id with it', async () => {
    const { client, inserts } = fakeClient([]);
    const unitId = '6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d';
    await insertMissingFlats(client, COMMUNITY, [
      { ...flat('A', '1'), propalance_unit_id: unitId },
    ]);
    expect(inserts).toEqual([
      [{ ...flat('A', '1'), propalance_unit_id: unitId, community_id: COMMUNITY }],
    ]);
  });

  it('writes in batches of 500', async () => {
    const { client, inserts } = fakeClient([]);
    const rows = Array.from({ length: 1201 }, (_, i) => flat('A', String(i + 1)));
    expect(await insertMissingFlats(client, COMMUNITY, rows)).toEqual({ added: 1201, skipped: 0 });
    expect(inserts.map((batch) => batch.length)).toEqual([500, 500, 201]);
  });

  it('says so when the database refuses', async () => {
    const { client } = fakeClient([], true);
    const result = await insertMissingFlats(client, COMMUNITY, [flat('A', '1')]);
    expect(result).toHaveProperty('error');
  });
});
