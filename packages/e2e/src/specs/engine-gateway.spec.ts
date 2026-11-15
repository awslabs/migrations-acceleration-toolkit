/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect, test } from '../fixtures';
import { record, shot } from '../helpers/evidence';

/**
 * The path the console actually uses to work an engine task — **browser → engine** — and
 * the two defences now standing in front of it.
 *
 * This is the spec whose absence let the bug through. Every other engine-task assertion in
 * this suite goes through `migrations.invoke`, the platform's own endpoint, which was always
 * enforced. But a pilet does not use it: it calls the engine directly, the engine authorizes
 * nothing (R1), and the engine's completion callback is authenticated by the task token
 * alone. So a reviewer holding four `mat-database:review*` permissions could complete a
 * `mat-database:discovery` task, and nothing in this suite noticed.
 *
 * Two things are asserted here, because either alone would leave a way through:
 *
 * 1. **The token is not issued** to a caller who may not run the task — it is the capability
 *    the engine accepts, so withholding it is the primary defence.
 * 2. **The gateway refuses** a task-scoped engine request from such a caller — so someone
 *    who obtained a token another way (an old session, a copied URL) still cannot use it.
 */

interface ExecutionItem {
  id: string;
  taskToken?: string;
}

interface TaskRow {
  token?: string;
  name: string;
  taskDefinitionName: string;
  instanceId: string;
  itemId?: string;
}

test('a member who may not run a task is given no token for it', async ({
  apiAs,
  world,
}) => {
  // The reader holds `migration:details.view` and nothing else, so every engine task in the
  // migration is closed to them.
  const reader = await apiAs('reader');
  const result = await reader.query<{ tasks: TaskRow[] }>('tasks.list', {
    migrationId: world.shared.id,
  });
  expect(result.status, result.error).toBe(200);

  const tasks = result.data?.tasks ?? [];
  expect(tasks.length, 'the reader should still see the tasks').toBeGreaterThan(
    0,
  );

  const withTokens = tasks.filter((task) => task.token);
  record({
    who: 'reader',
    call: 'tasks.list',
    status: result.status,
    shows:
      `sees ${tasks.length} task(s) and receives ${withTokens.length} token(s) — ` +
      `visibility without capability`,
  });
  expect(
    withTokens,
    'a task token is the capability the engine accepts, so it must not be handed to a ' +
      'caller who may not run the task',
  ).toHaveLength(0);
});

test('an operator is given the token for the task their role names', async ({
  apiAs,
  world,
}) => {
  // The other half: withholding must be specific, not blanket. The operator holds
  // `mat-database:discovery`, so that task's token is theirs.
  const operator = await apiAs('operator');
  const result = await operator.query<{ tasks: TaskRow[] }>('tasks.list', {
    migrationId: world.shared.id,
  });
  expect(result.status, result.error).toBe(200);

  const discovery = (result.data?.tasks ?? []).find((task) =>
    /discovery$/.test(task.taskDefinitionName),
  );
  test.skip(!discovery, 'no discovery task in the fixture migration');
  if (!discovery) return; // unreachable — test.skip stops the test; this narrows the type

  record({
    who: 'operator',
    call: 'tasks.list',
    status: result.status,
    shows: `holds mat-database:discovery and receives its token (${discovery.token ? 'yes' : 'no'})`,
  });
  expect(
    discovery.token,
    'the task the role names must still be workable',
  ).toBeTruthy();
});

test('the gateway refuses a task-scoped engine call from a caller without the task', async ({
  apiAs,
  world,
}) => {
  // Simulating the leaked-token case: the operator legitimately obtains a token, and the
  // reader tries to use it against the engine directly, exactly as a pilet would.
  const operator = await apiAs('operator');
  const tasks = await operator.query<{ tasks: TaskRow[] }>('tasks.list', {
    migrationId: world.shared.id,
  });
  const discovery = (tasks.data?.tasks ?? []).find(
    (task) => /discovery$/.test(task.taskDefinitionName) && task.token,
  );
  test.skip(
    !discovery,
    'no discovery task with a token in the fixture migration',
  );
  if (!discovery) return; // unreachable — test.skip stops the test; this narrows the type

  const engines = await operator.query<{
    engines: { name: string; engineUrl: string }[];
  }>('engines.listPilets');
  const engine = (engines.data?.engines ?? []).find((e) =>
    e.name.startsWith('mat-database'),
  );
  test.skip(!engine, 'the database engine is not ready on this instance');
  if (!engine) return; // unreachable — test.skip stops the test; this narrows the type

  // A task-scoped engine URL is what the platform hands a pilet: the token in the path is
  // what the gateway authorizes against.
  const target = `${engine.engineUrl}/mat-task/${discovery.token}/trpc/discovery.getState`;

  const reader = await apiAs('reader');
  const refused = await reader.raw(target);
  record({
    who: 'reader (using a token they were not given)',
    call: `engine ${target.replace(/\/mat-task\/[^/]+/, '/mat-task/<token>')}`,
    status: refused.status,
    shows:
      'the gateway authorizes browser→engine traffic, so a token alone is no longer enough',
  });

  expect(
    refused.status,
    `the gateway should refuse this caller (got ${refused.status}: ${refused.body.slice(0, 120)})`,
  ).toBe(403);
});

test('an execution’s items carry no token the caller may not use', async ({
  apiAs,
  world,
}) => {
  // The second issuance path, and the one that kept a reviewer's card clickable after
  // `tasks.list` had learned to withhold: an execution item holds its task token in
  // `$metadata`, and the board reads it as a fallback when the polled list lags.
  const reader = await apiAs('reader');
  const migration = await reader.query<{
    migration: { assessmentExecutionId?: string };
  }>('migrations.getMigration', { migrationId: world.shared.id });
  const instanceId = migration.data?.migration?.assessmentExecutionId;
  test.skip(!instanceId, 'the fixture migration has no assessment execution');
  if (!instanceId) return; // unreachable — test.skip stops the test; this narrows the type

  const execution = await reader.query<{ items: ExecutionItem[] }>(
    'migrations.get',
    { instanceId },
  );
  expect(execution.status, execution.error).toBe(200);

  const items = execution.data?.items ?? [];
  const withTokens = items.filter((item) => item.taskToken);
  record({
    who: 'reader',
    call: 'migrations.get (execution items)',
    status: execution.status,
    shows:
      `${items.length} item(s), ${withTokens.length} carrying a task token — the board's ` +
      `fallback source of the capability is redacted too`,
  });

  expect(
    withTokens,
    'an execution item must not carry a token for a task this caller may not run',
  ).toHaveLength(0);
});

test('the task page tells a caller who may not run it why, instead of failing to load', async ({
  as,
  apiAs,
  world,
}) => {
  // A deep link is still reachable — the token is in the URL, and the reader may hold one
  // from a stale tab. What matters is that the page states the refusal: before this, the
  // pilet was rendered against an engine URL that could not be scoped and the page read
  // "Error: extension", which tells a user nothing.
  const operator = await apiAs('operator');
  const tasks = await operator.query<{ tasks: TaskRow[] }>('tasks.list', {
    migrationId: world.shared.id,
  });
  const discovery = (tasks.data?.tasks ?? []).find(
    (task) => /discovery$/.test(task.taskDefinitionName) && task.token,
  );
  test.skip(
    !discovery,
    'no discovery task with a token in the fixture migration',
  );
  if (!discovery) return; // unreachable — test.skip stops the test; this narrows the type

  const reader = await as('reader');
  await reader.goto(`/tasks/${discovery.token}`);
  // `tasks.json` → `detail.notPermittedMessage`, which is what the task page renders
  // (`routes/tasks/$token.tsx`). Not `migrations.json` → `execution.taskNotPermitted`:
  // that is the migration execution page's wording, and the two are worded differently.
  const alert = reader.page.getByText(/does not include this task/i);
  await alert.waitFor({ state: 'visible', timeout: 30_000 });

  await shot(reader.page, 'gateway-reader-task-refused');
  record({
    who: 'reader',
    call: `GET /tasks/<token of ${discovery.taskDefinitionName}>`,
    status: 200,
    shows:
      'the page names the missing permission in prose rather than failing to load a pilet',
  });
});
