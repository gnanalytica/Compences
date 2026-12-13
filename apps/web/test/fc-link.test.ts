import { describe, expect, it, vi } from 'vitest';
import {
  FC_LINK_PATH,
  FC_UNLINK_PATH,
  LINK_MESSAGES,
  fieldCompanionUrl,
  linkSociety,
  normaliseFcLinkCode,
  readLinkAnswer,
  tellFcUnlinked,
  unlinkSociety,
  type FcLinkStore,
} from '@/lib/fc/link';
import { fcSignature, readFcHeaders } from '@/lib/fc/signing';

const BASE = 'https://fc.example.test';
const COMMUNITY = { id: '0b6c4c1e-1111-4a2b-8c3d-4e5f6a7b8c9d', name: 'Green Valley' };
const ACTOR = { membershipId: '9a8b7c6d-2222-4e1f-8a2b-3c4d5e6f7a8b', userId: 'user-1' };
const LINK_ID = '6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d';
const SECRET = 'ab'.repeat(32);
const ROW_ID = '11111111-2222-4333-8444-555555555555';
const NOW = 1_800_000_000_000;

const answer = { linkId: LINK_ID, orgName: 'Arkala Realty', secret: SECRET };

/** A store that remembers what it was asked to do. */
function fakeStore(overrides: Partial<FcLinkStore> = {}) {
  return {
    liveLink: vi.fn<FcLinkStore['liveLink']>(overrides.liveLink ?? (async () => null)),
    secretFor: vi.fn<FcLinkStore['secretFor']>(overrides.secretFor ?? (async () => SECRET)),
    store: vi.fn<FcLinkStore['store']>(overrides.store ?? (async () => ROW_ID)),
    revoke: vi.fn<FcLinkStore['revoke']>(overrides.revoke ?? (async () => 'revoked' as const)),
    audit: vi.fn<FcLinkStore['audit']>(overrides.audit ?? (async () => undefined)),
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const link = (code: unknown, store = fakeStore(), fetch = vi.fn(async () => json(answer))) =>
  linkSociety(
    { code, community: COMMUNITY, actor: ACTOR },
    { baseUrl: BASE, store, fetch, now: () => NOW },
  );

describe('FIELD_COMPANION_URL', () => {
  it('is optional, and only an https address counts', () => {
    expect(fieldCompanionUrl({})).toBeNull();
    expect(fieldCompanionUrl({ FIELD_COMPANION_URL: '  ' })).toBeNull();
    expect(fieldCompanionUrl({ FIELD_COMPANION_URL: 'not a url' })).toBeNull();
    expect(fieldCompanionUrl({ FIELD_COMPANION_URL: 'ftp://fc.example.test' })).toBeNull();
    expect(fieldCompanionUrl({ FIELD_COMPANION_URL: 'https://fc.example.test/' })).toBe(BASE);
  });

  it('refuses plain http, which would send the code and the secret in the clear', () => {
    expect(fieldCompanionUrl({ FIELD_COMPANION_URL: 'http://fc.example.test' })).toBeNull();
    expect(fieldCompanionUrl({ FIELD_COMPANION_URL: 'http://fc-server.fly.dev' })).toBeNull();
    expect(fieldCompanionUrl({ FIELD_COMPANION_URL: 'https://u:p@fc.example.test' })).toBeNull();
  });

  it('allows http only for a server on this machine', () => {
    expect(fieldCompanionUrl({ FIELD_COMPANION_URL: 'http://localhost:8080' })).toBe(
      'http://localhost:8080',
    );
    expect(fieldCompanionUrl({ FIELD_COMPANION_URL: 'http://127.0.0.1:8080/' })).toBe(
      'http://127.0.0.1:8080',
    );
  });
});

describe('a link code is read the way Field Companion reads it', () => {
  it('accepts the written form, any case, spacing or prefix', () => {
    expect(normaliseFcLinkCode('CP-7KQ2-M9XD')).toBe('CP-7KQ2-M9XD');
    expect(normaliseFcLinkCode('cp 7kq2 m9xd')).toBe('CP-7KQ2-M9XD');
    expect(normaliseFcLinkCode('7KQ2M9XD')).toBe('CP-7KQ2-M9XD');
  });

  it('reads O, I and L as 0, 1 and 1, after the prefix comes off', () => {
    expect(normaliseFcLinkCode('CP-OIL2-M9XD')).toBe('CP-0112-M9XD');
    // A code that itself starts with "CP" keeps it when no prefix was typed.
    expect(normaliseFcLinkCode('CP2M9XDA')).toBe('CP-CP2M-9XDA');
  });

  it('refuses anything that cannot be a code', () => {
    for (const bad of [
      undefined,
      null,
      42,
      '',
      'CP-7KQ2',
      'CP-7KQ2-M9XDZ',
      'CP-7KQ2-M9XU',
      'x'.repeat(65),
    ]) {
      expect(normaliseFcLinkCode(bad)).toBeNull();
    }
  });
});

describe('Field Companion’s answer must fit the database before it is stored', () => {
  it('takes a uuid, a 64-hex secret and a name, shortened to 200 characters', () => {
    expect(readLinkAnswer(answer)).toEqual(answer);
    expect(readLinkAnswer({ ...answer, orgName: '  Arkala  ' })?.orgName).toBe('Arkala');
    expect(readLinkAnswer({ ...answer, orgName: 'x'.repeat(201) })?.orgName).toHaveLength(200);
  });

  it('refuses anything else', () => {
    for (const bad of [
      null,
      [],
      'yes',
      { ...answer, linkId: 'not-a-uuid' },
      { ...answer, secret: 'AB'.repeat(32) },
      { ...answer, secret: 'ab'.repeat(31) },
      { ...answer, orgName: '   ' },
      { ...answer, orgName: 7 },
    ]) {
      expect(readLinkAnswer(bad)).toBeNull();
    }
  });
});

describe('linking a society', () => {
  it('redeems the code with the society’s id and name, stores the link and audits it', async () => {
    const store = fakeStore();
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => json(answer));
    const result = await link(' cp-7kq2-m9xd ', store, fetch);

    expect(result).toEqual({ ok: true, orgName: 'Arkala Realty' });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`${BASE}${FC_LINK_PATH}`);
    expect(init.method).toBe('POST');
    // A redirect is never followed: it would re-send the code elsewhere.
    expect(init.redirect).toBe('manual');
    expect(JSON.parse(String(init.body))).toEqual({
      code: 'CP-7KQ2-M9XD',
      communityId: COMMUNITY.id,
      communityName: COMMUNITY.name,
    });
    expect(store.store).toHaveBeenCalledWith({
      communityId: COMMUNITY.id,
      actorMembershipId: ACTOR.membershipId,
      fcLinkId: LINK_ID,
      orgName: 'Arkala Realty',
      secret: SECRET,
    });
    expect(store.audit).toHaveBeenCalledWith({
      communityId: COMMUNITY.id,
      actorUserId: ACTOR.userId,
      action: 'fc_link.linked',
      entityId: ROW_ID,
      metadata: { fc_link_id: LINK_ID, fc_org_name: 'Arkala Realty' },
    });
    // The secret is stored, never put in the audit row.
    expect(JSON.stringify(store.audit.mock.calls)).not.toContain(SECRET);
  });

  it('is not available without FIELD_COMPANION_URL, and calls nobody', async () => {
    const fetch = vi.fn();
    const store = fakeStore();
    const result = await linkSociety(
      { code: 'CP-7KQ2-M9XD', community: COMMUNITY, actor: ACTOR },
      { baseUrl: null, store, fetch },
    );
    expect(result).toEqual({ ok: false, reason: 'unavailable' });
    expect(fetch).not.toHaveBeenCalled();
    expect(store.store).not.toHaveBeenCalled();
  });

  it('refuses a malformed code before calling anybody', async () => {
    const fetch = vi.fn();
    expect(await link('hello', fakeStore(), fetch)).toEqual({ ok: false, reason: 'invalid_code' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses when the society already has a live link, so a code is not burned', async () => {
    const fetch = vi.fn();
    const store = fakeStore({
      liveLink: async () => ({ id: ROW_ID, fcLinkId: LINK_ID, orgName: 'Arkala Realty' }),
    });
    expect(await link('CP-7KQ2-M9XD', store, fetch)).toEqual({
      ok: false,
      reason: 'already_linked',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses, spending no code, when the society’s link cannot be read', async () => {
    const fetch = vi.fn();
    const store = fakeStore({ liveLink: async () => 'error' as const });
    expect(await link('CP-7KQ2-M9XD', store, fetch)).toEqual({ ok: false, reason: 'store_error' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [404, 'not_found'],
    [409, 'linked_in_fc'],
    [429, 'rate_limited'],
    [500, 'unreachable'],
    [400, 'unreachable'],
    [301, 'unreachable'],
    [307, 'unreachable'],
    [308, 'unreachable'],
  ] as const)('maps a %i from Field Companion to %s and stores nothing', async (status, reason) => {
    const store = fakeStore();
    const result = await link(
      'CP-7KQ2-M9XD',
      store,
      vi.fn(async () => json({}, status)),
    );
    expect(result).toEqual({ ok: false, reason });
    expect(store.store).not.toHaveBeenCalled();
    expect(store.audit).not.toHaveBeenCalled();
  });

  it('treats a failure to connect as no answer', async () => {
    const store = fakeStore();
    const down = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await link('CP-7KQ2-M9XD', store, down)).toEqual({ ok: false, reason: 'unreachable' });
    expect(store.store).not.toHaveBeenCalled();
  });

  it('says Field Companion may hold the link when the code went out and no usable answer came back', async () => {
    const store = fakeStore();
    const timedOut = vi.fn(async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    });
    expect(await link('CP-7KQ2-M9XD', store, timedOut)).toEqual({
      ok: false,
      reason: 'answer_lost',
    });
    expect(
      await link(
        'CP-7KQ2-M9XD',
        store,
        vi.fn(async () => json({ ...answer, secret: 'short' })),
      ),
    ).toEqual({ ok: false, reason: 'answer_lost' });
    expect(
      await link(
        'CP-7KQ2-M9XD',
        store,
        vi.fn(async () => new Response('<html>', { status: 200 })),
      ),
    ).toEqual({ ok: false, reason: 'answer_lost' });
    expect(store.store).not.toHaveBeenCalled();
  });

  it('tells the committee how to clear a link Field Companion holds and we do not', () => {
    for (const reason of ['answer_lost', 'linked_in_fc', 'not_saved_kept_there'] as const) {
      expect(LINK_MESSAGES[reason]).toContain('Field Companion → Settings → Compences');
      expect(LINK_MESSAGES[reason]).toContain('new code');
    }
    // Not "unlink it first": there is nothing here to unlink.
    expect(LINK_MESSAGES.linked_in_fc).not.toMatch(/Unlink it first/);
  });

  it('unlinks Field Companion again, signed, when the link cannot be stored', async () => {
    const store = fakeStore({ store: async () => null });
    const fetch = vi.fn(async (url: string, _init: RequestInit) =>
      url.endsWith(FC_LINK_PATH) ? json(answer) : json({ unlinked: true }),
    );
    const result = await link('CP-7KQ2-M9XD', store, fetch);

    expect(result).toEqual({ ok: false, reason: 'not_saved' });
    expect(fetch).toHaveBeenCalledTimes(2);
    const [url, init] = fetch.mock.calls[1]!;
    expect(url).toBe(`${BASE}${FC_UNLINK_PATH}`);
    const headers = new Headers(init.headers);
    const read = readFcHeaders(headers, NOW);
    expect(read?.linkId).toBe(LINK_ID);
    expect(read?.signature).toBe(fcSignature(SECRET, read!.timestamp, String(init.body)));
    expect(store.audit).not.toHaveBeenCalled();
  });

  it('says the link is left in Field Companion when undoing it there fails too', async () => {
    const store = fakeStore({ store: async () => null });
    const fetch = vi.fn(async (url: string) =>
      url.endsWith(FC_LINK_PATH) ? json(answer) : json({ error: 'server_error' }, 500),
    );
    expect(await link('CP-7KQ2-M9XD', store, fetch)).toEqual({
      ok: false,
      reason: 'not_saved_kept_there',
    });
  });

  it('has a sentence for every way it can fail', () => {
    for (const reason of [
      'unavailable',
      'invalid_code',
      'already_linked',
      'store_error',
      'not_found',
      'rate_limited',
      'unreachable',
      'linked_in_fc',
      'answer_lost',
      'not_saved',
      'not_saved_kept_there',
    ] as const) {
      expect(LINK_MESSAGES[reason].length).toBeGreaterThan(10);
    }
  });
});

describe('unlinking a society', () => {
  const live = { id: ROW_ID, fcLinkId: LINK_ID, orgName: 'Arkala Realty' };

  it('reads the secret, revokes here, then tells Field Companion with a body signed by it', async () => {
    const order: string[] = [];
    const store = fakeStore({
      liveLink: async () => live,
      secretFor: async () => {
        order.push('secret');
        return SECRET;
      },
      revoke: async () => {
        order.push('revoke');
        return 'revoked';
      },
    });
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => {
      order.push('tell');
      return json({ unlinked: true });
    });
    const result = await unlinkSociety(
      { communityId: COMMUNITY.id, actor: { userId: ACTOR.userId } },
      { baseUrl: BASE, store, fetch, now: () => NOW },
    );

    expect(result).toEqual({ status: 'unlinked', fcTold: true });
    // The side that guards this society's data never waits on Field Companion.
    expect(order).toEqual(['secret', 'revoke', 'tell']);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`${BASE}${FC_UNLINK_PATH}`);
    expect(init.redirect).toBe('manual');
    const headers = new Headers(init.headers);
    expect(headers.get('content-type')).toBe('application/json');
    const read = readFcHeaders(headers, NOW);
    expect(read).not.toBeNull();
    expect(read!.linkId).toBe(LINK_ID);
    // The signature covers exactly the bytes that were sent.
    expect(read!.signature).toBe(fcSignature(SECRET, read!.timestamp, String(init.body)));
    expect(store.secretFor).toHaveBeenCalledWith(LINK_ID);
    expect(store.revoke).toHaveBeenCalledWith(LINK_ID);
    expect(store.audit).toHaveBeenCalledWith({
      communityId: COMMUNITY.id,
      actorUserId: ACTOR.userId,
      action: 'fc_link.unlinked',
      entityId: ROW_ID,
      metadata: { fc_link_id: LINK_ID, fc_org_name: 'Arkala Realty', fc_told: true },
    });
  });

  it('revokes here even when Field Companion cannot be reached', async () => {
    for (const fetch of [
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
      vi.fn(async () => json({ error: 'unauthorized' }, 401)),
      vi.fn(async () => json({}, 200)),
      vi.fn(async () => new Response(null, { status: 308, headers: { location: 'https://x' } })),
    ]) {
      const store = fakeStore({ liveLink: async () => live });
      const result = await unlinkSociety(
        { communityId: COMMUNITY.id, actor: { userId: ACTOR.userId } },
        { baseUrl: BASE, store, fetch },
      );
      expect(result).toEqual({ status: 'unlinked', fcTold: false });
      expect(store.revoke).toHaveBeenCalledWith(LINK_ID);
      expect(store.audit.mock.calls[0]![0].metadata.fc_told).toBe(false);
    }
  });

  it('revokes here when FIELD_COMPANION_URL is unset, without calling out', async () => {
    const store = fakeStore({ liveLink: async () => live });
    const fetch = vi.fn();
    const result = await unlinkSociety(
      { communityId: COMMUNITY.id, actor: { userId: ACTOR.userId } },
      { baseUrl: null, store, fetch },
    );
    expect(result).toEqual({ status: 'unlinked', fcTold: false });
    expect(fetch).not.toHaveBeenCalled();
    expect(store.revoke).toHaveBeenCalled();
  });

  it('does nothing for a society that is not linked', async () => {
    const store = fakeStore();
    const fetch = vi.fn();
    const result = await unlinkSociety(
      { communityId: COMMUNITY.id, actor: { userId: ACTOR.userId } },
      { baseUrl: BASE, store, fetch },
    );
    expect(result).toEqual({ status: 'not_linked' });
    expect(fetch).not.toHaveBeenCalled();
    expect(store.revoke).not.toHaveBeenCalled();
    expect(store.audit).not.toHaveBeenCalled();
  });

  it('reports an error, not "not linked", when the link cannot be read or ended', async () => {
    for (const store of [
      fakeStore({ liveLink: async () => 'error' as const }),
      fakeStore({ liveLink: async () => live, revoke: async () => 'error' as const }),
    ]) {
      const fetch = vi.fn();
      const result = await unlinkSociety(
        { communityId: COMMUNITY.id, actor: { userId: ACTOR.userId } },
        { baseUrl: BASE, store, fetch },
      );
      expect(result).toEqual({ status: 'error' });
      // Field Companion is not told about an unlink that did not happen here.
      expect(fetch).not.toHaveBeenCalled();
      expect(store.audit).not.toHaveBeenCalled();
    }
  });

  it('tellFcUnlinked never throws', async () => {
    const fetch = vi.fn(async () => {
      throw new Error('boom');
    });
    await expect(
      tellFcUnlinked({ baseUrl: BASE, fetch }, { fcLinkId: LINK_ID, secret: SECRET }),
    ).resolves.toBe(false);
  });
});
