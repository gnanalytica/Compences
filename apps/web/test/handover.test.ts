import { describe, expect, it, vi } from 'vitest';
import {
  HANDOVER_MESSAGES,
  HANDOVER_PATH,
  MAX_HANDOVER_FLATS,
  askHandover,
  describeHandover,
  finishHandover,
  normaliseHandoverCode,
  propalanceUrl,
  readHandover,
} from '@/lib/propalance/handover';

const BASE = 'https://pl.example.test';
const COMMUNITY = '0b6c4c1e-1111-4a2b-8c3d-4e5f6a7b8c9d';

const project = {
  name: 'Arkala Heights',
  city: 'Bengaluru',
  locality: 'Whitefield',
  address: 'Seegehalli Road',
  pincode: '560067',
};
const answer = {
  project,
  flats: [
    { block: 'Tower A', number: '101' },
    { block: 'Tower A', number: '102' },
    { block: 'tower b', number: '101' },
  ],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('PROPALANCE_URL', () => {
  it('is optional, and only an http(s) origin counts', () => {
    expect(propalanceUrl({})).toBeNull();
    expect(propalanceUrl({ PROPALANCE_URL: 'javascript:alert(1)' })).toBeNull();
    expect(propalanceUrl({ PROPALANCE_URL: 'https://pl.example.test//' })).toBe(BASE);
  });
});

describe('a handover code is read the way Propalance reads it', () => {
  it('accepts the written form, any case, spacing or prefix', () => {
    expect(normaliseHandoverCode('HO-7KQ2-M9XD')).toBe('HO-7KQ2-M9XD');
    expect(normaliseHandoverCode(' ho 7kq2 m9xd ')).toBe('HO-7KQ2-M9XD');
    expect(normaliseHandoverCode('7KQ2M9XD')).toBe('HO-7KQ2-M9XD');
  });

  it('takes the prefix off before reading O as 0', () => {
    expect(normaliseHandoverCode('H0-7KQ2-M9XD')).toBe('HO-7KQ2-M9XD');
    expect(normaliseHandoverCode('HO-OIL2-M9XD')).toBe('HO-0112-M9XD');
  });

  it('refuses anything that cannot be a code', () => {
    for (const bad of [null, 7, '', 'HO-7KQ2', 'HO-7KQ2-M9XU', 'CP-7KQ2-M9XD-1', 'x'.repeat(65)]) {
      expect(normaliseHandoverCode(bad)).toBeNull();
    }
  });
});

describe('reading a handover into flats', () => {
  it('reads each tower in capitals, like a pasted list', () => {
    const handover = readHandover(answer);
    expect(handover?.project).toEqual(project);
    expect(handover?.flats).toEqual([
      { block: 'TOWER A', number: '101', floor: null, bedrooms: null, area_sqft: null },
      { block: 'TOWER A', number: '102', floor: null, bedrooms: null, area_sqft: null },
      { block: 'TOWER B', number: '101', floor: null, bedrooms: null, area_sqft: null },
    ]);
    expect(handover?.towers).toBe(2);
    expect(handover?.skipped).toBe(0);
    expect(describeHandover(handover!)).toBe('3 flats in 2 towers');
  });

  it('keeps flats without a tower, and project fields that are missing as null', () => {
    const handover = readHandover({
      project: { name: 'Plot Ten' },
      flats: [{ block: null, number: '1' }],
    });
    expect(handover?.project).toEqual({
      name: 'Plot Ten',
      city: null,
      locality: null,
      address: null,
      pincode: null,
    });
    expect(handover?.flats[0]?.block).toBeNull();
    expect(handover?.towers).toBe(0);
    expect(describeHandover(handover!)).toBe('1 flat');
  });

  it('leaves out blanks, labels too long to be flats and repeats, and counts them', () => {
    const handover = readHandover({
      project,
      flats: [
        { block: 'A', number: '101' },
        { block: 'a', number: '101' }, // the same flat, written differently
        { block: 'A', number: '  ' },
        { block: 'A' },
        { block: 'A', number: 'x'.repeat(21) },
        { block: 'T'.repeat(61), number: '1' },
        null,
        'A-101',
      ],
    });
    expect(handover?.flats).toHaveLength(1);
    expect(handover?.skipped).toBe(7);
  });

  it('is not a handover without a project name or a list of flats', () => {
    expect(readHandover(null)).toBeNull();
    expect(readHandover([])).toBeNull();
    expect(readHandover({ flats: [] })).toBeNull();
    expect(readHandover({ project: { name: '  ' }, flats: [] })).toBeNull();
    expect(readHandover({ project, flats: 'many' })).toBeNull();
  });

  it(`refuses more than ${MAX_HANDOVER_FLATS} flats outright`, () => {
    const flats = Array.from({ length: MAX_HANDOVER_FLATS + 1 }, (_, i) => ({
      block: 'A',
      number: String(i + 1),
    }));
    expect(readHandover({ project, flats })).toBeNull();
    expect(readHandover({ project, flats: flats.slice(1) })?.flats).toHaveLength(
      MAX_HANDOVER_FLATS,
    );
  });

  it('never carries anything but the project and flats, even if more is sent', () => {
    const handover = readHandover({
      ...answer,
      buyers: [{ name: 'Somebody' }],
      flats: [{ block: 'A', number: '1', owner: 'Somebody' }],
    });
    expect(JSON.stringify(handover)).not.toContain('Somebody');
  });
});

describe('asking Propalance about a code', () => {
  it('previews with the code alone', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => json(answer));
    const result = await askHandover('ho 7kq2 m9xd', { baseUrl: BASE, fetch });
    expect(result.ok).toBe(true);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`${BASE}${HANDOVER_PATH}`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ code: 'HO-7KQ2-M9XD' });
  });

  it('commits with the society it was used for', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => json(answer));
    await askHandover(
      'HO-7KQ2-M9XD',
      { baseUrl: BASE, fetch },
      { communityId: COMMUNITY, societyName: ' Arkala Heights RWA ' },
    );
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toEqual({
      code: 'HO-7KQ2-M9XD',
      commit: true,
      communityId: COMMUNITY,
      societyName: 'Arkala Heights RWA',
    });
  });

  it('is unavailable without PROPALANCE_URL and refuses a malformed code, calling nobody', async () => {
    const fetch = vi.fn();
    expect(await askHandover('HO-7KQ2-M9XD', { baseUrl: null, fetch })).toEqual({
      ok: false,
      reason: 'unavailable',
    });
    expect(await askHandover('nope', { baseUrl: BASE, fetch })).toEqual({
      ok: false,
      reason: 'invalid_code',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [404, 'not_found'],
    [429, 'rate_limited'],
    [400, 'unreachable'],
    [503, 'unreachable'],
  ] as const)('maps a %i to %s', async (status, reason) => {
    expect(
      await askHandover('HO-7KQ2-M9XD', { baseUrl: BASE, fetch: async () => json({}, status) }),
    ).toEqual({ ok: false, reason });
  });

  it('treats a network failure or an answer of the wrong shape as unreachable', async () => {
    const down = async () => {
      throw new TypeError('fetch failed');
    };
    expect(await askHandover('HO-7KQ2-M9XD', { baseUrl: BASE, fetch: down })).toEqual({
      ok: false,
      reason: 'unreachable',
    });
    expect(
      await askHandover('HO-7KQ2-M9XD', {
        baseUrl: BASE,
        fetch: async () => json({ project: {}, flats: [] }),
      }),
    ).toEqual({ ok: false, reason: 'unreachable' });
  });

  it('has a sentence for every way it can fail', () => {
    for (const message of Object.values(HANDOVER_MESSAGES)) {
      expect(message.length).toBeGreaterThan(10);
    }
  });
});

describe('finishing a handover once the society exists', () => {
  const handover = readHandover(answer)!;
  const input = {
    code: 'HO-7KQ2-M9XD',
    handover,
    communityId: COMMUNITY,
    societyName: 'Arkala Heights',
  };

  it('adds the flats, then commits the code', async () => {
    const insertFlats = vi.fn(async () => ({ added: 3, skipped: 0 }));
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => json(answer));
    const result = await finishHandover(input, { baseUrl: BASE, fetch, insertFlats });

    expect(result).toEqual({ ok: true, added: 3 });
    expect(insertFlats).toHaveBeenCalledWith(handover.flats);
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body)).commit).toBe(true);
  });

  it('does not commit the code when the flats could not be added', async () => {
    const fetch = vi.fn();
    const result = await finishHandover(input, {
      baseUrl: BASE,
      fetch,
      insertFlats: async () => ({ error: 'nope' }),
    });
    expect(result).toMatchObject({ ok: false, step: 'flats' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps the society and says the builder may need the code again when the commit fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const result = await finishHandover(input, {
      baseUrl: BASE,
      fetch: async () => json({ error: 'not_found' }, 404),
      insertFlats: async () => ({ added: 3, skipped: 0 }),
    });
    expect(result).toMatchObject({ ok: false, step: 'commit', added: 3 });
    if (!result.ok) expect(result.message).toMatch(/builder may need to use the code again/);
    // A count is logged; the code never is.
    expect(JSON.stringify(error.mock.calls)).not.toContain('7KQ2');
    error.mockRestore();
  });
});
