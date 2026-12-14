import type { Json } from '@compences/supabase';
import { fcSignatureMatches, readFcHeaders } from './signing';

/**
 * The one way into /api/fc/*: Field Companion calling on behalf of somebody
 * writing to it on WhatsApp.
 *
 * Every request is checked in the same order, and every way of failing the
 * check is the same 401, so a caller learns nothing from which step it failed:
 *
 *   1. the x-cp-* headers are present, well formed and within five minutes
 *   2. the body is within the cap
 *   3. the link is live, and its secret signs these exact bytes
 *
 * The one other answer at step 3 is a 503 when the link could not be looked
 * up at all (the database did not answer). That says nothing about whether a
 * link exists, and Field Companion retries a 5xx, where a 401 would tell a
 * resident they are not allowed.
 *
 * Only then is the body parsed. The society every query runs against is the
 * one the link belongs to; nothing in the body can name another. Routes that
 * act for a member pass the member's ref and phone to SQL, which re-checks
 * both, and the role, on every call.
 *
 * Nothing here logs a phone number or a message: error codes only.
 */

/** 1 MB, per contract v1. */
export const FC_BODY_LIMIT = 1024 * 1024;

/** The slice of the Supabase client these routes use. */
export type FcDb = {
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;
};

export type FcLink = { linkId: string; communityId: string; communitySlug: string };

/**
 * Where files Field Companion sends are kept: the service role's own storage,
 * one bucket. Each call says what happened instead of throwing.
 */
export type FcStorage = {
  /** 'exists' when the path already holds an object (never overwritten). */
  upload: (
    path: string,
    bytes: Uint8Array,
    contentType: string,
  ) => Promise<'stored' | 'exists' | 'failed'>;
  /** The stored object's size, or null when there is none. */
  size: (path: string) => Promise<number | null>;
  /** Best effort; a failure leaves a stray file, never an error. */
  remove: (paths: string[]) => Promise<void>;
};

/** What a route needs to take files from Field Companion. */
export type FcFiles = {
  storage: (bucket: string) => FcStorage;
  fetchImpl?: typeof fetch;
  /** FIELD_COMPANION_MEDIA_ORIGINS. */
  origins: () => string[];
};

export type FcContext = {
  db: FcDb;
  link: FcLink;
  body: Record<string, unknown>;
  /** Present when the route was given file access (only act needs it). */
  files?: FcFiles;
  now?: number;
};

/** Thrown by a route for an answer other than 200. */
export class FcError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

export type FcDeps = {
  db: () => FcDb;
  files?: () => FcFiles;
  now?: () => number;
  /** The site origin links are built on. */
  origin?: () => string;
};

const NO_STORE = { 'cache-control': 'no-store' };

export const fcJson = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: NO_STORE });

const unauthorized = () => fcJson({ error: 'unauthorized' }, 401);

/**
 * The live link a request names; null when there is none (or it has ended),
 * 'error' when the lookup itself failed.
 */
async function findLink(
  db: FcDb,
  linkId: string,
): Promise<(FcLink & { secret: string }) | null | 'error'> {
  try {
    const { data, error } = await db.rpc('fc_link_lookup', { p_fc_link: linkId });
    if (error) {
      console.error('[fc] link lookup failed', error.code);
      return 'error';
    }
    const row = Array.isArray(data) ? data[0] : null;
    if (!row?.community_id || !row?.secret || !row?.community_slug) return null;
    return {
      linkId,
      communityId: String(row.community_id),
      communitySlug: String(row.community_slug),
      secret: String(row.secret),
    };
  } catch {
    console.error('[fc] link lookup threw');
    return 'error';
  }
}

/** Reads the body as bytes, or null if it is over the cap. */
async function readBody(request: Request): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > FC_BODY_LIMIT) return null;
  const bytes = new Uint8Array(await request.arrayBuffer());
  return bytes.byteLength > FC_BODY_LIMIT ? null : bytes;
}

/**
 * Maps a Postgres error raised by the fc_* functions onto an answer. The SQL
 * picks the code; this only translates it.
 */
export function fcErrorFromDb(error: { code?: string; message?: string }): FcError {
  const code = error.code ?? '';
  const message = error.message ?? '';
  if (code === '42501') return new FcError(403, 'not_allowed', message);
  if (code === 'P0002') return new FcError(404, 'not_found', message);
  if (code === '55000') return new FcError(409, 'not_possible', message);
  if (code === '23505') return new FcError(409, 'conflict', message);
  if (code.startsWith('22') || code === '23514') return new FcError(422, 'invalid', message);
  console.error('[fc] query failed', code);
  return new FcError(500, 'server_error', 'Something went wrong');
}

/** Calls one fc_* function, throwing an FcError if it refuses. */
export async function fcCall(db: FcDb, fn: string, args: Record<string, unknown>): Promise<Json> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw fcErrorFromDb(error);
  return data as Json;
}

/**
 * Turns the app paths the SQL returns (`url`, `appUrl`, starting with "/")
 * into absolute links on the site's origin.
 */
export function absolutize<T>(value: T, origin: string): T {
  const base = origin.replace(/\/+$/, '');
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object') {
      return Object.fromEntries(
        Object.entries(node).map(([key, child]) => [
          key,
          (key === 'url' || key === 'appUrl') && typeof child === 'string' && child.startsWith('/')
            ? `${base}${child}`
            : walk(child),
        ]),
      );
    }
    return node;
  };
  return walk(value) as T;
}

export const siteOrigin = () => process.env.NEXT_PUBLIC_SITE_URL || 'https://compences.com';

/**
 * Wraps a route: verification, parsing, error mapping. `run` returns the JSON
 * to send, with app paths in it; they leave as absolute links.
 */
export function fcRoute(
  run: (context: FcContext) => Promise<unknown>,
  deps: FcDeps,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const now = deps.now?.() ?? Date.now();
    const headers = readFcHeaders(request.headers, now);
    if (!headers) return unauthorized();

    const bytes = await readBody(request);
    if (!bytes) return fcJson({ error: 'too_large' }, 413);

    const db = deps.db();
    const link = await findLink(db, headers.linkId);
    if (link === 'error') return fcJson({ error: 'server_error' }, 503);
    if (!link || !fcSignatureMatches(link.secret, headers.timestamp, bytes, headers.signature)) {
      return unauthorized();
    }

    let body: unknown;
    try {
      body = bytes.byteLength ? JSON.parse(new TextDecoder().decode(bytes)) : {};
    } catch {
      return fcJson({ error: 'invalid', message: 'The body is not JSON' }, 400);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return fcJson({ error: 'invalid', message: 'The body must be a JSON object' }, 400);
    }

    try {
      const { secret: _secret, ...publicLink } = link;
      const result = await run({
        db,
        link: publicLink,
        body: body as Record<string, unknown>,
        files: deps.files?.(),
        now,
      });
      return fcJson(absolutize(result, (deps.origin ?? siteOrigin)()));
    } catch (error) {
      if (error instanceof FcError) {
        // A refusal of the person is exactly {error:"not_allowed"}; the act
        // route adds a message of its own when the refusal is about the act.
        return fcJson(
          error.message && error.message !== error.code
            ? { error: error.code, message: error.message }
            : { error: error.code },
          error.status,
        );
      }
      console.error('[fc] route failed');
      return fcJson({ error: 'server_error' }, 500);
    }
  };
}
