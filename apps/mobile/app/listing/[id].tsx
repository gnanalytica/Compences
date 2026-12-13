import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  Image,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { MessageCircle, MessageSquareText, Package, Phone, Plus } from 'lucide-react-native';
import {
  LISTING_CATEGORY_LABEL,
  can,
  enquiryCountLine,
  formatDate,
  formatRating,
  isReviewedKind,
  listingEnquiryText,
  listingReviewSchema,
  reviewCountLabel,
  starString,
  telLink,
  whatsappLink,
  type ListingKind,
} from '@compences/core';
import { useAuth } from '../../src/lib/auth';
import {
  fetchListing,
  hasEnded,
  invalidateMarket,
  recordEnquiry,
  type ListingDetail,
  type ListingReview,
  type ShopItem,
} from '../../src/lib/market';
import { supabase } from '../../src/lib/supabase';
import { useCommunityData } from '../../src/lib/use-community-data';
import {
  Body,
  Button,
  Caption,
  Card,
  EmptyState,
  Heading,
  Input,
  Loading,
  Screen,
  Title,
} from '../../src/components/ui';
import { Chip, ChipRow, ErrorText } from '../../src/components/admin-ui';
import {
  KindBadge,
  ListingCard,
  ListingStatusBadge,
  PhotoGallery,
  StarPicker,
  priceLine,
  untilLine,
} from '../../src/components/market-ui';
import { OwnerActions } from '../../src/components/listing-form';
import { ReportControls } from '../../src/components/report-ui';
import { fonts, minTapTarget, radius, spacing } from '../../src/lib/theme';
import { useTheme } from '../../src/lib/use-theme';

/** Over the seller's name: what they are to this listing. */
const SELLER_CAPTION: Record<ListingKind, string> = {
  offer: 'OFFERED BY',
  sale: 'SOLD BY',
  wanted: 'ASKED FOR BY',
  shop: 'RUN BY',
  business: 'AN OUTSIDE BUSINESS',
};

/**
 * One listing: its photos and details, a way to call or WhatsApp the seller,
 * what neighbours thought of it, and the events it has supplied.
 *
 * Every kind opens here. A shop's page also lists everything else its owner
 * has on the board; anything else a shop-keeper sells links back to their
 * shop. Something sold once has no reviews, and its seller marks it sold.
 * An outside business is the committee's: any of them may change it, it has
 * no flat, and there is nobody to block — only something to report.
 *
 * Notifications for a new review or a listing taken down open here, so it has
 * to make sense to the seller as much as to a buyer: the seller sees their
 * own controls and why it went, if it went, in place of the Call button.
 *
 * Anybody else can report the listing or any review on it, and block whoever
 * wrote it. Nobody is offered either on something of their own.
 */
export default function ListingScreen() {
  const { id, review } = useLocalSearchParams<{ id: string; review?: string }>();
  const router = useRouter();
  // Asked how it was (1213.0100): once the reviews are laid out, scroll to
  // them, the once.
  const scroller = useRef<ScrollView>(null);
  const [reviewsAt, setReviewsAt] = useState<number | null>(null);
  const scrolled = useRef(false);
  useEffect(() => {
    if (review !== '1' || reviewsAt === null || scrolled.current) return;
    scrolled.current = true;
    scroller.current?.scrollTo({ y: Math.max(0, reviewsAt - spacing.lg), animated: true });
  }, [review, reviewsAt]);
  const { membershipId, viewRole } = useAuth();
  const { colors } = useTheme();

  const { data, loading, refreshing, refresh } = useCommunityData(`listing:${id}`, (communityId) =>
    fetchListing(communityId, String(id)),
  );

  if (loading && !data) {
    return (
      <Screen>
        <Loading />
      </Screen>
    );
  }

  if (!data) {
    return (
      <Screen>
        <EmptyState
          title="Listing not found"
          description="It may have been paused, taken down or deleted."
        />
      </Screen>
    );
  }

  const { listing, reviews, vendorFor, shop, moreFromSeller } = data;
  const mine = listing.membershipId === membershipId;
  const business = listing.kind === 'business';
  // Whoever on staff or the committee is to hand keeps a business up to date.
  const keeper = business && can(viewRole, 'marketplace:business');
  const removed = listing.status === 'removed';
  // Nobody moderates their own listing — except a business, which is nobody's
  // own: any of the committee may take it down or put it back.
  const mayModerate = can(viewRole, 'marketplace:moderate') && (!mine || business);
  const reviewed = isReviewedKind(listing.kind);
  const myReview = reviews.find((review) => review.membershipId === membershipId) ?? null;
  // A new review needs the listing on the board; one already written can
  // still be changed or withdrawn, as the database allows.
  const mayReview =
    reviewed &&
    can(viewRole, 'marketplace:review') &&
    !mine &&
    (listing.status === 'active' || !!myReview);
  const others = reviews.filter((review) => review.id !== myReview?.id);
  const until = untilLine(listing);
  const price = priceLine(listing);
  const photos = listing.photoUrls.filter((url): url is string => url !== null);

  return (
    <Screen>
      <ScrollView
        ref={scroller}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
        keyboardShouldPersistTaps="handled"
      >
        <PhotoGallery urls={photos} title={listing.title} />

        <View style={{ gap: spacing.xs }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <KindBadge listing={listing} always />
            <Caption>{LISTING_CATEGORY_LABEL[listing.category]}</Caption>
          </View>
          <Title>{listing.title}</Title>
          {price ? <Heading>{price}</Heading> : null}
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: spacing.sm,
            }}
          >
            <ListingStatusBadge listing={listing} />
            {until ? (
              <Caption tone={hasEnded(listing) ? undefined : 'warning'}>
                {hasEnded(listing) ? `Last day was ${formatDate(listing.availableUntil)}` : until}
              </Caption>
            ) : null}
          </View>
        </View>

        {listing.status === 'removed' ? (
          <Card style={{ gap: spacing.xs }}>
            <Heading>Taken down by the committee</Heading>
            <Body muted>{listing.removedReason ?? 'No reason was given.'}</Body>
          </Card>
        ) : null}

        <Card style={{ gap: spacing.md }}>
          {business ? (
            <View style={{ gap: 2 }}>
              <Caption>{SELLER_CAPTION.business}</Caption>
              <Heading>Recommended by the committee</Heading>
            </View>
          ) : (
            <View style={{ gap: 2 }}>
              <Caption>{SELLER_CAPTION[listing.kind]}</Caption>
              <Heading>{[listing.sellerName, listing.flat].filter(Boolean).join(' · ')}</Heading>
            </View>
          )}
          {shop ? (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={`Open ${shop.title}, their shop`}
              onPress={() => router.push({ pathname: '/listing/[id]', params: { id: shop.id } })}
              style={({ pressed }) => ({
                minHeight: minTapTarget,
                justifyContent: 'center',
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Body>From {shop.title} ›</Body>
              <Caption>Everything else they sell is in their shop.</Caption>
            </Pressable>
          ) : null}
          {/* The committee members who keep a business up to date call it
              like anybody else; a resident's own listing has nobody to call. */}
          {mine && !business ? (
            <Caption>
              This is your listing. Neighbours see the number {listing.contactPhone}.
            </Caption>
          ) : (
            <ContactButtons data={data} />
          )}
        </Card>

        {/* How many got in touch: only whoever keeps it up to date gets an
            answer from the database, and never who. */}
        {data.enquiries && (mine || keeper) && !removed ? (
          <Card style={{ flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' }}>
            <MessageSquareText size={18} color={colors.inkMuted} strokeWidth={2} />
            <View style={{ flex: 1, gap: 2 }}>
              <Body>{enquiryCountLine(data.enquiries.thisWeek, data.enquiries.total)}</Body>
              <Caption>
                Counted when a neighbour taps Call or WhatsApp. Only{' '}
                {business ? 'staff and the committee' : 'you'} see this, and never who.
              </Caption>
            </View>
          </Card>
        ) : null}

        {listing.description ? (
          <Card>
            <Body>{listing.description}</Body>
          </Card>
        ) : null}

        {listing.kind === 'shop' && (data.shopItems.length || (mine && !removed)) ? (
          <ShopItems
            items={data.shopItems}
            title={listing.title}
            owner={mine && !removed}
            onAdd={() =>
              router.push({ pathname: '/listing/item', params: { listing: listing.id } })
            }
            onEdit={(item) =>
              router.push({
                pathname: '/listing/item',
                params: { listing: listing.id, item: item.id },
              })
            }
          />
        ) : null}

        {/* A shop's page is the shop: what is in it. */}
        {listing.kind === 'shop' && moreFromSeller.length ? (
          <View style={{ gap: spacing.md }}>
            <Heading>More from {listing.title}</Heading>
            {moreFromSeller.map((other) => (
              <ListingCard
                key={other.id}
                listing={other}
                onPress={() => router.push({ pathname: '/listing/[id]', params: { id: other.id } })}
              />
            ))}
          </View>
        ) : null}

        {vendorFor.length ? (
          <Card style={{ gap: spacing.sm }}>
            <Heading>Vendor for</Heading>
            {vendorFor.map((vendor) =>
              vendor.event ? (
                <Pressable
                  key={vendor.id}
                  accessibilityRole="link"
                  onPress={() =>
                    router.push({
                      pathname: '/event/[slug]',
                      params: { slug: vendor.event?.slug ?? '' },
                    })
                  }
                  style={({ pressed }) => ({
                    minHeight: minTapTarget,
                    justifyContent: 'center',
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <Body>{vendor.event.name} ›</Body>
                  <Caption>
                    {[vendor.note, formatDate(vendor.event.startsOn)].filter(Boolean).join(' · ')}
                  </Caption>
                </Pressable>
              ) : null,
            )}
          </Card>
        ) : null}

        {/* Nobody reviews a second-hand cycle, or a neighbour's request. */}
        {reviewed ? (
          <View onLayout={(event) => setReviewsAt(event.nativeEvent.layout.y)}>
            <Reviews
              data={data}
              others={others}
              myReview={myReview}
              mayReview={mayReview}
              // Not on their own listing: a seller who moderates should not be
              // the one deciding which of their reviews stand.
              mayModerate={mayModerate && !mine}
            />
          </View>
        ) : null}

        {/* A business taken down comes back through Moderation; until then
            its keepers, whoever added it included, have nothing to pause or
            edit. */}
        {(business ? (mine || keeper) && !removed : mine) ? (
          <OwnerActions listing={listing} />
        ) : null}
        {mayModerate && (!business || removed) ? <Moderation data={data} /> : null}

        <Caption>Posted {formatDate(listing.createdAt.slice(0, 10))}</Caption>
        {/* Under everything else, where somebody who has read the listing and
            does not like it will be. Blocking the seller leaves nothing here
            to show, so it goes back to the board. */}
        <ReportControls
          kind="listing"
          subjectId={listing.id}
          authorId={listing.membershipId}
          authorName={business ? listing.title : listing.sellerName}
          blockable={!business}
          onBlocked={() => router.back()}
        />
        <View style={{ height: spacing.xl }} />
      </ScrollView>
    </Screen>
  );
}

/**
 * Call, and WhatsApp when the seller said the number is on it. WhatsApp opens
 * with a line saying where the buyer saw the listing, so the seller is not
 * left wondering who this stranger is.
 */
function ContactButtons({ data }: { data: ListingDetail }) {
  const { colors } = useTheme();
  const { activeCommunity } = useAuth();
  const { listing } = data;

  const open = (url: string, what: string) => {
    Linking.openURL(url).catch(() =>
      Alert.alert(`Could not open ${what}`, `You can reach them on ${listing.contactPhone}.`),
    );
  };

  return (
    <View style={{ flexDirection: 'row', gap: spacing.sm }}>
      <ContactButton
        label="Call"
        icon={<Phone size={18} color={colors.surface} strokeWidth={2} />}
        primary
        onPress={() => {
          recordEnquiry(listing.id, 'call');
          open(telLink(listing.contactPhone), 'the phone');
        }}
      />
      {listing.onWhatsapp ? (
        <ContactButton
          label="WhatsApp"
          icon={<MessageCircle size={18} color={colors.ink} strokeWidth={2} />}
          onPress={() => {
            recordEnquiry(listing.id, 'whatsapp');
            open(
              whatsappLink(
                listing.contactPhone,
                listingEnquiryText(listing.title, activeCommunity?.name ?? 'society', listing.kind),
              ),
              'WhatsApp',
            );
          }}
        />
      ) : null}
    </View>
  );
}

function ContactButton({
  label,
  icon,
  onPress,
  primary = false,
}: {
  label: string;
  icon: ReactNode;
  onPress: () => void;
  primary?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: spacing.sm,
        minHeight: 48,
        borderRadius: radius.md,
        backgroundColor: primary ? colors.ink : colors.surfaceRaised,
        borderColor: colors.border,
        borderWidth: primary ? 0 : 1,
        transform: [{ scale: pressed ? 0.97 : 1 }],
      })}
    >
      {icon}
      <Text
        style={{ color: primary ? colors.surface : colors.ink, fontSize: 15, fontWeight: '600' }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function Reviews({
  data,
  others,
  myReview,
  mayReview,
  mayModerate,
}: {
  data: ListingDetail;
  others: ListingReview[];
  myReview: ListingReview | null;
  mayReview: boolean;
  mayModerate: boolean;
}) {
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const { listing } = data;
  const average = formatRating(listing.averageRating);

  const removeReview = (review: ListingReview) =>
    Alert.alert('Delete this review?', `${review.reviewerName}’s review will be removed.`, [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void supabase
            .from('listing_reviews')
            .delete()
            .eq('id', review.id)
            .then(({ error }) => {
              if (error) {
                Alert.alert('Could not delete that review', 'Please try again.');
                return;
              }
              invalidateMarket(queryClient);
            });
        },
      },
    ]);

  return (
    <Card style={{ gap: spacing.lg }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Heading>Reviews</Heading>
          <Caption>{reviewCountLabel(listing.reviewCount)}</Caption>
        </View>
        {average && listing.averageRating !== null ? (
          <View
            accessible
            accessibilityLabel={`Rated ${average} out of 5`}
            style={{ alignItems: 'flex-end' }}
          >
            <Text style={{ color: colors.ink, fontFamily: fonts.serif, fontSize: 26 }}>
              {average}
            </Text>
            <Text style={{ color: colors.gold, fontSize: 13, letterSpacing: 1 }}>
              {starString(listing.averageRating)}
            </Text>
          </View>
        ) : null}
      </View>

      {mayReview ? <ReviewForm key={myReview?.id ?? 'new'} data={data} mine={myReview} /> : null}

      {others.map((review) => (
        <View
          key={review.id}
          style={{
            gap: 4,
            paddingTop: spacing.md,
            borderTopWidth: 1,
            borderTopColor: colors.border,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
            <View style={{ flex: 1 }}>
              <Body>{review.reviewerName}</Body>
            </View>
            <Caption>{formatDate(review.updatedAt.slice(0, 10))}</Caption>
          </View>
          <View accessible accessibilityLabel={`${review.rating} out of 5 stars`}>
            <Caption>{starString(review.rating)}</Caption>
          </View>
          {review.body ? <Body muted>{review.body}</Body> : null}
          {mayModerate ? (
            <ChipRow>
              <Chip label="Delete review" onPress={() => removeReview(review)} />
            </ChipRow>
          ) : null}
          <ReportControls
            kind="review"
            subjectId={review.id}
            authorId={review.membershipId}
            authorName={review.reviewerName}
          />
        </View>
      ))}

      {!others.length && !mayReview ? <Caption>Nobody has reviewed this yet.</Caption> : null}
    </Card>
  );
}

/**
 * The viewer's own review: stars and a few words, saved over the last one
 * rather than added beside it — one neighbour, one review.
 */
function ReviewForm({ data, mine }: { data: ListingDetail; mine: ListingReview | null }) {
  const queryClient = useQueryClient();
  const { activeCommunity, membershipId } = useAuth();
  const [rating, setRating] = useState(mine?.rating ?? 0);
  const [body, setBody] = useState(mine?.body ?? '');
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const save = async () => {
    if (!activeCommunity || !membershipId) return;
    const parsed = listingReviewSchema.safeParse({ listing_id: data.listing.id, rating, body });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Choose from one to five stars');
      return;
    }
    setBusy('save');
    setError(null);
    // A review already written is changed in place. An upsert would also be
    // held to the insert rule — the listing must be on the board — and so
    // could not fix a typo on a listing its seller has since paused. A new
    // one is an upsert, so a second tap from another phone replaces rather
    // than collides with the first.
    const { error: saveError } = mine
      ? await supabase
          .from('listing_reviews')
          .update({ rating: parsed.data.rating, body: parsed.data.body })
          .eq('id', mine.id)
      : await supabase.from('listing_reviews').upsert(
          {
            community_id: activeCommunity.id,
            listing_id: parsed.data.listing_id,
            membership_id: membershipId,
            rating: parsed.data.rating,
            body: parsed.data.body,
          },
          { onConflict: 'listing_id,membership_id' },
        );
    setBusy(null);
    if (saveError) {
      setError('Your review did not go through. The listing may no longer be on the marketplace.');
      return;
    }
    setSaved(true);
    invalidateMarket(queryClient);
  };

  const remove = () =>
    Alert.alert('Delete your review?', undefined, [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          if (!mine) return;
          setBusy('delete');
          void supabase
            .from('listing_reviews')
            .delete()
            .eq('id', mine.id)
            .then(({ error: deleteError }) => {
              setBusy(null);
              if (deleteError) {
                setError('Could not delete your review. Please try again.');
                return;
              }
              invalidateMarket(queryClient);
            });
        },
      },
    ]);

  return (
    <View style={{ gap: spacing.sm }}>
      {!mine && data.myEnquiryAt ? (
        <Body>You got in touch on {formatDate(data.myEnquiryAt.slice(0, 10))}. How was it?</Body>
      ) : null}
      <Caption>
        {mine
          ? 'YOUR REVIEW'
          : data.listing.kind === 'business'
            ? 'USED THEM? LEAVE A REVIEW'
            : 'BOUGHT FROM THEM? LEAVE A REVIEW'}
      </Caption>
      <StarPicker
        value={rating}
        onChange={(next) => {
          setRating(next);
          setSaved(false);
        }}
        disabled={busy !== null}
      />
      <Input
        value={body}
        onChangeText={(value) => {
          setBody(value);
          setSaved(false);
        }}
        placeholder="A few words for your neighbours (optional)"
        accessibilityLabel="Your review"
        multiline
        maxLength={1000}
        style={{ minHeight: 80, textAlignVertical: 'top' }}
      />
      <Button
        label={mine ? 'Update review' : 'Post review'}
        onPress={() => void save()}
        loading={busy === 'save'}
        disabled={busy !== null || rating < 1}
      />
      {mine ? (
        <Button
          label="Delete my review"
          variant="secondary"
          onPress={remove}
          loading={busy === 'delete'}
          disabled={busy !== null}
        />
      ) : null}
      {saved ? (
        <Caption>
          {data.listing.kind === 'business'
            ? 'Thank you — your neighbours will see it.'
            : 'Thank you — the seller has been told.'}
        </Caption>
      ) : null}
      <ErrorText message={error} />
    </View>
  );
}

/**
 * For staff and the committee: take somebody's listing down, with a reason the
 * seller is sent, or put it back. Only the status changes; the words on it
 * stay the seller's, and the database holds them to that.
 */
function Moderation({ data }: { data: ListingDetail }) {
  const queryClient = useQueryClient();
  const { listing } = data;
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const removed = listing.status === 'removed';

  const apply = async (status: 'removed' | 'active') => {
    setBusy(true);
    setError(null);
    const { error: updateError } = await supabase
      .from('listings')
      .update(
        status === 'removed'
          ? { status, removed_reason: reason.trim().slice(0, 500) || null }
          : { status, removed_reason: null },
      )
      .eq('id', listing.id);
    setBusy(false);
    if (updateError) {
      setError('That did not go through. Pull down to refresh and try again.');
      return;
    }
    setReason('');
    invalidateMarket(queryClient);
  };

  const takeDown = () =>
    Alert.alert(
      'Take this listing down?',
      'It leaves the marketplace and the seller is told why. You can restore it later.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Take down', style: 'destructive', onPress: () => void apply('removed') },
      ],
    );

  return (
    <Card style={{ gap: spacing.md }}>
      <View style={{ gap: 2 }}>
        <Heading>Moderation</Heading>
        <Caption>
          {removed
            ? 'Taken down. Restoring puts it back on the marketplace as the seller left it.'
            : 'If this breaks the society’s rules, take it down. The seller is told why.'}
        </Caption>
      </View>
      {removed ? (
        <Button
          label="Restore listing"
          variant="secondary"
          onPress={() => void apply('active')}
          loading={busy}
        />
      ) : (
        <>
          <Input
            label="Reason for the seller"
            value={reason}
            onChangeText={setReason}
            placeholder="e.g. Not allowed under the society’s bye-laws"
            multiline
            maxLength={500}
          />
          <Button label="Take down" variant="secondary" onPress={takeDown} loading={busy} />
        </>
      )}
      <ErrorText message={error} />
    </Card>
  );
}

/**
 * What a shop sells (1213.0100): each item with its price, photo and whether
 * it is available today; sold out stays on the list, greyed. The owner taps
 * an item to change it, or adds another.
 */
function ShopItems({
  items,
  title,
  owner,
  onAdd,
  onEdit,
}: {
  items: ShopItem[];
  title: string;
  owner: boolean;
  onAdd: () => void;
  onEdit: (item: ShopItem) => void;
}) {
  const { colors } = useTheme();
  return (
    <Card style={{ gap: spacing.md }}>
      <View style={{ gap: 2 }}>
        <Heading>{owner ? 'What your shop sells' : `What ${title} sells`}</Heading>
        {owner && !items.length ? (
          <Caption>
            List what you sell one by one, each with its price, so neighbours see the whole menu
            before they message you.
          </Caption>
        ) : null}
      </View>
      {items.map((item) => {
        const row = (
          <View style={{ flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' }}>
            {item.photoUrl ? (
              <Image
                source={{ uri: item.photoUrl }}
                accessibilityIgnoresInvertColors
                style={{
                  width: 56,
                  height: 56,
                  borderRadius: radius.sm,
                  backgroundColor: colors.surfaceSunken,
                  opacity: item.available ? 1 : 0.45,
                }}
              />
            ) : (
              <View
                style={{
                  width: 56,
                  height: 56,
                  borderRadius: radius.sm,
                  backgroundColor: colors.surfaceSunken,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Package size={22} color={colors.inkSubtle} strokeWidth={1.75} />
              </View>
            )}
            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'baseline' }}>
                <View style={{ flex: 1 }}>
                  <Body muted={!item.available}>{item.name}</Body>
                </View>
                {item.priceNote ? <Body muted={!item.available}>{item.priceNote}</Body> : null}
              </View>
              {item.description ? <Caption>{item.description}</Caption> : null}
              {!item.available ? <Caption tone="warning">Not available today</Caption> : null}
            </View>
          </View>
        );
        return owner ? (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            accessibilityLabel={`Change ${item.name}`}
            onPress={() => onEdit(item)}
            style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1, minHeight: minTapTarget })}
          >
            {row}
          </Pressable>
        ) : (
          <View key={item.id}>{row}</View>
        );
      })}
      {owner ? (
        <Pressable
          accessibilityRole="button"
          onPress={onAdd}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: spacing.sm,
            minHeight: minTapTarget,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Plus size={18} color={colors.accent} strokeWidth={2} />
          <Text style={{ color: colors.accent, fontSize: 15, fontWeight: '600' }}>Add an item</Text>
        </Pressable>
      ) : null}
    </Card>
  );
}
