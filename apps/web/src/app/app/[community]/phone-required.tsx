'use client';

import { useActionState, type ReactNode } from 'react';
import { useFormStatus } from 'react-dom';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { Field, Input } from '@/components/ui/field';
import { EMPTY_STATE, type ActionState } from '@/lib/action-state';
import { savePhone } from './settings/actions';

function Submit() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending}>
      {pending ? 'Saving…' : 'Save and continue'}
    </Button>
  );
}

/**
 * Shown in place of every page for a member whose profile has no phone
 * number, until they add one. Joining by invite code never asked for it, so
 * some members have none; the society and its WhatsApp assistant reach
 * residents by phone. Only the app asks: the database still accepts a
 * profile without one.
 *
 * Settings stays open, so somebody who would rather leave can still delete
 * their account (both stores require that to be reachable).
 */
export function PhoneRequired({
  slug,
  missing,
  children,
}: {
  slug: string;
  missing: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  if (!missing || pathname === `/app/${slug}/settings`) return children;
  return <PhoneForm slug={slug} />;
}

function PhoneForm({ slug }: { slug: string }) {
  const [state, action] = useActionState<ActionState, FormData>(savePhone, EMPTY_STATE);

  return (
    <div className="mx-auto w-full max-w-md px-4 py-10">
      <Card>
        <CardHeader
          title="Add your phone number"
          description="Your society uses it to reach you, and so does its WhatsApp assistant."
        />
        <CardBody>
          <form action={action} className="space-y-4">
            <input type="hidden" name="slug" value={slug} />
            <Field
              label="Mobile number"
              htmlFor="required-phone"
              error={state.fieldErrors?.phone}
              hint="Only staff and the committee see it."
              required
            >
              {(control) => (
                <Input
                  {...control}
                  name="phone"
                  type="tel"
                  inputMode="tel"
                  placeholder="98765 43210"
                  autoComplete="tel"
                  maxLength={20}
                  required
                />
              )}
            </Field>
            {state.error ? (
              <p role="alert" className="text-danger text-sm">
                {state.error}
              </p>
            ) : null}
            <Submit />
          </form>
          <p className="text-ink-muted mt-4 text-sm">
            Rather not?{' '}
            <Link href={`/app/${slug}/settings`} className="underline">
              Settings
            </Link>{' '}
            is where you can delete your account instead.
          </p>
        </CardBody>
      </Card>
    </div>
  );
}
