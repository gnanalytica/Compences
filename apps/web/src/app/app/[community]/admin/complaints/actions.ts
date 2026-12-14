'use server';

import { revalidatePath } from 'next/cache';
import { uuid } from '@compences/core';
import { requireCapability } from '@/lib/auth';
import { getSupabase } from '@/lib/supabase/server';
import { EMPTY_STATE, friendlyDbError, type ActionState } from '@/lib/action-state';
import { COMPLAINT_STATUSES, type ComplaintStatus } from '../../complaints/complaint-bits';

/**
 * Staff and the committee work a complaint: give it to somebody, move it on.
 * The page's gate is the first check and assign_complaint() /
 * set_complaint_status() the second; each writes a line on the complaint's
 * timeline, and neither does anything when nothing changes.
 */

const NO_COMPLAINT = 'That complaint no longer exists.';

export async function assignComplaint(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const slug = String(formData.get('slug') ?? '');
  await requireCapability(slug, 'events:manage');

  const complaintId = uuid.safeParse(formData.get('complaint_id'));
  if (!complaintId.success) return { error: NO_COMPLAINT };
  const raw = String(formData.get('assignee') ?? '');
  const assignee = raw ? uuid.safeParse(raw) : null;
  if (assignee && !assignee.success) return { error: 'Choose somebody from the list.' };

  const supabase = await getSupabase();
  const { error } = await supabase.rpc('assign_complaint', {
    p_complaint: complaintId.data,
    // null hands it back to nobody.
    p_assignee: (assignee?.data ?? null) as string,
  });
  if (error) return { error: friendlyDbError(error) };

  revalidatePath(`/app/${slug}`, 'layout');
  return { ...EMPTY_STATE, success: assignee ? 'Assigned.' : 'Nobody has it now.' };
}

export async function setComplaintStatus(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const slug = String(formData.get('slug') ?? '');
  await requireCapability(slug, 'events:manage');

  const complaintId = uuid.safeParse(formData.get('complaint_id'));
  if (!complaintId.success) return { error: NO_COMPLAINT };
  const status = String(formData.get('status') ?? '') as ComplaintStatus;
  if (!COMPLAINT_STATUSES.includes(status)) return { error: 'Choose a status.' };
  const note = String(formData.get('note') ?? '').trim();

  const supabase = await getSupabase();
  const { error } = await supabase.rpc('set_complaint_status', {
    p_complaint: complaintId.data,
    p_status: status,
    p_note: note ? note.slice(0, 1000) : undefined,
  });
  if (error) return { error: friendlyDbError(error) };

  revalidatePath(`/app/${slug}`, 'layout');
  return { ...EMPTY_STATE, success: 'Saved.' };
}
