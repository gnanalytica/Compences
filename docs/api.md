# API reference

Two doors into the same data, both at `https://<your-host>`:

- **`/api/v1/*`** — a plain REST surface
- **`/api/mcp`** — the same operations as MCP tools, for AI assistants

Both accept either an **API key** or a **user token**, and neither is a way
around row-level security for a signed-in user.

A third, **`/api/fc/*`**, is only for Field Companion, the WhatsApp assistant,
and only once a society's committee has linked it; see
[Field Companion](#field-companion-apifc) below. The
[builder handover](#builder-handover-propalance) is how a society can start
with its flats from Propalance.

---

## Authentication

### API keys

Created under **Admin → API & AI access**. Send as a bearer token:

```
Authorization: Bearer sam_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

A key is bound to one society and cannot reach another, whatever it asks for.
Its **scopes** decide what it can do. A `:write` scope implies the matching
`:read`, so granting `events:write` alone is enough to both read and create
events.

| Scope                 | Grants                                                           |
| --------------------- | ---------------------------------------------------------------- |
| `events:read`         | Read events, their checklists and their derived figures          |
| `events:write`        | Create draft events, add and update tasks, record a contribution |
| `expenses:read`       | Read an event's ledger                                           |
| `expenses:write`      | File an expense — it arrives pending                             |
| `activities:read`     | Read cultural activities and volunteer roles                     |
| `activities:write`    | Create an activity, send a suggestion to the committee           |
| `announcements:read`  | Read notices                                                     |
| `announcements:write` | Post notices — residents see them immediately                    |
| `members:read`        | Read the member list                                             |
| `polls:read`          | Read polls and their tallies                                     |

The plaintext key is shown once at creation and never stored. What is kept is a
SHA-256 digest in `public.api_key_secrets` — a table with RLS enabled and no
policies at all, so no client role can read a row, and comparison happens inside
the database in constant time.

Revoking a key takes effect on the next request.

### User tokens

A Supabase access token works too — this is what the mobile app sends:

```
Authorization: Bearer <supabase-access-token>
```

Requests authenticated this way run **as that user**, so RLS applies exactly as
it does in the web app and scopes are not consulted. If the user belongs to more
than one society, add `?community=<slug>`; without it the request is refused
rather than guessing which one you meant.

### What a key cannot do

Three things are deliberately out of reach of any key, at any scope, because
they are the points where the app's guarantees to residents live:

- **Publishing an event.** `POST /api/v1/events` always creates a draft.
  Residents cannot see it and it cannot take money until a human admin
  publishes it in the app.
- **Approving an expense.** Filed expenses arrive `pending`. Approval runs
  through `review_expense()`, which refuses self-approval — so an integration
  cannot both file and clear a payment.
- **Changing the surplus rule once money has arrived.** The rule is fixed at
  collection time; moving a surplus takes a resident vote.

---

## Response shape

Success:

```json
{ "data": … }
```

Failure:

```json
{
  "error": {
    "code": "forbidden",
    "message": "This key is missing the “expenses:write” scope."
  }
}
```

| `code`            | HTTP | Meaning                                                        |
| ----------------- | ---- | -------------------------------------------------------------- |
| `unauthorized`    | 401  | No credentials, or they are not valid                          |
| `forbidden`       | 403  | Authenticated, but not allowed — missing scope, or RLS said no |
| `not_found`       | 404  | No such record _in this society_                               |
| `conflict`        | 409  | Already exists                                                 |
| `invalid_request` | 422  | Validation failed; `details` carries the field errors          |
| `rate_limited`    | 429  | Too many attempts                                              |
| `server_error`    | 500  | Something broke on our side                                    |

A 404 and "exists but you may not see it" are deliberately indistinguishable.

Anywhere an endpoint takes `{event}` in its path, that is either the event's
**slug** (`ganesh-2026`) or its UUID. Slugs are the friendlier choice and are
unique within a society.

---

## Endpoints

### `GET /api/v1/me`

_Scope: `members:read`_ — the society this credential belongs to, plus the
caller's role and scopes. Worth calling first.

### `GET /api/v1/events`

_Scope: `events:read`_ — events, newest first, each with a `stats` object:
`fund_target`, `fund_raised`, `contributors`, `spent`, `available`,
`tasks_total`, `tasks_done`, `readiness`, `participants`, `volunteers`.

Query: `status` (comma-separated: `draft`, `published`, `completed`,
`cancelled`), `limit` (default 25, max 100).

### `POST /api/v1/events`

_Scope: `events:write`_ — **always creates a draft.**

```json
{
  "slug": "diwali-2026",
  "name": "Diwali Mela 2026",
  "starts_on": "2026-11-08",
  "ends_on": null,
  "emoji": "🪔",
  "venue": "Central lawn",
  "organizer": "Cultural committee",
  "description": "Two evenings of food stalls, rangoli and fireworks.",
  "expected_attendance": 400,
  "fund_target": 250000,
  "fund_rule": "carry_next_edition",
  "fund_rule_note": "Anything left over funds next year's Diwali."
}
```

`fund_rule` is one of `carry_next_edition`, `carry_related`, `general_fund`,
`refund`, `donate`. It decides what happens to a surplus and is shown to
residents **before** they contribute.

### `GET /api/v1/events/{event}`

_Scope: `events:read`_ — one event with the same `stats` block.

### `GET /api/v1/events/{event}/tasks`

_Scope: `events:read`_ — the checklist that drives `readiness`, in display
order, each with its status, assignee and due date.

### `POST /api/v1/events/{event}/tasks`

_Scope: `events:write`_

```json
{
  "name": "Book the sound system",
  "notes": "Two speakers and a cordless mic.",
  "due_on": "2026-10-28",
  "assignee_id": null
}
```

### `PATCH /api/v1/tasks/{id}`

_Scope: `events:write`_ — accepts `status` (`todo`, `in_progress`, `done`,
`blocked`), `assignee_id`, `due_on`. Marking a task `done` stamps
`completed_at` in the database, not in the client.

### `GET /api/v1/events/{event}/ledger`

_Scope: `expenses:read`_ — the money in one place: the event, its `stats`,
every expense the caller may see, with `vendor`, `paid_by`, `method`,
`bill_url`, and the names of who requested and who approved it, and
`movements`: every sum the committee moved into the event (a closed event's
leftover, money from the society balance, an overspend paid back) or out of it
when it closed, each with a `direction` of `in` or `out`.

RLS decides that last part. A key acting as a resident sees **approved**
expenses only; a committee key also sees pending and rejected ones.

### `POST /api/v1/expenses`

_Scope: `expenses:write`_ — files an expense as `pending`.

```json
{
  "event_id": "ganesh-2026",
  "name": "Sound system",
  "category": "sound",
  "amount": 18000,
  "vendor": "Shree Audio",
  "paid_by": "A-402",
  "method": "upi",
  "bill_url": "bills/ganesh-2026/shree-audio.pdf",
  "spent_on": "2026-09-10"
}
```

`method` is one of `upi`, `card`, `netbanking`, `bank_transfer`, `cash`,
`cheque`, `other`.

### `POST /api/v1/contributions`

_Scope: `events:write`_ — records a contribution to an event's fund from the
member the credential belongs to.

```json
{ "event_id": "ganesh-2026", "amount": 2500, "method": "upi" }
```

The response carries `receipt_no`. The amount is **private**: it is visible to
the contributor and to admins, while the public figures are the total and the
number of contributors.

### `GET /api/v1/events/{event}/activities`

_Scope: `activities:read`_ — what residents can sign up to perform in, each with
its `interested` count, `capacity` and `practice_dates`.

### `POST /api/v1/events/{event}/activities`

_Scope: `activities:write`_

```json
{
  "name": "Children's dance",
  "emoji": "💃",
  "description": "Group performance, ages 5–12.",
  "capacity": 30,
  "practice_dates": ["2026-09-01", "2026-09-05"]
}
```

### `GET /api/v1/events/{event}/volunteers`

_Scope: `activities:read`_ — volunteer roles with `target_count`, `signed_up`
and `still_needed`.

### `POST /api/v1/suggestions`

_Scope: `activities:write`_ — sends an idea to the committee's queue. Unlike a
notice, this does **not** broadcast to residents.

```json
{
  "name": "Street food stall",
  "description": "Six stalls run by residents, profits to the fund.",
  "expected_participants": 40,
  "event_id": null
}
```

### `GET /api/v1/announcements`

_Scope: `announcements:read`_ — currently visible notices, pinned first.
Query: `limit` (default 25, max 100).

### `POST /api/v1/announcements`

_Scope: `announcements:write`_

```json
{
  "title": "Ganesh Chaturthi timings",
  "body": "Aarti at 7pm each evening, visarjan on Sunday at 4pm.",
  "audience": "all",
  "is_pinned": false,
  "event_id": null,
  "expires_at": "2026-09-20T12:00:00Z"
}
```

`audience` is one of `all`, `residents`, `committee`.

### `GET /api/v1/polls`

_Scope: `polls:read`_ — polls with their running tallies, newest first. Each
option carries `votes` and `total_votes`; **individual votes are never
returned**, by anyone, at any role. Query: `limit`.

### `GET /api/v1/members`

_Scope: `members:read`_ — active members and their roles. Query: `limit`.

### `GET /api/health`

No authentication. Liveness only; says nothing about configuration.

---

## MCP

`POST /api/mcp` speaks JSON-RPC 2.0 over the Streamable HTTP transport, in its
stateless form — one request, one response, no session to resume. Supported
methods: `initialize`, `ping`, `tools/list`, `tools/call`.

```bash
curl -X POST https://<your-host>/api/mcp \
  -H "Authorization: Bearer sam_live_…" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Sixteen tools, mapping onto the endpoints above:

| Tool                   | Scope                 |
| ---------------------- | --------------------- |
| `get_community`        | `members:read`        |
| `list_events`          | `events:read`         |
| `get_event`            | `events:read`         |
| `create_event`         | `events:write`        |
| `list_tasks`           | `events:read`         |
| `add_task`             | `events:write`        |
| `update_task`          | `events:write`        |
| `get_ledger`           | `expenses:read`       |
| `file_expense`         | `expenses:write`      |
| `list_activities`      | `activities:read`     |
| `list_volunteer_roles` | `activities:read`     |
| `list_announcements`   | `announcements:read`  |
| `post_announcement`    | `announcements:write` |
| `suggest_activity`     | `activities:write`    |
| `list_polls`           | `polls:read`          |
| `list_members`         | `members:read`        |

Tools that take an event accept its slug or its UUID, the same as the REST
paths.

`tools/list` returns only what the key's scopes allow, so an assistant is never
shown a tool that will then fail. A tool that errors reports it inside the
result (`isError: true`) rather than as a protocol error, so the model can read
the message and correct itself — validation failures come back field by field
(`starts_on: Expected a date like 2026-09-14`) so it can retry correctly.

**The write tools reach real people and real money.** `post_announcement`
notifies every resident. `file_expense` puts a claim in front of the committee.
The server's `initialize` response says so in its instructions, but scope keys
to what the integration actually needs: the read-only set is enough for
"how much have we raised and what's still unticked?", which is what most
assistants are actually asked.

---

## Field Companion (`/api/fc/*`)

Field Companion is the WhatsApp assistant. A society that links it lets its
residents, staff and committee ask about the society on WhatsApp. This door is
for Field Companion's server alone: it takes neither API keys nor user tokens,
only requests signed with the secret of a live link.

### Linking

1. A Field Companion admin makes a one-time code, `CP-XXXX-XXXX`, valid for
   30 minutes.
2. A committee member enters it in **Admin → Integrations → Field Companion**.
   The page says what will be shared before the code is typed in.
3. Compences redeems it, unsigned (the code is the credential):

   ```
   POST {FIELD_COMPANION_URL}/webhooks/compences/link
   {"code": "CP-XXXX-XXXX", "communityId": "<uuid>", "communityName": "<society>"}
   → 200 {"linkId": "<uuid>", "orgName": "<organisation>", "secret": "<64 hex>"}
     404 unknown, used or expired · 409 already_linked · 429 too many tries
   ```

4. The link is stored in `fc_links`, which the committee can read, and the
   secret in `fc_link_secrets`, which only the service role can read. An
   `audit_logs` row (`fc_link.linked`) records who linked it. If the link
   cannot be stored, Compences tells Field Companion to unlink again at once,
   so no live link is left whose secret nobody holds.

A society has at most one live link. Without `FIELD_COMPANION_URL` the card
says linking isn't available, and an existing link can still be ended.
`FIELD_COMPANION_URL` must be https (plain http only for `localhost` or
`127.0.0.1`), and no call to it follows a redirect: a 3xx counts as no
answer.

Field Companion uses the code before it answers, so when the code went out
and no usable answer came back (a timeout, or a 200 of the wrong shape), or
Field Companion answers 409 while this society has no live link here, it may
hold a link Compences never stored. The committee is then told that a Field
Companion admin needs to unlink it in **Field Companion → Settings →
Compences** and make a new code. The same applies when a link could not be
stored here and the undo could not reach Field Companion.

**Unlinking** from Compences reads the link's secret, ends the link here, and
then sends a signed `POST {FIELD_COMPANION_URL}/webhooks/compences/unlink`
with body `{}`: a committee that wants out is not kept in by a server it
cannot reach. The page says so when Field Companion could not be told, and
says "Could not unlink, please try again" when the link could not be read or
ended here. Field Companion may also end the link from its side with
`POST /api/fc/unlink`, whose body must be exactly `{}` (anything else is
`422 {"error":"invalid"}`, since the signature does not cover the path).
Either way the row is kept (who, since when, when it ended) and the secret is
destroyed (`fc_link.unlinked` in `audit_logs` for an unlink made here).

### Signing

The same in both directions:

```
x-cp-link:       <linkId>
x-cp-timestamp:  <unix seconds>
x-cp-signature:  sha256=<hex HMAC-SHA256(secret, "<timestamp>." + raw body)>
```

The key is the 64-hex secret used as UTF-8 text, not hex-decoded. The signature
is checked over the exact bytes received, before the body is parsed. A
timestamp more than 300 seconds from our clock either way, an unknown or ended
link, or a wrong signature all get the same `401 {"error":"unauthorized"}`.
When the link cannot be looked up at all (the database did not answer), the
answer is `503 {"error":"server_error"}`, which says nothing about whether the
link exists and may be retried. Bodies over 1 MB are refused. Both the signer and the verifier live in
`apps/web/src/lib/fc/signing.ts`.

### Who is asking

Every route but `identify`, `flats` and `unlink` takes `{ref, phone}`: `ref` is
`m:<membership id>` and `phone` the sender's number in E.164. On every call
the database checks again that the membership is active in the linked
society, that the member's profile phone still equals `phone`, and reads the
role fresh. Any mismatch is `403 {"error":"not_allowed"}`. The society is
always the link's own; nothing in a body can name another.

| Route                     | Who                                  | Answers with                                                                                                                  |
| ------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/fc/identify`   | Field Companion                      | `{people: [{ref, name, role, flat, society}]}` for `{phone}`; a phone two profiles claim names nobody                         |
| `POST /api/fc/me`         | any member                           | `{ref, name, role, flat, society, timezone, appUrl, flats: [{id, label}]}`                                                    |
| `POST /api/fc/overview`   | any member                           | upcoming events with their money, the latest notices the role may see, open counts                                            |
| `POST /api/fc/event`      | any member                           | one event (`eventId`: id or slug): tasks, activities, volunteer roles; drafts only for staff and committee                    |
| `POST /api/fc/mine`       | any member                           | the member's own contributions, tasks, sign-ups and volunteering                                                              |
| `POST /api/fc/market`     | any member                           | up to 10 listings for `{query, category}`                                                                                     |
| `POST /api/fc/polls`      | any member                           | open polls with a link; never a tally, never a vote                                                                           |
| `POST /api/fc/todo`       | staff, committee                     | counts and up to 15 items waiting in the to-do list; open complaints (`complaint_open`) fill the places the other kinds leave |
| `POST /api/fc/complaints` | any member; `open`: staff, committee | `{complaints: [...], more}`; see below                                                                                        |
| `POST /api/fc/tasks`      | staff, committee                     | the open work and who can take it (dispatch C1); see below                                                                    |
| `POST /api/fc/money`      | committee                            | the society's balance and each event's raised, spent, pending and available                                                   |
| `POST /api/fc/act`        | depends on the action                | `{ok: true, result, url?}`; see below                                                                                         |
| `POST /api/fc/flats`      | Field Companion                      | `{flats: [{id, block, number, propalanceUnitId?}], next?}`; see below                                                         |
| `POST /api/fc/unlink`     | Field Companion                      | `{unlinked: true}`                                                                                                            |

Amounts are in paise. Links (`url`, `appUrl`) are absolute. `receiptNo` is a
string. Every text is cut to Field Companion's limit counted in UTF-16 units
(names and society 200, flat, category and price 100, timezone 80, event,
task, activity, role, listing and to-do titles 300, notice bodies and poll
questions 500, an event description 1000), ending in `…` when cut. Lists stop
at: 20 people, 10 events, 5 notices, 10 contributions, 50 tasks, activities
and volunteer roles, 10 listings, 10 polls, 15 to-do items, 10 money events.
`eventId` may be up to 200 characters, `query` 100 and `category` 100. A
resident is not told about, and cannot update, a task on an event still being
drawn up.

`/api/fc/flats` lists the linked society's flats for Field Companion's setup
directory (suite contract v1, section 5), one page at a time. The body is
exactly `{"list": "flats"}`, plus `"after": "<next>"` for every page after the
first; anything else, `{}` included, is `422 {"error":"invalid"}`. The
signature does not cover the path, so each route's body must be its own:
`{}` is unlink's, and a flats body is refused by every other route. Never
send a bare `{}` here.

Each flat is `{id, block, number}`, with `block` null for a flat without a
tower, plus `propalanceUnitId` (Propalance's id for the unit) when the flat
has one; the key is absent, not null, when it does not. Flats come in id
order. A page holds at most 500 flats and stops early once it nears 200 KB,
so it stays under Field Companion's 256 KB cap on a Compences answer even
with long names in any script. `next` is there when more flats remain: send
it back as `after` for the next page, until an answer comes without `next`.
A flat added, renamed or removed between pages does not repeat or shift the
others.

`propalanceUnitId` is the society's claim, not proof. A builder's handover
sets it, but the committee may also write it to any flat of its own society.
Field Companion should match it only against units that its own org's
Propalance link sent, and never use it to reach a unit outside that org.
A society set up from a handover before 1214.0500 has no ids on its flats.
Its code is used up, so v1 has no way to fetch them again.

`/api/fc/act` takes `{ref, phone, requestId, action, ...}`. `requestId` is a
UUID; a repeat returns the first answer instead of acting twice.

| Action              | Who                                   | Takes                                                        |
| ------------------- | ------------------------------------- | ------------------------------------------------------------ |
| `suggest`           | residents, committee                  | `title` (≤80), `details` (≤1000)                             |
| `register_activity` | residents, committee                  | `activityId`                                                 |
| `volunteer`         | residents, committee                  | `volunteerRoleId`                                            |
| `add_task`          | staff, committee                      | `eventId`, `title` (≤120), `dueOn`                           |
| `update_task`       | staff, committee, the task's assignee | `taskId`, `status`: `todo`, `in_progress`, `done`, `blocked` |
| `file_expense`      | staff, committee                      | `eventId`, `name` (≤120), `amountPaise`, `vendor`, `note`    |
| `complain`          | residents, staff, committee           | see "Complaints" below                                       |
| `assign_task`       | staff, committee                      | see "Open work" below                                        |

`amountPaise` is a whole number, more than 0 and at most 100,000,000 (₹10,00,000;
the contract's 10,00,00,000 paise in Indian grouping).

A refusal is `{error, message}`: 403 `not_allowed`, 404 `not_found`, 409
`not_possible` or `conflict`, 422 `invalid`. A complaint's photos add 413
`too_large`, 415 `file_type`, 422 `file_refused` or `file_mismatch`, and 502
`file_unavailable` (the only one worth sending again, with the same
`requestId` and fresh links).

### Complaints (suite contract §9.7)

A complaint is the society's unit of work: numbered `C-0001`, `C-0002`, … per
society, assigned to somebody on the staff or the committee, and moved from
`open` through `in_progress` to `resolved`, `closed` or `rejected`. Residents
see their own and their flat's in the app under **Complaints**; staff and the
committee see every one under **Manage → Complaints**.

```
POST /api/fc/act
{ "ref": "m:…", "phone": "+91…", "requestId": "<uuid>", "action": "complain",
  "area": "flat" | "common",
  "unitId": "<units.id>",          // area flat only; see below
  "location": "Lift B, 3rd floor", // optional, ≤120
  "category": "lift",              // optional: plumbing, electrical, lift, water, security,
                                   // housekeeping, parking, garden, structure, noise, other (default)
  "title": "Lift B stuck between floors",  // ≤120
  "details": "…",                  // optional, ≤2000
  "photos": [ FileRef, … ] }       // optional, ≤4
→ 200 { "ok": true, "result": { "id": "<uuid>", "number": "C-0012", "status": "open", "photos": 2 },
        "url": "https://compences.com/app/<slug>/complaints/<id>" }
```

- **Which flat.** A resident complains about a flat they live in. Without
  `unitId` their one flat is used, or the one they are primary in; with
  several and none primary the answer is 409 `not_possible` "Choose the
  flat". A `unitId` that is not theirs (or not this society's) is 404. Staff
  and the committee may name any flat of the society, and must name one.
  `fc_me` lists the asker's flats as `flats: [{id, label}]` for this. A
  common-area complaint names no flat.
- **Photos** are file references (§9.1): `{fcMediaId, url, expiresAt,
contentType, sizeBytes, sha256, fileName}`. Compences fetches each from an
  origin in `FIELD_COMPANION_MEDIA_ORIGINS` (comma-separated; only
  `/storage/v1/object/sign/` paths, no redirects, 20 s each, two at a time),
  checks the exact size, the sha256 and the image type (JPEG, PNG or WebP,
  ≤10 MiB, and what `contentType` said), and stores it in the private bucket
  `complaint-photos` at `{community}/complaints/{requestId}/{i}.{ext}`.
  A `photos` entry that is not a file reference is 422 `invalid`, and any
  path a reference carries is ignored: what is recorded is where Compences
  stored it. `complain` and `assign_task` take only their own fields;
  anything else is 422 `invalid`. Without
  `FIELD_COMPANION_MEDIA_ORIGINS` every photo is 422 `file_refused`; a
  complaint without photos still works. The link, the bytes and the file
  name are never logged.
- **Retries.** A `requestId` already answered gets that answer before any
  photo is fetched (`fc_act_seen`), so a retry works after the links have
  expired. A failed fetch records nothing and is never kept as the answer.
  When the complaint is refused, the photos stored for it are removed.
- Staff and the committee get a notification (`complaint_new`, "Complaint
  C-0012: …"). The route has `maxDuration = 60`.

`POST /api/fc/complaints` takes `{ref, phone, scope?}`. `scope` is `mine`
(the default: the asker's own complaints and their flat's, newest first) or
`open` (staff and the committee only, 403 for a resident: open and in
progress, oldest first). Any other key is 422. At most 20 come back, with
`more` saying how many did not:

```
{ "complaints": [ { "id", "number": "C-0012", "title", "status", "area", "unit"?: "B-304",
                    "location"?, "category", "raisedAt", "assignee"?: "<name>", "photos": 2,
                    "url" } ],
  "more": 0 }
```

### Open work (dispatch C1, C2)

`POST /api/fc/tasks` takes exactly `{ref, phone, state: "open", after?}`, for
staff and the committee (a resident gets 403):

```
{ "tasks": [ { "id", "kind": "task" | "complaint", "eventId" | null, "eventName" | null,
               "title", "place" | null, "status", "dueOn" | null, "assigneeRef": "m:…" | null,
               "assigneeName" | null, "assigneePhone" | null, "updatedAt", "url" } ],
  "people": [ { "ref": "m:…", "name", "phone", "role": "staff" | "committee" } ],
  "next"?: "<id>" }
```

Tasks are event tasks in `todo`, `in_progress` or `blocked` on an event that
is not completed or cancelled; complaints are `open` or `in_progress` (their
title starts with the number). A complaint's `place` is its flat's label
(`"B-304"`) or the location it gives, else null; a task's is null. Up to 200
a page, in id order; send `next`
back as `after` for the next page. `people` is the staff and the committee
with a phone.

`assign_task` (an `act` action) takes `{itemKind: "task" | "complaint"
(default task), taskId, assigneePhone, expectAssigneeRef?: "m:…" | null}` and
answers `{ok, result: {taskId, assigneeRef}, url}`:

- the phone must name exactly one active staff or committee member of the
  society, else 422 `invalid`;
- when `expectAssigneeRef` is sent and somebody else holds it now, 409
  `conflict`;
- an event that is completed or cancelled, or a complaint that is resolved,
  closed or rejected, is 409 `not_possible`;
- assigning the person who already holds it changes nothing; a complaint's
  timeline gets one `assigned` line when it does change.

**What a chat can never do.** Move money, approve anything, or vote. A bill
filed from chat is always pending, and its answer carries the link where the
copy is attached and the committee decides. Every function behind these routes
takes the society and the member explicitly, re-checks the role inside SQL,
and is executable by the service role alone.

---

## Builder handover (Propalance)

A builder who uses Propalance can hand a project over to the society that
founds itself on Compences, so its flats do not have to be typed in. No buyer,
phone number or amount ever comes across: only the project and its flats.

1. The builder makes a one-time code for the project, `HO-XXXX-XXXX`, valid
   for seven days.
2. Whoever founds the society enters it in the optional **Builder handover
   code** step of **Start your society**. The step is hidden when
   `PROPALANCE_URL` is unset.
3. Compences asks for a preview, unsigned (the code is the credential):

   ```
   POST {PROPALANCE_URL}/api/compences/handover
   {"code": "HO-XXXX-XXXX"}
   → 200 {"project": {"name", "city", "locality", "address", "pincode"},
          "flats": [{"block": "<tower name or null>", "number": "<unit>",
                     "unitId": "<Propalance unit id, optional>"}]}
     404 unknown, expired or used · 429 too many tries
   ```

   The founder sees the project's name, city and number of flats, and chooses
   to use it. A preview uses nothing up. A tower or flat number longer than
   20 characters (the limit in Admin → Flats) is left out; the preview says
   how many, with up to three examples. Each signed-in person may ask about a
   code ten times a minute (`note_handover_attempt`, counted here because
   Propalance limits by IP and every Compences call comes from the same few
   server addresses); if the count cannot be read the answer is no.
   `PROPALANCE_URL` must be https (http only on `localhost`), and no redirect
   is followed.

4. With a handover, the founder picks their own flat from the builder's list
   instead of typing one (or none). When the society is created, the preview
   is fetched again (the flats are never taken from the browser, and the
   picked flat must be one of them), `create_society` runs as the signed-in
   founder with no flat of its own, and the flats go in through the same path
   as **Admin → Flats**: the tower is the block, in capitals; the unit is the
   flat number; a flat listed twice is added once. Lists over 5,000 flats are
   refused, as they are in Admin → Flats. The founder is then seated in the
   flat they picked (`set_member_unit`).

   When a flat carries `unitId` (a uuid), the flat keeps it as
   `units.propalance_unit_id`, so Compences, Propalance and Field Companion
   match the flat by id rather than by name (`POST /api/fc/flats`). One
   society holds each id once: an id that is not a uuid, or that an earlier
   flat in the list already took, is dropped and the flat still comes in. An
   answer without `unitId` works exactly as before.

5. Compences then marks the code used:

   ```
   POST {PROPALANCE_URL}/api/compences/handover
   {"code": "HO-XXXX-XXXX", "commit": true, "communityId": "<uuid>", "societyName": "<name>"}
   ```

If the flats cannot be added, the code is not marked used and the founder is
told to add flats in Society settings. If marking it used fails, the society
and its flats stay. When Propalance was busy or out of reach, the founder gets
a **Finish the handover** button that sends the commit again for the society
they are on the committee of. When Propalance says the code is no longer
valid, the founder is asked to check with the builder that the handover shows
their society. Only a count is logged, never the code.
