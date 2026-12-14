import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { FcDb } from '@/lib/fc/handler';
import { FC_BODY_LIMIT, absolutize } from '@/lib/fc/handler';
import { FC_ACTIONS, fcHandler, type FcRouteName } from '@/lib/fc/routes';
import { fcSignedHeaders } from '@/lib/fc/signing';

const SECRET = 'c'.repeat(64);
const LINK = '6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d';
const COMMUNITY = '0b6c4c1e-1111-4a2b-8c3d-4e5f6a7b8c9d';
const MEMBER = '9a8b7c6d-2222-4e1f-8a2b-3c4d5e6f7a8b';
const PHONE = '+15555550101';
const ORIGIN = 'https://compences.test';
const NOW = 1_800_000_000_000;

type Answer = { data?: unknown; error?: { code?: string; message?: string } | null };

/**
 * A stand-in for the service-role client: the link lookup answers for LINK,
 * and every other function answers from `answers` (or with nothing).
 */
function fakeDb(answers: Record<string, Answer> = {}, lookup?: Answer | 'throw') {
  const rpc = vi.fn(async (fn: string, _args: Record<string, unknown>) => {
    if (fn === 'fc_link_lookup') {
      if (lookup === 'throw') throw new Error('network down');
      return {
        data: [{ community_id: COMMUNITY, community_slug: 'green-valley', secret: SECRET }],
        error: null,
        ...lookup,
      };
    }
    const answer = answers[fn] ?? {};
    return { data: answer.data ?? null, error: answer.error ?? null };
  });
  return { rpc } satisfies FcDb;
}

function call(
  route: FcRouteName,
  body: unknown,
  db = fakeDb(),
  options: { headers?: Record<string, string>; raw?: string; now?: number } = {},
) {
  const text = options.raw ?? JSON.stringify(body);
  const headers = {
    ...fcSignedHeaders(LINK, SECRET, JSON.stringify(body), NOW),
    ...options.headers,
  };
  const handler = fcHandler(route, {
    db: () => db,
    now: () => options.now ?? NOW,
    origin: () => ORIGIN,
  });
  return handler(
    new Request(`http://localhost/api/fc/${route}`, { method: 'POST', headers, body: text }),
  );
}

const member = { ref: `m:${MEMBER}`, phone: PHONE };

describe('every /api/fc route refuses what is not signed by a live link', () => {
  it('answers an unsigned request 401 without touching the database', async () => {
    const db = fakeDb();
    const handler = fcHandler('identify', { db: () => db, now: () => NOW });
    const response = await handler(
      new Request('http://localhost/api/fc/identify', { method: 'POST', body: '{}' }),
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'unauthorized' });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('gives every failure the same 401', async () => {
    const failures = await Promise.all([
      call('identify', { phone: PHONE }, fakeDb(), {
        headers: { 'x-cp-signature': `sha256=${'0'.repeat(64)}` },
      }),
      call('identify', { phone: PHONE }, fakeDb(), { now: NOW + 301_000 }),
      call('identify', { phone: PHONE }, fakeDb(), { raw: '{"phone":"+15555550102"}' }),
      call('identify', { phone: PHONE }, fakeDb({}, { data: [] })),
    ]);
    for (const response of failures) {
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'unauthorized' });
    }
  });

  it('answers 503, not 401, when the link could not be looked up at all', async () => {
    // A 401 would tell a resident they are not allowed; Field Companion
    // retries a 5xx. The answer says nothing about whether the link exists.
    const failures = await Promise.all([
      call('act', { phone: PHONE }, fakeDb({}, { data: null, error: { code: '08006' } })),
      call('identify', { phone: PHONE }, fakeDb({}, 'throw')),
    ]);
    for (const response of failures) {
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: 'server_error' });
    }
  });

  it('refuses a body over the cap before reading the link', async () => {
    const db = fakeDb();
    const big = JSON.stringify({ phone: PHONE, pad: 'x'.repeat(FC_BODY_LIMIT) });
    const response = await call('identify', JSON.parse(big), db);
    expect(response.status).toBe(413);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('is never cached', async () => {
    const response = await call('identify', { phone: PHONE });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('identify', () => {
  it('asks about the link’s own society, whatever the body says', async () => {
    const people = [
      { ref: `m:${MEMBER}`, name: 'Rhea', role: 'resident', flat: 'A-101', society: 'GV' },
    ];
    const db = fakeDb({ fc_identify: { data: { people } } });
    const response = await call('identify', { phone: PHONE, communityId: 'someone-else' }, db);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ people });
    expect(db.rpc).toHaveBeenCalledWith('fc_identify', { p_community: COMMUNITY, p_phone: PHONE });
  });
});

describe('member routes', () => {
  it.each([
    ['me', 'fc_me'],
    ['overview', 'fc_overview'],
    ['mine', 'fc_mine'],
    ['polls', 'fc_polls'],
    ['todo', 'fc_todo'],
    ['money', 'fc_money'],
  ] as const)('%s calls %s for the member in the ref', async (route, fn) => {
    const db = fakeDb({ [fn]: { data: { ok: 1 } } });
    const response = await call(route, member, db);
    expect(response.status).toBe(200);
    expect(db.rpc).toHaveBeenLastCalledWith(fn, {
      p_community: COMMUNITY,
      p_membership: MEMBER,
      p_phone: PHONE,
    });
  });

  it('answers a refused member with exactly {error: "not_allowed"}', async () => {
    const db = fakeDb({ fc_me: { error: { code: '42501', message: 'not_allowed' } } });
    const response = await call('me', member, db);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'not_allowed' });
  });

  it('refuses a ref that is not m:<uuid>', async () => {
    const db = fakeDb();
    const response = await call('me', { ref: 'u:123', phone: PHONE }, db);
    expect(response.status).toBe(422);
    expect(db.rpc).not.toHaveBeenCalledWith('fc_me', expect.anything());
  });

  it('turns app paths into absolute links', async () => {
    const me = {
      ref: `m:${MEMBER}`,
      name: 'Rhea',
      role: 'resident',
      flat: 'A-101',
      society: 'Green Valley',
      timezone: 'Asia/Kolkata',
      appUrl: '/app/green-valley',
    };
    const response = await call('me', member, fakeDb({ fc_me: { data: me } }));
    expect(await response.json()).toEqual({ ...me, appUrl: `${ORIGIN}/app/green-valley` });
  });

  it('keeps an overview’s shape, with event links absolute and money in paise', async () => {
    const overview = {
      society: 'Green Valley',
      events: [
        {
          id: 'e1',
          slug: 'holi',
          name: 'Holi',
          kind: 'event',
          status: 'published',
          startsOn: '2027-03-01',
          endsOn: null,
          fundTargetPaise: 2_000_000,
          raisedPaise: 150_100,
          contributors: 2,
          spentPaise: 0,
          availablePaise: 150_100,
          readinessPct: null,
          url: '/app/green-valley/events/holi',
        },
      ],
      notices: [],
      openActivities: 1,
      openVolunteerRoles: 0,
      openPolls: 1,
    };
    const response = await call('overview', member, fakeDb({ fc_overview: { data: overview } }));
    const json = await response.json();
    expect(json.events[0].url).toBe(`${ORIGIN}/app/green-valley/events/holi`);
    expect(Number.isInteger(json.events[0].raisedPaise)).toBe(true);
    expect(Object.keys(json).sort()).toEqual(Object.keys(overview).sort());
  });

  it('takes an event key as long as Field Companion’s society_event does', async () => {
    const db = fakeDb({ fc_event: { error: { code: 'P0002', message: 'not_found' } } });
    const key = 'k'.repeat(200);
    const response = await call('event', { ...member, eventId: key }, db);
    // Not 422: a long key is simply not an event, and Field Companion then
    // looks the event up by name.
    expect(response.status).toBe(404);
    expect(db.rpc).toHaveBeenLastCalledWith('fc_event', expect.objectContaining({ p_event: key }));
  });

  it('takes a market category as long as Field Companion’s society_market does', async () => {
    const db = fakeDb({ fc_market: { data: { listings: [] } } });
    const category = 'home cleaning and pest control services for flats'.padEnd(60, '.');
    const response = await call('market', { ...member, query: 'x'.repeat(100), category }, db);
    expect(response.status).toBe(200);
    expect(db.rpc).toHaveBeenLastCalledWith(
      'fc_market',
      expect.objectContaining({ p_category: category, p_query: 'x'.repeat(100) }),
    );
  });

  it('opens an event by id or slug and says 404 when there is none', async () => {
    const db = fakeDb({ fc_event: { error: { code: 'P0002', message: 'not_found' } } });
    const response = await call('event', { ...member, eventId: 'holi' }, db);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not_found' });
    expect(db.rpc).toHaveBeenLastCalledWith('fc_event', {
      p_community: COMMUNITY,
      p_membership: MEMBER,
      p_phone: PHONE,
      p_event: 'holi',
    });
  });

  it('searches the market, leaving out what was not asked for', async () => {
    const db = fakeDb({ fc_market: { data: { listings: [] } } });
    await call('market', { ...member, query: 'cake', category: null }, db);
    expect(db.rpc).toHaveBeenLastCalledWith('fc_market', {
      p_community: COMMUNITY,
      p_membership: MEMBER,
      p_phone: PHONE,
      p_query: 'cake',
    });
  });

  it('answers staff-only routes 403 for a resident', async () => {
    const db = fakeDb({ fc_todo: { error: { code: '42501', message: 'not_allowed' } } });
    const response = await call('todo', member, db);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'not_allowed' });
  });
});

describe('act', () => {
  const requestId = '1d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a';

  it('passes only the action’s own fields, and answers {ok, result, url}', async () => {
    const db = fakeDb({
      fc_act: {
        data: {
          ok: true,
          result: { id: 'x1', url: '/app/green-valley/admin/events/holi?tab=bills' },
          url: '/app/green-valley/admin/events/holi?tab=bills',
        },
      },
    });
    const response = await call(
      'act',
      {
        ...member,
        requestId,
        action: 'file_expense',
        eventId: 'holi',
        name: 'Colours',
        amountPaise: 250050,
        vendor: null,
        note: null,
      },
      db,
    );
    expect(response.status).toBe(200);
    const link = `${ORIGIN}/app/green-valley/admin/events/holi?tab=bills`;
    expect(await response.json()).toEqual({ ok: true, result: { id: 'x1', url: link }, url: link });
    expect(db.rpc).toHaveBeenLastCalledWith('fc_act', {
      p_community: COMMUNITY,
      p_membership: MEMBER,
      p_phone: PHONE,
      p_request_id: requestId,
      p_action: 'file_expense',
      p_args: { eventId: 'holi', name: 'Colours', amountPaise: 250050, vendor: null, note: null },
    });
  });

  it('leaves url out when there is none', async () => {
    const db = fakeDb({ fc_act: { data: { ok: true, result: { id: 's1' }, url: null } } });
    const response = await call('act', { ...member, requestId, action: 'suggest', title: 'x' }, db);
    expect(await response.json()).toEqual({ ok: true, result: { id: 's1' } });
  });

  it('refuses an unknown action without calling the database', async () => {
    const db = fakeDb();
    const response = await call('act', { ...member, requestId, action: 'approve_expense' }, db);
    expect(response.status).toBe(422);
    expect((await response.json()).error).toBe('invalid');
    expect(db.rpc).not.toHaveBeenCalledWith('fc_act', expect.anything());
  });

  it('needs a requestId', async () => {
    const response = await call('act', { ...member, action: 'suggest', title: 'x' });
    expect(response.status).toBe(422);
  });

  it('says why a role may not do something', async () => {
    const message = 'Staff run the society’s events; suggestions come from residents';
    const db = fakeDb({ fc_act: { error: { code: '42501', message } } });
    const response = await call('act', { ...member, requestId, action: 'suggest', title: 'x' }, db);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'not_allowed', message });
  });

  it('gives every refusal a message', async () => {
    const db = fakeDb({ fc_act: { error: { code: 'P0002', message: 'not_found' } } });
    const response = await call(
      'act',
      { ...member, requestId, action: 'volunteer', volunteerRoleId: 'x' },
      db,
    );
    expect(response.status).toBe(404);
    const json = await response.json();
    expect(json.error).toBe('not_found');
    expect(json.message.length).toBeGreaterThan(10);
  });

  it.each([
    ['22023', 422, 'invalid'],
    ['55000', 409, 'not_possible'],
    ['23505', 409, 'conflict'],
  ])('maps a %s from the database to %i %s', async (code, status, error) => {
    const db = fakeDb({ fc_act: { error: { code, message: 'Because' } } });
    const response = await call('act', { ...member, requestId, action: 'suggest', title: 'x' }, db);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error, message: 'Because' });
  });

  it('hides anything unexpected behind a 500', async () => {
    const db = fakeDb({ fc_act: { error: { code: 'XX000', message: 'internal detail' } } });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await call('act', { ...member, requestId, action: 'suggest', title: 'x' }, db);
    spy.mockRestore();
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('internal detail');
  });
});

describe('complaints', () => {
  const list = {
    complaints: [
      {
        id: 'c0000000-0000-4000-8000-000000000001',
        number: 'C-0001',
        title: 'Water leaking from the ceiling',
        status: 'open',
        area: 'flat',
        unit: 'A-101',
        category: 'plumbing',
        raisedAt: '2026-12-15T09:00:00Z',
        photos: 2,
        url: '/app/green-valley/complaints/c0000000-0000-4000-8000-000000000001',
      },
    ],
    more: 0,
  };

  it('reads the member’s own complaints by default', async () => {
    const db = fakeDb({ fc_complaints: { data: list } });
    const response = await call('complaints', member, db);
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.complaints[0].url).toBe(`${ORIGIN}${list.complaints[0].url}`);
    expect(db.rpc).toHaveBeenLastCalledWith('fc_complaints', {
      p_community: COMMUNITY,
      p_membership: MEMBER,
      p_phone: PHONE,
      p_scope: 'mine',
    });
  });

  it('reads the open ones for staff, and passes a resident’s 403 on', async () => {
    const db = fakeDb({ fc_complaints: { error: { code: '42501', message: 'not_allowed' } } });
    const response = await call('complaints', { ...member, scope: 'open' }, db);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'not_allowed' });
    expect(db.rpc).toHaveBeenLastCalledWith(
      'fc_complaints',
      expect.objectContaining({ p_scope: 'open' }),
    );
  });

  it('refuses another scope or any other key, without a query', async () => {
    for (const body of [
      { ...member, scope: 'all' },
      { ...member, state: 'open' },
      { ...member, requestId: '1d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a', action: 'complain' },
    ]) {
      const db = fakeDb({ fc_complaints: { data: list } });
      const response = await call('complaints', body, db);
      expect(response.status).toBe(422);
      expect(db.rpc).not.toHaveBeenCalledWith('fc_complaints', expect.anything());
    }
  });
});

describe('the actions TS and SQL allow agree (amendment A2)', () => {
  const migrations = join(__dirname, '..', '..', '..', 'supabase', 'migrations');

  it('lists every FC_ACTIONS action in the last migration that defines fc_act', () => {
    const files = readdirSync(migrations)
      .filter((name) => name.endsWith('.sql'))
      .sort();
    const defining = files.filter((name) =>
      /create (or replace )?function public\.fc_act\(/.test(
        readFileSync(join(migrations, name), 'utf8'),
      ),
    );
    const latest = readFileSync(join(migrations, defining.at(-1)!), 'utf8');
    const body = latest.slice(latest.search(/function public\.fc_act\(/));
    const allowed = /p_action not in\s*\(([^)]*)\)/.exec(body)![1];
    for (const action of FC_ACTIONS) {
      expect(allowed, action).toContain(`'${action}'`);
      expect(body, action).toContain(`when '${action}'`);
    }
    expect(FC_ACTIONS).toEqual(expect.arrayContaining(['complain', 'assign_task']));
    expect(body).toContain("set_config('app.fc_request'");
  });

  it('gives act the time to fetch a complaint’s photos', async () => {
    const route = await import('@/app/api/fc/act/route');
    expect(route.maxDuration).toBe(60);
  });
});

describe('unlink', () => {
  it('ends the link that signed the request', async () => {
    const db = fakeDb({ fc_unlink: { data: true } });
    const response = await call('unlink', {}, db);
    expect(await response.json()).toEqual({ unlinked: true });
    expect(db.rpc).toHaveBeenLastCalledWith('fc_unlink', { p_fc_link: LINK });
  });

  it('refuses a replayed /identify request, validly signed, without ending the link', async () => {
    // The signature covers the timestamp and body, not the path, so a captured
    // signed request could be re-sent here. Field Companion only ever signs {}.
    const db = fakeDb({ fc_unlink: { data: true } });
    const response = await call('unlink', { phone: PHONE }, db);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: 'invalid' });
    expect(db.rpc).not.toHaveBeenCalledWith('fc_unlink', expect.anything());
  });

  it('refuses any other body too', async () => {
    for (const body of [{ ...member, requestId: 'x', action: 'suggest' }, { unlink: true }]) {
      const db = fakeDb({ fc_unlink: { data: true } });
      const response = await call('unlink', body, db);
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({ error: 'invalid' });
      expect(db.rpc).not.toHaveBeenCalledWith('fc_unlink', expect.anything());
    }
  });
});

describe('flats', () => {
  const flats = [
    { id: 'f9000000-0000-4000-8000-000000000004', block: null, number: 'G1' },
    {
      id: 'f9000000-0000-4000-8000-000000000001',
      block: 'A',
      number: '102',
      propalanceUnitId: 'fa000000-0000-4000-8000-000000000001',
    },
  ];

  const LIST = { list: 'flats' };
  const NEXT = 'f9000000-0000-4000-8000-000000000001';

  it('refuses an unsigned or wrongly signed call with the same 401, before any query', async () => {
    const db = fakeDb({ fc_flats: { data: { flats } } });
    const unsigned = await fcHandler('flats', { db: () => db, now: () => NOW })(
      new Request('http://localhost/api/fc/flats', {
        method: 'POST',
        body: JSON.stringify(LIST),
      }),
    );
    const badSignature = await call('flats', LIST, db, {
      headers: { 'x-cp-signature': `sha256=${'0'.repeat(64)}` },
    });
    const endedLink = await call('flats', LIST, fakeDb({}, { data: [] }));
    for (const response of [unsigned, badSignature, endedLink]) {
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'unauthorized' });
    }
    expect(db.rpc).not.toHaveBeenCalledWith('fc_flats', expect.anything());
  });

  it('lists the first page of the link’s own society’s flats', async () => {
    const db = fakeDb({ fc_flats: { data: { flats, next: NEXT } } });
    const response = await call('flats', LIST, db);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ flats, next: NEXT });
    expect(db.rpc).toHaveBeenLastCalledWith('fc_flats', { p_community: COMMUNITY });
  });

  it('gives the page after `after`', async () => {
    const db = fakeDb({ fc_flats: { data: { flats } } });
    const response = await call('flats', { ...LIST, after: NEXT.toUpperCase() }, db);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ flats });
    expect(db.rpc).toHaveBeenLastCalledWith('fc_flats', { p_community: COMMUNITY, p_after: NEXT });
  });

  it('refuses any other body, such as unlink’s {} or a member request, without a query', async () => {
    for (const body of [
      {},
      member,
      { ...LIST, ...member },
      { ...LIST, ref: `m:${MEMBER}` },
      { list: 'units' },
      { ...LIST, after: 'not-a-cursor' },
      { ...LIST, after: 5 },
      { communityId: 'someone-else' },
    ]) {
      const db = fakeDb({ fc_flats: { data: { flats } } });
      const response = await call('flats', body, db);
      expect(response.status).toBe(422);
      expect((await response.json()).error).toBe('invalid');
      expect(db.rpc).not.toHaveBeenCalledWith('fc_flats', expect.anything());
    }
  });

  it('is not answered by any other route, so a captured flats call cannot be replayed', async () => {
    for (const body of [LIST, { ...LIST, after: NEXT }]) {
      for (const route of ['unlink', 'identify', 'me', 'overview', 'money'] as const) {
        const db = fakeDb({ fc_unlink: { data: true } });
        const response = await call(route, body, db);
        expect(response.status).toBe(422);
        expect(db.rpc).not.toHaveBeenCalledWith(`fc_${route}`, expect.anything());
      }
    }
  });
});

describe('absolutize', () => {
  it('rewrites url and appUrl paths only', () => {
    expect(
      absolutize(
        { url: '/a', appUrl: '/b', title: '/not-a-link', nested: [{ url: '/c' }], other: 'x' },
        'https://x.test/',
      ),
    ).toEqual({
      url: 'https://x.test/a',
      appUrl: 'https://x.test/b',
      title: '/not-a-link',
      nested: [{ url: 'https://x.test/c' }],
      other: 'x',
    });
  });
});
