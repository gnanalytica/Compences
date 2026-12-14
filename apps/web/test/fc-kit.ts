import { createHash } from 'node:crypto';
import { vi } from 'vitest';
import type { FcDb, FcFiles, FcStorage } from '@/lib/fc/handler';
import { fcHandler, type FcRouteName } from '@/lib/fc/routes';
import { fcSignedHeaders } from '@/lib/fc/signing';

/**
 * What the complaint and task tests share: a signed call to one /api/fc
 * route against a fake database, fake storage and a fake Field Companion
 * media server. Phones are from the 555-01xx range, reserved for fiction.
 */

export const SECRET = 'c'.repeat(64);
export const LINK = '6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d';
export const COMMUNITY = '0b6c4c1e-1111-4a2b-8c3d-4e5f6a7b8c9d';
export const MEMBER = '9a8b7c6d-2222-4e1f-8a2b-3c4d5e6f7a8b';
export const PHONE = '+15555550101';
export const ORIGIN = 'https://compences.test';
export const MEDIA = 'https://fcref.supabase.co';
export const NOW = 1_800_000_000_000;

export const member = { ref: `m:${MEMBER}`, phone: PHONE };

export type Answer = { data?: unknown; error?: { code?: string; message?: string } | null };

/** The link lookup answers for LINK; every other function answers from `answers`. */
export function fakeDb(
  answers: Record<string, Answer | ((args: Record<string, unknown>) => Answer)> = {},
) {
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    if (fn === 'fc_link_lookup') {
      return {
        data: [{ community_id: COMMUNITY, community_slug: 'green-valley', secret: SECRET }],
        error: null,
      };
    }
    const entry = answers[fn];
    const answer = typeof entry === 'function' ? entry(args) : (entry ?? {});
    return { data: answer.data ?? null, error: answer.error ?? null };
  });
  return { rpc } satisfies FcDb;
}

/** A bucket in memory, with every call recorded. */
export function fakeStorage(initial: Record<string, number> = {}) {
  const objects = new Map<string, Uint8Array | number>(Object.entries(initial));
  const storage = {
    objects,
    upload: vi.fn<FcStorage['upload']>(async (path, bytes) => {
      if (objects.has(path)) return 'exists';
      objects.set(path, bytes);
      return 'stored';
    }),
    size: vi.fn<FcStorage['size']>(async (path) => {
      const object = objects.get(path);
      if (object === undefined) return null;
      return typeof object === 'number' ? object : object.byteLength;
    }),
    remove: vi.fn<FcStorage['remove']>(async (paths) => {
      for (const path of paths) objects.delete(path);
    }),
  };
  return storage;
}

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** A tiny JPEG-looking file: the magic bytes, then some padding. */
export function jpeg(seed = 1, length = 64): Uint8Array {
  const bytes = new Uint8Array(length).fill(seed);
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  return bytes;
}

let media = 0;

/** A FileRef for `bytes`, served by the fake media server at a signed path. */
export function fileRef(bytes: Uint8Array, overrides: Record<string, unknown> = {}) {
  media += 1;
  const id = `0193b0a2-0000-4000-8000-${String(media).padStart(12, '0')}`;
  return {
    fcMediaId: id,
    url: `${MEDIA}/storage/v1/object/sign/field-companion/org/${id}.jpg?token=secret-token-${media}`,
    expiresAt: new Date(NOW + 600_000).toISOString(),
    contentType: 'image/jpeg',
    sizeBytes: bytes.byteLength,
    sha256: sha256(bytes),
    fileName: 'Leak.jpg',
    ...overrides,
  };
}

/** A media server that serves `files` by URL, and 404 for anything else. */
export function mediaServer(files: Map<string, Uint8Array> = new Map()) {
  return vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
    const bytes = files.get(String(url));
    return bytes
      ? new Response(bytes as unknown as BodyInit, { status: 200 })
      : new Response('no', { status: 404 });
  });
}

export function call(
  route: FcRouteName,
  body: unknown,
  db = fakeDb(),
  options: {
    storage?: ReturnType<typeof fakeStorage>;
    fetch?: ReturnType<typeof mediaServer>;
    origins?: string[];
  } = {},
) {
  const text = JSON.stringify(body);
  const files: FcFiles = {
    storage: () => options.storage ?? fakeStorage(),
    fetchImpl: (options.fetch ?? mediaServer()) as unknown as typeof fetch,
    origins: () => options.origins ?? [MEDIA],
  };
  const handler = fcHandler(route, {
    db: () => db,
    files: () => files,
    now: () => NOW,
    origin: () => ORIGIN,
  });
  return handler(
    new Request(`http://localhost/api/fc/${route}`, {
      method: 'POST',
      headers: fcSignedHeaders(LINK, SECRET, text, NOW),
      body: text,
    }),
  );
}
