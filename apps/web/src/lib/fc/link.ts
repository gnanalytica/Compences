import { isRedirect, serviceUrl } from '@/lib/outbound';
import { fcSignedHeaders } from './signing';

/**
 * Linking a society to Field Companion, from the committee's side (contract
 * v1, section 1).
 *
 * A Field Companion admin makes a one-time code (CP-XXXX-XXXX). A committee
 * member types it into Admin → Integrations, and Compences redeems it:
 *
 *   POST {FIELD_COMPANION_URL}/webhooks/compences/link   unsigned; the code
 *        {code, communityId, communityName}              is the credential
 *     → {linkId, orgName, secret}
 *
 * From then on both sides sign with that secret (signing.ts). Unlinking ends
 * the link here first, then tells Field Companion with a signed POST to
 * /webhooks/compences/unlink: a committee that wants out is never kept in by a
 * server it cannot reach.
 *
 * Both calls go to an https address only and follow no redirect
 * (lib/outbound.ts).
 *
 * Everything that touches the network or the database comes in through
 * `FcLinkDeps`, so the tests drive both with fakes. Nothing here logs a code
 * or a secret; failures log a status at most.
 */

export const FC_LINK_PATH = '/webhooks/compences/link';
export const FC_UNLINK_PATH = '/webhooks/compences/unlink';

/** How long a call to Field Companion may take before we give up on it. */
export const FC_CALL_TIMEOUT_MS = 10_000;

/** What Field Companion may answer before we stop reading. */
const ANSWER_LIMIT = 16 * 1024;

/** Crockford base32: no I, L, O or U. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE = new RegExp(`^[${ALPHABET}]{8}$`);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET = /^[0-9a-f]{64}$/;

/**
 * Where Field Companion lives, or null when this deployment is not set up to
 * link. Only an https address counts (http only on this machine); a trailing
 * slash is dropped.
 */
export function fieldCompanionUrl(env: Record<string, string | undefined> = process.env) {
  return serviceUrl(env.FIELD_COMPANION_URL);
}

/**
 * A typed code in its one written form, `CP-XXXX-XXXX`, or null when it cannot
 * be a code. Case, spaces and dashes do not matter, the CP prefix is optional,
 * and O, I and L are read as 0, 1 and 1, exactly as Field Companion reads it.
 * The prefix comes off by length first, because a code may itself start "CP".
 */
export function normaliseFcLinkCode(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 64) return null;
  let text = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (text.length === 10 && text.startsWith('CP')) text = text.slice(2);
  text = text.replace(/O/g, '0').replace(/[IL]/g, '1');
  if (!CODE.test(text)) return null;
  return `CP-${text.slice(0, 4)}-${text.slice(4)}`;
}

export type FcLinkAnswer = { linkId: string; orgName: string; secret: string };

/**
 * Field Companion's answer to a redeemed code, if it has exactly the shape the
 * database will accept: a uuid, a 64-hex secret and an organisation name
 * (shortened to 200 characters). Anything else is treated as no answer at all.
 */
export function readLinkAnswer(json: unknown): FcLinkAnswer | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const { linkId, orgName, secret } = json as Record<string, unknown>;
  if (typeof linkId !== 'string' || !UUID.test(linkId)) return null;
  if (typeof secret !== 'string' || !SECRET.test(secret)) return null;
  if (typeof orgName !== 'string') return null;
  // Field Companion has made its side of the link by now, so a name too long
  // for fc_links is shortened rather than turned down.
  const name = orgName.replace(/\s+/g, ' ').trim().slice(0, 200).trim();
  if (!name) return null;
  return { linkId: linkId.toLowerCase(), orgName: name, secret };
}

/** Reads a JSON answer up to the cap, or null for anything else. */
async function readJson(response: Response): Promise<unknown> {
  try {
    const text = await response.text();
    return text.length > ANSWER_LIMIT ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

export type FcFetch = (url: string, init: RequestInit) => Promise<Response>;

export type LinkFailure =
  | 'unavailable' // no FIELD_COMPANION_URL here
  | 'invalid_code' // not the shape of a code
  | 'already_linked' // this society already has a live link here
  | 'store_error' // the link here could not be read, so nothing was sent
  | 'not_found' // unknown, used or expired code
  | 'rate_limited'
  | 'unreachable' // could not connect, a redirect, or a refusal before anything was made
  | 'linked_in_fc' // Field Companion holds a live link for this society or that organisation
  | 'answer_lost' // the code went out and no usable answer came back: it may be linked there
  | 'not_saved' // Field Companion said yes, we could not store it, and it was told to undo it
  | 'not_saved_kept_there'; // as not_saved, but the undo did not reach Field Companion

/** Where a Field Companion admin ends a link on their side. */
const FC_UNLINK_THERE =
  'A Field Companion admin needs to unlink it in Field Companion → Settings → Compences, then make a new code for you to enter here.';

/** What the committee is told, one sentence per way a link can fail. */
export const LINK_MESSAGES: Record<LinkFailure, string> = {
  unavailable: 'Linking to Field Companion is not available here yet.',
  invalid_code: 'Enter the code exactly as Field Companion shows it, like CP-7KQ2-M9XD.',
  already_linked: 'This society is already linked to Field Companion. Unlink it first.',
  store_error: 'We could not check this society’s link just now. Please try again.',
  not_found: 'That code is not valid any more. Ask your Field Companion admin for a new one.',
  rate_limited: 'Too many tries. Wait a minute and try again.',
  unreachable: 'Field Companion did not answer. Please try again in a minute.',
  linked_in_fc: `Field Companion already holds a link for this society, or for that organisation. ${FC_UNLINK_THERE}`,
  answer_lost: `Field Companion did not answer in time, so it may already hold a link for this society. ${FC_UNLINK_THERE}`,
  not_saved:
    'Field Companion accepted the code but we could not save the link. Ask your Field Companion admin for a new code and try again.',
  not_saved_kept_there: `Field Companion accepted the code but we could not save the link, and could not undo it there. ${FC_UNLINK_THERE}`,
};

export type LiveFcLink = { id: string; fcLinkId: string; orgName: string };

/** The database side of a link, kept behind a port so tests can fake it. */
export type FcLinkStore = {
  /** The society's live link, null when it has none, 'error' when it could not be read. */
  liveLink(communityId: string): Promise<LiveFcLink | null | 'error'>;
  /** The secret a live link signs with, or null (none, or not readable). */
  secretFor(fcLinkId: string): Promise<string | null>;
  /** Saves a new link; returns its row id, or null when the database refused. */
  store(input: {
    communityId: string;
    actorMembershipId: string;
    fcLinkId: string;
    orgName: string;
    secret: string;
  }): Promise<string | null>;
  /** Ends the link and destroys its secret. */
  revoke(fcLinkId: string): Promise<'revoked' | 'not_linked' | 'error'>;
  /** One row in audit_logs. Never fails the action it records. */
  audit(entry: {
    communityId: string;
    actorUserId: string;
    action: 'fc_link.linked' | 'fc_link.unlinked';
    entityId: string;
    metadata: Record<string, string | boolean>;
  }): Promise<void>;
};

export type FcLinkDeps = {
  baseUrl: string | null;
  store: FcLinkStore;
  fetch?: FcFetch;
  now?: () => number;
};

const timeout = () => AbortSignal.timeout(FC_CALL_TIMEOUT_MS);

/** A fetch that gave up waiting, as opposed to one that never connected. */
const timedOut = (error: unknown) =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

/**
 * Calls the unsigned link webhook and reads its answer.
 *
 * Field Companion uses the code and makes its side of the link before it
 * answers. So when the code went out and no usable answer came back (a
 * timeout, or a 200 we cannot read), it may hold a link we never stored, and
 * the committee is told how to clear it there instead of being told to retry a
 * code that is now used. A 409 means the same: this society has no live link
 * here (that was checked first), so the one Field Companion holds is not ours.
 */
async function redeem(
  deps: FcLinkDeps & { baseUrl: string },
  body: { code: string; communityId: string; communityName: string },
): Promise<FcLinkAnswer | LinkFailure> {
  const send = deps.fetch ?? fetch;
  let response: Response;
  try {
    response = await send(`${deps.baseUrl}${FC_LINK_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      redirect: 'manual',
      signal: timeout(),
    });
  } catch (error) {
    if (timedOut(error)) {
      console.error('[fc-link] link call timed out');
      return 'answer_lost';
    }
    console.error('[fc-link] link call failed to connect');
    return 'unreachable';
  }
  if (isRedirect(response)) {
    console.error('[fc-link] link call was redirected', response.status);
    return 'unreachable';
  }
  if (response.status === 404) return 'not_found';
  if (response.status === 409) return 'linked_in_fc';
  if (response.status === 429) return 'rate_limited';
  if (response.status !== 200) {
    console.error('[fc-link] link call answered', response.status);
    return 'unreachable';
  }
  const answer = readLinkAnswer(await readJson(response));
  if (!answer) {
    console.error('[fc-link] link answer had the wrong shape');
    return 'answer_lost';
  }
  return answer;
}

/**
 * Tells Field Companion a link has ended, signed with that link's secret.
 * True only when it said so; never throws.
 */
export async function tellFcUnlinked(
  deps: Pick<FcLinkDeps, 'fetch' | 'now'> & { baseUrl: string },
  link: { fcLinkId: string; secret: string },
): Promise<boolean> {
  const send = deps.fetch ?? fetch;
  // Serialised once: the signature covers these exact bytes.
  const body = JSON.stringify({});
  try {
    const response = await send(`${deps.baseUrl}${FC_UNLINK_PATH}`, {
      method: 'POST',
      headers: fcSignedHeaders(link.fcLinkId, link.secret, body, deps.now?.() ?? Date.now()),
      body,
      cache: 'no-store',
      redirect: 'manual',
      signal: timeout(),
    });
    if (isRedirect(response) || response.status !== 200) {
      console.error('[fc-link] unlink call answered', response.status);
      return false;
    }
    const answer = (await readJson(response)) as { unlinked?: unknown } | null;
    return answer?.unlinked === true;
  } catch {
    console.error('[fc-link] unlink call failed to connect');
    return false;
  }
}

export type LinkSocietyInput = {
  code: unknown;
  community: { id: string; name: string };
  actor: { membershipId: string; userId: string };
};

export type LinkSocietyResult = { ok: true; orgName: string } | { ok: false; reason: LinkFailure };

/**
 * Redeems a code for this society and stores the link.
 *
 * Field Companion uses the code and makes its side of the link before we have
 * stored anything, so the cheap refusals (no URL, a malformed code, a society
 * already linked, a link we cannot read) happen first, and no code is spent on
 * any of them. If storing then fails, Field Companion is told to unlink again
 * with the secret it just gave us; otherwise it would hold a live link whose
 * secret nobody has.
 */
export async function linkSociety(
  input: LinkSocietyInput,
  deps: FcLinkDeps,
): Promise<LinkSocietyResult> {
  const { baseUrl } = deps;
  if (!baseUrl) return { ok: false, reason: 'unavailable' };
  const code = normaliseFcLinkCode(input.code);
  if (!code) return { ok: false, reason: 'invalid_code' };
  const live = await deps.store.liveLink(input.community.id);
  if (live === 'error') return { ok: false, reason: 'store_error' };
  if (live) return { ok: false, reason: 'already_linked' };

  const answer = await redeem(
    { ...deps, baseUrl },
    { code, communityId: input.community.id, communityName: input.community.name },
  );
  if (typeof answer === 'string') return { ok: false, reason: answer };

  const rowId = await deps.store.store({
    communityId: input.community.id,
    actorMembershipId: input.actor.membershipId,
    fcLinkId: answer.linkId,
    orgName: answer.orgName,
    secret: answer.secret,
  });
  if (!rowId) {
    const undone = await tellFcUnlinked(
      { ...deps, baseUrl },
      { fcLinkId: answer.linkId, secret: answer.secret },
    );
    return { ok: false, reason: undone ? 'not_saved' : 'not_saved_kept_there' };
  }

  await deps.store.audit({
    communityId: input.community.id,
    actorUserId: input.actor.userId,
    action: 'fc_link.linked',
    entityId: rowId,
    metadata: { fc_link_id: answer.linkId, fc_org_name: answer.orgName },
  });
  return { ok: true, orgName: answer.orgName };
}

export type UnlinkSocietyResult =
  /** The link has ended here; `fcTold` says whether Field Companion confirmed it too. */
  | { status: 'unlinked'; fcTold: boolean }
  /** There was no live link to end. */
  | { status: 'not_linked' }
  /** The link could not be read or ended; it may still be live. Nothing was sent. */
  | { status: 'error' };

/**
 * Ends this society's link: here first, then tells Field Companion (signed)
 * when it can. The secret is read before the link ends, since ending it
 * destroys the secret and the call to Field Companion is signed with it. The
 * side that guards this society's data never waits on Field Companion, and a
 * failure to end it here is reported as one, never as "not linked". The link
 * is found by the society, never by an id from the form.
 */
export async function unlinkSociety(
  input: { communityId: string; actor: { userId: string } },
  deps: FcLinkDeps,
): Promise<UnlinkSocietyResult> {
  const link = await deps.store.liveLink(input.communityId);
  if (link === 'error') return { status: 'error' };
  if (!link) return { status: 'not_linked' };

  const secret = deps.baseUrl ? await deps.store.secretFor(link.fcLinkId) : null;

  const revoked = await deps.store.revoke(link.fcLinkId);
  if (revoked !== 'revoked') return { status: revoked };

  const fcTold =
    deps.baseUrl && secret
      ? await tellFcUnlinked(
          { ...deps, baseUrl: deps.baseUrl },
          { fcLinkId: link.fcLinkId, secret },
        )
      : false;

  await deps.store.audit({
    communityId: input.communityId,
    actorUserId: input.actor.userId,
    action: 'fc_link.unlinked',
    entityId: link.id,
    metadata: { fc_link_id: link.fcLinkId, fc_org_name: link.orgName, fc_told: fcTold },
  });
  return { status: 'unlinked', fcTold };
}
