'use client';

import { useActionState, useId } from 'react';
import { useFormStatus } from 'react-dom';
import { Button } from '@/components/ui/button';
import { Select, Textarea } from '@/components/ui/field';
import { EMPTY_STATE, type ActionState } from '@/lib/action-state';
import {
  COMPLAINT_STATUSES,
  STATUS_LABEL,
  type ComplaintStatus,
} from '../../complaints/complaint-bits';
import { assignComplaint, setComplaintStatus } from './actions';

function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" disabled={pending}>
      {pending ? 'Saving…' : label}
    </Button>
  );
}

function Outcome({ state }: { state: ActionState }) {
  if (state.error) {
    return (
      <p role="alert" className="text-danger text-sm">
        {state.error}
      </p>
    );
  }
  return state.success ? (
    <p role="status" className="text-success text-sm">
      {state.success}
    </p>
  ) : null;
}

/** Who has it: anybody on the staff or the committee, or nobody. */
export function AssignForm({
  slug,
  complaintId,
  assigneeId,
  people,
}: {
  slug: string;
  complaintId: string;
  assigneeId: string | null;
  people: { id: string; name: string; role: string }[];
}) {
  const [state, action] = useActionState<ActionState, FormData>(assignComplaint, EMPTY_STATE);
  const id = useId();

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="complaint_id" value={complaintId} />
      <label htmlFor={`${id}-assignee`} className="block space-y-1.5">
        <span className="text-ink block text-sm font-medium">Who is taking it</span>
        <Select id={`${id}-assignee`} name="assignee" defaultValue={assigneeId ?? ''}>
          <option value="">Nobody yet</option>
          {people.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name} ({person.role === 'committee' ? 'committee' : 'staff'})
            </option>
          ))}
        </Select>
      </label>
      <Outcome state={state} />
      <Submit label="Assign" />
    </form>
  );
}

/** Move it on, with a word for whoever raised it. */
export function StatusForm({
  slug,
  complaintId,
  status,
}: {
  slug: string;
  complaintId: string;
  status: ComplaintStatus;
}) {
  const [state, action] = useActionState<ActionState, FormData>(setComplaintStatus, EMPTY_STATE);
  const id = useId();

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="complaint_id" value={complaintId} />
      <label htmlFor={`${id}-status`} className="block space-y-1.5">
        <span className="text-ink block text-sm font-medium">Status</span>
        <Select id={`${id}-status`} name="status" defaultValue={status}>
          {COMPLAINT_STATUSES.map((value) => (
            <option key={value} value={value}>
              {STATUS_LABEL[value]}
            </option>
          ))}
        </Select>
      </label>
      <label htmlFor={`${id}-note`} className="block space-y-1.5">
        <span className="text-ink block text-sm font-medium">Note (optional)</span>
        <Textarea
          id={`${id}-note`}
          name="note"
          rows={2}
          maxLength={1000}
          className="min-h-16"
          placeholder="Plumber booked for Thursday."
        />
      </label>
      <Outcome state={state} />
      <Submit label="Save" />
    </form>
  );
}
