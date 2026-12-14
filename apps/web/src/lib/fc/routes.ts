import { createAdminSupabase } from '@compences/supabase/server';
import { FcError, fcCall, fcRoute, type FcContext, type FcDb, type FcDeps } from './handler';

/**
 * What each /api/fc/* route does, kept here so the route files stay one line
 * and the tests can run every route against a fake database. Shapes are
 * contract v1, section 3; the SQL functions in migration 1214.0200 build
 * them, and every one of those re-checks the member, the phone and the role.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REF = /^m:([0-9a-f-]{36})$/i;

export const FC_ACTIONS = [
  'suggest',
  'register_activity',
  'volunteer',
  'add_task',
  'update_task',
  'file_expense',
] as const;

const invalid = (message: string) => new FcError(422, 'invalid', message);

function text(body: Record<string, unknown>, key: string, max: number): string {
  const value = body[key];
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throw invalid(`${key} is required`);
  }
  return value.trim();
}

function optionalText(body: Record<string, unknown>, key: string, max: number): string | null {
  const value = body[key];
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > max) throw invalid(`${key} must be text`);
  return value.trim() || null;
}

/** The member a call is for: `m:<membership id>` and the sender's phone. */
export function readActor(body: Record<string, unknown>) {
  const ref = typeof body.ref === 'string' ? REF.exec(body.ref.trim()) : null;
  if (!ref || !UUID.test(ref[1])) throw invalid('ref must be m:<membership id>');
  return { p_membership: ref[1].toLowerCase(), p_phone: text(body, 'phone', 32) };
}

const actorArgs = ({ link, body }: FcContext) => ({
  p_community: link.communityId,
  ...readActor(body),
});

/** A read that takes only the member. */
const read = (fn: string) => (context: FcContext) => fcCall(context.db, fn, actorArgs(context));

export const fcRoutes = {
  identify: (context: FcContext) =>
    fcCall(context.db, 'fc_identify', {
      p_community: context.link.communityId,
      p_phone: text(context.body, 'phone', 32),
    }),

  me: read('fc_me'),
  overview: read('fc_overview'),
  mine: read('fc_mine'),
  polls: read('fc_polls'),
  todo: read('fc_todo'),
  money: read('fc_money'),

  event: (context: FcContext) =>
    fcCall(context.db, 'fc_event', {
      ...actorArgs(context),
      // Field Companion's society_event takes up to 200 characters.
      p_event: text(context.body, 'eventId', 200),
    }),

  market: (context: FcContext) => {
    // At least as much as Field Companion's society_market takes (100 and 60).
    const query = optionalText(context.body, 'query', 100);
    const category = optionalText(context.body, 'category', 100);
    return fcCall(context.db, 'fc_market', {
      ...actorArgs(context),
      ...(query ? { p_query: query } : {}),
      ...(category ? { p_category: category } : {}),
    });
  },

  /**
   * Every write. A repeat of a requestId returns the first answer. Refusals
   * always say why, as {error, message}.
   */
  act: async (context: FcContext) => {
    const { body } = context;
    const actor = actorArgs(context);
    const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
    if (!UUID.test(requestId)) throw invalid('requestId must be a uuid');
    const action = body.action;
    if (typeof action !== 'string' || !(FC_ACTIONS as readonly string[]).includes(action)) {
      throw invalid(`action must be one of ${FC_ACTIONS.join(', ')}`);
    }
    const { ref: _ref, phone: _phone, requestId: _requestId, action: _action, ...args } = body;

    try {
      const outcome = (await fcCall(context.db, 'fc_act', {
        ...actor,
        p_request_id: requestId.toLowerCase(),
        p_action: action,
        p_args: args,
      })) as { ok?: boolean; result?: unknown; url?: string | null } | null;
      return {
        ok: true,
        result: outcome?.result ?? {},
        ...(outcome?.url ? { url: outcome.url } : {}),
      };
    } catch (error) {
      if (error instanceof FcError && error.message === error.code) {
        throw new FcError(error.status, error.code, ACT_MESSAGES[error.code] ?? error.code);
      }
      throw error;
    }
  },

  /**
   * One page of the society's flats for Field Companion's setup directory
   * (contract v1, section 5): `{flats: [{id, block, number,
   * propalanceUnitId?}], next?}`, in id order. The society is the link's own.
   *
   * The body is exactly `{"list": "flats"}`, plus `"after": next` for the
   * pages after the first. The signature does not cover the path, so the
   * body must say which route it is for: `{}` is unlink's, and a body with a
   * phone is a member read's. Anything else is refused before any query.
   */
  flats: async ({ db, link, body }: FcContext) => {
    const { list, after, ...rest } = body;
    if (list !== 'flats' || Object.keys(rest).length) {
      throw invalid('The body must be {"list": "flats", "after"?: next}');
    }
    if (after !== undefined && (typeof after !== 'string' || !UUID.test(after))) {
      throw invalid('after must be the next of the page before');
    }
    return fcCall(db, 'fc_flats', {
      p_community: link.communityId,
      ...(after ? { p_after: after.toLowerCase() } : {}),
    });
  },

  /**
   * Field Companion only ever signs `{}` for this, and no other route takes
   * `{}`. Anything else is some other signed request replayed here (the
   * signature does not cover the path), and is refused before the link is
   * touched.
   */
  unlink: async ({ db, link, body }: FcContext) => {
    if (Object.keys(body).length !== 0) throw new FcError(422, 'invalid');
    await fcCall(db, 'fc_unlink', { p_fc_link: link.linkId });
    return { unlinked: true };
  },
} satisfies Record<string, (context: FcContext) => Promise<unknown>>;

const ACT_MESSAGES: Record<string, string> = {
  not_allowed: 'This person is not allowed to do that',
  not_found: 'That no longer exists, or is not in this society',
};

export type FcRouteName = keyof typeof fcRoutes;

const liveDeps: FcDeps = { db: () => createAdminSupabase() as unknown as FcDb };

/** The POST handler for one route, against the real database by default. */
export function fcHandler(name: FcRouteName, deps: FcDeps = liveDeps) {
  return fcRoute(fcRoutes[name], deps);
}
