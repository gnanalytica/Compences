import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The server actions behind Admin → Integrations and the handover step on
 * Start your society. Their work is tested in fc-link.test.ts and
 * handover.test.ts; here, only the door: somebody who is not allowed in is
 * turned away before anything is stored, read or sent.
 *
 * requireCapability and requireUser redirect, which throws; the fakes throw
 * the same way. fc_unlink does not check the actor in SQL, so for Unlink this
 * gate is the whole of it.
 */

class Redirected extends Error {}

const auth = vi.hoisted(() => ({
  requireCapability: vi.fn(),
  requireCommunity: vi.fn(),
  requireUser: vi.fn(),
}));
const linkStore = vi.hoisted(() => ({ liveFcLinkStore: vi.fn() }));
const supabase = vi.hoisted(() => ({ getSupabase: vi.fn() }));

vi.mock('@/lib/auth', () => auth);
vi.mock('@/lib/fc/link-store', () => linkStore);
vi.mock('@/lib/supabase/server', () => supabase);
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn(() => {
    throw new Redirected('redirect');
  }),
}));

const fetchSpy = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubEnv('FIELD_COMPANION_URL', 'https://fc.example.test');
  vi.stubEnv('PROPALANCE_URL', 'https://pl.example.test');
  auth.requireCapability.mockRejectedValue(new Redirected('not committee'));
  auth.requireCommunity.mockRejectedValue(new Redirected('not a member'));
  auth.requireUser.mockRejectedValue(new Redirected('signed out'));
});

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

describe('only the committee may link or unlink Field Companion', () => {
  it('turns away anyone without roles:manage before the code is spent', async () => {
    const { linkFieldCompanion } = await import('@/app/app/[community]/admin/integrations/actions');
    await expect(
      linkFieldCompanion({}, form({ slug: 'green-valley', code: 'CP-7KQ2-M9XD' })),
    ).rejects.toBeInstanceOf(Redirected);
    expect(auth.requireCapability).toHaveBeenCalledWith('green-valley', 'roles:manage');
    expect(linkStore.liveFcLinkStore).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('turns away anyone without roles:manage before the link is touched', async () => {
    const { unlinkFieldCompanion } =
      await import('@/app/app/[community]/admin/integrations/actions');
    await expect(unlinkFieldCompanion({}, form({ slug: 'green-valley' }))).rejects.toBeInstanceOf(
      Redirected,
    );
    expect(auth.requireCapability).toHaveBeenCalledWith('green-valley', 'roles:manage');
    expect(linkStore.liveFcLinkStore).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('a handover code needs somebody signed in', () => {
  it('checks no code for a signed-out caller', async () => {
    const { checkHandoverCode } = await import('@/app/onboarding/actions');
    await expect(
      checkHandoverCode({}, form({ handover_code: 'HO-7KQ2-M9XD' })),
    ).rejects.toBeInstanceOf(Redirected);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('founds nothing and asks nobody for a signed-out caller', async () => {
    const { createSociety } = await import('@/app/onboarding/actions');
    await expect(
      createSociety(
        {},
        form({
          name: 'Arkala Heights',
          city: 'Bengaluru',
          phone: '9845010101',
          handover_code: 'HO-7KQ2-M9XD',
        }),
      ),
    ).rejects.toBeInstanceOf(Redirected);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(supabase.getSupabase).not.toHaveBeenCalled();
  });

  it('does not found a society on a code that is no longer valid', async () => {
    auth.requireUser.mockResolvedValue({ id: 'user-1' });
    const db = fakeSupabase();
    supabase.getSupabase.mockResolvedValue(db);
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ error: 'not_found' }), { status: 404 }),
    );
    const { createSociety } = await import('@/app/onboarding/actions');
    const state = await createSociety(
      {},
      form({
        name: 'Arkala Heights',
        city: 'Bengaluru',
        phone: '9845010101',
        handover_code: 'HO-7KQ2-M9XD',
      }),
    );
    expect(state.error).toMatch(/not valid/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(db.rpc).not.toHaveBeenCalledWith('create_society', expect.anything());
  });
});

/** Propalance's answer for the project. */
const handoverAnswer = {
  project: { name: 'Arkala Heights', city: 'Bengaluru' },
  flats: [
    { block: 'Tower A', number: '101' },
    { block: 'Tower A', number: '102' },
  ],
};
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/**
 * A stand-in for the founder's own Supabase session: rpc answers from
 * `answers`, and every table query resolves to `rows` (or `single` for
 * maybeSingle), recording how it was narrowed.
 */
function fakeSupabase(
  answers: Record<string, { data?: unknown; error?: unknown }> = {
    note_handover_attempt: { data: true },
  },
) {
  const queries: { table: string; calls: [string, ...unknown[]][] }[] = [];
  const single: Record<string, unknown> = {
    units: { id: 'unit-102' },
    memberships: { id: 'membership-1' },
  };
  const from = vi.fn((table: string) => {
    const record = { table, calls: [] as [string, ...unknown[]][] };
    queries.push(record);
    const chain: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'is', 'limit', 'insert', 'order']) {
      chain[method] = (...args: unknown[]) => {
        record.calls.push([method, ...args]);
        return chain;
      };
    }
    chain.maybeSingle = async () => ({ data: single[table] ?? null, error: null });
    chain.then = (resolve: (value: unknown) => unknown) => resolve({ data: [], error: null });
    return chain;
  });
  const rpc = vi.fn(async (fn: string, _args?: Record<string, unknown>) => ({
    data: answers[fn]?.data ?? null,
    error: answers[fn]?.error ?? null,
  }));
  return { rpc, from, queries };
}

describe('asking about a handover code is limited per person, here', () => {
  it('asks Propalance nothing once the person has asked ten times this minute', async () => {
    auth.requireUser.mockResolvedValue({ id: 'user-1' });
    supabase.getSupabase.mockResolvedValue(
      fakeSupabase({ note_handover_attempt: { data: false } }),
    );
    const { checkHandoverCode } = await import('@/app/onboarding/actions');
    const state = await checkHandoverCode({}, form({ handover_code: 'HO-7KQ2-M9XD' }));
    expect(state.error).toMatch(/Too many tries/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fails closed when the count cannot be read', async () => {
    auth.requireUser.mockResolvedValue({ id: 'user-1' });
    supabase.getSupabase.mockResolvedValue(
      fakeSupabase({ note_handover_attempt: { error: { code: '08006' } } }),
    );
    const { checkHandoverCode, createSociety } = await import('@/app/onboarding/actions');
    expect((await checkHandoverCode({}, form({ handover_code: 'HO-7KQ2-M9XD' }))).error).toMatch(
      /could not check/,
    );
    expect(
      (
        await createSociety(
          {},
          form({
            name: 'Arkala Heights',
            city: 'Bengaluru',
            phone: '9845010101',
            handover_code: 'HO-7KQ2-M9XD',
          }),
        )
      ).error,
    ).toMatch(/could not check/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('lists the builder’s flats for the founder to pick from', async () => {
    auth.requireUser.mockResolvedValue({ id: 'user-1' });
    supabase.getSupabase.mockResolvedValue(fakeSupabase());
    fetchSpy.mockResolvedValue(ok(handoverAnswer));
    const { checkHandoverCode } = await import('@/app/onboarding/actions');
    const state = await checkHandoverCode({}, form({ handover_code: 'HO-7KQ2-M9XD' }));
    expect(state.preview?.flatOptions).toEqual([
      { value: 'TOWER A|101', label: 'TOWER A 101', tower: 'TOWER A' },
      { value: 'TOWER A|102', label: 'TOWER A 102', tower: 'TOWER A' },
    ]);
  });
});

describe('a handover that brings no flats is refused, and the code is not used', () => {
  const noFlats = {
    project: { name: 'Empty Project' },
    flats: [{ block: 'A', number: 'x'.repeat(21) }],
  };

  it('says so when the code is checked', async () => {
    auth.requireUser.mockResolvedValue({ id: 'user-1' });
    supabase.getSupabase.mockResolvedValue(fakeSupabase());
    fetchSpy.mockResolvedValue(ok(noFlats));
    const { checkHandoverCode } = await import('@/app/onboarding/actions');
    const state = await checkHandoverCode({}, form({ handover_code: 'HO-7KQ2-M9XD' }));
    expect(state.preview).toBeUndefined();
    expect(state.fieldErrors?.handover_code).toMatch(/no flats/);
  });

  it('founds nothing and commits nothing', async () => {
    auth.requireUser.mockResolvedValue({ id: 'user-1' });
    const db = fakeSupabase();
    supabase.getSupabase.mockResolvedValue(db);
    fetchSpy.mockResolvedValue(ok(noFlats));
    const { createSociety } = await import('@/app/onboarding/actions');
    const state = await createSociety(
      {},
      form({
        name: 'Empty Heights',
        city: 'Pune',
        phone: '9845010101',
        handover_code: 'HO-7KQ2-M9XD',
      }),
    );
    expect(state.error).toMatch(/not used/);
    expect(db.rpc).not.toHaveBeenCalledWith('create_society', expect.anything());
    // Only previews were asked for: no call carried commit.
    for (const [, init] of fetchSpy.mock.calls) {
      expect(String((init as RequestInit).body)).not.toContain('commit');
    }
  });
});

describe('with a handover, the founder lives in one of the builder’s flats', () => {
  const founding = (extra: Record<string, string>) =>
    form({
      name: 'Arkala Heights',
      city: 'Bengaluru',
      phone: '9845010101',
      // Typed into the plain flat field: ignored once a handover is used.
      flat: 'A 703',
      handover_code: 'HO-7KQ2-M9XD',
      ...extra,
    });

  it('founds nothing when the picked flat is not one of them', async () => {
    auth.requireUser.mockResolvedValue({ id: 'user-1' });
    const db = fakeSupabase();
    supabase.getSupabase.mockResolvedValue(db);
    fetchSpy.mockResolvedValue(ok(handoverAnswer));
    const { createSociety } = await import('@/app/onboarding/actions');
    const state = await createSociety({}, founding({ handover_flat: 'A|703' }));
    expect(state.fieldErrors?.handover_flat).toMatch(/builder’s list/);
    expect(db.rpc).not.toHaveBeenCalledWith('create_society', expect.anything());
  });

  it('founds the society with no typed flat, adds the builder’s, and seats the founder in theirs', async () => {
    auth.requireUser.mockResolvedValue({ id: 'user-1' });
    const db = fakeSupabase({
      note_handover_attempt: { data: true },
      create_society: {
        data: [{ status: 'ok', community_id: 'community-1', slug: 'arkala-heights' }],
      },
      set_member_unit: { data: 'ok' },
    });
    supabase.getSupabase.mockResolvedValue(db);
    fetchSpy.mockImplementation(async () => ok(handoverAnswer));
    const { createSociety } = await import('@/app/onboarding/actions');
    await expect(createSociety({}, founding({ handover_flat: 'TOWER A|102' }))).rejects.toThrow(
      Redirected,
    );

    // No "A 703" beside the builder's flats.
    expect(db.rpc).toHaveBeenCalledWith(
      'create_society',
      expect.objectContaining({ p_flat: undefined }),
    );
    const unitLookup = db.queries.find(
      (q) => q.table === 'units' && q.calls.some(([method]) => method === 'is' || method === 'eq'),
    );
    expect(db.queries.filter((q) => q.table === 'units').flatMap((q) => q.calls)).toEqual(
      expect.arrayContaining([
        ['eq', 'number', '102'],
        ['eq', 'block', 'TOWER A'],
      ]),
    );
    expect(unitLookup).toBeDefined();
    expect(db.rpc).toHaveBeenCalledWith('set_member_unit', {
      p_membership_id: 'membership-1',
      p_unit_id: 'unit-102',
    });
    // Preview, then commit for the new society.
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchSpy.mock.calls[1]![1].body))).toMatchObject({
      commit: true,
      communityId: 'community-1',
    });
  });
});

describe('finishing a handover again', () => {
  it('turns away anyone who is not on the society’s committee', async () => {
    const { retryHandoverCommit } = await import('@/app/onboarding/actions');
    await expect(
      retryHandoverCommit({}, form({ slug: 'arkala-heights', handover_code: 'HO-7KQ2-M9XD' })),
    ).rejects.toBeInstanceOf(Redirected);
    expect(auth.requireCapability).toHaveBeenCalledWith('arkala-heights', 'roles:manage');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('commits for the society in the URL, never one named in the form', async () => {
    auth.requireCapability.mockResolvedValue({
      community: { id: 'community-1', name: 'Arkala Heights' },
    });
    supabase.getSupabase.mockResolvedValue(fakeSupabase());
    fetchSpy.mockResolvedValue(ok(handoverAnswer));
    const { retryHandoverCommit } = await import('@/app/onboarding/actions');
    await expect(
      retryHandoverCommit(
        {},
        form({
          slug: 'arkala-heights',
          handover_code: 'HO-7KQ2-M9XD',
          communityId: 'somebody-else',
        }),
      ),
    ).rejects.toThrow(Redirected);
    expect(JSON.parse(String(fetchSpy.mock.calls[0]![1].body))).toEqual({
      code: 'HO-7KQ2-M9XD',
      commit: true,
      communityId: 'community-1',
      societyName: 'Arkala Heights',
    });
  });

  it('says what went wrong when it fails again', async () => {
    auth.requireCapability.mockResolvedValue({
      community: { id: 'community-1', name: 'Arkala Heights' },
    });
    supabase.getSupabase.mockResolvedValue(fakeSupabase());
    fetchSpy.mockResolvedValue(new Response('{}', { status: 429 }));
    const { retryHandoverCommit } = await import('@/app/onboarding/actions');
    const state = await retryHandoverCommit(
      {},
      form({ slug: 'arkala-heights', handover_code: 'HO-7KQ2-M9XD' }),
    );
    expect(state.error).toMatch(/Too many tries/);
  });
});

describe('unlinking says when it could not unlink', () => {
  it('reports a store error as a failure to unlink, not as "not linked"', async () => {
    auth.requireCapability.mockResolvedValue({
      community: { id: 'community-1', name: 'Arkala Heights' },
      user: { id: 'user-1' },
    });
    linkStore.liveFcLinkStore.mockReturnValue({
      liveLink: async () => 'error',
      secretFor: async () => null,
      store: async () => null,
      revoke: async () => 'error',
      audit: async () => undefined,
    });
    const { unlinkFieldCompanion } =
      await import('@/app/app/[community]/admin/integrations/actions');
    const state = await unlinkFieldCompanion({}, form({ slug: 'arkala-heights' }));
    expect(state.error).toBe('Could not unlink, please try again.');
  });
});

describe('complaints from the web: the door before the database', () => {
  const COMPLAINT = 'c0000000-0000-4000-8000-000000000001';
  const STAFF = 'e3000000-0000-4000-8000-000000000008';

  it('turns away anyone without events:manage before assigning or moving a complaint', async () => {
    const { assignComplaint, setComplaintStatus } =
      await import('@/app/app/[community]/admin/complaints/actions');
    await expect(
      assignComplaint({}, form({ slug: 'green-valley', complaint_id: COMPLAINT, assignee: STAFF })),
    ).rejects.toBeInstanceOf(Redirected);
    await expect(
      setComplaintStatus(
        {},
        form({ slug: 'green-valley', complaint_id: COMPLAINT, status: 'resolved' }),
      ),
    ).rejects.toBeInstanceOf(Redirected);
    expect(auth.requireCapability).toHaveBeenCalledWith('green-valley', 'events:manage');
    expect(supabase.getSupabase).not.toHaveBeenCalled();
  });

  it('turns away somebody who is not a member before closing anything', async () => {
    const { closeComplaint } = await import('@/app/app/[community]/complaints/actions');
    await expect(
      closeComplaint({}, form({ slug: 'green-valley', complaint_id: COMPLAINT })),
    ).rejects.toBeInstanceOf(Redirected);
    expect(supabase.getSupabase).not.toHaveBeenCalled();
  });

  it('assigns through assign_complaint, and "nobody" hands it back', async () => {
    auth.requireCapability.mockResolvedValue({});
    const db = fakeSupabase({});
    supabase.getSupabase.mockResolvedValue(db);
    const { assignComplaint } = await import('@/app/app/[community]/admin/complaints/actions');
    expect(
      await assignComplaint(
        {},
        form({ slug: 'green-valley', complaint_id: COMPLAINT, assignee: STAFF }),
      ),
    ).toEqual({ success: 'Assigned.' });
    expect(db.rpc).toHaveBeenLastCalledWith('assign_complaint', {
      p_complaint: COMPLAINT,
      p_assignee: STAFF,
    });
    await assignComplaint(
      {},
      form({ slug: 'green-valley', complaint_id: COMPLAINT, assignee: '' }),
    );
    expect(db.rpc).toHaveBeenLastCalledWith('assign_complaint', {
      p_complaint: COMPLAINT,
      p_assignee: null,
    });
  });

  it('refuses a status or an id that is not one, without asking the database', async () => {
    auth.requireCapability.mockResolvedValue({});
    const db = fakeSupabase({});
    supabase.getSupabase.mockResolvedValue(db);
    const { setComplaintStatus, assignComplaint } =
      await import('@/app/app/[community]/admin/complaints/actions');
    expect(
      (
        await setComplaintStatus(
          {},
          form({ slug: 'green-valley', complaint_id: COMPLAINT, status: 'fixed' }),
        )
      ).error,
    ).toBeTruthy();
    expect(
      (
        await assignComplaint(
          {},
          form({ slug: 'green-valley', complaint_id: 'x', assignee: STAFF }),
        )
      ).error,
    ).toBeTruthy();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('moves a complaint on with its note, and shows the database’s refusal', async () => {
    auth.requireCapability.mockResolvedValue({});
    const db = fakeSupabase({ set_complaint_status: { error: { code: '42501', message: 'no' } } });
    supabase.getSupabase.mockResolvedValue(db);
    const { setComplaintStatus } = await import('@/app/app/[community]/admin/complaints/actions');
    const state = await setComplaintStatus(
      {},
      form({
        slug: 'green-valley',
        complaint_id: COMPLAINT,
        status: 'in_progress',
        note: ' Plumber booked ',
      }),
    );
    expect(db.rpc).toHaveBeenCalledWith('set_complaint_status', {
      p_complaint: COMPLAINT,
      p_status: 'in_progress',
      p_note: 'Plumber booked',
    });
    expect(state.error).toMatch(/permission/);
  });

  it('lets whoever raised it close it, through set_complaint_status', async () => {
    auth.requireCommunity.mockResolvedValue({});
    const db = fakeSupabase({});
    supabase.getSupabase.mockResolvedValue(db);
    const { closeComplaint } = await import('@/app/app/[community]/complaints/actions');
    expect(
      await closeComplaint({}, form({ slug: 'green-valley', complaint_id: COMPLAINT })),
    ).toEqual({
      success: 'Closed.',
    });
    expect(db.rpc).toHaveBeenCalledWith('set_complaint_status', {
      p_complaint: COMPLAINT,
      p_status: 'closed',
      p_note: undefined,
    });
  });
});
