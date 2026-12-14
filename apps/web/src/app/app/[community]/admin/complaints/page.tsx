import Link from 'next/link';
import { MessageSquareWarning } from 'lucide-react';
import { requireCapability } from '@/lib/auth';
import { PageBody, PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Select } from '@/components/ui/field';
import {
  ACTIVE_STATUSES,
  COMPLAINT_STATUSES,
  STATUS_LABEL,
  complaintNumber,
  type ComplaintStatus,
} from '../../complaints/complaint-bits';
import { StatusBadge, complaintSummary } from '../../complaints/complaint-view';
import { canTake, listComplaints, societyPeople } from '../../complaints/data';

export const metadata = { title: 'Complaints' };

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/**
 * The society's complaints, for staff and the committee: open and in
 * progress unless asked otherwise, newest first, filtered by status and by
 * who has them. The filters live in the address, so a filtered list can be
 * shared or bookmarked.
 */
export default async function AdminComplaintsPage(
  props: PageProps<'/app/[community]/admin/complaints'>,
) {
  const { community: slug } = await props.params;
  const search = await props.searchParams;
  const { community, membership } = await requireCapability(slug, 'events:manage');
  const base = `/app/${community.slug}`;

  const statusParam = one(search.status) ?? 'active';
  const status: ComplaintStatus | 'active' | 'all' =
    statusParam === 'all' || (COMPLAINT_STATUSES as string[]).includes(statusParam)
      ? (statusParam as ComplaintStatus | 'all')
      : 'active';
  const people = await societyPeople(community.id);
  const takers = [...people.values()].filter(canTake).sort((a, b) => a.name.localeCompare(b.name));
  const assigneeParam = one(search.assignee) ?? 'anyone';
  const assignee =
    assigneeParam === 'nobody' || assigneeParam === 'anyone'
      ? assigneeParam
      : assigneeParam === 'me'
        ? membership.id
        : people.has(assigneeParam)
          ? assigneeParam
          : 'anyone';

  const complaints = await listComplaints(community.id, {
    statuses: status === 'all' ? undefined : status === 'active' ? ACTIVE_STATUSES : [status],
    assignee: assignee === 'anyone' ? undefined : assignee,
  });
  const name = (id: string | null) => (id ? (people.get(id)?.name ?? null) : null);

  return (
    <>
      <PageHeader
        title="Complaints"
        description={
          complaints.length
            ? `${complaints.length} ${complaints.length === 1 ? 'complaint' : 'complaints'}${complaints.length === 200 ? ' (the latest 200)' : ''}`
            : 'What residents and staff have raised, and who is on each one.'
        }
      />
      <PageBody>
        <div className="mx-auto max-w-4xl space-y-4">
          <form
            method="get"
            className="flex flex-wrap items-end gap-3"
            aria-label="Filter complaints"
          >
            <label className="block space-y-1.5">
              <span className="text-ink block text-sm font-medium">Status</span>
              <Select name="status" defaultValue={status} className="w-auto min-w-40">
                <option value="active">Open or in progress</option>
                {COMPLAINT_STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {STATUS_LABEL[value]}
                  </option>
                ))}
                <option value="all">All</option>
              </Select>
            </label>
            <label className="block space-y-1.5">
              <span className="text-ink block text-sm font-medium">With</span>
              <Select
                name="assignee"
                defaultValue={assigneeParam === 'me' ? 'me' : assignee}
                className="w-auto min-w-40"
              >
                <option value="anyone">Anyone or nobody</option>
                <option value="nobody">Nobody yet</option>
                <option value="me">Me</option>
                {takers
                  .filter((person) => person.id !== membership.id)
                  .map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                    </option>
                  ))}
              </Select>
            </label>
            <Button type="submit" variant="secondary" size="md">
              Show
            </Button>
          </form>

          <Card>
            {complaints.length ? (
              <ul className="divide-border-base divide-y">
                {complaints.map((complaint) => (
                  <li key={complaint.id}>
                    <Link
                      href={`${base}/admin/complaints/${complaint.id}`}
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
                          {' · '}
                          {name(complaint.assignee_id) ?? 'nobody has it'}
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
                title="No complaints here"
                description="Nothing matches these filters. Residents raise complaints on WhatsApp, through Field Companion."
              />
            )}
          </Card>
        </div>
      </PageBody>
    </>
  );
}
