import { useState } from 'react';
import {
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  View,
} from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { shopItemSchema } from '@compences/core';
import { useAuth } from '../../src/lib/auth';
import { fetchListing, invalidateMarket, type ShopItem } from '../../src/lib/market';
import {
  listingPhotoPath,
  pickImages,
  removeStoredFiles,
  uploadFile,
  type PickedFile,
} from '../../src/lib/storage';
import { supabase } from '../../src/lib/supabase';
import { useCommunityData } from '../../src/lib/use-community-data';
import {
  Body,
  Button,
  Caption,
  Card,
  EmptyState,
  Input,
  Loading,
  Screen,
} from '../../src/components/ui';
import { ErrorText } from '../../src/components/admin-ui';
import { radius, spacing } from '../../src/lib/theme';
import { useTheme } from '../../src/lib/use-theme';

/**
 * Adding something to your shop, or changing it (1213.0100): a name, a price
 * in your own words, a photo, and whether it is available today. Opened from
 * the shop's page as `/listing/item?listing=<shop>` to add, with `&item=<id>`
 * to change one. A static segment, so expo-router matches it before
 * listing/[id].
 *
 * The photo goes up only when the item is saved, as on a listing, so backing
 * out leaves nothing in storage.
 */
export default function ShopItemScreen() {
  const params = useLocalSearchParams<{ listing?: string; item?: string }>();
  const listingId = String(params.listing ?? '');
  const itemId = params.item ? String(params.item) : null;
  const { membershipId } = useAuth();

  const { data, loading } = useCommunityData(`listing:${listingId}`, (communityId) =>
    fetchListing(communityId, listingId),
  );

  if (loading && !data) {
    return (
      <Screen>
        <Loading />
      </Screen>
    );
  }

  const shop = data?.listing;
  const existing = itemId ? (data?.shopItems.find((item) => item.id === itemId) ?? null) : null;
  if (
    !shop ||
    shop.kind !== 'shop' ||
    shop.membershipId !== membershipId ||
    shop.status === 'removed' ||
    (itemId && !existing)
  ) {
    return (
      <Screen>
        <EmptyState
          title="Nothing to change here"
          description="Only a shop's owner can change what it sells, while it is on the board."
        />
      </Screen>
    );
  }

  return (
    <Screen>
      <Stack.Screen options={{ title: existing ? 'Change item' : 'Add an item' }} />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1 }}
      >
        <ScrollView
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
          keyboardShouldPersistTaps="handled"
        >
          <ItemForm
            shopId={shop.id}
            shopTitle={shop.title}
            existing={existing}
            nextPosition={data.shopItems.length}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

function ItemForm({
  shopId,
  shopTitle,
  existing,
  nextPosition,
}: {
  shopId: string;
  shopTitle: string;
  existing: ShopItem | null;
  /** Where a new item goes: at the end of the list. */
  nextPosition: number;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { colors } = useTheme();
  const { activeCommunity, membershipId } = useAuth();
  const [name, setName] = useState(existing?.name ?? '');
  const [price, setPrice] = useState(existing?.priceNote ?? '');
  const [description, setDescription] = useState(existing?.description ?? '');
  const [available, setAvailable] = useState(existing?.available ?? true);
  // The photo as saved, a new one picked and not yet uploaded, or neither.
  const [savedPhoto, setSavedPhoto] = useState<{ path: string; url: string | null } | null>(
    existing?.photoPath ? { path: existing.photoPath, url: existing.photoUrl } : null,
  );
  const [picked, setPicked] = useState<PickedFile | null>(null);
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const preview = picked?.uri ?? savedPhoto?.url ?? null;

  const choosePhoto = async () => {
    const files = await pickImages(1);
    if (files?.[0]) setPicked(files[0]);
  };

  const removePhoto = () => {
    setPicked(null);
    setSavedPhoto(null);
  };

  const save = async () => {
    if (!activeCommunity || !membershipId) return;
    const parsed = shopItemSchema.safeParse({
      name,
      price_note: price,
      description,
      available,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the form and try again.');
      return;
    }
    setBusy('save');
    setError(null);

    let photoPath = savedPhoto?.path ?? null;
    let uploaded: string | null = null;
    if (picked) {
      const result = await uploadFile(
        'listing-photos',
        listingPhotoPath(activeCommunity.id, membershipId, picked.name),
        picked,
      );
      if ('error' in result) {
        setBusy(null);
        setError(result.error);
        return;
      }
      uploaded = result.path;
      photoPath = result.path;
    }

    const fields = { ...parsed.data, photo_path: photoPath };
    const saved = existing
      ? await supabase
          .from('shop_items')
          .update(fields)
          .eq('id', existing.id)
          .eq('listing_id', shopId)
          .select('id')
          .maybeSingle()
      : await supabase
          .from('shop_items')
          .insert({
            ...fields,
            listing_id: shopId,
            community_id: activeCommunity.id,
            position: nextPosition,
          })
          .select('id')
          .maybeSingle();

    if (saved.error || !saved.data) {
      setBusy(null);
      if (uploaded) void removeStoredFiles('listing-photos', [uploaded]);
      const message = saved.error?.message ?? '';
      setError(
        message.includes('60 items')
          ? 'A shop can list 60 items. Remove one you no longer sell first.'
          : 'That did not save. Check your connection and try again.',
      );
      return;
    }
    // The photo that was replaced or taken off, once nothing points at it.
    if (existing?.photoPath && existing.photoPath !== photoPath) {
      void removeStoredFiles('listing-photos', [existing.photoPath]);
    }
    invalidateMarket(queryClient);
    router.back();
  };

  const remove = () => {
    if (!existing) return;
    Alert.alert(
      `Take ${existing.name} out of ${shopTitle}?`,
      'Neighbours will not see it any more.',
      [
        { text: 'Keep', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            setBusy('delete');
            const { error: failed } = await supabase
              .from('shop_items')
              .delete()
              .eq('id', existing.id)
              .eq('listing_id', shopId);
            if (failed) {
              setBusy(null);
              setError('That was not removed. Check your connection and try again.');
              return;
            }
            if (existing.photoPath) void removeStoredFiles('listing-photos', [existing.photoPath]);
            invalidateMarket(queryClient);
            router.back();
          },
        },
      ],
    );
  };

  return (
    <>
      <Card style={{ gap: spacing.md }}>
        <Input
          label="Item"
          value={name}
          onChangeText={setName}
          placeholder="Idli batter"
          maxLength={80}
          autoFocus={!existing}
        />
        <Input
          label="Price"
          value={price}
          onChangeText={setPrice}
          placeholder="₹90 a kg"
          maxLength={40}
        />
        <Input
          label="Details (optional)"
          value={description}
          onChangeText={setDescription}
          placeholder="Sizes, what is in it, how far ahead to order"
          maxLength={300}
          multiline
          style={{ minHeight: 80, textAlignVertical: 'top' }}
        />
      </Card>

      <Card style={{ gap: spacing.md }}>
        <Body>Photo (optional)</Body>
        {preview ? (
          <Image
            source={{ uri: preview }}
            accessibilityIgnoresInvertColors
            style={{
              width: '100%',
              aspectRatio: 4 / 3,
              borderRadius: radius.md,
              backgroundColor: colors.surfaceSunken,
            }}
          />
        ) : null}
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <View style={{ flex: 1 }}>
            <Button
              label={preview ? 'Change photo' : 'Add a photo'}
              variant="secondary"
              compact
              onPress={() => void choosePhoto()}
            />
          </View>
          {preview ? (
            <View style={{ flex: 1 }}>
              <Button label="Remove photo" variant="secondary" compact onPress={removePhoto} />
            </View>
          ) : null}
        </View>
      </Card>

      <Card>
        <Pressable
          onPress={() => setAvailable((value) => !value)}
          accessibilityRole="switch"
          accessibilityState={{ checked: available }}
          style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Body>Available today</Body>
            <Caption>Turn off when it is sold out. It stays on your list, greyed.</Caption>
          </View>
          <Switch
            value={available}
            onValueChange={setAvailable}
            accessibilityLabel="Available today"
            trackColor={{ true: colors.accent, false: colors.border }}
          />
        </Pressable>
      </Card>

      <ErrorText message={error} />
      <Button
        label={existing ? 'Save item' : 'Add to shop'}
        loading={busy === 'save'}
        disabled={busy !== null}
        onPress={() => void save()}
      />
      {existing ? (
        <Button
          label="Remove from shop"
          variant="secondary"
          loading={busy === 'delete'}
          disabled={busy !== null}
          onPress={remove}
        />
      ) : null}
    </>
  );
}
