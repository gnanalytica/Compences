import { describe, expect, it, vi } from 'vitest';
import {
  HANDOVER_MESSAGES,
  HANDOVER_PATH,
  MAX_HANDOVER_FLATS,
  MAX_TOWER_LENGTH,
  shortTowerNames,
  askHandover,
  describeHandover,
  finishHandover,
  flatKey,
  flatLabel,
  normaliseHandoverCode,
  propalanceUrl,
  readHandover,
  retryCommitMessage,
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
  it('is optional, and only an https address counts', () => {
    expect(propalanceUrl({})).toBeNull();
    expect(propalanceUrl({ PROPALANCE_URL: 'javascript:alert(1)' })).toBeNull();
    expect(propalanceUrl({ PROPALANCE_URL: 'http://pl.example.test' })).toBeNull();
    expect(propalanceUrl({ PROPALANCE_URL: 'https://pl.example.test//' })).toBe(BASE);
  });

  it('allows http only for a server on this machine', () => {
    expect(propalanceUrl({ PROPALANCE_URL: 'http://localhost:3001' })).toBe(
      'http://localhost:3001',
    );
    expect(propalanceUrl({ PROPALANCE_URL: 'http://127.0.0.1:3001' })).toBe(
      'http://127.0.0.1:3001',
    );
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
    expect(handover?.tooLong).toEqual({ count: 0, examples: [] });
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

  it('leaves out blanks and repeats, and counts them', () => {
    const handover = readHandover({
      project,
      flats: [
        { block: 'A', number: '101' },
        { block: 'a', number: '101' }, // the same flat, written differently
        { block: 'A', number: '  ' },
        { block: 'A' },
        null,
        'A-101',
      ],
    });
    expect(handover?.flats).toHaveLength(1);
    expect(handover?.skipped).toBe(5);
    expect(handover?.tooLong.count).toBe(0);
  });

  it('keeps to the lengths Admin → Flats allows: long towers are shortened, long numbers left out', () => {
    expect(MAX_TOWER_LENGTH).toBe(20);
    const handover = readHandover({
      project,
      flats: [
        { block: 'T'.repeat(20), number: '1' }, // exactly 20: fits as it is
        { block: 'Prestige Lakeside Habitat Tower 12', number: '703' },
        { block: 'Prestige Lakeside Habitat Tower 12', number: '704' },
        { block: 'A', number: 'x'.repeat(21) },
        { block: 'Prestige Lakeside Habitat Tower 14', number: '101' },
        { block: 'Prestige Lakeside Habitat Tower 14', number: '101' }, // a repeat
      ],
    });
    expect(handover?.flats.map(flatLabel)).toEqual([
      `${'T'.repeat(20)} 1`,
      'PRESTIGE LAKESIDE 12 703',
      'PRESTIGE LAKESIDE 12 704',
      'PRESTIGE LAKESIDE 14 101',
    ]);
    expect(handover?.flats.every((row) => (row.block ?? '').length <= MAX_TOWER_LENGTH)).toBe(true);
    expect(handover?.renamed).toEqual([
      { from: 'PRESTIGE LAKESIDE HABITAT TOWER 12', to: 'PRESTIGE LAKESIDE 12' },
      { from: 'PRESTIGE LAKESIDE HABITAT TOWER 14', to: 'PRESTIGE LAKESIDE 14' },
    ]);
    expect(handover?.tooLong).toEqual({ count: 1, examples: [`A ${'x'.repeat(21)}`] });
    expect(handover?.skipped).toBe(1);
  });

  it('reads an answer without unit ids exactly as before: no unit id key on any flat', () => {
    const handover = readHandover(answer)!;
    expect(handover.flats.every((row) => !('propalance_unit_id' in row))).toBe(true);
  });

  it('keeps Propalance’s unit id on each flat that carries one, after shortening its tower', () => {
    const unitA = '6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d';
    const unitB = '9A8B7C6D-2222-4E1F-8A2B-3C4D5E6F7A8B';
    const handover = readHandover({
      project,
      flats: [
        { block: 'Tower A', number: '101', unitId: unitA },
        { block: 'Prestige Lakeside Habitat Tower 12', number: '703', unitId: unitB },
        { block: 'Tower A', number: '102' }, // an older entry, without one
        { block: 'Tower A', number: '103', unitId: 'not-a-uuid' },
        { block: 'Tower A', number: '104', unitId: unitA }, // already taken
      ],
    });
    expect(handover?.flats).toEqual([
      {
        block: 'TOWER A',
        number: '101',
        floor: null,
        bedrooms: null,
        area_sqft: null,
        propalance_unit_id: unitA,
      },
      {
        block: 'PRESTIGE LAKESIDE 12',
        number: '703',
        floor: null,
        bedrooms: null,
        area_sqft: null,
        propalance_unit_id: unitB.toLowerCase(),
      },
      { block: 'TOWER A', number: '102', floor: null, bedrooms: null, area_sqft: null },
      { block: 'TOWER A', number: '103', floor: null, bedrooms: null, area_sqft: null },
      { block: 'TOWER A', number: '104', floor: null, bedrooms: null, area_sqft: null },
    ]);
    expect(handover?.skipped).toBe(0);
  });

  it('passes the unit ids on to the flats it adds', async () => {
    const handover = readHandover({
      project,
      flats: [{ block: 'A', number: '1', unitId: '6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d' }],
    })!;
    const insertFlats = vi.fn(async () => ({ added: 1, skipped: 0 }));
    await finishHandover(
      {
        code: 'HO-7KQ2-M9XD',
        handover,
        communityId: COMMUNITY,
        societyName: 'Arkala Heights',
        founderFlat: null,
      },
      { baseUrl: BASE, fetch: vi.fn(async () => json(answer)), insertFlats, seatFounder: vi.fn() },
    );
    expect(insertFlats).toHaveBeenCalledWith([
      expect.objectContaining({ propalance_unit_id: '6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d' }),
    ]);
  });

  it('keeps shortened towers apart from each other and from short towers', () => {
    const names = shortTowerNames([
      { block: 'Sunrise Meadows Phase Two Block' },
      { block: 'Sunrise Meadows Phase Two Blocks' },
      { block: 'Sunrise Meadows Ph 1' }, // a real short tower that a number could clash with
      { block: 'Green Valley Residency East Wing A' },
      { block: 'Green Valley Residency West Wing A' },
    ]);
    const all = [...names.values(), 'SUNRISE MEADOWS PH 1'];
    expect(new Set(all).size).toBe(all.length);
    for (const to of names.values()) expect(to.length).toBeLessThanOrEqual(MAX_TOWER_LENGTH);
    expect(names.size).toBe(4);
  });

  it('gives each flat one key and one label, as the founder picks it', () => {
    const [first] = readHandover(answer)!.flats;
    expect(flatKey(first!)).toBe('TOWER A|101');
    expect(flatLabel(first!)).toBe('TOWER A 101');
    expect(flatKey({ block: null, number: '7' })).toBe('|7');
    expect(flatLabel({ block: null, number: '7' })).toBe('7');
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
    expect(init.redirect).toBe('manual');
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
    [301, 'unreachable'],
    [308, 'unreachable'],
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
    founderFlat: handover.flats[1]!,
  };
  const seatFounder = vi.fn(async () => true);

  it('adds the flats, seats the founder in the one they picked, then commits the code', async () => {
    const order: string[] = [];
    const insertFlats = vi.fn(async () => {
      order.push('flats');
      return { added: 3, skipped: 0 };
    });
    const seat = vi.fn(async () => {
      order.push('seat');
      return true;
    });
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => {
      order.push('commit');
      return json(answer);
    });
    const result = await finishHandover(input, {
      baseUrl: BASE,
      fetch,
      insertFlats,
      seatFounder: seat,
    });

    expect(result).toEqual({ ok: true, added: 3 });
    expect(insertFlats).toHaveBeenCalledWith(handover.flats);
    // The founder's flat is one of the builder's, never a second one beside it.
    expect(seat).toHaveBeenCalledWith(handover.flats[1]);
    expect(order).toEqual(['flats', 'seat', 'commit']);
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body)).commit).toBe(true);
  });

  it('seats nobody when the founder does not live there', async () => {
    const seat = vi.fn(async () => true);
    const result = await finishHandover(
      { ...input, founderFlat: null },
      {
        baseUrl: BASE,
        fetch: async () => json(answer),
        insertFlats: async () => ({ added: 3, skipped: 0 }),
        seatFounder: seat,
      },
    );
    expect(result).toEqual({ ok: true, added: 3 });
    expect(seat).not.toHaveBeenCalled();
  });

  it('still commits, and says so, when the founder could not be seated', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetch = vi.fn(async () => json(answer));
    const result = await finishHandover(input, {
      baseUrl: BASE,
      fetch,
      insertFlats: async () => ({ added: 3, skipped: 0 }),
      seatFounder: async () => false,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: false, step: 'seat', added: 3, retry: false });
    if (!result.ok) expect(result.message).toMatch(/own flat/);
    error.mockRestore();
  });

  it('does not commit the code when the flats could not be added', async () => {
    const fetch = vi.fn();
    const result = await finishHandover(input, {
      baseUrl: BASE,
      fetch,
      insertFlats: async () => ({ error: 'nope' }),
      seatFounder,
    });
    expect(result).toMatchObject({ ok: false, step: 'flats', retry: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [429, 'rate_limited'],
    [503, 'unreachable'],
  ])('keeps the society and offers a retry when the commit gets a %i', async (status) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const result = await finishHandover(input, {
      baseUrl: BASE,
      fetch: async () => json({}, status),
      insertFlats: async () => ({ added: 3, skipped: 0 }),
      seatFounder,
    });
    expect(result).toMatchObject({ ok: false, step: 'commit', added: 3, retry: true });
    if (!result.ok) expect(result.message).toMatch(/Try again below/);
    // A count is logged; the code never is.
    expect(JSON.stringify(error.mock.calls)).not.toContain('7KQ2');
    error.mockRestore();
  });

  it('says the code is no longer valid, offering no retry, when the commit gets a 404', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const result = await finishHandover(input, {
      baseUrl: BASE,
      fetch: async () => json({ error: 'not_found' }, 404),
      insertFlats: async () => ({ added: 3, skipped: 0 }),
      seatFounder,
    });
    expect(result).toMatchObject({ ok: false, step: 'commit', added: 3, retry: false });
    if (!result.ok) {
      expect(result.message).toMatch(/not valid/);
      expect(result.message).toMatch(/check that the handover shows your society/);
    }
    expect(JSON.stringify(error.mock.calls)).not.toContain('7KQ2');
    error.mockRestore();
  });

  it('words a retried commit’s failure without blaming another society', () => {
    expect(retryCommitMessage({ ok: true, handover })).toBeNull();
    expect(retryCommitMessage({ ok: false, reason: 'not_found' })).toMatch(
      /this society’s earlier try may already have used it/,
    );
    expect(retryCommitMessage({ ok: false, reason: 'rate_limited' })).toBe(
      HANDOVER_MESSAGES.rate_limited,
    );
  });
});
