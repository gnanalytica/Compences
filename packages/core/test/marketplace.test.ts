import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { can } from '../src/roles';
import { notificationAppRoute, notificationWebPath } from '../src/notifications';
import {
  enquiryCountLine,
  shopItemSchema,
  KIND_CATEGORIES,
  LISTING_CATEGORIES,
  LISTING_CATEGORY_HINT,
  LISTING_CATEGORY_LABEL,
  LISTING_KINDS,
  LISTING_KIND_ACTION,
  LISTING_KIND_HINT,
  LISTING_KIND_LABEL,
  LISTING_KIND_PLURAL,
  LISTING_KIND_PRICE,
  LISTING_KIND_TITLE,
  closedLabel,
  formatRating,
  isListingKind,
  isOnceOffKind,
  isReviewedKind,
  listingEnquiryText,
  isListingCategory,
  isListingCurrent,
  listingReviewSchema,
  listingSchema,
  listingScore,
  reviewCountLabel,
  starString,
  telLink,
  whatsappLink,
} from '../src/marketplace';

// The latest migration to redraw the listings constraints.
const MIGRATION = join(
  __dirname,
  '../../../supabase/migrations/20261118000100_sell_it_once_ask_for_it_open_a_shop.sql',
);

describe('marketplace categories', () => {
  it('each have a label and a hint', () => {
    for (const category of LISTING_CATEGORIES) {
      expect(LISTING_CATEGORY_LABEL[category]).toBeTruthy();
      expect(LISTING_CATEGORY_HINT[category]).toBeTruthy();
    }
  });

  it('match the set the database accepts', () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    const block = sql.match(/listings_category_known check \(category in \(([^)]*)\)/);
    expect(block).not.toBeNull();
    const inDb = [...block![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(inDb).toEqual([...LISTING_CATEGORIES]);
  });

  it('offer each kind only categories that exist, and none twice', () => {
    for (const kind of LISTING_KINDS) {
      const offered = KIND_CATEGORIES[kind];
      expect(offered.length).toBeGreaterThan(3);
      expect(new Set(offered).size).toBe(offered.length);
      for (const category of offered) expect(isListingCategory(category)).toBe(true);
    }
    expect(KIND_CATEGORIES.sale).toContain('furniture');
    expect(KIND_CATEGORIES.sale).not.toContain('tuition');
    expect(KIND_CATEGORIES.wanted).toContain('tuition');
    expect(KIND_CATEGORIES.business).toContain('laundry');
  });

  it('rejects one it does not know', () => {
    expect(isListingCategory('home_food')).toBe(true);
    expect(isListingCategory('weapons')).toBe(false);
    expect(isListingCategory(undefined)).toBe(false);
  });
});

describe('marketplace kinds', () => {
  it('match the set the database accepts', () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    const block = sql.match(/listings_kind_known\s+check \(kind in \(([^)]*)\)/);
    expect(block).not.toBeNull();
    const inDb = [...block![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(inDb).toEqual([...LISTING_KINDS]);
  });

  it('each say what they are, on a badge, a filter, a button and a form', () => {
    for (const kind of LISTING_KINDS) {
      for (const words of [
        LISTING_KIND_LABEL[kind],
        LISTING_KIND_PLURAL[kind],
        LISTING_KIND_ACTION[kind],
        LISTING_KIND_HINT[kind],
        LISTING_KIND_TITLE[kind].label,
        LISTING_KIND_TITLE[kind].placeholder,
        LISTING_KIND_PRICE[kind].label,
        LISTING_KIND_PRICE[kind].placeholder,
      ]) {
        expect(words).toBeTruthy();
      }
    }
    expect(isListingKind('sale')).toBe(true);
    expect(isListingKind('auction')).toBe(false);
  });

  it('review what is offered again and again, and close what is done once', () => {
    expect(LISTING_KINDS.filter(isReviewedKind)).toEqual(['offer', 'shop', 'business']);
    expect(LISTING_KINDS.filter(isOnceOffKind)).toEqual(['sale', 'wanted']);
    expect(closedLabel('sale')).toBe('Sold');
    expect(closedLabel('wanted')).toBe('Found');
  });

  it('review the same kinds the database lets neighbours review', () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    const kinds = [...sql.matchAll(/l\.kind in \(([^)]*)\)/g)].map((match) =>
      [...match[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]),
    );
    expect(kinds.length).toBeGreaterThan(0);
    for (const set of kinds) expect(set).toEqual(['offer', 'shop', 'business']);
  });

  it('open a WhatsApp chat that says which post it was about', () => {
    expect(listingEnquiryText('Kids’ cycle', 'Green Valley', 'sale')).toContain(
      'saw "Kids’ cycle"',
    );
    expect(listingEnquiryText('A cooker', 'Green Valley', 'wanted')).toContain(
      'you are looking for "A cooker"',
    );
  });
});

describe('a listing form', () => {
  const base = {
    category: 'home_food',
    title: '  Jonna rotis  ',
    description: '',
    price_note: '₹15 each',
    contact_phone: '98450 10303',
    on_whatsapp: 'on',
    available_until: '',
  };

  it('normalises what a seller types', () => {
    const parsed = listingSchema.parse(base);
    expect(parsed).toEqual({
      kind: 'offer',
      category: 'home_food',
      title: 'Jonna rotis',
      description: null,
      price_note: '₹15 each',
      contact_phone: '+919845010303',
      on_whatsapp: true,
      available_until: null,
    });
  });

  it('reads an unticked WhatsApp box as no', () => {
    const { on_whatsapp: _drop, ...rest } = base;
    expect(listingSchema.parse(rest).on_whatsapp).toBe(false);
  });

  it('keeps a last day for a seasonal offer', () => {
    expect(listingSchema.parse({ ...base, available_until: '2026-11-12' }).available_until).toBe(
      '2026-11-12',
    );
  });

  it('takes the kind it is given, and only a known one', () => {
    expect(listingSchema.parse({ ...base, kind: 'sale', category: 'vehicles' }).kind).toBe('sale');
    expect(listingSchema.safeParse({ ...base, kind: 'auction' }).success).toBe(false);
  });

  it('needs a title, a known category and a phone that works', () => {
    expect(listingSchema.safeParse({ ...base, title: 'ab' }).success).toBe(false);
    expect(listingSchema.safeParse({ ...base, category: 'weapons' }).success).toBe(false);
    expect(listingSchema.safeParse({ ...base, contact_phone: 'call me' }).success).toBe(false);
  });
});

describe('a review', () => {
  const id = '6f1d3c3e-1b7a-4c1e-9a55-1b2c3d4e5f60';
  it('is one to five whole stars', () => {
    expect(listingReviewSchema.parse({ listing_id: id, rating: '4', body: '' })).toEqual({
      listing_id: id,
      rating: 4,
      body: null,
    });
    expect(listingReviewSchema.safeParse({ listing_id: id, rating: 0 }).success).toBe(false);
    expect(listingReviewSchema.safeParse({ listing_id: id, rating: 6 }).success).toBe(false);
    expect(listingReviewSchema.safeParse({ listing_id: id, rating: 3.5 }).success).toBe(false);
  });
});

describe('what the board shows', () => {
  it('drops a seasonal listing after its last day', () => {
    const crackers = { status: 'active', available_until: '2026-11-08' };
    expect(isListingCurrent(crackers, '2026-11-08')).toBe(true);
    expect(isListingCurrent(crackers, '2026-11-09')).toBe(false);
    expect(isListingCurrent({ status: 'active', available_until: null }, '2030-01-01')).toBe(true);
    expect(isListingCurrent({ status: 'paused', available_until: null })).toBe(false);
  });

  it('writes ratings and counts plainly', () => {
    expect(formatRating(4.25)).toBe('4.3');
    expect(formatRating(null)).toBeNull();
    expect(starString(4)).toBe('★★★★☆');
    expect(starString(4.6)).toBe('★★★★★');
    expect(reviewCountLabel(0)).toBe('No reviews yet');
    expect(reviewCountLabel(1)).toBe('1 review');
    expect(reviewCountLabel(12)).toBe('12 reviews');
  });

  it('does not let one five-star review outrank thirty good ones', () => {
    expect(listingScore(4.8, 30)).toBeGreaterThan(listingScore(5, 1));
    expect(listingScore(null, 0)).toBe(0);
  });

  it('links to a call and a WhatsApp chat', () => {
    expect(telLink('+91 98450 10303')).toBe('tel:+919845010303');
    expect(whatsappLink('+919845010303', 'Hi there')).toBe(
      'https://wa.me/919845010303?text=Hi%20there',
    );
  });
});

describe('who takes part in the marketplace', () => {
  it('residents and the committee post and review; staff do neither', () => {
    for (const capability of ['marketplace:post', 'marketplace:review'] as const) {
      expect(can('resident', capability)).toBe(true);
      expect(can('committee', capability)).toBe(true);
      expect(can('staff', capability)).toBe(false);
    }
  });

  it('staff and the committee can take a listing down', () => {
    expect(can('staff', 'marketplace:moderate')).toBe(true);
    expect(can('committee', 'marketplace:moderate')).toBe(true);
    expect(can('resident', 'marketplace:moderate')).toBe(false);
  });

  it('staff and the committee add outside businesses; residents do not', () => {
    expect(can('staff', 'marketplace:business')).toBe(true);
    expect(can('committee', 'marketplace:business')).toBe(true);
    expect(can('resident', 'marketplace:business')).toBe(false);
  });
});

describe('marketplace notifications', () => {
  const data = { screen: 'listing', community_slug: 'green-valley', listing_id: 'abc' };
  it('open the listing on the web and in the app', () => {
    expect(notificationWebPath(data)).toBe('/app/green-valley/market/abc');
    expect(notificationAppRoute(data)).toBe('/listing/abc');
    expect(notificationWebPath({ screen: 'market', community_slug: 'green-valley' })).toBe(
      '/app/green-valley/market',
    );
  });
  it('asking how it was goes straight to the stars', () => {
    const prompt = { ...data, review: true };
    expect(notificationWebPath(prompt)).toBe('/app/green-valley/market/abc#reviews');
    expect(notificationAppRoute(prompt)).toBe('/listing/abc?review=1');
  });
});

describe('who got in touch', () => {
  it('tells a seller how many, in words', () => {
    expect(enquiryCountLine(0, 0)).toBe('Nobody has got in touch from here yet.');
    expect(enquiryCountLine(1, 1)).toBe('1 neighbour got in touch this week.');
    expect(enquiryCountLine(3, 12)).toBe('3 neighbours got in touch this week, 12 in all.');
    expect(enquiryCountLine(0, 2)).toBe('2 neighbours got in touch, none of them this week.');
  });
});

describe('shop items', () => {
  it('trims what the owner typed and reads a checkbox as available', () => {
    const parsed = shopItemSchema.parse({
      name: '  Idli batter ',
      price_note: '₹90 a kg',
      description: '',
      available: 'on',
    });
    expect(parsed).toEqual({
      name: 'Idli batter',
      price_note: '₹90 a kg',
      description: null,
      available: true,
    });
    expect(shopItemSchema.parse({ name: 'Podi' }).available).toBe(false);
    expect(shopItemSchema.safeParse({ name: 'x' }).success).toBe(false);
  });
});
