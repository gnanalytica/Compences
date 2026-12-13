'use client';

import { useActionState, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Building2, Sparkles } from 'lucide-react';
import { isFlatLabel, societySlug, splitFlat } from '@compences/core';
import { Button, ButtonLink } from '@/components/ui/button';
import { Card, CardBody } from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/field';
import type { ActionState } from '@/lib/action-state';
import {
  checkHandoverCode,
  createSociety,
  retryHandoverCommit,
  type CreateSocietyState,
  type HandoverState,
} from './actions';

const initial: CreateSocietyState = {};
const initialHandover: HandoverState = {};
const initialRetry: ActionState = {};

/** A handover the founder has looked at and chosen to use. */
type ChosenHandover = { code: string; preview: NonNullable<HandoverState['preview']> };

function Submit() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" className="w-full" disabled={pending}>
      {pending ? 'Creating…' : 'Create the society'}
    </Button>
  );
}

/**
 * Founding a society: the name, the city, the founder's phone, and nothing
 * else that can wait.
 *
 * Flats, the catalogue and the UPI ID are the setup checklist's job — asking
 * for them here would turn "start your society" into a form nobody finishes on
 * a phone. The address is offered because it is the one checklist step whose
 * answer the founder already has in their head.
 *
 * The phone is not optional. The founder is the committee, and until this was
 * asked for they were the one member of a society nobody could reach — the
 * join form has always asked every resident for theirs.
 */
export function CreateFlow({
  initialCity = '',
  handoverAvailable = false,
}: {
  initialCity?: string;
  /** Whether this deployment can read builder handover codes (PROPALANCE_URL). */
  handoverAvailable?: boolean;
}) {
  const [state, action] = useActionState(createSociety, initial);
  const [name, setName] = useState('');
  const [flat, setFlat] = useState('');
  const [handover, setHandover] = useState<ChosenHandover | null>(null);

  // What the web address will look like. create_society() derives the real one
  // the same way, and adds a suffix if another society got there first.
  const preview = name.trim() ? societySlug(name) : '';

  // How the flat was read, shown back. "G01" and "B G01" are the same letters
  // and different flats, and the only way the founder can tell which one they
  // got is to be shown it while they can still add a space.
  const read = flat.trim() && isFlatLabel(flat) ? splitFlat(flat) : null;

  // The society exists; only the handover's last step did not happen. Say
  // what, offer to send the commit again when that could help, and let the
  // founder carry on.
  if (state.created) {
    return (
      <Card>
        <CardBody className="space-y-4">
          <p role="status" className="text-ink text-sm">
            {state.created.note}
          </p>
          {state.created.retry && handover ? (
            <FinishHandover slug={state.created.slug} code={handover.code} />
          ) : null}
          <ButtonLink
            href={`/app/${state.created.slug}`}
            variant={state.created.retry && handover ? 'secondary' : undefined}
            className="w-full"
          >
            Go to your society
          </ButtonLink>
        </CardBody>
      </Card>
    );
  }

  // Choosing a project names the society after it if no name is typed yet,
  // and starts city, address and PIN code from the project's (the handover
  // step sits above them, so it is normally used before they are filled).
  const choose = (chosen: ChosenHandover) => {
    setHandover(chosen);
    if (!name.trim()) setName(chosen.preview.name);
  };
  // Remounts the uncontrolled fields so they pick up the project's details.
  const prefillKey = handover?.code ?? 'none';

  return (
    <Card>
      <CardBody>
        {handoverAvailable ? (
          <HandoverStep chosen={handover} onChoose={choose} onClear={() => setHandover(null)} />
        ) : null}
        <form action={action} className="space-y-4">
          {handover ? <input type="hidden" name="handover_code" value={handover.code} /> : null}
          <Field
            label="Society name"
            htmlFor="cs-name"
            error={state.fieldErrors?.name}
            hint={
              preview ? (
                <>
                  Residents will find it at <span className="font-mono">/app/{preview}</span>
                </>
              ) : (
                'As written on the gate.'
              )
            }
            required
          >
            {(control) => (
              <Input
                {...control}
                name="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Shraddha Whitecliff"
                autoComplete="organization"
                autoFocus
                maxLength={120}
                required
              />
            )}
          </Field>

          <Field label="City" htmlFor="cs-city" error={state.fieldErrors?.city} required>
            {(control) => (
              <Input
                {...control}
                key={prefillKey}
                name="city"
                defaultValue={handover?.preview.city ?? initialCity}
                placeholder="Bengaluru"
                autoComplete="address-level2"
                maxLength={80}
                required
              />
            )}
          </Field>

          <Field
            label="Your phone number"
            htmlFor="cs-phone"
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
                placeholder="98450 10101"
                autoComplete="tel"
                maxLength={20}
                required
              />
            )}
          </Field>

          {/* Every resident is asked which flat they live in. The founder
              never was, and ended up the one member of a society who lived
              nowhere — which is why their own payments showed up in the ledger
              with no flat beside them. With a handover, the founder picks
              theirs from the builder's flats, so a typed label can never
              become a second flat beside the builder's. */}
          {handover ? (
            <HandoverFlatPicker
              options={handover.preview.flatOptions}
              error={state.fieldErrors?.handover_flat}
            />
          ) : (
            <Field
              label="Your flat"
              htmlFor="cs-flat"
              error={state.fieldErrors?.flat}
              hint={
                read ? (
                  read.block ? (
                    <>
                      Tower {read.block}, flat {read.number}
                    </>
                  ) : (
                    <>Flat {read.number}, no tower</>
                  )
                ) : (
                  'As written on your door. Leave blank if you don’t live in the society.'
                )
              }
            >
              {(control) => (
                <Input
                  {...control}
                  name="flat"
                  value={flat}
                  onChange={(event) => setFlat(event.target.value)}
                  placeholder="A 703"
                  maxLength={24}
                />
              )}
            </Field>
          )}

          <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
            <Field
              label="Address"
              htmlFor="cs-address"
              error={state.fieldErrors?.address}
              hint="Optional."
            >
              {(control) => (
                <Input
                  {...control}
                  key={prefillKey}
                  name="address"
                  defaultValue={handover?.preview.address ?? ''}
                  placeholder="Seegehalli, Whitefield"
                  autoComplete="street-address"
                  maxLength={300}
                />
              )}
            </Field>
            <Field label="PIN code" htmlFor="cs-pincode" error={state.fieldErrors?.pincode}>
              {(control) => (
                <Input
                  {...control}
                  key={prefillKey}
                  name="pincode"
                  defaultValue={handover?.preview.pincode ?? ''}
                  inputMode="numeric"
                  placeholder="560067"
                  autoComplete="postal-code"
                  maxLength={6}
                  className="sm:w-28"
                />
              )}
            </Field>
          </div>

          {state.error ? (
            <p role="alert" className="text-danger text-sm">
              {state.error}
            </p>
          ) : null}

          <Submit />
          <p className="text-ink-subtle flex items-start gap-2 text-xs">
            <Sparkles className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            You become the first committee member and get a society code for residents.
          </p>
        </form>
      </CardBody>
    </Card>
  );
}

function CheckCode() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" variant="secondary" disabled={pending}>
      {pending ? 'Checking…' : 'Check code'}
    </Button>
  );
}

/**
 * The optional first step: a code from the builder, if they use Propalance.
 * Checking it shows the project and its flat count and uses nothing up; the
 * founder then chooses to use it or not. Its own form, beside the society
 * form, because a form cannot sit inside another.
 */
function HandoverStep({
  chosen,
  onChoose,
  onClear,
}: {
  chosen: ChosenHandover | null;
  onChoose: (chosen: ChosenHandover) => void;
  onClear: () => void;
}) {
  const [state, action] = useActionState(checkHandoverCode, initialHandover);
  const [dismissed, setDismissed] = useState<HandoverState | null>(null);

  if (chosen) {
    return (
      <div className="border-border-base bg-surface-sunken mb-5 rounded-xl border p-4 text-sm">
        <p className="text-ink flex items-start gap-2">
          <Building2 className="text-accent mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            From <strong>{chosen.preview.name}</strong>: {chosen.preview.summary} will be added as
            your society’s flats.
          </span>
        </p>
        <Button type="button" size="sm" variant="ghost" className="mt-2" onClick={onClear}>
          Don’t use the handover code
        </Button>
      </div>
    );
  }

  // Each check returns a fresh state, so a dismissed preview stays dismissed
  // only until the next check.
  const preview = state.preview && state !== dismissed ? state.preview : null;

  return (
    <div className="border-border-base mb-5 space-y-3 border-b pb-5">
      <form action={action} className="space-y-3">
        <Field
          label="Builder handover code (HO-XXXX-XXXX)"
          htmlFor="cs-handover"
          error={state.fieldErrors?.handover_code}
          hint="Optional. If your builder gave you one, your flats come with it."
        >
          {(control) => (
            <Input
              {...control}
              name="handover_code"
              placeholder="HO-XXXX-XXXX"
              autoComplete="off"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              maxLength={20}
              className="font-mono uppercase"
            />
          )}
        </Field>
        <CheckCode />
        {state.error ? (
          <p role="alert" className="text-danger text-sm">
            {state.error}
          </p>
        ) : null}
      </form>

      {preview && state.code ? (
        <div className="border-border-base bg-surface-sunken rounded-xl border p-4 text-sm">
          <p className="text-ink font-medium">{preview.name}</p>
          <p className="text-ink-muted mt-0.5">
            {[preview.city, preview.summary].filter(Boolean).join(' · ')}
          </p>
          {preview.skipped ? (
            <p className="text-ink-muted mt-1 text-xs">
              {preview.skipped} {preview.skipped === 1 ? 'entry' : 'entries'} in the builder’s list
              could not be read as a flat, or repeated one, and will be left out.
            </p>
          ) : null}
          {preview.renamed.length ? (
            <p className="text-ink-muted mt-1 text-xs">
              Tower names longer than 20 characters are shortened:{' '}
              {preview.renamed.map((r) => `${r.from} → ${r.to}`).join('; ')}. You can rename them
              later in Society settings → Flats.
            </p>
          ) : null}
          {preview.tooLong.count ? (
            <p className="text-ink-muted mt-1 text-xs">
              {preview.tooLong.count} {preview.tooLong.count === 1 ? 'flat has' : 'flats have'} a
              flat number longer than 20 characters and will be left out
              {preview.tooLong.examples.length
                ? ` (for example ${preview.tooLong.examples.join(', ')})`
                : ''}
              . Add {preview.tooLong.count === 1 ? 'it' : 'them'} with a shorter name in Society
              settings → Flats.
            </p>
          ) : null}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => onChoose({ code: state.code ?? '', preview })}
            >
              Use this project
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setDismissed(state)}>
              Not this one
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * With a handover, the founder's own flat is one of the builder's: picked
 * from the list the preview showed, grouped by tower. None is a real answer
 * too (a founder who runs the society without living in it).
 */
function HandoverFlatPicker({
  options,
  error,
}: {
  options: NonNullable<HandoverState['preview']>['flatOptions'];
  error?: string;
}) {
  const towers = [...new Set(options.map((option) => option.tower ?? ''))];
  return (
    <Field
      label="Your flat"
      htmlFor="cs-handover-flat"
      error={error}
      hint="From your builder’s list. Choose none if you don’t live in the society."
    >
      {(control) => (
        <Select {...control} name="handover_flat" defaultValue="">
          <option value="">I don’t live in the society</option>
          {towers.map((tower) =>
            tower ? (
              <optgroup key={tower} label={`Tower ${tower}`}>
                {options
                  .filter((option) => option.tower === tower)
                  .map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
              </optgroup>
            ) : (
              options
                .filter((option) => !option.tower)
                .map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))
            ),
          )}
        </Select>
      )}
    </Field>
  );
}

function RetrySubmit() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" className="w-full" disabled={pending}>
      {pending ? 'Trying again…' : 'Finish the handover'}
    </Button>
  );
}

/**
 * Sends the handover's commit again. The code is the one the founder entered
 * a moment ago, still in this page; the society is the one in the URL, which
 * the server checks the founder is on the committee of.
 */
function FinishHandover({ slug, code }: { slug: string; code: string }) {
  const [state, action] = useActionState(retryHandoverCommit, initialRetry);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="handover_code" value={code} />
      <RetrySubmit />
      {state.error ? (
        <p role="alert" className="text-danger text-sm">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}
