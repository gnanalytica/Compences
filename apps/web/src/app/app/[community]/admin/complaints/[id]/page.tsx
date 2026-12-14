import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { requireCapability } from '@/lib/auth';
import { PageBody, PageHeader } from '@/components/page-header';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { complaintNumber } from '../../../complaints/complaint-bits';
import { ComplaintView, complaintSummary } from '../../../complaints/complaint-view';
import { canTake, loadComplaint, societyPeople } from '../../../complaints/data';
import { AssignForm, StatusForm } from '../complaint-forms';

export const metadata = { title: 'Complaint' };

/**
 * One complaint, for staff and the committee to work: what is wrong and its
 * photos, who has it, where it stands, and everything that happened to it.
 */
export default async function AdminComplaintPage(
  props: PageProps<'/app/[community]/admin/complaints/[id]'>,
) {
  const { community: slug, id } = await props.params;
  const { community } = await requireCapability(slug, 'events:manage');
  const base = `/app/${community.slug}`;
  const [complaint, people] = await Promise.all([
    loadComplaint(community.id, id),
    societyPeople(community.id),
  ]);
  if (!complaint) notFound();

  const takers = [...people.values()]
    .filter(canTake)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ id: personId, name, role }) => ({ id: personId, name, role }));

  return (
    <>
      <PageHeader
        title={`${complaintNumber(complaint.number)} · ${complaint.title}`}
        description={complaintSummary(complaint)}
      />
      <PageBody>
        <div className="mx-auto max-w-4xl space-y-5">
          <Link
            href={`${base}/admin/complaints`}
            className="text-ink-muted hover:text-ink inline-flex items-center gap-1 text-sm pointer-coarse:min-h-11"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            All complaints
          </Link>
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
            <ComplaintView complaint={complaint} people={people} />
            <div className="space-y-5">
              <Card>
                <CardHeader title="Who has it" />
                <CardBody>
                  <AssignForm
                    slug={slug}
                    complaintId={complaint.id}
                    assigneeId={complaint.assignee_id}
                    people={takers}
                  />
                </CardBody>
              </Card>
              <Card>
                <CardHeader title="Where it stands" />
                <CardBody>
                  <StatusForm slug={slug} complaintId={complaint.id} status={complaint.status} />
                </CardBody>
              </Card>
            </div>
          </div>
        </div>
      </PageBody>
    </>
  );
}
