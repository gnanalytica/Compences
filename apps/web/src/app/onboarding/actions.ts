'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  foundSocietyMessage,
  foundSocietySchema,
  isPlausibleInviteCode,
  isRedeemSuccess,
  joinMessage,
  normalizeInviteCode,
  normalizeJoinCode,
  normalizeRole,
  redeemMessage,
  residentPhoneSchema,
  uuid,
} from '@compences/core';
import type { FlatRow } from '@compences/core';
import { getSupabase } from '@/lib/supabase/server';
import { requireCapability, requireUser } from '@/lib/auth';
import { fieldErrors, friendlyDbError, type ActionState } from '@/lib/action-state';
import { insertMissingFlats } from '@/lib/units';
import {
  HANDOVER_MESSAGES,
  askHandover,
  describeHandover,
  finishHandover,
  flatKey,
  flatLabel,
  normaliseHandoverCode,
  propalanceUrl,
  retryCommitMessage,
  type Handover,
} from '@/lib/propalance/handover';

/**
 * Joining a society: one society code for everyone, one request.
 *
 * The code step only looks the code up and lists the society's flats; nothing
 * is filed. The details step then sends name, phone, flat and relation to
 * request_to_join once, which checks the code again under its brute-force
 * throttle. Staff or the committee admit the resident; until then they see
 * nothing but a pending screen.
 */

export type Unit = { id: string; block: string | null; number: string };

export type CodeState = ActionState & {
  code?: string;
  units?: Unit[];
};

export type JoinState = ActionState & {
  /** The code that turned out to be wrong when the request was sent. */
  badCode?: string;
};

/**
 * Checks the society code and lists its flats, without filing anything.
 * society_units returns flat labels only for a valid code, and wrong codes
 * spend the same throttle as joining. A society with no flats listed yet looks
 * the same as a wrong code here, so the details step still opens and the
 * request itself gives the final word.
 */
export async function checkJoinCode(_prev: CodeState, formData: FormData): Promise<CodeState> {
  await requireUser();

  const raw = String(formData.get('join_code') ?? '').trim();
  if (raw.length < 4) {
    return { fieldErrors: { join_code: 'Enter the society code your committee shared' } };
  }
  const code = normalizeJoinCode(raw);

  const supabase = await getSupabase();
  const { data, error } = await supabase.rpc('society_units', { p_join_code: code });
  if (error) {
    return error.code === '54000'
      ? { fieldErrors: { join_code: joinMessage('rate_limited') } }
      : { error: 'We could not check that code. Please try again.' };
  }

  const units = (data ?? []).flatMap((unit) =>
    unit.id && unit.number ? [{ id: unit.id, block: unit.block, number: unit.number }] : [],
  );
  return { code, units };
}

const joinSchema = z.object({
  join_code: z.string().trim().min(4, 'Enter the society code your committee shared'),
  name: z.string().trim().min(2, 'Tell us your name').max(120),
  phone: residentPhoneSchema,
  unit_id: uuid.nullable(),
  // 'other' is someone who works for the society (a supervisor, a manager):
  // they have no flat, and staff decide their role when admitting them.
  relation: z.enum(['owner', 'tenant', 'family', 'other']),
});

/** Files the join request, once, with everything staff need to admit the person. */
export async function submitJoin(_prev: JoinState, formData: FormData): Promise<JoinState> {
  await requireUser();

  const parsed = joinSchema.safeParse({
    join_code: formData.get('join_code'),
    name: formData.get('name'),
    phone: formData.get('phone'),
    unit_id: String(formData.get('unit_id') ?? '') || null,
    relation: formData.get('relation') || 'owner',
  });
  if (!parsed.success) return { fieldErrors: fieldErrors(parsed.error) };
  parsed.data.join_code = normalizeJoinCode(parsed.data.join_code);
  const unitId = parsed.data.relation === 'other' ? null : parsed.data.unit_id;

  const supabase = await getSupabase();
  const { data, error } = await supabase.rpc('request_to_join', {
    p_join_code: parsed.data.join_code,
    p_unit_id: unitId ?? undefined,
    p_name: parsed.data.name,
    p_phone: parsed.data.phone,
    p_relation: parsed.data.relation,
  });
  if (error) return { error: 'We could not send your request. Please try again.' };

  const row = data?.[0];
  if (row?.status === 'already_member') {
    const { data: community } = await supabase
      .from('communities')
      .select('slug')
      .eq('id', row.community_id ?? '')
      .maybeSingle();
    if (community) redirect(`/app/${community.slug}`);
    return { error: joinMessage('already_member') };
  }
  if (!row?.status || row.status === 'not_found') {
    return { badCode: parsed.data.join_code, error: joinMessage('not_found') };
  }
  if (row.status !== 'pending') return { error: joinMessage(row.status) };

  // The pending screen on /onboarding reads the request back from the server.
  redirect('/onboarding');
}

export async function withdrawJoinRequest(formData: FormData): Promise<void> {
  const user = await requireUser();
  const supabase = await getSupabase();
  await supabase
    .from('join_requests')
    .delete()
    .eq('id', String(formData.get('request_id') ?? ''))
    .eq('user_id', user.id)
    .eq('status', 'pending');
  redirect('/onboarding?mode=join');
}

/**
 * Asking Propalance about a code is counted per signed-in person, here,
 * before Propalance is called: Propalance limits by IP, and every Compences
 * request reaches it from the same few server addresses. Ten a minute each.
 * If the count cannot be read the answer is no.
 */
async function mayAskAboutHandover(): Promise<string | null> {
  const supabase = await getSupabase();
  const { data, error } = await supabase.rpc('note_handover_attempt');
  if (error) return 'We could not check the code just now. Please try again in a minute.';
  return data === true ? null : HANDOVER_MESSAGES.rate_limited;
}

/**
 * A builder's handover code, looked at before the society exists. Shows the
 * founder the project, how many flats would come with it and which were left
 * out, and lists the flats so the founder can pick their own; files nothing
 * and uses nothing up. The flats themselves are fetched again when the society
 * is created, so nothing the browser sends back is taken as a flat: the flat
 * the founder picks has to be one of them.
 */
export type HandoverState = ActionState & {
  code?: string;
  preview?: {
    name: string;
    city: string | null;
    address: string | null;
    pincode: string | null;
    flats: number;
    summary: string;
    /** Entries with no flat number, or repeats. */
    skipped: number;
    /** Flats left out because their number is longer than 20 characters. */
    tooLong: { count: number; examples: string[] };
    /** Towers given a shorter name so they fit. */
    renamed: { from: string; to: string }[];
    /** The flats, for the founder to pick theirs: value is flatKey, label flatLabel. */
    flatOptions: { value: string; label: string; tower: string | null }[];
  };
};

export async function checkHandoverCode(
  _prev: HandoverState,
  formData: FormData,
): Promise<HandoverState> {
  await requireUser();

  const refused = await mayAskAboutHandover();
  if (refused) return { error: refused };

  const result = await askHandover(formData.get('handover_code'), { baseUrl: propalanceUrl() });
  if (!result.ok) {
    return result.reason === 'invalid_code' || result.reason === 'not_found'
      ? { fieldErrors: { handover_code: HANDOVER_MESSAGES[result.reason] } }
      : { error: HANDOVER_MESSAGES[result.reason] };
  }

  const { project, flats, skipped, tooLong, renamed } = result.handover;
  if (flats.length === 0) {
    // Nothing would come in, so the code is not used: the builder can fix the
    // list in Propalance and the same code still works.
    return {
      fieldErrors: {
        handover_code:
          'This code brings no flats this app can take. Ask the builder to check the project’s flat list in Propalance; the code stays unused.',
      },
    };
  }
  return {
    code: normaliseHandoverCode(formData.get('handover_code')) ?? undefined,
    preview: {
      name: project.name,
      city: project.city,
      // The locality is how people name the place; the address says it best
      // with the locality in front when both are there.
      address: [project.locality, project.address].filter(Boolean).join(', ') || null,
      pincode: project.pincode,
      flats: flats.length,
      summary: describeHandover(result.handover),
      skipped,
      tooLong,
      renamed: renamed.slice(0, 5),
      flatOptions: flats.map((row) => ({
        value: flatKey(row),
        label: flatLabel(row),
        tower: row.block,
      })),
    },
  };
}

/**
 * Founding a society. The committee member who does this becomes its first
 * committee member and lands on the setup checklist.
 *
 * create_society() decides the web address, the Society ID and the founder,
 * none of which are sent from here: the founder comes from the session, so a
 * forged form cannot put someone else's name on a society, or this account's
 * name on someone else's.
 *
 * With a builder's handover code, the code is checked again first (a society
 * is not made on the strength of a code that has since been used), and the
 * project's flats are added once the society exists. If that last part goes
 * wrong the society stays, and the founder is told what did not happen
 * instead of being sent on as if all was well.
 */
export type CreateSocietyState = ActionState & {
  /**
   * Set when the society exists but the handover did not fully finish.
   * `retry` when sending the commit again could help (retryHandoverCommit).
   */
  created?: { slug: string; note: string; retry: boolean };
};

/**
 * Puts the founder in the flat they picked from the builder's list, once the
 * flats are in: found by its exact tower and number, then set_member_unit,
 * which the founder may call as the society's committee.
 */
async function seatFounder(
  supabase: Awaited<ReturnType<typeof getSupabase>>,
  communityId: string,
  userId: string,
  flat: FlatRow,
): Promise<boolean> {
  let unitQuery = supabase
    .from('units')
    .select('id')
    .eq('community_id', communityId)
    .eq('number', flat.number);
  unitQuery = flat.block ? unitQuery.eq('block', flat.block) : unitQuery.is('block', null);
  const [{ data: unit }, { data: membership }] = await Promise.all([
    unitQuery.limit(1).maybeSingle(),
    supabase
      .from('memberships')
      .select('id')
      .eq('community_id', communityId)
      .eq('user_id', userId)
      .maybeSingle(),
  ]);
  if (!unit || !membership) return false;
  const { data, error } = await supabase.rpc('set_member_unit', {
    p_membership_id: membership.id,
    p_unit_id: unit.id,
  });
  return !error && data === 'ok';
}

export async function createSociety(
  _prev: CreateSocietyState,
  formData: FormData,
): Promise<CreateSocietyState> {
  const user = await requireUser();

  const handoverCode = String(formData.get('handover_code') ?? '').trim();

  const parsed = foundSocietySchema.safeParse({
    name: formData.get('name'),
    city: formData.get('city'),
    address: String(formData.get('address') ?? ''),
    pincode: String(formData.get('pincode') ?? ''),
    phone: formData.get('phone'),
    // With a handover the founder picks their flat from the builder's list
    // (handover_flat) instead of typing one, so a typed label never becomes a
    // second flat beside the builder's.
    flat: handoverCode ? '' : String(formData.get('flat') ?? ''),
  });
  if (!parsed.success) return { fieldErrors: fieldErrors(parsed.error) };

  let handover: Handover | null = null;
  let founderFlat: FlatRow | null = null;
  if (handoverCode) {
    const refused = await mayAskAboutHandover();
    if (refused) return { error: refused };
    const preview = await askHandover(handoverCode, { baseUrl: propalanceUrl() });
    if (!preview.ok) return { error: HANDOVER_MESSAGES[preview.reason] };
    handover = preview.handover;
    if (handover.flats.length === 0) {
      return {
        error:
          'This code brings no flats this app can take, so it was not used. Ask the builder to check the project’s flat list in Propalance.',
      };
    }

    const picked = String(formData.get('handover_flat') ?? '');
    if (picked) {
      founderFlat = handover.flats.find((row) => flatKey(row) === picked) ?? null;
      if (!founderFlat) {
        return {
          fieldErrors: { handover_flat: 'Pick your flat from the builder’s list, or none.' },
        };
      }
    }
  }

  const supabase = await getSupabase();
  const { data, error } = await supabase.rpc('create_society', {
    p_name: parsed.data.name,
    p_city: parsed.data.city,
    p_address: parsed.data.address,
    p_pincode: parsed.data.pincode,
    p_phone: parsed.data.phone,
    p_flat: handover ? undefined : parsed.data.flat,
  });
  if (error) return { error: friendlyDbError(error) };

  const row = data?.[0];
  if (row?.status !== 'ok' || !row.slug) {
    // A name the database turned down belongs on the name field, not in a
    // banner the founder has to map back to an input themselves.
    if (row?.status === 'invalid_name' || row?.status === 'no_slug_free') {
      return { fieldErrors: { name: foundSocietyMessage(row.status) } };
    }
    if (row?.status === 'invalid_phone') {
      return { fieldErrors: { phone: foundSocietyMessage(row.status) } };
    }
    if (row?.status === 'invalid_flat') {
      return { fieldErrors: { flat: foundSocietyMessage(row.status) } };
    }
    return { error: foundSocietyMessage(row?.status ?? '') };
  }

  if (handover && row.community_id) {
    const communityId = row.community_id;
    const finished = await finishHandover(
      { code: handoverCode, handover, communityId, societyName: parsed.data.name, founderFlat },
      {
        baseUrl: propalanceUrl(),
        // The founder is now the committee, so their own session may add
        // flats, exactly as Admin → Flats does, and seat a member in one.
        insertFlats: (rows) => insertMissingFlats(supabase, communityId, rows),
        seatFounder: (flat) => seatFounder(supabase, communityId, user.id, flat),
      },
    );
    if (!finished.ok) {
      return { created: { slug: row.slug, note: finished.message, retry: finished.retry } };
    }
  }

  // The welcome card on the society's home page takes it from here.
  redirect(`/app/${row.slug}`);
}

/**
 * Sends the handover's commit again, when it did not go through the first
 * time (Propalance busy or out of reach). The committee of the society in the
 * URL only; the society the code is marked as used by is always that one,
 * never one named in the form. Counted like any other ask.
 */
export async function retryHandoverCommit(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const slug = String(formData.get('slug') ?? '');
  const context = await requireCapability(slug, 'roles:manage');

  const refused = await mayAskAboutHandover();
  if (refused) return { error: refused };

  const result = await askHandover(
    formData.get('handover_code'),
    { baseUrl: propalanceUrl() },
    { communityId: context.community.id, societyName: context.community.name },
  );
  const failed = retryCommitMessage(result);
  if (failed) return { error: failed };
  redirect(`/app/${slug}`);
}

/**
 * The other way in: a per-flat invite code, already approved.
 *
 * The society code asks; this one admits. A committee member mints a code
 * against a flat and the person who redeems it is seated immediately — same
 * role, same flat, no waiting screen. So the preview step matters more than it
 * does for a society code: it shows which society, which role and which flat
 * before anybody commits, because redeeming is not a request that somebody
 * will look over afterwards.
 */
export type InviteState = ActionState & {
  code?: string;
  preview?: {
    communityName: string;
    communitySlug: string;
    role: string;
    unitLabel: string | null;
    expiresAt: string | null;
  };
};

/** Looks the code up and says what it is for. Files nothing. */
export async function checkInviteCode(
  _prev: InviteState,
  formData: FormData,
): Promise<InviteState> {
  await requireUser();

  const raw = String(formData.get('invite_code') ?? '').trim();
  const code = normalizeInviteCode(raw);
  if (!isPlausibleInviteCode(code)) {
    return { fieldErrors: { invite_code: 'Enter the invite code your committee sent you' } };
  }

  const supabase = await getSupabase();
  const { data, error } = await supabase.rpc('preview_invite_code', { p_code: code });
  if (error) return { error: 'We could not check that code. Please try again.' };

  const row = data?.[0];
  // preview and redeem share one vocabulary of statuses, and one set of
  // sentences for them, so the two steps cannot describe the same code
  // differently.
  if (!row || row.status !== 'ok') {
    return { code, fieldErrors: { invite_code: redeemMessage(row?.status ?? 'not_found') } };
  }

  return {
    code,
    preview: {
      communityName: row.community_name ?? 'your society',
      communitySlug: row.community_slug ?? '',
      role: normalizeRole(row.role) ?? 'resident',
      unitLabel: row.unit_label,
      expiresAt: row.expires_at,
    },
  };
}

/**
 * Redeems the code and drops the member inside their society.
 *
 * `already_member` is a success: somebody who taps an old link twice should
 * land on their society rather than read an error about it.
 */
export async function redeemInvite(_prev: InviteState, formData: FormData): Promise<InviteState> {
  await requireUser();

  const code = normalizeInviteCode(String(formData.get('invite_code') ?? ''));
  if (!isPlausibleInviteCode(code)) {
    return { fieldErrors: { invite_code: 'Enter the invite code your committee sent you' } };
  }

  const supabase = await getSupabase();
  const { data, error } = await supabase.rpc('redeem_invite_code', {
    p_code: code,
    p_channel: 'web',
  });
  if (error) return { error: friendlyDbError(error) };

  const row = data?.[0];
  // A null status is not a success; the generated types allow one, the
  // function never returns one, and guessing either way is how a failed
  // redemption would read as a join.
  if (!row || !isRedeemSuccess(row.status ?? '')) {
    return { code, fieldErrors: { invite_code: redeemMessage(row?.status ?? 'not_found') } };
  }

  redirect(row.community_slug ? `/app/${row.community_slug}` : '/onboarding');
}
