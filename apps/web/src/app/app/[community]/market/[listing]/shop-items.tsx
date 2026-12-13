'use client';

import { useActionState, useEffect, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { Package, Pencil, Plus, Trash2 } from 'lucide-react';
import { MAX_SHOP_ITEMS } from '@compences/core';
import { Button, buttonClass } from '@/components/ui/button';
import { Field, Input, Textarea } from '@/components/ui/field';
import { PhotoUploads } from '@/components/photo-uploads';
import { FocusFirstError } from '@/components/focus-first-error';
import { EMPTY_STATE, type ActionState } from '@/lib/action-state';
import type { ShopItem } from '@/lib/market';
import { cn } from '@/lib/utils';
import { deleteShopItem, saveShopItem, setShopItemAvailable } from '../actions';

/**
 * What a shop sells (1213.0100): a menu rather than one price line. Each item
 * has a name, a price in the owner's own words, an optional photo, and
 * whether it is available today; something sold out stays on the list,
 * greyed, so a neighbour knows to ask again tomorrow.
 *
 * Everybody sees the list. The owner also gets a form to add to it and, on
 * each item, a way to change it, mark it sold out or take it off.
 */
export function ShopItems({
  slug,
  listingId,
  title,
  items,
  owner,
  photoFolder,
}: {
  slug: string;
  listingId: string;
  title: string;
  items: ShopItem[];
  /** The shop's owner, while the committee has not taken it down. */
  owner: boolean;
  /** `{community_id}/{membership_id}`: where the owner's photos go. */
  photoFolder: string;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  // A fresh add form after each item goes in, photo and all.
  const [added, setAdded] = useState(0);

  if (!items.length && !owner) return null;

  return (
    <section aria-labelledby="shop-items" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="shop-items" className="text-ink font-serif text-lg font-medium">
          {owner ? 'What your shop sells' : `What ${title} sells`}
        </h2>
        {items.length ? (
          <span className="text-ink-subtle text-xs">
            {items.length} {items.length === 1 ? 'item' : 'items'}
          </span>
        ) : null}
      </div>

      {items.length ? (
        <ul className="border-border-base bg-surface-raised divide-border-base divide-y overflow-hidden rounded-2xl border">
          {items.map((item) => (
            <li key={item.id} className="p-4">
              {owner && editing === item.id ? (
                <ItemForm
                  slug={slug}
                  listingId={listingId}
                  photoFolder={photoFolder}
                  item={item}
                  onDone={() => setEditing(null)}
                />
              ) : (
                <ItemRow
                  item={item}
                  owner={owner}
                  slug={slug}
                  listingId={listingId}
                  onEdit={() => setEditing(item.id)}
                />
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {owner ? (
        items.length < MAX_SHOP_ITEMS ? (
          <details
            className="border-border-base bg-surface-raised group rounded-2xl border"
            open={!items.length}
          >
            <summary
              className={buttonClass('ghost', 'sm', 'm-2 cursor-pointer list-none group-open:mb-0')}
            >
              <Plus className="size-4" aria-hidden="true" />
              Add an item
            </summary>
            <div className="p-4 pt-2">
              {!items.length ? (
                <p className="text-ink-muted mb-3 text-sm">
                  List what you sell one by one, each with its price, so neighbours can see the
                  whole menu before they message you.
                </p>
              ) : null}
              <ItemForm
                key={added}
                slug={slug}
                listingId={listingId}
                photoFolder={photoFolder}
                onDone={() => setAdded((n) => n + 1)}
              />
            </div>
          </details>
        ) : (
          <p className="text-ink-muted text-sm">
            A shop can list {MAX_SHOP_ITEMS} items. Remove one you no longer sell to add another.
          </p>
        )
      ) : null}
    </section>
  );
}

function ItemRow({
  item,
  owner,
  slug,
  listingId,
  onEdit,
}: {
  item: ShopItem;
  owner: boolean;
  slug: string;
  listingId: string;
  onEdit: () => void;
}) {
  return (
    <div className="flex items-start gap-3">
      {item.photoUrl ? (
        // A signed, short-lived link to a private file, as on a listing.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={item.photoUrl}
          alt=""
          loading="lazy"
          className={cn(
            'bg-surface-sunken size-16 shrink-0 rounded-xl object-cover',
            !item.available && 'opacity-50 grayscale',
          )}
        />
      ) : (
        <div
          aria-hidden="true"
          className="text-accent grid size-16 shrink-0 place-items-center rounded-xl bg-[var(--festival-wash)]"
        >
          <Package className="size-6 opacity-80" />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <p className={cn('text-ink font-medium', !item.available && 'text-ink-muted')}>
            {item.name}
          </p>
          {item.priceNote ? (
            <p className={cn('text-ink text-sm', !item.available && 'text-ink-muted')}>
              {item.priceNote}
            </p>
          ) : null}
        </div>
        {item.description ? (
          <p className="text-ink-muted mt-0.5 text-sm whitespace-pre-line">{item.description}</p>
        ) : null}
        {!item.available ? (
          <p className="text-ink-subtle mt-1 text-xs font-medium tracking-wide uppercase">
            Not available today
          </p>
        ) : null}
        {owner ? (
          <div className="mt-2 flex flex-wrap items-center gap-1">
            <Button type="button" size="sm" variant="ghost" onClick={onEdit}>
              <Pencil className="size-3.5" aria-hidden="true" />
              Edit
            </Button>
            <form action={setShopItemAvailable}>
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="listing_id" value={listingId} />
              <input type="hidden" name="item_id" value={item.id} />
              <input type="hidden" name="available" value={item.available ? '0' : '1'} />
              <Button type="submit" size="sm" variant="ghost">
                {item.available ? 'Mark sold out' : 'Back in stock'}
              </Button>
            </form>
            <form action={deleteShopItem}>
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="listing_id" value={listingId} />
              <input type="hidden" name="item_id" value={item.id} />
              <Button
                type="submit"
                size="sm"
                variant="ghost"
                aria-label={`Remove ${item.name}`}
                onClick={(event) => {
                  if (!window.confirm(`Take ${item.name} out of your shop?`)) {
                    event.preventDefault();
                  }
                }}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                Remove
              </Button>
            </form>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Submit({ label, disabled }: { label: string; disabled?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" disabled={pending || disabled}>
      {pending ? 'Saving…' : label}
    </Button>
  );
}

function ItemForm({
  slug,
  listingId,
  photoFolder,
  item,
  onDone,
}: {
  slug: string;
  listingId: string;
  photoFolder: string;
  item?: ShopItem;
  onDone: () => void;
}) {
  const [state, action] = useActionState<ActionState, FormData>(saveShopItem, EMPTY_STATE);
  const [uploading, setUploading] = useState(false);
  const prefix = item ? `item-${item.id}` : 'item-new';

  useEffect(() => {
    if (state.success) onDone();
    // Only a new answer from the server should close or clear the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  return (
    <form action={action} className="space-y-3">
      <FocusFirstError signal={state} />
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="listing_id" value={listingId} />
      {item ? <input type="hidden" name="item_id" value={item.id} /> : null}
      <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
        <Field label="Item" htmlFor={`${prefix}-name`} required error={state.fieldErrors?.name}>
          {(props) => (
            <Input
              {...props}
              name="name"
              defaultValue={item?.name}
              maxLength={80}
              placeholder="Idli batter"
              required
            />
          )}
        </Field>
        <Field
          label="Price"
          htmlFor={`${prefix}-price`}
          hint="In your words"
          error={state.fieldErrors?.price_note}
        >
          {(props) => (
            <Input
              {...props}
              name="price_note"
              defaultValue={item?.priceNote ?? ''}
              maxLength={40}
              placeholder="₹90 a kg"
            />
          )}
        </Field>
      </div>
      <Field
        label="Details"
        htmlFor={`${prefix}-description`}
        hint="Optional: sizes, what is in it, how far ahead to order."
        error={state.fieldErrors?.description}
      >
        {(props) => (
          <Textarea
            {...props}
            name="description"
            rows={2}
            maxLength={300}
            defaultValue={item?.description ?? ''}
          />
        )}
      </Field>
      <PhotoUploads
        folder={photoFolder}
        name="photo_path"
        max={1}
        label="Photo"
        hint="Optional."
        maxBytes={5 * 1_048_576}
        initial={item?.photoPath ? [{ path: item.photoPath, url: item.photoUrl }] : []}
        onUploadingChange={setUploading}
      />
      <label className="text-ink flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          name="available"
          defaultChecked={item ? item.available : true}
          className="size-4"
        />
        Available today
      </label>
      {state.error ? (
        <p role="alert" className="text-danger text-sm">
          {state.error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Submit label={item ? 'Save item' : 'Add to shop'} disabled={uploading} />
        {item ? (
          <Button type="button" size="sm" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  );
}
