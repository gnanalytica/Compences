import { formatDate, relativeTime } from '@compences/core';
import { Badge } from '@/components/ui/badge';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import {
  CATEGORY_LABEL,
  STATUS_LABEL,
  STATUS_TONE,
  complaintPlace,
  timelineLine,
} from './complaint-bits';
import type { ComplaintDetail, ComplaintRow, Person } from './data';

export function StatusBadge({ status }: { status: ComplaintRow['status'] }) {
  return <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>;
}

/** One line under a complaint's title: where, what kind, when. */
export function complaintSummary(complaint: ComplaintRow): string {
  return [
    complaintPlace(complaint),
    CATEGORY_LABEL[complaint.category],
    `raised ${relativeTime(complaint.created_at)}`,
  ].join(' · ');
}

/**
 * What the complaint says, its photos and what has happened to it. The same
 * on the resident's page and the admin's; only what can be done differs.
 */
export function ComplaintView({
  complaint,
  people,
}: {
  complaint: ComplaintDetail;
  people: Map<string, Person>;
}) {
  const name = (id: string | null) => (id ? (people.get(id)?.name ?? null) : null);
  const assignee = name(complaint.assignee_id);

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          title="What is wrong"
          description={[
            `Raised by ${name(complaint.raised_by) ?? 'somebody who has left'}`,
            assignee ? `with ${assignee}` : 'nobody has taken it yet',
          ].join(' · ')}
          action={<StatusBadge status={complaint.status} />}
        />
        <CardBody className="space-y-4">
          {complaint.details ? (
            <p className="text-ink text-sm leading-relaxed break-words whitespace-pre-line">
              {complaint.details}
            </p>
          ) : (
            <p className="text-ink-muted text-sm">No more was said than the title.</p>
          )}
          {complaint.photos.length ? (
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Photos">
              {complaint.photos.map((photo, index) => (
                <li key={photo.path}>
                  {photo.url ? (
                    <a
                      href={photo.url}
                      target="_blank"
                      rel="noreferrer"
                      className="border-border-base block overflow-hidden rounded-xl border"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={photo.url}
                        alt={`Photo ${index + 1} of ${complaint.photos.length}`}
                        loading="lazy"
                        className="bg-surface-sunken aspect-square w-full object-cover"
                      />
                    </a>
                  ) : (
                    <div className="border-border-base text-ink-subtle bg-surface-sunken grid aspect-square place-items-center rounded-xl border text-xs">
                      Photo not available
                    </div>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="What has happened" />
        <CardBody>
          <ol className="border-border-base space-y-4 border-l pl-4">
            {complaint.events.map((event) => (
              <li key={event.id} className="space-y-1">
                <p className="text-ink text-sm">
                  {timelineLine(event, name, complaint.raised_via)}
                </p>
                {event.note ? (
                  <p className="text-ink-muted text-sm break-words whitespace-pre-line">
                    “{event.note}”
                  </p>
                ) : null}
                <p className="text-ink-subtle text-xs">
                  <time dateTime={event.at} title={formatDate(event.at)}>
                    {relativeTime(event.at)}
                  </time>
                </p>
              </li>
            ))}
          </ol>
        </CardBody>
      </Card>
    </div>
  );
}
