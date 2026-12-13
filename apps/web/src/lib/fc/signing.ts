import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Signing between Compences and Field Companion, the same in both directions
 * (contract v1, section 2):
 *
 *   x-cp-link       the link's id (a uuid Field Companion issued)
 *   x-cp-timestamp  unix seconds
 *   x-cp-signature  sha256=<hex HMAC-SHA256(secret, `${timestamp}.` + raw body)>
 *
 * The key is the 64-hex secret used as UTF-8 text, not hex-decoded. The
 * signature covers the exact bytes sent, so it is checked before the body is
 * parsed: re-serialising parsed JSON would change whitespace and key order.
 */

export const FC_HEADERS = {
  link: 'x-cp-link',
  timestamp: 'x-cp-timestamp',
  signature: 'x-cp-signature',
} as const;

/** How far a request's timestamp may be from our clock, either way. */
export const FC_WINDOW_SECONDS = 300;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIMESTAMP = /^[0-9]{1,12}$/;
const SIGNATURE = /^sha256=[0-9a-f]{64}$/;

const toBytes = (body: Uint8Array | string): Uint8Array =>
  typeof body === 'string' ? new TextEncoder().encode(body) : body;

/** The `x-cp-signature` value for a body sent at `timestamp`. */
export function fcSignature(secret: string, timestamp: number | string, body: Uint8Array | string) {
  const hmac = createHmac('sha256', Buffer.from(secret, 'utf8'));
  hmac.update(`${timestamp}.`);
  hmac.update(toBytes(body));
  return `sha256=${hmac.digest('hex')}`;
}

/** The three headers for an outgoing signed request. */
export function fcSignedHeaders(
  linkId: string,
  secret: string,
  body: Uint8Array | string,
  now: number = Date.now(),
): Record<string, string> {
  const timestamp = Math.floor(now / 1000);
  return {
    'content-type': 'application/json',
    [FC_HEADERS.link]: linkId,
    [FC_HEADERS.timestamp]: String(timestamp),
    [FC_HEADERS.signature]: fcSignature(secret, timestamp, body),
  };
}

/**
 * The headers of an incoming request, if they are all present, well formed
 * and fresh. Checked before anything touches the database, so junk costs
 * nothing but a regex.
 */
export function readFcHeaders(
  headers: Headers,
  now: number = Date.now(),
): { linkId: string; timestamp: string; signature: string } | null {
  const linkId = headers.get(FC_HEADERS.link)?.trim() ?? '';
  const timestamp = headers.get(FC_HEADERS.timestamp)?.trim() ?? '';
  const signature = headers.get(FC_HEADERS.signature)?.trim().toLowerCase() ?? '';
  if (!UUID.test(linkId) || !TIMESTAMP.test(timestamp) || !SIGNATURE.test(signature)) return null;
  if (Math.abs(Math.floor(now / 1000) - Number(timestamp)) > FC_WINDOW_SECONDS) return null;
  return { linkId: linkId.toLowerCase(), timestamp, signature };
}

/** Whether `signature` is right for this body, compared in constant time. */
export function fcSignatureMatches(
  secret: string,
  timestamp: string,
  body: Uint8Array | string,
  signature: string,
): boolean {
  const expected = Buffer.from(fcSignature(secret, timestamp, body));
  const given = Buffer.from(signature);
  // timingSafeEqual throws on different lengths; both are sha256= plus 64 hex
  // once readFcHeaders has passed, so a length check leaks nothing.
  return expected.length === given.length && timingSafeEqual(expected, given);
}
