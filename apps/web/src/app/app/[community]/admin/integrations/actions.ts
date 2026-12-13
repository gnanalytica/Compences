'use server';

import { revalidatePath } from 'next/cache';
import { requireCapability } from '@/lib/auth';
import { LINK_MESSAGES, fieldCompanionUrl, linkSociety, unlinkSociety } from '@/lib/fc/link';
import { liveFcLinkStore } from '@/lib/fc/link-store';
import { EMPTY_STATE, type ActionState } from '@/lib/action-state';

/**
 * Linking the society to Field Companion, and ending that link. Committee only
 * (roles:manage): a link lets Field Companion read the society's events,
 * notices and each asking member's own items, so it is the committee's call.
 *
 * The society is always the one in the URL that the signed-in member is on
 * the committee of; nothing in the form can name another. The work is in
 * src/lib/fc/link.ts, where the tests can reach it.
 */

export async function linkFieldCompanion(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const slug = String(formData.get('slug') ?? '');
  const context = await requireCapability(slug, 'roles:manage');

  const result = await linkSociety(
    {
      code: formData.get('code'),
      community: { id: context.community.id, name: context.community.name },
      actor: { membershipId: context.membership.id, userId: context.user.id },
    },
    { baseUrl: fieldCompanionUrl(), store: liveFcLinkStore() },
  );

  if (!result.ok) {
    return result.reason === 'invalid_code'
      ? { fieldErrors: { code: LINK_MESSAGES.invalid_code } }
      : { error: LINK_MESSAGES[result.reason] };
  }

  revalidatePath(`/app/${slug}/admin/integrations`);
  return { ...EMPTY_STATE, success: `Linked to ${result.orgName}.` };
}

export async function unlinkFieldCompanion(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const slug = String(formData.get('slug') ?? '');
  const context = await requireCapability(slug, 'roles:manage');

  const result = await unlinkSociety(
    { communityId: context.community.id, actor: { userId: context.user.id } },
    { baseUrl: fieldCompanionUrl(), store: liveFcLinkStore() },
  );

  revalidatePath(`/app/${slug}/admin/integrations`);
  if (result.status === 'error') return { error: 'Could not unlink, please try again.' };
  if (result.status === 'not_linked') {
    return { error: 'This society is not linked to Field Companion.' };
  }
  return result.fcTold
    ? { ...EMPTY_STATE, success: 'Unlinked. Field Companion no longer reaches this society.' }
    : {
        ...EMPTY_STATE,
        success:
          'Unlinked here. Field Companion could not be told, so it can no longer reach this society, but ask its admin to remove the link on their side too.',
      };
}
