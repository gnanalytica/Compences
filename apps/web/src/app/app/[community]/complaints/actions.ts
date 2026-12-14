'use server';

import { revalidatePath } from 'next/cache';
import { uuid } from '@compences/core';
import { requireCommunity } from '@/lib/auth';
import { getSupabase } from '@/lib/supabase/server';
import { EMPTY_STATE, friendlyDbError, type ActionState } from '@/lib/action-state';

/**
 * Whoever raised a complaint may close it: it was fixed, or it no longer
 * matters. set_complaint_status() checks that it is theirs (staff and the
 * committee may set any status, from Manage → Complaints) and writes the
 * timeline.
 */
export async function closeComplaint(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const slug = String(formData.get('slug') ?? '');
  await requireCommunity(slug);

  const complaintId = uuid.safeParse(formData.get('complaint_id'));
  if (!complaintId.success) return { error: 'That complaint no longer exists.' };
  const note = String(formData.get('note') ?? '').trim();

  const supabase = await getSupabase();
  const { error } = await supabase.rpc('set_complaint_status', {
    p_complaint: complaintId.data,
    p_status: 'closed',
    p_note: note ? note.slice(0, 1000) : undefined,
  });
  if (error) return { error: friendlyDbError(error) };

  revalidatePath(`/app/${slug}/complaints`, 'layout');
  return { ...EMPTY_STATE, success: 'Closed.' };
}
