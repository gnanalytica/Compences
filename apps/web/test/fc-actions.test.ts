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
    expect(supabase.getSupabase).not.toHaveBeenCalled();
  });
});
