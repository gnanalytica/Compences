import type { FlatRow } from '@compences/core';

/**
 * Setting a society up from a builder's handover code (contract v1, section 5,
 * Compences side).
 *
 * A builder using Propalance makes a one-time code (HO-XXXX-XXXX) for a
 * project and gives it to whoever founds the society here. Compences asks
 * Propalance, unsigned; the code is the credential:
 *
 *   POST {PROPALANCE_URL}/api/compences/handover  {code}
 *     → {project: {name, city, locality, address, pincode}, flats: [{block, number}]}
 *
 * That is a preview and uses nothing up. Once the society exists and its flats
 * are in, the same call with {code, commit: true, communityId, societyName}
 * marks the code used by that society. No buyer, phone or amount ever comes
 * across: only the project and its flats.
 *
 * Nothing here logs a code; failures log a status or a count at most.
 */

export const HANDOVER_PATH = '/api/compences/handover';

/** The most flats one handover may carry, as in Admin → Flats. */
export const MAX_HANDOVER_FLATS = 5000;

/** Longest tower and flat labels taken from a handover; longer ones are left out. */
export const MAX_TOWER_LENGTH = 60;
export const MAX_FLAT_LENGTH = 20;

const CALL_TIMEOUT_MS = 10_000;

/** A handover answer is at most 5000 short flats; anything far past it is not one. */
const ANSWER_LIMIT = 1024 * 1024;

/** Crockford base32: no I, L, O or U. */
const CROCKFORD = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/**
 * Where Propalance lives, or null when this deployment does not offer
 * handovers (the field is hidden then). Only http(s) origins count.
 */
export function propalanceUrl(env: Record<string, string | undefined> = process.env) {
  const raw = env.PROPALANCE_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return raw.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/**
 * A typed code in its one written form, `HO-XXXX-XXXX`, or null when it
 * cannot be a code. Read exactly as Propalance reads it: case, spaces and
 * dashes do not matter, the HO prefix is optional (and taken off by length
 * before O becomes 0, since a code may itself start H0), O is 0, I and L are 1.
 */
export function normaliseHandoverCode(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 64) return null;
  let text = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (text.length === 10 && (text.startsWith('HO') || text.startsWith('H0'))) text = text.slice(2);
  text = text.replace(/O/g, '0').replace(/[IL]/g, '1');
  if (!CROCKFORD.test(text)) return null;
  return `HO-${text.slice(0, 4)}-${text.slice(4)}`;
}

export type HandoverProject = {
  name: string;
  city: string | null;
  locality: string | null;
  address: string | null;
  pincode: string | null;
};

export type Handover = {
  project: HandoverProject;
  /** Ready for units: tower upper-cased like a pasted list, each flat once. */
  flats: FlatRow[];
  /** Flats in the answer that could not be used (blank, too long, repeated). */
  skipped: number;
  /** Distinct towers among `flats`; 0 when the project has none. */
  towers: number;
};

const line = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : null;
};

/**
 * Propalance's answer as flats this society can take, or null when it is not
 * a handover at all (no project name, flats not a list, or more than 5,000 of
 * them). Each flat is read the way a pasted list is: the tower in capitals,
 * the number as written. A flat with no number, a label too long to be one,
 * or a repeat of a flat already read is counted in `skipped`, not added.
 */
export function readHandover(json: unknown): Handover | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const { project, flats } = json as { project?: unknown; flats?: unknown };
  if (!project || typeof project !== 'object' || Array.isArray(project)) return null;
  const p = project as Record<string, unknown>;
  const name = line(p.name, 120);
  if (!name || !Array.isArray(flats) || flats.length > MAX_HANDOVER_FLATS) return null;

  const rows: FlatRow[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const flat of flats) {
    const f = (flat && typeof flat === 'object' ? flat : {}) as Record<string, unknown>;
    const number = typeof f.number === 'string' ? f.number.trim() : '';
    const tower = typeof f.block === 'string' ? f.block.replace(/\s+/g, ' ').trim() : '';
    const block = tower ? tower.toUpperCase() : null;
    const key = `${block ?? ''}|${number.toUpperCase()}`;
    if (
      !number ||
      number.length > MAX_FLAT_LENGTH ||
      tower.length > MAX_TOWER_LENGTH ||
      seen.has(key)
    ) {
      skipped += 1;
      continue;
    }
    seen.add(key);
    rows.push({ block, number, floor: null, bedrooms: null, area_sqft: null });
  }

  return {
    project: {
      name,
      city: line(p.city, 80),
      locality: line(p.locality, 120),
      address: line(p.address, 300),
      pincode: line(p.pincode, 6),
    },
    flats: rows,
    skipped,
    towers: new Set(rows.flatMap((row) => (row.block ? [row.block] : []))).size,
  };
}

export type HandoverFailure =
  | 'unavailable' // no PROPALANCE_URL here
  | 'invalid_code' // not the shape of a code
  | 'not_found' // unknown, expired or used
  | 'rate_limited'
  | 'unreachable'; // network, timeout, or an answer we cannot use

/** What the founder is told, one sentence per way a code can fail. */
export const HANDOVER_MESSAGES: Record<HandoverFailure, string> = {
  unavailable: 'Builder handover codes are not available here.',
  invalid_code: 'Enter the code exactly as your builder gave it, like HO-7KQ2-M9XD.',
  not_found:
    'That code is not valid. It may have expired or been used already; ask your builder for a new one.',
  rate_limited: 'Too many tries. Wait a minute and try again.',
  unreachable: 'We could not reach your builder’s system. Try again, or set up without the code.',
};

export type HandoverFetch = (url: string, init: RequestInit) => Promise<Response>;

export type HandoverResult =
  { ok: true; handover: Handover } | { ok: false; reason: HandoverFailure };

export type HandoverDeps = { baseUrl: string | null; fetch?: HandoverFetch };

/**
 * Asks Propalance about a code. Without `commit` it is a preview and uses
 * nothing up; with it, the code is marked used by that society.
 */
export async function askHandover(
  rawCode: unknown,
  deps: HandoverDeps,
  commit?: { communityId: string; societyName: string },
): Promise<HandoverResult> {
  if (!deps.baseUrl) return { ok: false, reason: 'unavailable' };
  const code = normaliseHandoverCode(rawCode);
  if (!code) return { ok: false, reason: 'invalid_code' };

  const body = commit
    ? {
        code,
        commit: true,
        communityId: commit.communityId,
        societyName: commit.societyName.trim().slice(0, 120),
      }
    : { code };

  const send = deps.fetch ?? fetch;
  let response: Response;
  try {
    response = await send(`${deps.baseUrl}${HANDOVER_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch {
    console.error('[handover] call failed to connect');
    return { ok: false, reason: 'unreachable' };
  }
  if (response.status === 404) return { ok: false, reason: 'not_found' };
  if (response.status === 429) return { ok: false, reason: 'rate_limited' };
  if (response.status !== 200) {
    console.error('[handover] call answered', response.status);
    return { ok: false, reason: 'unreachable' };
  }

  let json: unknown = null;
  try {
    const text = await response.text();
    json = text.length > ANSWER_LIMIT ? null : JSON.parse(text);
  } catch {
    json = null;
  }
  const handover = readHandover(json);
  if (!handover) {
    console.error('[handover] answer had the wrong shape');
    return { ok: false, reason: 'unreachable' };
  }
  return { ok: true, handover };
}

/** "120 flats in 3 towers", or "12 flats": the count the founder confirms. */
export function describeHandover(handover: Handover): string {
  const flats = `${handover.flats.length} flat${handover.flats.length === 1 ? '' : 's'}`;
  return handover.towers > 1 ? `${flats} in ${handover.towers} towers` : flats;
}

export type FinishResult =
  | { ok: true; added: number }
  | { ok: false; step: 'flats' | 'commit'; added: number; message: string };

/**
 * After the society exists: its flats go in through the same path as Admin →
 * Flats, then Propalance is told the code was used by this society.
 *
 * Either step failing leaves the society as it is; the founder is told what
 * did not happen. If the flats could not all be added the code is not used up.
 * If the commit fails, the code may still look unused on the builder's side,
 * and only a count is logged, never the code.
 */
export async function finishHandover(
  input: { code: string; handover: Handover; communityId: string; societyName: string },
  deps: HandoverDeps & {
    insertFlats: (
      rows: FlatRow[],
    ) => Promise<{ error: string } | { added: number; skipped: number }>;
  },
): Promise<FinishResult> {
  const inserted = await deps.insertFlats(input.handover.flats);
  if ('error' in inserted) {
    console.error('[handover] flats not added', { flats: input.handover.flats.length });
    return {
      ok: false,
      step: 'flats',
      added: 0,
      message:
        'Your society is set up, but its flats could not all be added from the handover code. Check them, and add any that are missing, in Society settings → Flats.',
    };
  }

  const committed = await askHandover(input.code, deps, {
    communityId: input.communityId,
    societyName: input.societyName,
  });
  if (!committed.ok) {
    console.error('[handover] commit failed', {
      reason: committed.reason,
      flats: inserted.added,
    });
    return {
      ok: false,
      step: 'commit',
      added: inserted.added,
      message: `Your society is set up with ${inserted.added} flat${
        inserted.added === 1 ? '' : 's'
      } from the handover, but we could not tell your builder’s system that the code was used. The builder may need to use the code again, or make a new one, to close the handover on their side.`,
    };
  }
  return { ok: true, added: inserted.added };
}
