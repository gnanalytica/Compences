import { createAdminSupabase } from '@compences/supabase/server';
import type { FcLinkStore } from './link';

/**
 * The Field Companion link in the database, through the service role.
 *
 * The secret lives in fc_link_secrets, which no client role can read, so the
 * committee's own session cannot store or sign with it. Every query here is
 * pinned to one society or one link id; the society always comes from the
 * signed-in member's context, never from the form.
 */
export function liveFcLinkStore(): FcLinkStore {
  const db = createAdminSupabase();

  return {
    async liveLink(communityId) {
      const { data, error } = await db
        .from('fc_links')
        .select('id, fc_link_id, fc_org_name')
        .eq('community_id', communityId)
        .is('revoked_at', null)
        .maybeSingle();
      if (error) {
        console.error('[fc-link] live link read failed', error.code);
        return 'error';
      }
      return data ? { id: data.id, fcLinkId: data.fc_link_id, orgName: data.fc_org_name } : null;
    },

    async secretFor(fcLinkId) {
      const { data, error } = await db.rpc('fc_link_lookup', { p_fc_link: fcLinkId });
      if (error) console.error('[fc-link] secret read failed', error.code);
      return data?.[0]?.secret ?? null;
    },

    async store({ communityId, actorMembershipId, fcLinkId, orgName, secret }) {
      // fc_store_link checks again that the actor is on this society's
      // committee, and refuses a second live link.
      const { data, error } = await db.rpc('fc_store_link', {
        p_community: communityId,
        p_actor: actorMembershipId,
        p_fc_link: fcLinkId,
        p_org_name: orgName,
        p_secret: secret,
      });
      if (error) {
        console.error('[fc-link] storing the link failed', error.code);
        return null;
      }
      return data ?? null;
    },

    async revoke(fcLinkId) {
      const { data, error } = await db.rpc('fc_unlink', { p_fc_link: fcLinkId });
      if (error) {
        console.error('[fc-link] unlink failed', error.code);
        return 'error';
      }
      return data === true ? 'revoked' : 'not_linked';
    },

    async audit({ communityId, actorUserId, action, entityId, metadata }) {
      const { error } = await db.from('audit_logs').insert({
        community_id: communityId,
        actor_user_id: actorUserId,
        action,
        entity_type: 'fc_link',
        entity_id: entityId,
        channel: 'web',
        metadata,
      });
      if (error) console.error('[fc-link] audit row failed', error.code);
    },
  };
}
