import { describe, expect, it } from 'vitest';
import { COMMUNITY, MEMBER, ORIGIN, PHONE, call, fakeDb, member } from './fc-kit';

/**
 * Field Companion's dispatch board, Compences side (batch 2 §10): the read
 * `tasks` (C1) and the action `assign_task` (C2). The SQL behind them is
 * proven in supabase/tests/06_complaints_test.sql.
 */

const NEXT = 'e6000000-0000-4000-8000-000000000001';

/** The §10 C1 example answer, with the §7 `place` (a flat's label or a location). */
const board = {
  tasks: [
    {
      id: 'e6000000-0000-4000-8000-000000000001',
      kind: 'task',
      eventId: 'e5000000-0000-4000-8000-000000000001',
      eventName: 'Diwali lights',
      title: 'Hang the lights',
      place: null,
      status: 'todo',
      dueOn: '2026-12-20',
      assigneeRef: null,
      assigneeName: null,
      assigneePhone: null,
      updatedAt: '2026-12-14T10:00:00Z',
      url: '/app/green-valley/admin/events/diwali',
    },
    {
      id: 'c0000000-0000-4000-8000-000000000002',
      kind: 'complaint',
      eventId: null,
      eventName: null,
      title: 'C-0002 · Lift B stuck',
      place: 'Lift B, 3rd floor',
      status: 'open',
      dueOn: null,
      assigneeRef: `m:${MEMBER}`,
      assigneeName: 'Sunil Das',
      assigneePhone: '+15555550132',
      updatedAt: '2026-12-14T10:05:00Z',
      url: '/app/green-valley/admin/complaints/c0000000-0000-4000-8000-000000000002',
    },
  ],
  people: [{ ref: `m:${MEMBER}`, name: 'Sunil Das', phone: '+15555550132', role: 'staff' }],
  next: NEXT,
};

describe('tasks (C1)', () => {
  it('posts the example body and answers the contract’s shape, with links made absolute', async () => {
    const db = fakeDb({ fc_tasks: { data: board } });
    const response = await call('tasks', { ...member, state: 'open' }, db);
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(Object.keys(json).sort()).toEqual(['next', 'people', 'tasks']);
    expect(json.tasks[1].url).toBe(`${ORIGIN}${board.tasks[1].url}`);
    expect(json.tasks[1].place).toBe('Lift B, 3rd floor');
    expect(Object.keys(json.tasks[0]).sort()).toEqual(Object.keys(board.tasks[0]).sort());
    expect(db.rpc).toHaveBeenLastCalledWith('fc_tasks', {
      p_community: COMMUNITY,
      p_membership: MEMBER,
      p_phone: PHONE,
      p_state: 'open',
    });
  });

  it('gives the page after `after`', async () => {
    const db = fakeDb({ fc_tasks: { data: { tasks: [], people: [] } } });
    const response = await call(
      'tasks',
      { ...member, state: 'open', after: NEXT.toUpperCase() },
      db,
    );
    expect(response.status).toBe(200);
    expect(db.rpc).toHaveBeenLastCalledWith('fc_tasks', expect.objectContaining({ p_after: NEXT }));
  });

  it('is for staff and the committee: a resident gets 403', async () => {
    const db = fakeDb({ fc_tasks: { error: { code: '42501', message: 'not_allowed' } } });
    const response = await call('tasks', { ...member, state: 'open' }, db);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'not_allowed' });
  });

  it('refuses any other body without a query, so a member read cannot be replayed here', async () => {
    for (const body of [
      member,
      { ...member, state: 'closed' },
      { ...member, state: 'open', after: 'not-a-cursor' },
      { ...member, state: 'open', scope: 'open' },
      { ...member, state: 'open', requestId: NEXT, action: 'assign_task' },
      { list: 'flats' },
    ]) {
      const db = fakeDb({ fc_tasks: { data: board } });
      const response = await call('tasks', body, db);
      expect(response.status).toBe(422);
      expect(db.rpc).not.toHaveBeenCalledWith('fc_tasks', expect.anything());
    }
  });
});

describe('act assign_task (C2)', () => {
  const requestId = '2d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a';
  const body = {
    ...member,
    requestId,
    action: 'assign_task',
    itemKind: 'complaint',
    taskId: 'c0000000-0000-4000-8000-000000000002',
    assigneePhone: '+15555550138',
    expectAssigneeRef: null,
  };

  it('posts the example body to fc_act and answers {ok, result: {taskId, assigneeRef}, url}', async () => {
    const answer = {
      ok: true,
      result: { taskId: body.taskId, assigneeRef: 'm:e3000000-0000-4000-8000-000000000008' },
      url: '/app/green-valley/admin/complaints/c0000000-0000-4000-8000-000000000002',
    };
    const db = fakeDb({ fc_act: { data: answer } });
    const response = await call('act', body, db);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...answer, url: `${ORIGIN}${answer.url}` });
    expect(db.rpc).toHaveBeenLastCalledWith('fc_act', {
      p_community: COMMUNITY,
      p_membership: MEMBER,
      p_phone: PHONE,
      p_request_id: requestId,
      p_action: 'assign_task',
      p_args: {
        itemKind: 'complaint',
        taskId: body.taskId,
        assigneePhone: '+15555550138',
        expectAssigneeRef: null,
      },
    });
    // Nothing is fetched or asked first: only a complaint carries files.
    expect(db.rpc).not.toHaveBeenCalledWith('fc_act_seen', expect.anything());
  });

  it('refuses a field assign_task does not take, without calling the database', async () => {
    const db = fakeDb();
    const response = await call('act', { ...body, title: 'x' }, db);
    expect(response.status).toBe(422);
    expect(db.rpc).not.toHaveBeenCalledWith('fc_act', expect.anything());
  });

  it.each([
    ['23505', 409, 'conflict', 'Somebody changed who holds it since you looked'],
    ['22023', 422, 'invalid', 'That phone is not one person on the staff or the committee here'],
    ['55000', 409, 'not_possible', 'Last year’s fair is over; its tasks stay as they are'],
    ['42501', 403, 'not_allowed', 'Only staff and the committee assign work'],
  ])('maps %s to %i %s, with the reason', async (code, status, error, message) => {
    const db = fakeDb({ fc_act: { error: { code, message } } });
    const response = await call('act', body, db);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error, message });
  });
});
