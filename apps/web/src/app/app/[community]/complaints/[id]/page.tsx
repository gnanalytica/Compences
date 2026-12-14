import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { can } from '@compences/core';
import { requireCommunity } from '@/lib/auth';
import { PageBody, PageHeader } from '@/components/page-header';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { CloseComplaintForm } from '../close-form';
import { complaintNumber } from '../complaint-bits';
import { ComplaintView, complaintSummary } from '../complaint-view';
import { loadComplaint, societyPeople } from '../data';

export const metadata = { title: 'Complaint' };

/**
 * One complaint: what is wrong, its photos, and what has happened to it.
 * Anybody who may see it gets this page (row-level security decides);
 * whoever raised it may also close it. Staff and the committee work on it
 * from Manage → Complaints.
 */
export default async function ComplaintPage(props: PageProps<'/app/[community]/complaints/[id]'>) {
  const { community: slug, id } = await props.params;
  const { community, membership, role } = await requireCommunity(slug);
  const base = `/app/${community.slug}`;
  const [complaint, people] = await Promise.all([
    loadComplaint(community.id, id),
    societyPeople(community.id),
  ]);
  if (!complaint) notFound();

  const mine = complaint.raised_by === membership.id;
  const open = complaint.status !== 'closed' && complaint.status !== 'rejected';

  return (
    <>
      <PageHeader
        title={`${complaintNumber(complaint.number)} · ${complaint.title}`}
        description={complaintSummary(complaint)}
      />
      <PageBody>
        <div className="mx-auto max-w-3xl space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Link
              href={`${base}/complaints`}
              className="text-ink-muted hover:text-ink inline-flex items-center gap-1 text-sm pointer-coarse:min-h-11"
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" />
              My complaints
            </Link>
            {can(role, 'events:manage') ? (
              <Link
                href={`${base}/admin/complaints/${complaint.id}`}
                className="text-accent inline-flex items-center gap-1 text-sm hover:underline pointer-coarse:min-h-11"
              >
                Manage this complaint
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </Link>
            ) : null}
          </div>
          <ComplaintView complaint={complaint} people={people} />
          {mine && open ? (
            <Card>
              <CardHeader
                title="Sorted?"
                description="Close it once it is fixed, or if it no longer needs doing."
              />
              <CardBody>
                <CloseComplaintForm slug={slug} complaintId={complaint.id} />
              </CardBody>
            </Card>
          ) : null}
        </div>
      </PageBody>
    </>
  );
}
