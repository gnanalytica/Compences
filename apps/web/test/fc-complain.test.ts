import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchFcFile, inBatches, mediaOrigins, parseFileRefs, sniff } from '@/lib/fc/files';
import {
  COMMUNITY,
  MEDIA,
  MEMBER,
  NOW,
  ORIGIN,
  PHONE,
  call,
  fakeDb,
  fakeStorage,
  fileRef,
  jpeg,
  mediaServer,
  member,
  sha256,
} from './fc-kit';

/**
 * Suite contract §9.7: a complaint from WhatsApp, with photos sent as file
 * references (§9.1) that Compences fetches, checks and stores itself before
 * the complaint is recorded. The SQL side (numbering, flats, the photo-path
 * rule, RLS) is proven in supabase/tests/06_complaints_test.sql.
 */

const requestId = '1d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a';
const pathOf = (i: number, ext = 'jpg') => `${COMMUNITY}/complaints/${requestId}/${i}.${ext}`;

const recorded = {
  ok: true,
  result: {
    id: 'c0000000-0000-4000-8000-000000000001',
    number: 'C-0001',
    status: 'open',
    photos: 2,
  },
  url: '/app/green-valley/complaints/c0000000-0000-4000-8000-000000000001',
};

const complaint = (extra: Record<string, unknown> = {}) => ({
  ...member,
  requestId,
  action: 'complain',
  area: 'flat',
  category: 'plumbing',
  title: 'Water leaking from the ceiling',
  details: 'Since this morning.',
  ...extra,
});

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('fetchFcFile (§9.1)', () => {
  const PDF = new TextEncoder().encode('%PDF-1.4\n%%EOF\n');
  const images = {
    allowedOrigins: [MEDIA],
    maxBytes: 10 * 1024 * 1024,
    types: ['image/jpeg', 'image/png', 'image/webp'],
    now: NOW,
  };

  it('pins the shared test vector, and refuses a PDF as a complaint photo (415)', async () => {
    expect(PDF.byteLength).toBe(15);
    expect(sha256(PDF)).toBe('14bcd090baf31edba64e9cbd8cdfc15f943344aa72cb3675ad8e91bfcbce03ad');
    expect(sniff(PDF)).toBe('application/pdf');
    const ref = fileRef(PDF, { contentType: 'application/pdf' });
    const fetchImpl = mediaServer(new Map([[ref.url, PDF]]));
    const [parsed] = parseFileRefs([ref], 4);
    expect(
      await fetchFcFile(parsed, { ...images, fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).toEqual({
      failure: 'file_type',
    });
    // The hash and length were checked first: the same file passes where PDFs are taken.
    expect(
      await fetchFcFile(parsed, {
        ...images,
        types: ['application/pdf'],
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).toMatchObject({ contentType: 'application/pdf', ext: 'pdf' });
  });

  it('takes an image that is exactly what Field Companion said', async () => {
    const bytes = jpeg();
    const [ref] = parseFileRefs([fileRef(bytes)], 4);
    const fetchImpl = mediaServer(new Map([[ref.url, bytes]]));
    const file = await fetchFcFile(ref, {
      ...images,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(file).toEqual({ bytes, contentType: 'image/jpeg', ext: 'jpg' });
    expect(fetchImpl).toHaveBeenCalledWith(
      ref.url,
      expect.objectContaining({ redirect: 'manual', cache: 'no-store' }),
    );
    // No credentials or headers of ours go with it.
    expect(fetchImpl.mock.calls[0][1]).not.toHaveProperty('headers');
  });

  it.each([
    [
      'another origin',
      { url: 'https://evil.test/storage/v1/object/sign/x.jpg?token=t' },
      'file_refused',
    ],
    [
      'http on an https origin',
      { url: 'http://fcref.supabase.co/storage/v1/object/sign/x.jpg?token=t' },
      'file_refused',
    ],
    [
      'a path that is not a signed download',
      { url: `${MEDIA}/storage/v1/object/public/x.jpg` },
      'file_refused',
    ],
    [
      'a link about to expire',
      { expiresAt: new Date(NOW + 4_000).toISOString() },
      'file_unavailable',
    ],
    ['more than the route takes', { sizeBytes: 10 * 1024 * 1024 + 1 }, 'too_large'],
  ])('refuses %s before fetching anything', async (_name, overrides, failure) => {
    const [ref] = parseFileRefs([fileRef(jpeg(), overrides)], 4);
    const fetchImpl = mediaServer();
    expect(
      await fetchFcFile(ref, { ...images, fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).toEqual({ failure });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('takes http only from an allowed http origin (local development)', async () => {
    const bytes = jpeg();
    const [ref] = parseFileRefs(
      [fileRef(bytes, { url: 'http://127.0.0.1:54321/storage/v1/object/sign/b/x.jpg?token=t' })],
      4,
    );
    const fetchImpl = mediaServer(new Map([[ref.url, bytes]]));
    expect(
      await fetchFcFile(ref, {
        ...images,
        allowedOrigins: ['http://127.0.0.1:54321'],
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).toMatchObject({ contentType: 'image/jpeg' });
  });

  it.each([
    [
      'a redirect',
      () => new Response(null, { status: 302, headers: { location: 'https://evil.test/' } }),
      'file_unavailable',
    ],
    ['a 404', () => new Response('gone', { status: 404 }), 'file_unavailable'],
    [
      'more bytes than said',
      () => new Response(jpeg(1, 65) as unknown as BodyInit),
      'file_mismatch',
    ],
    [
      'fewer bytes than said',
      () => new Response(jpeg(1, 63) as unknown as BodyInit),
      'file_mismatch',
    ],
    [
      'other bytes of the same length',
      () => new Response(jpeg(2) as unknown as BodyInit),
      'file_mismatch',
    ],
  ])('answers %s with %s', async (_name, respond, failure) => {
    const [ref] = parseFileRefs([fileRef(jpeg(1))], 4);
    const fetchImpl = vi.fn(async () => respond());
    expect(
      await fetchFcFile(ref, { ...images, fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).toEqual({ failure });
  });

  it('answers a network failure as file_unavailable, worth retrying', async () => {
    const [ref] = parseFileRefs([fileRef(jpeg())], 4);
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    expect(
      await fetchFcFile(ref, { ...images, fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).toEqual({
      failure: 'file_unavailable',
    });
  });

  it('refuses an image that is not the type Field Companion named', async () => {
    const bytes = jpeg();
    const [ref] = parseFileRefs([fileRef(bytes, { contentType: 'image/png' })], 4);
    const fetchImpl = mediaServer(new Map([[ref.url, bytes]]));
    expect(
      await fetchFcFile(ref, { ...images, fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).toEqual({
      failure: 'file_type',
    });
  });

  it('never logs the link, its token or the file name', async () => {
    const [ref] = parseFileRefs([fileRef(jpeg(), { fileName: 'Flat B-304 leak.jpg' })], 4);
    for (const fetchImpl of [
      mediaServer(),
      vi.fn(async () => new Response(jpeg(9) as unknown as BodyInit)),
    ]) {
      await fetchFcFile(ref, { ...images, fetchImpl: fetchImpl as unknown as typeof fetch });
    }
    const logged = JSON.stringify([...warn.mock.calls, ...error.mock.calls]);
    expect(logged).toContain(ref.fcMediaId);
    expect(logged).not.toContain(ref.url);
    expect(logged).not.toContain('token');
    expect(logged).not.toContain('B-304');
  });

  it('reads the allowed origins from FIELD_COMPANION_MEDIA_ORIGINS, skipping anything else', () => {
    expect(
      mediaOrigins(' https://a.supabase.co/ ,not a url, http://127.0.0.1:54321 ,ftp://x'),
    ).toEqual(['https://a.supabase.co', 'http://127.0.0.1:54321']);
    expect(mediaOrigins(undefined)).toEqual([]);
  });

  it('cleans the file name, which is for display only', () => {
    const [ref] = parseFileRefs(
      [fileRef(jpeg(), { fileName: `../../a\\b\u0007${'x'.repeat(300)}` })],
      4,
    );
    expect(ref.fileName).toMatch(/^\.\.\.\.ab/);
    expect(ref.fileName!.length).toBeLessThanOrEqual(180);
  });
});

describe('inBatches', () => {
  it('keeps the order and runs at most the limit at a time', async () => {
    let running = 0;
    let most = 0;
    const out = await inBatches([3, 1, 2, 0], 2, async (n, i) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, n));
      running -= 1;
      return `${i}:${n}`;
    });
    expect(out).toEqual(['0:3', '1:1', '2:2', '3:0']);
    expect(most).toBe(2);
  });

  it('starts nothing more once one has failed', async () => {
    const started: number[] = [];
    const run = inBatches([0, 1, 2, 3, 4], 2, async (n) => {
      started.push(n);
      if (n === 0) throw new Error('store failed');
      await new Promise((resolve) => setTimeout(resolve, 20));
      return n;
    });
    await expect(run).rejects.toThrow('store failed');
    // Let the one already running finish, then look.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(started).toEqual([0, 1]);
  });
});

describe('act complain', () => {
  function photos(count: number) {
    const files = new Map<string, Uint8Array>();
    const refs = Array.from({ length: count }, (_, i) => {
      const bytes = jpeg(i + 1);
      const ref = fileRef(bytes);
      files.set(ref.url, bytes);
      return ref;
    });
    return { refs, fetch: mediaServer(files), files };
  }

  it('records a complaint without photos, asking fc_act_seen first', async () => {
    const db = fakeDb({
      fc_act: { data: { ...recorded, result: { ...recorded.result, photos: 0 } } },
    });
    const response = await call('act', complaint(), db);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      result: { ...recorded.result, photos: 0 },
      url: `${ORIGIN}${recorded.url}`,
    });
    expect(db.rpc.mock.calls.map(([fn]) => fn)).toEqual([
      'fc_link_lookup',
      'fc_act_seen',
      'fc_act',
    ]);
    expect(db.rpc).toHaveBeenCalledWith('fc_act_seen', {
      p_community: COMMUNITY,
      p_membership: MEMBER,
      p_phone: PHONE,
      p_request_id: requestId,
      p_action: 'complain',
    });
    expect(db.rpc).toHaveBeenLastCalledWith('fc_act', {
      p_community: COMMUNITY,
      p_membership: MEMBER,
      p_phone: PHONE,
      p_request_id: requestId,
      p_action: 'complain',
      p_args: {
        area: 'flat',
        category: 'plumbing',
        title: 'Water leaking from the ceiling',
        details: 'Since this morning.',
        photos: [],
      },
    });
  });

  it('fetches each photo, stores it under the request, and records what it stored', async () => {
    const { refs, fetch, files } = photos(2);
    const storage = fakeStorage();
    const db = fakeDb({ fc_act: { data: recorded } });
    const response = await call('act', complaint({ photos: refs }), db, { storage, fetch });
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect([...storage.objects.keys()]).toEqual([pathOf(0), pathOf(1)]);
    expect(storage.upload).toHaveBeenCalledWith(pathOf(0), files.get(refs[0].url), 'image/jpeg');
    const args = db.rpc.mock.calls.at(-1)![1] as { p_args: { photos: unknown[] } };
    expect(args.p_args.photos).toEqual(
      refs.map((ref, i) => ({
        path: pathOf(i),
        mimeType: 'image/jpeg',
        sizeBytes: ref.sizeBytes,
        sha256: ref.sha256,
        fcMediaId: ref.fcMediaId,
      })),
    );
  });

  it('ignores any path the body names: only refs are taken, and what is stored is what is sent', async () => {
    const storage = fakeStorage();
    const db = fakeDb({ fc_act: { data: recorded } });
    const forged = [
      { path: `${COMMUNITY}/complaints/someone-else/0.jpg`, mimeType: 'image/jpeg', sizeBytes: 9 },
    ];
    const response = await call('act', complaint({ photos: forged }), db, { storage });
    expect(response.status).toBe(422);
    expect((await response.json()).error).toBe('invalid');
    expect(db.rpc).not.toHaveBeenCalledWith('fc_act', expect.anything());
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('takes no path from a file reference: what is recorded is where it was stored', async () => {
    const { refs, fetch } = photos(1);
    const storage = fakeStorage();
    const db = fakeDb({ fc_act: { data: recorded } });
    const forged = { ...refs[0], path: `${COMMUNITY}/complaints/someone-else/0.jpg` };
    const response = await call('act', complaint({ photos: [forged] }), db, { storage, fetch });
    expect(response.status).toBe(200);
    const args = db.rpc.mock.calls.at(-1)![1] as { p_args: { photos: { path: string }[] } };
    expect(args.p_args.photos.map((photo) => photo.path)).toEqual([pathOf(0)]);
  });

  it('refuses a field complain does not take, before anything is asked or fetched', async () => {
    const { refs, fetch } = photos(1);
    const db = fakeDb({ fc_act: { data: recorded } });
    const response = await call('act', complaint({ photos: refs, eventId: 'holi' }), db, { fetch });
    expect(response.status).toBe(422);
    expect((await response.json()).message).toContain('eventId');
    expect(fetch).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalledWith('fc_act_seen', expect.anything());
  });

  it('stores under the requestId as fc_act will check it, in lower case', async () => {
    const { refs, fetch } = photos(1);
    const storage = fakeStorage();
    const db = fakeDb({ fc_act: { data: recorded } });
    await call('act', complaint({ requestId: requestId.toUpperCase(), photos: refs }), db, {
      storage,
      fetch,
    });
    expect([...storage.objects.keys()]).toEqual([pathOf(0)]);
    expect(db.rpc).toHaveBeenLastCalledWith(
      'fc_act',
      expect.objectContaining({ p_request_id: requestId }),
    );
  });

  it('answers a request already seen with its first answer, fetching nothing', async () => {
    const { refs, fetch } = photos(2);
    const storage = fakeStorage();
    const db = fakeDb({ fc_act_seen: { data: recorded } });
    const response = await call('act', complaint({ photos: refs }), db, { storage, fetch });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...recorded, url: `${ORIGIN}${recorded.url}` });
    expect(fetch).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalledWith('fc_act', expect.anything());
  });

  it('answers a requestId used for something else with 409, fetching nothing', async () => {
    const { refs, fetch } = photos(1);
    const db = fakeDb({
      fc_act_seen: { error: { code: '23505', message: 'That requestId was already used' } },
    });
    const response = await call('act', complaint({ photos: refs }), db, { fetch });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe('conflict');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('answers a failed fetch with 502 and records nothing, so the same id can be sent again', async () => {
    const { refs } = photos(2);
    const storage = fakeStorage();
    const db = fakeDb({ fc_act: { data: recorded } });
    const response = await call('act', complaint({ photos: refs }), db, {
      storage,
      fetch: mediaServer(),
    });
    expect(response.status).toBe(502);
    const json = await response.json();
    expect(json.error).toBe('file_unavailable');
    expect(json.message).toMatch(/again/);
    expect(db.rpc).not.toHaveBeenCalledWith('fc_act', expect.anything());
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it.each([
    [{ sizeBytes: 10 * 1024 * 1024 + 1 }, 413, 'too_large'],
    [{ url: 'https://evil.test/storage/v1/object/sign/x.jpg?token=t' }, 422, 'file_refused'],
    [{ contentType: 'image/png' }, 415, 'file_type'],
  ])('maps a refused file to its answer: %o', async (overrides, status, code) => {
    const bytes = jpeg();
    const ref = fileRef(bytes, overrides);
    const db = fakeDb({ fc_act: { data: recorded } });
    const response = await call('act', complaint({ photos: [ref] }), db, {
      fetch: mediaServer(new Map([[ref.url, bytes]])),
    });
    expect(response.status).toBe(status);
    expect((await response.json()).error).toBe(code);
    expect(db.rpc).not.toHaveBeenCalledWith('fc_act', expect.anything());
  });

  it('refuses photos when no media origin is configured, but takes a complaint without them', async () => {
    const { refs, fetch } = photos(1);
    const db = fakeDb({ fc_act: { data: recorded } });
    const withPhotos = await call('act', complaint({ photos: refs }), db, { fetch, origins: [] });
    expect(withPhotos.status).toBe(422);
    expect((await withPhotos.json()).error).toBe('file_refused');
    const without = await call('act', complaint(), db, { fetch, origins: [] });
    expect(without.status).toBe(200);
  });

  it('takes at most four photos, refusing more before fetching', async () => {
    const { refs, fetch } = photos(5);
    const response = await call('act', complaint({ photos: refs }), fakeDb(), { fetch });
    expect(response.status).toBe(422);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fetches at most two at a time', async () => {
    const { refs, files } = photos(4);
    let running = 0;
    let most = 0;
    const fetch = vi.fn(async (url: string) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return new Response(files.get(url) as unknown as BodyInit);
    });
    const db = fakeDb({ fc_act: { data: recorded } });
    const response = await call('act', complaint({ photos: refs }), db, {
      fetch: fetch as unknown as ReturnType<typeof mediaServer>,
    });
    expect(response.status).toBe(200);
    expect(most).toBe(2);
  });

  it('counts a photo an earlier attempt stored as stored, by its size', async () => {
    const { refs, fetch, files } = photos(1);
    const storage = fakeStorage({ [pathOf(0)]: files.get(refs[0].url)!.byteLength });
    const db = fakeDb({ fc_act: { data: recorded } });
    const response = await call('act', complaint({ photos: refs }), db, { storage, fetch });
    expect(response.status).toBe(200);
    expect(storage.size).toHaveBeenCalledWith(pathOf(0));
  });

  it('does not record a photo when another file is already at its path', async () => {
    const { refs, fetch } = photos(1);
    const storage = fakeStorage({ [pathOf(0)]: 3 });
    const db = fakeDb({ fc_act: { data: recorded } });
    const response = await call('act', complaint({ photos: refs }), db, { storage, fetch });
    expect(response.status).toBe(500);
    expect(db.rpc).not.toHaveBeenCalledWith('fc_act', expect.anything());
  });

  it('counts a failed upload as stored when the same bytes are already at its path', async () => {
    const { refs, fetch, files } = photos(1);
    const storage = fakeStorage({ [pathOf(0)]: files.get(refs[0].url)!.byteLength });
    storage.upload.mockResolvedValue('failed');
    const db = fakeDb({ fc_act: { data: recorded } });
    const response = await call('act', complaint({ photos: refs }), db, { storage, fetch });
    expect(response.status).toBe(200);
    expect(storage.size).toHaveBeenCalledWith(pathOf(0));
  });

  it('answers 500 for a failed upload with nothing at its path, and stops storing the rest', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { refs, fetch } = photos(4);
    const storage = fakeStorage();
    storage.upload.mockResolvedValueOnce('failed');
    const db = fakeDb({ fc_act: { data: recorded } });
    const response = await call('act', complaint({ photos: refs }), db, { storage, fetch });
    expect(response.status).toBe(500);
    expect(db.rpc).not.toHaveBeenCalledWith('fc_act', expect.anything());
    // Once one has failed, the photos not yet started are left alone.
    expect(storage.upload.mock.calls.length).toBeLessThan(4);
    spy.mockRestore();
  });

  it('removes the stored photos when the complaint is refused (another family’s flat: 404)', async () => {
    const { refs, fetch } = photos(2);
    const storage = fakeStorage();
    const db = fakeDb({ fc_act: { error: { code: 'P0002', message: 'not_found' } } });
    const response = await call(
      'act',
      complaint({ unitId: 'f4000000-0000-4000-8000-000000000002', photos: refs }),
      db,
      { storage, fetch },
    );
    expect(response.status).toBe(404);
    const json = await response.json();
    expect(json.error).toBe('not_found');
    expect(json.message.length).toBeGreaterThan(10);
    expect(storage.remove).toHaveBeenCalledWith([pathOf(0), pathOf(1)]);
    expect(storage.objects.size).toBe(0);
  });

  it('keeps the photos on a conflict or a server error, where they may be the complaint’s', async () => {
    for (const code of ['23505', 'XX000']) {
      const { refs, fetch } = photos(1);
      const storage = fakeStorage();
      const db = fakeDb({ fc_act: { error: { code, message: 'x' } } });
      const response = await call('act', complaint({ photos: refs }), db, { storage, fetch });
      expect(response.status).toBeGreaterThanOrEqual(409);
      expect(storage.remove).not.toHaveBeenCalled();
    }
  });

  it('says "Choose the flat" as 409 not_possible', async () => {
    const db = fakeDb({ fc_act: { error: { code: '55000', message: 'Choose the flat' } } });
    const response = await call('act', complaint(), db);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'not_possible', message: 'Choose the flat' });
  });

  it('posts the contract’s example body and answers the contract’s shape', async () => {
    const bytes = jpeg();
    const ref = fileRef(bytes);
    const body = {
      ref: `m:${MEMBER}`,
      phone: PHONE,
      requestId,
      action: 'complain',
      area: 'common',
      location: 'Lift B, 3rd floor',
      category: 'lift',
      title: 'Lift B stuck between floors',
      details: 'Stuck since 9.',
      photos: [ref],
    };
    const db = fakeDb({
      fc_act: {
        data: {
          ok: true,
          result: {
            id: 'c0000000-0000-4000-8000-000000000012',
            number: 'C-0012',
            status: 'open',
            photos: 1,
          },
          url: '/app/green-valley/complaints/c0000000-0000-4000-8000-000000000012',
        },
      },
    });
    const response = await call('act', body, db, {
      fetch: mediaServer(new Map([[ref.url, bytes]])),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      result: {
        id: 'c0000000-0000-4000-8000-000000000012',
        number: 'C-0012',
        status: 'open',
        photos: 1,
      },
      url: `${ORIGIN}/app/green-valley/complaints/c0000000-0000-4000-8000-000000000012`,
    });
  });
});
