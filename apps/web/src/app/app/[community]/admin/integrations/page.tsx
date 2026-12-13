import { requireCapability } from '@/lib/auth';
import { getSupabase } from '@/lib/supabase/server';
import { fieldCompanionUrl } from '@/lib/fc/link';
import { PageBody, PageHeader } from '@/components/page-header';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { FieldCompanionCard } from './field-companion-card';

export const metadata = { title: 'Integrations' };

/**
 * Other apps the society lets in. One for now: Field Companion, the WhatsApp
 * assistant. Committee only, because linking decides what leaves the society.
 */
export default async function IntegrationsPage(
  props: PageProps<'/app/[community]/admin/integrations'>,
) {
  const { community: slug } = await props.params;
  const { community } = await requireCapability(slug, 'roles:manage');
  const supabase = await getSupabase();

  // The committee's own session: fc_links is readable by the committee, and
  // the secret beside it is not readable by anybody but the service role.
  const { data: link } = await supabase
    .from('fc_links')
    .select('fc_org_name, linked_at')
    .eq('community_id', community.id)
    .is('revoked_at', null)
    .maybeSingle();

  return (
    <>
      <PageHeader title="Integrations" description={community.name} />
      <PageBody>
        <div className="mx-auto max-w-3xl space-y-5">
          <Card id="field-companion" className="scroll-mt-20">
            <CardHeader
              title="Field Companion"
              description="Residents, staff and the committee ask about the society on WhatsApp."
            />
            <CardBody>
              <FieldCompanionCard
                slug={community.slug}
                link={link ? { orgName: link.fc_org_name, linkedAt: link.linked_at } : null}
                available={fieldCompanionUrl() !== null}
                intro={<WhatIsShared />}
              />
            </CardBody>
          </Card>
        </div>
      </PageBody>
    </>
  );
}

/** Said before the code is typed in, because typing it is the consent. */
function WhatIsShared() {
  return (
    <div className="text-ink space-y-2 text-sm">
      <p>
        Ask your Field Companion admin for a link code (it looks like{' '}
        <span className="font-mono">CP-XXXX-XXXX</span> and lasts 30 minutes). Once linked, Field
        Companion can read:
      </p>
      <ul className="text-ink-muted list-disc space-y-1 pl-5">
        <li>the society’s name</li>
        <li>published events and campaigns, with their totals</li>
        <li>notices, marketplace listings and open polls (never a tally or a vote)</li>
        <li>
          the asking member’s own items: their contributions, tasks, sign-ups and volunteering
        </li>
        <li>
          for staff and the committee, what waits in the to-do list; for the committee, the money
        </li>
      </ul>
      <p className="text-ink-muted">
        Nothing is approved, paid or voted from chat; those end in a link back here. Residents only
        reach it once Field Companion turns residents on for its organisation.
      </p>
    </div>
  );
}
