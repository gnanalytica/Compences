import Link from 'next/link';
import { ArrowRight, MessageSquareWarning } from 'lucide-react';
import { can } from '@compences/core';
import { requireCommunity } from '@/lib/auth';
import { PageBody, PageHeader } from '@/components/page-header';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { complaintNumber } from './complaint-bits';
import { StatusBadge, complaintSummary } from './complaint-view';
import { listComplaints } from './data';

export const metadata = { title: 'My complaints' };

/**
 * A member's complaints: the ones they raised, and the ones about the flat
 * they live in (somebody else in the family may have raised it). Raising one
 * is done on WhatsApp for now: tell Field Companion what is wrong and send
 * the photos.
 *
 * Staff and the committee also see this page for what they raised
 * themselves; the society's complaints are under Manage → Complaints.
 */
export default async function MyComplaintsPage(props: PageProps<'/app/[community]/complaints'>) {
  const { community: slug } = await props.params;
  const { community, membership, role, unitIds } = await requireCommunity(slug);
  const base = `/app/${community.slug}`;
  const complaints = await listComplaints(community.id, {
    mine: { membershipId: membership.id, unitIds },
  });
  const staff = can(role, 'events:manage');

  return (
    <>
      <PageHeader
        title="My complaints"
        description="What you, or someone in your flat, raised with the society, and where each one is."
        action={
          staff ? (
            <Link
              href={`${base}/admin/complaints`}
              className="text-accent inline-flex items-center gap-1 text-sm hover:underline pointer-coarse:min-h-11"
            >
              All complaints
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </Link>
          ) : null
        }
      />
      <PageBody>
        <div className="mx-auto max-w-3xl space-y-4">
          <p className="text-ink-muted text-sm">
            To raise a complaint, tell Field Companion on WhatsApp what is wrong and send a photo or
            two. It shows up here, and the staff and the committee are told.
          </p>
          <Card>
            {complaints.length ? (
              <ul className="divide-border-base divide-y">
                {complaints.map((complaint) => (
                  <li key={complaint.id}>
                    <Link
                      href={`${base}/complaints/${complaint.id}`}
                      className="hover:bg-surface-sunken flex items-start gap-3 px-5 py-4"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="text-ink block text-sm font-medium break-words">
                          <span className="text-ink-muted font-normal tabular-nums">
                            {complaintNumber(complaint.number)}
                          </span>{' '}
                          {complaint.title}
                        </span>
                        <span className="text-ink-muted mt-0.5 block text-xs">
                          {complaintSummary(complaint)}
                        </span>
                      </span>
                      <StatusBadge status={complaint.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                icon={<MessageSquareWarning className="size-6" aria-hidden="true" />}
                title="No complaints"
                description="Nothing you or your flat raised. When something needs fixing, tell Field Companion on WhatsApp."
              />
            )}
          </Card>
        </div>
      </PageBody>
    </>
  );
}
