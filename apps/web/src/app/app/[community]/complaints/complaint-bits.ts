import type { Enums } from '@compences/supabase';
import type { Tone } from '@/components/ui/badge';

/**
 * Words for a complaint, shared by the resident's pages and the admin's, so
 * a status or a timeline line reads the same wherever it is shown.
 */

export type ComplaintStatus = Enums<'complaint_status'>;
export type ComplaintCategory = Enums<'complaint_category'>;

export const COMPLAINT_STATUSES: ComplaintStatus[] = [
  'open',
  'in_progress',
  'resolved',
  'closed',
  'rejected',
];

export const STATUS_LABEL: Record<ComplaintStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  resolved: 'Resolved',
  closed: 'Closed',
  rejected: 'Not taken up',
};

export const STATUS_TONE: Record<ComplaintStatus, Tone> = {
  open: 'warning',
  in_progress: 'info',
  resolved: 'success',
  closed: 'neutral',
  rejected: 'neutral',
};

/** Still somebody's work: what the admin list shows unless asked otherwise. */
export const ACTIVE_STATUSES: ComplaintStatus[] = ['open', 'in_progress'];

export const CATEGORY_LABEL: Record<ComplaintCategory, string> = {
  plumbing: 'Plumbing',
  electrical: 'Electrical',
  lift: 'Lift',
  water: 'Water',
  security: 'Security',
  housekeeping: 'Housekeeping',
  parking: 'Parking',
  garden: 'Garden',
  structure: 'Structure',
  noise: 'Noise',
  other: 'Other',
};

/** C-0012, as the database numbers it; a society past C-9999 keeps counting. */
export function complaintNumber(number: number): string {
  return `C-${number < 10000 ? String(number).padStart(4, '0') : number}`;
}

/** Where it is: the flat, or the place in a common area. */
export function complaintPlace(complaint: {
  area: string;
  location: string | null;
  flat: string | null;
}): string {
  if (complaint.area === 'flat') return complaint.flat ? `Flat ${complaint.flat}` : 'A flat';
  return complaint.location ? `Common area · ${complaint.location}` : 'Common area';
}

export type ComplaintEvent = {
  id: string;
  at: string;
  kind: string;
  actor_id: string | null;
  from_value: string | null;
  to_value: string | null;
  note: string | null;
};

const isStatus = (value: string | null): value is ComplaintStatus =>
  Boolean(value && (COMPLAINT_STATUSES as string[]).includes(value));

/**
 * One line of a complaint's timeline. `name` turns a membership id into a
 * name; somebody who has since left the society is "Somebody".
 */
export function timelineLine(
  event: ComplaintEvent,
  name: (membershipId: string | null) => string | null,
  raisedVia?: string | null,
): string {
  const actor = name(event.actor_id) ?? 'Somebody';
  switch (event.kind) {
    case 'raised':
      return raisedVia === 'whatsapp' ? `${actor} raised it on WhatsApp` : `${actor} raised it`;
    case 'status':
      return isStatus(event.to_value)
        ? `${actor} marked it ${STATUS_LABEL[event.to_value].toLowerCase()}`
        : `${actor} changed its status`;
    case 'assigned': {
      if (!event.to_value) {
        const from = name(event.from_value);
        return from ? `${actor} took it off ${from}` : `${actor} unassigned it`;
      }
      const to = name(event.to_value) ?? 'somebody';
      return event.to_value === event.actor_id
        ? `${actor} took it on`
        : `${actor} gave it to ${to}`;
    }
    default:
      return `${actor} added a note`;
  }
}
