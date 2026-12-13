import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  FC_WINDOW_SECONDS,
  fcSignature,
  fcSignatureMatches,
  fcSignedHeaders,
  readFcHeaders,
} from '@/lib/fc/signing';

const SECRET = 'a'.repeat(32) + '0123456789abcdef'.repeat(2);
const LINK = '6f1c2b8e-3d4a-4f5b-9c6d-7e8f9a0b1c2d';
const NOW = 1_800_000_000_000;
const TS = Math.floor(NOW / 1000);

const headersFor = (values: Record<string, string>) => new Headers(values);

describe('Field Companion request signing', () => {
  it('is HMAC-SHA256 over "<timestamp>." and the raw body, keyed by the secret as text', () => {
    const body = '{"phone":"+15555550101"}';
    const expected = createHmac('sha256', SECRET).update(`${TS}.${body}`).digest('hex');
    expect(fcSignature(SECRET, TS, body)).toBe(`sha256=${expected}`);
  });

  it('does not hex-decode the secret first', () => {
    const body = '{}';
    const hexKeyed = createHmac('sha256', Buffer.from(SECRET, 'hex'))
      .update(`${TS}.${body}`)
      .digest('hex');
    expect(fcSignature(SECRET, TS, body)).not.toBe(`sha256=${hexKeyed}`);
  });

  it('signs bytes and the same text identically', () => {
    const body = '{"name":"Holi — रंग"}';
    expect(fcSignature(SECRET, TS, new TextEncoder().encode(body))).toBe(
      fcSignature(SECRET, TS, body),
    );
  });

  it('builds the three headers for an outgoing request', () => {
    const headers = fcSignedHeaders(LINK, SECRET, '{}', NOW);
    expect(headers['x-cp-link']).toBe(LINK);
    expect(headers['x-cp-timestamp']).toBe(String(TS));
    expect(headers['x-cp-signature']).toBe(fcSignature(SECRET, TS, '{}'));
    expect(headers['content-type']).toBe('application/json');
  });
});

describe('reading the headers of an incoming request', () => {
  const good = () => fcSignedHeaders(LINK, SECRET, '{}', NOW);

  it('accepts a well-formed, fresh set', () => {
    expect(readFcHeaders(headersFor(good()), NOW)).toEqual({
      linkId: LINK,
      timestamp: String(TS),
      signature: good()['x-cp-signature'],
    });
  });

  it.each(['x-cp-link', 'x-cp-timestamp', 'x-cp-signature'])('refuses without %s', (name) => {
    const headers = good();
    delete headers[name];
    expect(readFcHeaders(headersFor(headers), NOW)).toBeNull();
  });

  it('refuses a link that is not a uuid', () => {
    expect(readFcHeaders(headersFor({ ...good(), 'x-cp-link': 'abc' }), NOW)).toBeNull();
  });

  it('refuses a signature that is not sha256=<64 hex>', () => {
    expect(readFcHeaders(headersFor({ ...good(), 'x-cp-signature': 'deadbeef' }), NOW)).toBeNull();
  });

  it('refuses a timestamp that is not whole seconds', () => {
    expect(readFcHeaders(headersFor({ ...good(), 'x-cp-timestamp': '1.5' }), NOW)).toBeNull();
  });

  it(`allows ${FC_WINDOW_SECONDS} seconds of skew either way, and no more`, () => {
    const at = (offset: number) =>
      readFcHeaders(headersFor({ ...good(), 'x-cp-timestamp': String(TS + offset) }), NOW);
    expect(at(FC_WINDOW_SECONDS)).not.toBeNull();
    expect(at(-FC_WINDOW_SECONDS)).not.toBeNull();
    expect(at(FC_WINDOW_SECONDS + 1)).toBeNull();
    expect(at(-FC_WINDOW_SECONDS - 1)).toBeNull();
  });
});

describe('checking a signature', () => {
  const body = '{"phone":"+15555550101"}';
  const signature = fcSignature(SECRET, TS, body);

  it('matches the right body, timestamp and secret', () => {
    expect(fcSignatureMatches(SECRET, String(TS), body, signature)).toBe(true);
  });

  it('fails if any of them changes', () => {
    expect(fcSignatureMatches(SECRET, String(TS), body + ' ', signature)).toBe(false);
    expect(fcSignatureMatches(SECRET, String(TS + 1), body, signature)).toBe(false);
    expect(fcSignatureMatches('b'.repeat(64), String(TS), body, signature)).toBe(false);
  });

  it('fails rather than throws on a signature of the wrong length', () => {
    expect(fcSignatureMatches(SECRET, String(TS), body, 'sha256=00')).toBe(false);
  });
});
