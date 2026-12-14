import { createHash } from 'node:crypto';
import { FcError } from './handler';

/**
 * Files from Field Companion (suite contract §9.1). A file never travels in
 * the signed body: Field Companion signs a short-lived download link to the
 * object in its own private bucket, and sends that link with the file's exact
 * size and sha256. The signature covers the size and the hash, so the bytes
 * fetched here are the bytes Field Companion meant, even though the link
 * itself is a bearer link.
 *
 * Nothing here logs the link, the bytes or the file name: only the file's
 * fcMediaId and why it was refused.
 */

/** One file, as Field Companion sends it. */
export type FileRef = {
  fcMediaId: string;
  url: string;
  expiresAt: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  fileName: string | null;
};

export type FileFailure =
  'file_refused' | 'file_unavailable' | 'too_large' | 'file_mismatch' | 'file_type';

/** How each failure is answered (§9.1). Only file_unavailable is worth retrying. */
export const FILE_FAILURE_STATUS: Record<FileFailure, number> = {
  file_unavailable: 502,
  file_refused: 422,
  too_large: 413,
  file_type: 415,
  file_mismatch: 422,
};

export type FetchedFile = { bytes: Uint8Array; contentType: string; ext: string };

export type FetchFcFileOptions = {
  /** FIELD_COMPANION_MEDIA_ORIGINS, as origins. */
  allowedOrigins: readonly string[];
  maxBytes: number;
  /** The content types this route takes, e.g. ['image/jpeg', 'image/png']. */
  types: readonly string[];
  now?: number;
  fetchImpl?: typeof fetch;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const SIGNED_PREFIX = '/storage/v1/object/sign/';
const FETCH_TIMEOUT_MS = 20_000;
/** A link must still have this long to run when the fetch starts. */
const EXPIRY_MARGIN_MS = 5_000;

const EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** The origins in FIELD_COMPANION_MEDIA_ORIGINS, comma-separated; bad entries are skipped. */
export function mediaOrigins(value = process.env.FIELD_COMPANION_MEDIA_ORIGINS): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => {
      try {
        const url = new URL(entry.trim());
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
      } catch {
        return null;
      }
    })
    .filter((origin): origin is string => Boolean(origin));
}

/** A file name for display only: at most 180 characters, no slashes or control characters. */
export function cleanFileName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value
    .replace(/[/\\\u0000-\u001f]/g, '')
    .slice(0, 180)
    .trim();
  return clean || null;
}

const invalid = (message: string) => new FcError(422, 'invalid', message);

/**
 * The FileRefs in a body, at most `max` of them. A missing or null list is no
 * files; anything that is not a FileRef is refused before anything is fetched.
 */
export function parseFileRefs(value: unknown, max: number, label = 'photos'): FileRef[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalid(`${label} must be a list`);
  if (value.length > max) throw invalid(`At most ${max} ${label}`);
  return value.map((item) => {
    const ref = (item ?? {}) as Record<string, unknown>;
    const { fcMediaId, url, expiresAt, contentType, sizeBytes, sha256 } = ref;
    if (
      typeof fcMediaId !== 'string' ||
      !UUID.test(fcMediaId) ||
      typeof url !== 'string' ||
      url.length > 4096 ||
      typeof expiresAt !== 'string' ||
      Number.isNaN(Date.parse(expiresAt)) ||
      typeof contentType !== 'string' ||
      contentType.length > 100 ||
      typeof sizeBytes !== 'number' ||
      !Number.isSafeInteger(sizeBytes) ||
      sizeBytes < 1 ||
      typeof sha256 !== 'string' ||
      !SHA256.test(sha256)
    ) {
      throw invalid(`Each of the ${label} must be a file reference`);
    }
    return {
      fcMediaId: fcMediaId.toLowerCase(),
      url,
      expiresAt,
      contentType: contentType.toLowerCase(),
      sizeBytes,
      sha256,
      fileName: cleanFileName(ref.fileName),
    };
  });
}

/** The content type the first bytes say, among those this repo takes from Field Companion. */
export function sniff(bytes: Uint8Array): string | null {
  const starts = (...signature: number[]) => signature.every((byte, i) => bytes[i] === byte);
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (
    starts(0x52, 0x49, 0x46, 0x46) &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/**
 * The body, read until `cap` bytes. Returns null as soon as it runs past the
 * cap, without reading the rest.
 */
async function readCapped(response: Response, cap: number): Promise<Uint8Array | null> {
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

class FileRefused extends Error {
  constructor(readonly code: FileFailure) {
    super(code);
  }
}

/**
 * Fetches one file Field Companion offered, and checks it is exactly the file
 * it said: from its media origin, still valid, within the size, the same
 * length and hash, and of a type this route takes and Field Companion named.
 */
export async function fetchFcFile(
  ref: FileRef,
  options: FetchFcFileOptions,
): Promise<FetchedFile | { failure: FileFailure }> {
  try {
    return await fetchChecked(ref, options);
  } catch (error) {
    const code = error instanceof FileRefused ? error.code : 'file_unavailable';
    console.warn('[fc] file not taken', ref.fcMediaId, code);
    return { failure: code };
  }
}

async function fetchChecked(ref: FileRef, options: FetchFcFileOptions): Promise<FetchedFile> {
  const now = options.now ?? Date.now();

  let url: URL;
  try {
    url = new URL(ref.url);
  } catch {
    throw new FileRefused('file_refused');
  }
  const allowed = options.allowedOrigins.find((origin) => origin === url.origin);
  // https only, unless the allowed origin is itself http (local development).
  if (
    !allowed ||
    (url.protocol !== 'https:' && !allowed.startsWith('http:')) ||
    !url.pathname.startsWith(SIGNED_PREFIX) ||
    url.username ||
    url.password
  ) {
    throw new FileRefused('file_refused');
  }
  if (!(Date.parse(ref.expiresAt) > now + EXPIRY_MARGIN_MS)) {
    throw new FileRefused('file_unavailable');
  }
  if (ref.sizeBytes > options.maxBytes) throw new FileRefused('too_large');

  const response = await (options.fetchImpl ?? fetch)(url.toString(), {
    redirect: 'manual',
    cache: 'no-store',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    throw new FileRefused('file_unavailable');
  }

  const bytes = await readCapped(response, ref.sizeBytes);
  if (!bytes || bytes.byteLength !== ref.sizeBytes) throw new FileRefused('file_mismatch');
  if (createHash('sha256').update(bytes).digest('hex') !== ref.sha256) {
    throw new FileRefused('file_mismatch');
  }

  const type = sniff(bytes);
  if (!type || !options.types.includes(type) || type !== ref.contentType) {
    throw new FileRefused('file_type');
  }
  return { bytes, contentType: type, ext: EXT[type] ?? 'bin' };
}

/**
 * Runs `work` over `items`, at most `limit` at a time, keeping their order.
 * Once one throws, no further item is started (those already running finish)
 * and the first error is thrown.
 */
export async function inBatches<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  let failed = false;
  const run = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await work(items[index], index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}
