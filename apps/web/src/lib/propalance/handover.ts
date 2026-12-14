import type { FlatRow } from '@compences/core';
import { isRedirect, serviceUrl } from '@/lib/outbound';

/**
 * Setting a society up from a builder's handover code (contract v1, section 5,
 * Compences side).
 *
 * A builder using Propalance makes a one-time code (HO-XXXX-XXXX) for a
 * project and gives it to whoever founds the society here. Compences asks
 * Propalance, unsigned; the code is the credential:
 *
 *   POST {PROPALANCE_URL}/api/compences/handover  {code}
 *     → {project: {name, city, locality, address, pincode},
 *        flats: [{block, number, unitId?}]}
 *
 * unitId is Propalance's own id for the unit. When it is there, the flat keeps
 * it (units.propalance_unit_id), so Field Companion can match the flat to
 * Propalance's unit by id (POST /api/fc/flats). Older answers without it are
 * read exactly as before.
 *
 * That is a preview and uses nothing up. Once the society exists and its flats
 * are in, the same call with {code, commit: true, communityId, societyName}
 * marks the code used by that society. No buyer, phone or amount ever comes
 * across: only the project and its flats.
 *
 * Nothing here logs a code; failures log a status or a count at most. Calls
 * go to an https address only and follow no redirect (lib/outbound.ts).
 */

export const HANDOVER_PATH = '/api/compences/handover';

/** The most flats one handover may carry, as in Admin → Flats. */
export const MAX_HANDOVER_FLATS = 5000;

/**
 * Longest tower and flat labels taken from a handover, the same as Admin →
 * Flats allows (unitSchema, createUnitSchema), so a handed-over flat can be
 * edited there later. Longer ones are left out, and the founder is told.
 */
export const MAX_TOWER_LENGTH = 20;
export const MAX_FLAT_LENGTH = 20;

/** How many of the flats left out for length the preview names. */
const TOO_LONG_EXAMPLES = 3;

const CALL_TIMEOUT_MS = 10_000;

/** A handover answer is at most 5000 short flats; anything far past it is not one. */
const ANSWER_LIMIT = 1024 * 1024;

/** A Propalance unit id: any uuid. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Crockford base32: no I, L, O or U. */
const CROCKFORD = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/**
 * Where Propalance lives, or null when this deployment does not offer
 * handovers (the field is hidden then). Only an https address counts (http
 * only on this machine).
 */
export function propalanceUrl(env: Record<string, string | undefined> = process.env) {
  return serviceUrl(env.PROPALANCE_URL);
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
  /** Entries in the answer with no flat number, or repeating one already read. */
  skipped: number;
  /** Flats left out because their number is longer than Admin → Flats allows. */
  tooLong: { count: number; examples: string[] };
  /** Towers whose name was longer than Admin → Flats allows, and the shorter name used. */
  renamed: { from: string; to: string }[];
  /** Distinct towers among `flats`; 0 when the project has none. */
  towers: number;
};

/**
 * One flat as a single value, the same for the preview's list and for the
 * flat the founder picks from it: tower and number, as the flats store them.
 */
export const flatKey = (row: Pick<FlatRow, 'block' | 'number'>) =>
  `${row.block ?? ''}|${row.number}`;

/** A flat as the founder reads it: "TOWER A 703", or just "703". */
export const flatLabel = (row: Pick<FlatRow, 'block' | 'number'>) =>
  row.block ? `${row.block} ${row.number}` : row.number;

const line = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : null;
};

/**
 * Long tower names, upper-cased, mapped to a name Admin → Flats takes, so
 * their flats still come in. The start of the name is kept with its last word
 * when that is short ("PRESTIGE LAKESIDE HABITAT TOWER 12" → "PRESTIGE
 * LAKESIDE 12"); otherwise, or when that name is taken, a number tells towers
 * apart ("… 1", "… 2"). A shortened name never takes another tower's name.
 */
export function shortTowerNames(flats: unknown[]): Map<string, string> {
  const names = new Set<string>();
  for (const flat of flats) {
    const f = (flat && typeof flat === 'object' ? flat : {}) as Record<string, unknown>;
    if (typeof f.block === 'string') names.add(f.block.replace(/\s+/g, ' ').trim().toUpperCase());
  }
  const taken = new Set([...names].filter((name) => name.length <= MAX_TOWER_LENGTH));
  const fit = (name: string, tail: string) =>
    `${name.slice(0, MAX_TOWER_LENGTH - tail.length - 1).trimEnd()} ${tail}`;
  const short = new Map<string, string>();
  let n = 0;
  for (const name of [...names].filter((name) => name.length > MAX_TOWER_LENGTH).sort()) {
    const last = name.split(' ').pop() ?? '';
    let candidate = last.length <= 6 && name.includes(' ') ? fit(name, last) : '';
    while (!candidate || taken.has(candidate)) candidate = fit(name, String(++n));
    taken.add(candidate);
    short.set(name, candidate);
  }
  return short;
}

/**
 * Propalance's answer as flats this society can take, or null when it is not
 * a handover at all (no project name, flats not a list, or more than 5,000 of
 * them). Each flat is read the way a pasted list is: the tower in capitals,
 * the number as written. A flat with no number, or a repeat of one already
 * read, is counted in `skipped`; one whose number is longer than Admin →
 * Flats takes is counted, with a few examples, in `tooLong`. Neither is added.
 * A tower name too long for Admin → Flats is shortened (see shortTowerNames)
 * and listed in `renamed`, so its flats still come in.
 *
 * A flat whose entry carries Propalance's `unitId` (a uuid) keeps it as
 * `propalance_unit_id`; the key is left off a flat without one, so an older
 * answer reads exactly as before. An id that is not a uuid, or that an
 * earlier flat already took, is dropped and the flat still comes in: one
 * society holds each id once.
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
  const unitIds = new Set<string>();
  const shortTowers = shortTowerNames(flats);
  let skipped = 0;
  const tooLong = { count: 0, examples: [] as string[] };
  for (const flat of flats) {
    const f = (flat && typeof flat === 'object' ? flat : {}) as Record<string, unknown>;
    const number = typeof f.number === 'string' ? f.number.replace(/\s+/g, ' ').trim() : '';
    const written = typeof f.block === 'string' ? f.block.replace(/\s+/g, ' ').trim() : '';
    const tower = shortTowers.get(written.toUpperCase()) ?? written;
    const block = tower ? tower.toUpperCase() : null;
    const key = `${block ?? ''}|${number.toUpperCase()}`;
    if (!number || seen.has(key)) {
      skipped += 1;
      continue;
    }
    if (number.length > MAX_FLAT_LENGTH) {
      tooLong.count += 1;
      if (tooLong.examples.length < TOO_LONG_EXAMPLES) {
        // Shortened for the preview line; the flat itself is left out whole.
        tooLong.examples.push(flatLabel({ block, number }).slice(0, 80));
      }
      seen.add(key);
      continue;
    }
    seen.add(key);
    const row: FlatRow = { block, number, floor: null, bedrooms: null, area_sqft: null };
    const unitId = typeof f.unitId === 'string' ? f.unitId.trim().toLowerCase() : '';
    if (UUID.test(unitId) && !unitIds.has(unitId)) {
      unitIds.add(unitId);
      row.propalance_unit_id = unitId;
    }
    rows.push(row);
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
    tooLong,
    renamed: [...shortTowers].map(([from, to]) => ({ from, to })),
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
      redirect: 'manual',
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch {
    console.error('[handover] call failed to connect');
    return { ok: false, reason: 'unreachable' };
  }
  if (isRedirect(response)) {
    console.error('[handover] call was redirected', response.status);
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

/** What the founder is told when the commit did not go through, by why. */
function commitMessage(reason: HandoverFailure, added: number): string {
  const flats = `${added} flat${added === 1 ? '' : 's'}`;
  if (reason === 'not_found') {
    return `Your society is set up with ${flats} from the handover, but your builder’s system now says the code is not valid: it may have expired, or been used already, perhaps by an earlier try from this society. Ask your builder to check that the handover shows your society.`;
  }
  return `Your society is set up with ${flats} from the handover, but we could not tell your builder’s system that the code was used. Try again below; until then the code still looks unused on their side.`;
}

export type FinishResult =
  | { ok: true; added: number }
  | {
      ok: false;
      step: 'flats' | 'seat' | 'commit';
      added: number;
      message: string;
      /** Whether sending the commit again could help. */
      retry: boolean;
    };

/**
 * After the society exists: its flats go in through the same path as Admin →
 * Flats, the founder is seated in the flat they picked from the builder's
 * list, then Propalance is told the code was used by this society.
 *
 * Any step failing leaves the society as it is; the founder is told what did
 * not happen. If the flats could not all be added the code is not used up.
 * If the founder could not be seated, the commit still goes. If the commit
 * fails for a reason a retry could fix, the founder is offered one
 * (retryHandoverCommit). Only counts are logged, never the code.
 */
export async function finishHandover(
  input: {
    code: string;
    handover: Handover;
    communityId: string;
    societyName: string;
    /** The founder's own flat, one of `handover.flats`, or null. */
    founderFlat: FlatRow | null;
  },
  deps: HandoverDeps & {
    insertFlats: (
      rows: FlatRow[],
    ) => Promise<{ error: string } | { added: number; skipped: number }>;
    /** Seats the founder in one of the flats just added; true when done. */
    seatFounder: (flat: FlatRow) => Promise<boolean>;
  },
): Promise<FinishResult> {
  const inserted = await deps.insertFlats(input.handover.flats);
  if ('error' in inserted) {
    console.error('[handover] flats not added', { flats: input.handover.flats.length });
    return {
      ok: false,
      step: 'flats',
      added: 0,
      retry: false,
      message:
        'Your society is set up, but its flats could not all be added from the handover code. Check them, and add any that are missing, in Society settings → Flats.',
    };
  }

  const seated = input.founderFlat ? await deps.seatFounder(input.founderFlat) : true;
  if (!seated) console.error('[handover] founder not seated');
  const seatNote = seated
    ? ''
    : ' We could not put you in your own flat; set it from your name on the People page.';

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
      retry: committed.reason !== 'not_found' && committed.reason !== 'invalid_code',
      message: commitMessage(committed.reason, inserted.added) + seatNote,
    };
  }
  if (!seated) {
    return {
      ok: false,
      step: 'seat',
      added: inserted.added,
      retry: false,
      message: `Your society is set up with ${inserted.added} flat${
        inserted.added === 1 ? '' : 's'
      } from the handover.${seatNote}`,
    };
  }
  return { ok: true, added: inserted.added };
}

/** The sentence shown after a retried commit fails, or null when it went through. */
export function retryCommitMessage(result: HandoverResult): string | null {
  if (result.ok) return null;
  if (result.reason === 'not_found') {
    return 'Your builder’s system says the code is not valid any more: it may have expired, or this society’s earlier try may already have used it. Ask your builder to check that the handover shows your society.';
  }
  return HANDOVER_MESSAGES[result.reason];
}
