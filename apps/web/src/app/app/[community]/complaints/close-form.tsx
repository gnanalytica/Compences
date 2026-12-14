'use client';

import { useActionState, useId } from 'react';
import { useFormStatus } from 'react-dom';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/field';
import { EMPTY_STATE, type ActionState } from '@/lib/action-state';
import { closeComplaint } from './actions';

function Submit() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" variant="secondary" disabled={pending}>
      {pending ? 'Closing…' : 'Close it'}
    </Button>
  );
}

/** For whoever raised it: fixed, or no longer needed. */
export function CloseComplaintForm({ slug, complaintId }: { slug: string; complaintId: string }) {
  const [state, action] = useActionState<ActionState, FormData>(closeComplaint, EMPTY_STATE);
  const id = useId();

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="complaint_id" value={complaintId} />
      <label htmlFor={`${id}-note`} className="block space-y-1.5">
        <span className="text-ink block text-sm font-medium">Anything to add? (optional)</span>
        <Textarea
          id={`${id}-note`}
          name="note"
          rows={2}
          maxLength={1000}
          className="min-h-16"
          placeholder="Fixed this morning, thank you."
        />
      </label>
      {state.error ? (
        <p role="alert" className="text-danger text-sm">
          {state.error}
        </p>
      ) : null}
      <Submit />
    </form>
  );
}
