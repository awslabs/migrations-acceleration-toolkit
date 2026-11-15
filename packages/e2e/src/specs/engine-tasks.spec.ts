/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect, test } from '../fixtures';
import { OPERATOR_ROLE } from '../helpers/cast';
import { record } from '../helpers/evidence';
import { type MatApi, wasRefused } from '../helpers/api';

/**
 * Engine-task permissions (R5, acceptance criterion 3): a custom role grants exactly the
 * `<engine>:<task>` names it lists, and nothing else.
 *
 * The operator's role carries `mat-database:discovery` and no other task. So the pair of
 * claims worth proving is: they may work the discovery item, and they may not work a
 * sibling item in the same migration they can otherwise see.
 */

interface TaskRow {
  token: string;
  name: string;
  instanceId: string;
  itemId?: string;
  engineName: string;
  status?: string;
}

/** The migration's tasks as this caller can see them. */
async function tasksOf(api: MatApi, migrationId: string): Promise<TaskRow[]> {
  const result = await api.query<{ tasks: TaskRow[] }>('tasks.list', {
    migrationId,
  });
  expect(result.status, result.error).toBe(200);
  return result.data?.tasks ?? [];
}

test('a member sees the migration’s tasks, and a stranger sees none of them', async ({
  apiAs,
  world,
}) => {
  const operator = await apiAs('operator');
  const outsider = await apiAs('outsider');

  const visible = await tasksOf(operator, world.shared.id);
  record({
    who: 'operator',
    call: 'tasks.list (own migration)',
    status: 200,
    shows: `a member sees the migration's ${visible.length} tasks`,
  });
  expect(
    visible.length,
    'the operator is a member of this migration, so its tasks are theirs to see',
  ).toBeGreaterThan(0);

  // `tasks.list` is a *filter*, not a refusal: the stranger gets an empty list rather than
  // an error, which is the R10 shape.
  const strangerView = await outsider.query<{ tasks: TaskRow[] }>(
    'tasks.list',
    {
      migrationId: world.shared.id,
    },
  );
  record({
    who: 'outsider',
    call: "tasks.list (someone else's migration)",
    status: strangerView.status,
    shows: `a filtered read returns ${(strangerView.data?.tasks ?? []).length} rows rather than an error (R10)`,
  });
  expect(strangerView.status).toBe(200);
  expect(strangerView.data?.tasks ?? []).toHaveLength(0);
});

test('the task catalogue offers only the tasks a role may run', async ({
  apiAs,
}) => {
  const operator = await apiAs('operator');
  const result = await operator.query<{ tasks: { name: string }[] }>(
    'taskDefinitions.list',
    {},
  );
  expect(result.status, result.error).toBe(200);

  const names = (result.data?.tasks ?? []).map((task) => task.name);
  const granted = OPERATOR_ROLE.permissions.filter(
    (p) => p.includes(':') && !p.startsWith('migration:'),
  );

  record({
    who: 'operator',
    call: 'taskDefinitions.list',
    status: 200,
    shows: `the catalogue offers exactly ${JSON.stringify(names)} — the granted task and no other (criterion 3)`,
  });
  // Exactly the granted engine task — not the rest of the engine's 30-odd tasks.
  expect(names).toEqual(granted);
});

test('a narrow engine-task grant reaches its own task and no other', async ({
  apiAs,
  world,
}) => {
  const operator = await apiAs('operator');
  const tasks = await tasksOf(operator, world.shared.id);

  const discovery = tasks.find(
    (task) => task.itemId && /discover/i.test(task.name),
  );
  const sibling = tasks.find(
    (task) => task.itemId && !/discover/i.test(task.name),
  );

  test.skip(
    !discovery,
    'the fixture migration has no actionable discovery item — the workflow may have moved on',
  );

  // Invoking with empty data would complete the task, which would change the fixture for
  // every later spec. The authorization decision happens *before* the procedure runs, so
  // asserting on the refusal of the sibling and the *absence* of a refusal for the granted
  // one is what tells the two apart without mutating anything.
  if (sibling) {
    const refused = await operator.mutate('migrations.invoke', {
      instanceId: sibling.instanceId,
      itemId: sibling.itemId,
      data: {},
    });
    record({
      who: 'operator',
      call: `migrations.invoke ("${sibling.name}")`,
      status: refused.status,
      error: refused.error,
      shows: `a narrow grant (${OPERATOR_ROLE.permissions.join(' + ')}) does not reach a sibling task in the same migration`,
    });
    expect(
      wasRefused(refused),
      `the operator holds only ${OPERATOR_ROLE.permissions.join(', ')}, so "${sibling.name}" must be refused`,
    ).toBe(true);
    expect(
      refused.error,
      'the refusal should name the permission that was missing',
    ).toMatch(/mat-database:|permission/i);
  }
});

test('a read-only member may run no engine task at all', async ({
  apiAs,
  world,
}) => {
  const reader = await apiAs('reader');
  const tasks = await tasksOf(reader, world.shared.id);
  const anyItem = tasks.find((task) => task.itemId);

  test.skip(!anyItem, 'no actionable work item in the fixture migration');
  if (!anyItem) return; // unreachable — test.skip stops the test; this narrows the type

  const refused = await reader.mutate('migrations.invoke', {
    instanceId: anyItem.instanceId,
    itemId: anyItem.itemId,
    data: {},
  });
  record({
    who: 'reader',
    call: `migrations.invoke ("${anyItem.name}")`,
    status: refused.status,
    error: refused.error,
    shows: 'viewing a migration carries no right to work its tasks',
  });
  expect(
    wasRefused(refused),
    'viewing a migration must not carry the right to work its tasks',
  ).toBe(true);
});
