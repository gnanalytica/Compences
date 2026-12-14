import { createAdminSupabase } from '@compences/supabase/server';
import {
  FILE_FAILURE_STATUS,
  fetchFcFile,
  inBatches,
  mediaOrigins,
  parseFileRefs,
  type FileFailure,
} from './files';
import {
  FcError,
  fcCall,
  fcRoute,
  type FcContext,
  type FcDb,
  type FcDeps,
  type FcFiles,
  type FcStorage,
} from './handler';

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
  // Suite contract §9.7: a complaint, with photos as file references.
  'complain',
  // Dispatch C2: hand a task or a complaint to somebody on the staff.
  'assign_task',
] as const;

/** The only fields the newer actions take; anything else is refused. */
const ACTION_FIELDS: Partial<Record<string, string[]>> = {
  complain: ['area', 'unitId', 'location', 'category', 'title', 'details', 'photos'],
  assign_task: ['itemKind', 'taskId', 'assigneePhone', 'expectAssigneeRef'],
};

/** Where complaint photos are kept, and what they may be (§9.2). */
export const COMPLAINT_PHOTOS = {
  bucket: 'complaint-photos',
  max: 4,
  maxBytes: 10 * 1024 * 1024,
  types: ['image/jpeg', 'image/png', 'image/webp'],
} as const;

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

/**
 * The body of a read with fields of its own. The signature does not cover the
 * path, so anything not named here is refused rather than ignored.
 */
function onlyKeys(body: Record<string, unknown>, allowed: string[]) {
  const extra = Object.keys(body).filter((key) => !['ref', 'phone', ...allowed].includes(key));
  if (extra.length) throw invalid(`Unexpected ${extra.join(', ')}`);
}

/** What fc_act answered, as the act route answers it. */
function actAnswer(outcome: unknown) {
  const answer = outcome as { ok?: boolean; result?: unknown; url?: string | null } | null;
  return {
    ok: true,
    result: answer?.result ?? {},
    ...(answer?.url ? { url: answer.url } : {}),
  };
}

/** An fc_act refusal, with a message when the database gave only a code. */
function withMessage(error: unknown): unknown {
  if (error instanceof FcError && error.message === error.code) {
    return new FcError(error.status, error.code, ACT_MESSAGES[error.code] ?? error.code);
  }
  return error;
}

/**
 * A complaint (§9.7). Its photos come as file references; each is fetched,
 * checked and stored at {community}/complaints/{requestId}/{i}.{ext} before
 * fc_act records the complaint. A retry of a request already answered gets
 * that answer before anything is fetched, so it works even after the links
 * have expired. A fetch that fails is never the answer kept for the request:
 * nothing is recorded, and the same requestId can be sent again.
 */
async function complain(
  context: FcContext,
  actor: Record<string, unknown>,
  requestId: string,
  args: Record<string, unknown>,
) {
  const seen = await fcCall(context.db, 'fc_act_seen', {
    ...actor,
    p_request_id: requestId,
    p_action: 'complain',
  });
  if (seen) return actAnswer(seen);

  // Whatever the body says about photos is replaced by what was stored here.
  const { photos: offered, ...rest } = args;
  const refs = parseFileRefs(offered, COMPLAINT_PHOTOS.max);

  let stored: {
    path: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    fcMediaId: string;
  }[] = [];
  let storage: FcStorage | null = null;
  if (refs.length) {
    const files: FcFiles | undefined = context.files;
    if (!files) throw new FcError(503, 'server_error');
    storage = files.storage(COMPLAINT_PHOTOS.bucket);
    const origins = files.origins();
    const fetched = await inBatches(refs, 2, (ref) =>
      fetchFcFile(ref, {
        allowedOrigins: origins,
        maxBytes: COMPLAINT_PHOTOS.maxBytes,
        types: COMPLAINT_PHOTOS.types,
        now: context.now,
        fetchImpl: files.fetchImpl,
      }),
    );
    const failed = fetched.find((file): file is { failure: FileFailure } => 'failure' in file);
    if (failed) {
      throw withMessage(new FcError(FILE_FAILURE_STATUS[failed.failure], failed.failure));
    }

    const target = storage;
    stored = await inBatches(refs, 2, async (ref, index) => {
      const file = fetched[index] as Exclude<(typeof fetched)[number], { failure: FileFailure }>;
      const path = `${context.link.communityId}/complaints/${requestId}/${index}.${file.ext}`;
      const outcome = await target.upload(path, file.bytes, file.contentType);
      // A retry finds what an earlier attempt stored: the same bytes, by path
      // and size, count as stored once. A failed upload is checked the same
      // way, so a duplicate that Storage words differently is not a 500.
      if (outcome !== 'stored' && (await target.size(path)) !== file.bytes.byteLength) {
        console.error('[fc] could not store a complaint photo', ref.fcMediaId);
        throw new FcError(500, 'server_error', 'Something went wrong');
      }
      return {
        path,
        mimeType: file.contentType,
        sizeBytes: file.bytes.byteLength,
        sha256: ref.sha256,
        fcMediaId: ref.fcMediaId,
      };
    });
  }

  try {
    return actAnswer(
      await fcCall(context.db, 'fc_act', {
        ...actor,
        p_request_id: requestId,
        p_action: 'complain',
        p_args: { ...rest, photos: stored },
      }),
    );
  } catch (error) {
    // Refused for good: the photos belong to nothing. Not on a conflict (the
    // paths may be the complaint that owns this requestId) and not on a 5xx
    // (the complaint may have been recorded after all).
    if (
      storage &&
      stored.length &&
      error instanceof FcError &&
      error.status < 500 &&
      error.code !== 'conflict'
    ) {
      await storage.remove(stored.map((photo) => photo.path));
    }
    throw withMessage(error);
  }
}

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

    // The signature does not cover the path, so the newer actions take only
    // their own fields (§9.4); the older ones keep what they always took.
    const own = ACTION_FIELDS[action];
    if (own) {
      const extra = Object.keys(args).filter((key) => !own.includes(key));
      if (extra.length) throw invalid(`Unexpected ${extra.join(', ')}`);
    }

    if (action === 'complain') {
      return complain(context, actor, requestId.toLowerCase(), args);
    }

    try {
      return actAnswer(
        await fcCall(context.db, 'fc_act', {
          ...actor,
          p_request_id: requestId.toLowerCase(),
          p_action: action,
          p_args: args,
        }),
      );
    } catch (error) {
      throw withMessage(error);
    }
  },

  /**
   * The asker's complaints and their flat's (`scope: "mine"`, the default), or
   * for staff and the committee the open ones (`"open"`). §9.7.
   */
  complaints: (context: FcContext) => {
    const { body } = context;
    onlyKeys(body, ['scope']);
    const scope = body.scope ?? 'mine';
    if (scope !== 'mine' && scope !== 'open') throw invalid('scope is mine or open');
    return fcCall(context.db, 'fc_complaints', { ...actorArgs(context), p_scope: scope });
  },

  /**
   * The society's open work for Field Companion's dispatch board (C1): open
   * event tasks and open complaints, 200 to a page, and the staff and the
   * committee who can take them. The body says `state: "open"`, plus
   * `after: next` for the pages after the first.
   */
  tasks: (context: FcContext) => {
    const { body } = context;
    onlyKeys(body, ['state', 'after']);
    if (body.state !== 'open') throw invalid('state must be "open"');
    const { after } = body;
    if (after !== undefined && (typeof after !== 'string' || !UUID.test(after))) {
      throw invalid('after must be the next of the page before');
    }
    return fcCall(context.db, 'fc_tasks', {
      ...actorArgs(context),
      p_state: 'open',
      ...(after ? { p_after: after.toLowerCase() } : {}),
    });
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
  file_unavailable: 'A file could not be fetched from Field Companion; send it again',
  file_refused: 'A file link does not come from Field Companion’s storage',
  file_mismatch: 'A file is not the size or the hash Field Companion said',
  file_type: 'A photo must be a JPEG, PNG or WebP image',
  too_large: 'A photo is larger than 10 MB',
};

export type FcRouteName = keyof typeof fcRoutes;

type StorageError = { statusCode?: string; status?: number; code?: string; message?: string };

/** The service role's storage, one bucket. */
export function liveStorage(bucket: string): FcStorage {
  const files = () => createAdminSupabase().storage.from(bucket);
  return {
    upload: async (path, bytes, contentType) => {
      const { error } = await files().upload(path, bytes, { contentType, upsert: false });
      if (!error) return 'stored';
      const e = error as StorageError;
      if (e.statusCode === '409' || e.status === 409 || e.code === 'ResourceAlreadyExists') {
        return 'exists';
      }
      return 'failed';
    },
    size: async (path) => {
      const { data, error } = await files().info(path);
      return error || typeof data?.size !== 'number' ? null : data.size;
    },
    remove: async (paths) => {
      const { error } = await files().remove(paths);
      if (error) console.error(`[fc] could not remove ${paths.length} stored file(s)`);
    },
  };
}

const liveDeps: FcDeps = {
  db: () => createAdminSupabase() as unknown as FcDb,
  files: () => ({ storage: liveStorage, origins: () => mediaOrigins() }),
};

/** The POST handler for one route, against the real database by default. */
export function fcHandler(name: FcRouteName, deps: FcDeps = liveDeps) {
  return fcRoute(fcRoutes[name], deps);
}
