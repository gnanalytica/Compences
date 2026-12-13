'use client';

import { useActionState, type ReactNode } from 'react';
import { useFormStatus } from 'react-dom';
import { formatDate } from '@compences/core';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/field';
import { EMPTY_STATE, type ActionState } from '@/lib/action-state';
import { linkFieldCompanion, unlinkFieldCompanion } from './actions';

function Submit({
  label,
  busy,
  variant,
}: {
  label: string;
  busy: string;
  variant?: 'primary' | 'secondary';
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" variant={variant} disabled={pending}>
      {pending ? busy : label}
    </Button>
  );
}

function Feedback({ state }: { state: ActionState }) {
  if (state.error) {
    return (
      <p role="alert" className="text-danger text-sm">
        {state.error}
      </p>
    );
  }
  if (state.success) {
    return (
      <p role="status" className="text-success text-sm">
        {state.success}
      </p>
    );
  }
  return null;
}

export type FieldCompanionLink = { orgName: string; linkedAt: string };

/**
 * The whole card in one client component, so the answer to Link or Unlink
 * stays on screen after the page re-renders into the other state (an unlink
 * Field Companion did not hear about has something to say afterwards).
 */
export function FieldCompanionCard({
  slug,
  link,
  available,
  intro,
}: {
  slug: string;
  link: FieldCompanionLink | null;
  available: boolean;
  intro: ReactNode;
}) {
  const [linkState, linkAction] = useActionState<ActionState, FormData>(
    linkFieldCompanion,
    EMPTY_STATE,
  );
  const [unlinkState, unlinkAction] = useActionState<ActionState, FormData>(
    unlinkFieldCompanion,
    EMPTY_STATE,
  );

  if (link) {
    return (
      <div className="space-y-3">
        <dl className="border-border-base bg-surface-sunken space-y-1 rounded-xl border p-4 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-ink-muted">Linked to</dt>
            <dd className="text-ink font-medium">{link.orgName}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-ink-muted">Linked since</dt>
            <dd className="text-ink font-medium">{formatDate(link.linkedAt)}</dd>
          </div>
        </dl>
        <form
          action={unlinkAction}
          onSubmit={(event) => {
            if (
              !window.confirm(
                `Unlink ${link.orgName}? Field Companion stops answering questions about this society straight away.`,
              )
            ) {
              event.preventDefault();
            }
          }}
        >
          <input type="hidden" name="slug" value={slug} />
          <Submit label="Unlink" busy="Unlinking…" variant="secondary" />
        </form>
        <Feedback state={unlinkState.error ? unlinkState : linkState} />
      </div>
    );
  }

  if (!available) {
    return (
      <div className="space-y-3">
        <p className="text-ink-muted text-sm">
          Linking to Field Companion isn’t available here yet.
        </p>
        <Feedback state={unlinkState} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {intro}
      <form action={linkAction} className="space-y-3">
        <input type="hidden" name="slug" value={slug} />
        <Field
          label="Link code"
          htmlFor="fc-code"
          error={linkState.fieldErrors?.code}
          hint="From Field Companion → Settings → Compences."
          required
        >
          {(control) => (
            <Input
              {...control}
              name="code"
              placeholder="CP-XXXX-XXXX"
              autoComplete="off"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              maxLength={20}
              className="font-mono uppercase sm:w-56"
              required
            />
          )}
        </Field>
        <Submit label="Link Field Companion" busy="Linking…" />
      </form>
      <Feedback state={linkState.error ? linkState : unlinkState} />
    </div>
  );
}
