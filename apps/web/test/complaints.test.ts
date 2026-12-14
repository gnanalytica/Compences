import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bottomNavItems, visibleNav } from '@/components/nav-items';
import {
  complaintNumber,
  complaintPlace,
  timelineLine,
  type ComplaintEvent,
} from '@/app/app/[community]/complaints/complaint-bits';

/**
 * The complaint pages (batch 2, U12): a resident's own complaints, and the
 * society's for staff and the committee. What they may see is decided by
 * row-level security (supabase/tests/06_complaints_test.sql); here, the
 * words, the way in, and the gates.
 */

const SRC = join(import.meta.dirname, '..', 'src');
const read = (...parts: string[]) => readFileSync(join(SRC, ...parts), 'utf8');
const APP = ['app', 'app', '[community]'];

describe('the words', () => {
  it('numbers a complaint as the database does', () => {
    expect(complaintNumber(1)).toBe('C-0001');
    expect(complaintNumber(12)).toBe('C-0012');
    expect(complaintNumber(12345)).toBe('C-12345');
  });

  it('says where it is', () => {
    expect(complaintPlace({ area: 'flat', flat: 'B-304', location: null })).toBe('Flat B-304');
    expect(complaintPlace({ area: 'flat', flat: null, location: null })).toBe('A flat');
    expect(complaintPlace({ area: 'common', flat: null, location: 'Lift B' })).toBe(
      'Common area · Lift B',
    );
    expect(complaintPlace({ area: 'common', flat: null, location: null })).toBe('Common area');
  });

  const names = new Map([
    ['m-rita', 'Rita'],
    ['m-sunil', 'Sunil'],
    ['m-dev', 'Dev'],
  ]);
  const name = (id: string | null) => (id ? (names.get(id) ?? null) : null);
  const event = (overrides: Partial<ComplaintEvent>): ComplaintEvent => ({
    id: 'x',
    at: '2026-12-15T09:00:00Z',
    kind: 'raised',
    actor_id: 'm-rita',
    from_value: null,
    to_value: 'open',
    note: null,
    ...overrides,
  });

  it('tells the timeline in plain words', () => {
    expect(timelineLine(event({}), name, 'whatsapp')).toBe('Rita raised it on WhatsApp');
    expect(timelineLine(event({}), name, 'app')).toBe('Rita raised it');
    expect(
      timelineLine(event({ kind: 'status', actor_id: 'm-sunil', to_value: 'in_progress' }), name),
    ).toBe('Sunil marked it in progress');
    expect(
      timelineLine(event({ kind: 'assigned', actor_id: 'm-sunil', to_value: 'm-dev' }), name),
    ).toBe('Sunil gave it to Dev');
    expect(
      timelineLine(event({ kind: 'assigned', actor_id: 'm-dev', to_value: 'm-dev' }), name),
    ).toBe('Dev took it on');
    expect(
      timelineLine(
        event({ kind: 'assigned', actor_id: 'm-sunil', from_value: 'm-dev', to_value: null }),
        name,
      ),
    ).toBe('Sunil took it off Dev');
    // Somebody who has since left the society.
    expect(timelineLine(event({ actor_id: 'm-gone' }), name, 'app')).toBe('Somebody raised it');
    expect(timelineLine(event({ actor_id: null, kind: 'status', to_value: 'odd' }), name)).toBe(
      'Somebody changed its status',
    );
  });
});

describe('the way in', () => {
  const hrefs = (role: 'resident' | 'staff' | 'committee') =>
    visibleNav('arkala', role).flatMap((group) => group.items.map((item) => item.href));

  it('gives every member their own complaints, and staff the society’s', () => {
    for (const role of ['resident', 'staff', 'committee'] as const) {
      expect(hrefs(role), role).toContain('/app/arkala/complaints');
    }
    expect(hrefs('resident')).not.toContain('/app/arkala/admin/complaints');
    expect(hrefs('staff')).toContain('/app/arkala/admin/complaints');
    expect(hrefs('committee')).toContain('/app/arkala/admin/complaints');
  });

  it('leaves the bottom bar as it was', () => {
    for (const role of ['resident', 'staff', 'committee'] as const) {
      const bar = bottomNavItems('arkala', role).map((item) => item.href);
      expect(
        bar.some((href) => href.includes('complaints')),
        role,
      ).toBe(false);
    }
  });

  it('puts the society’s complaints on the Manage hub a phone lands on', () => {
    expect(read(...APP, 'manage', 'page.tsx')).toContain('${base}/admin/complaints');
  });
});

describe('the gates', () => {
  it('keeps the admin pages to staff and the committee', () => {
    for (const page of [
      [...APP, 'admin', 'complaints', 'page.tsx'],
      [...APP, 'admin', 'complaints', '[id]', 'page.tsx'],
    ]) {
      expect(read(...page), page.join('/')).toContain("requireCapability(slug, 'events:manage')");
    }
  });

  it('reads complaints with the viewer’s own session, never the service role', () => {
    const data = read(...APP, 'complaints', 'data.ts');
    expect(data).toContain("from '@/lib/supabase/server'");
    expect(data).not.toContain('createAdminSupabase');
    expect(data).toContain("fileUrls('complaint-photos'");
  });

  it('shows a complaint nobody may see as not found', () => {
    for (const page of [
      [...APP, 'complaints', '[id]', 'page.tsx'],
      [...APP, 'admin', 'complaints', '[id]', 'page.tsx'],
    ]) {
      expect(read(...page), page.join('/')).toContain('if (!complaint) notFound();');
    }
  });
});
