/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect, test } from '../fixtures';
import { record, shot } from '../helpers/evidence';

/**
 * The **Users** role: the floor every signed-in user holds, without being granted it.
 *
 * The cast member to prove it with is `outsider` — created with no roles at all, and used
 * everywhere else in this suite as "the user who may do nothing". That is exactly what makes
 * it the right witness here: whatever it can now do, it can do *only* because of Users.
 *
 * Two halves matter and both are asserted: what the floor opens (creating your own migration,
 * and the reads that takes) and what it deliberately does not (every administrative surface,
 * and anyone else's migration).
 */

interface Workflow {
  workflowId: string;
  version?: string;
}

interface SystemRole {
  id: string;
  name: string;
  permissions: string[];
  universal?: boolean;
  baselinePermissions?: string[];
}

/** Gates no endpoint (`NOT_YET_ENFORCED`), so adding it widens nothing while proving the write. */
const HARMLESS_EXTRA = 'platform:migration.cancel';

test('a user with no roles can list workflows and read one', async ({
  apiAs,
}) => {
  // Requirement 3: creating a migration starts by choosing a workflow, so the floor has to
  // include those two reads.
  const outsider = await apiAs('outsider');

  const list = await outsider.query<{ workflows: Workflow[] }>(
    'workflows.list',
    {},
  );
  expect(list.status, list.error).toBe(200);
  const workflow = list.data?.workflows[0];
  test.skip(!workflow, 'no workflow registered on this instance');
  if (!workflow) return; // unreachable — test.skip stops the test

  const detail = await outsider.query('workflows.get', {
    workflowId: workflow.workflowId,
  });
  record({
    who: 'outsider (no roles at all)',
    call: 'workflows.list → workflows.get',
    status: detail.status,
    shows: `may read the ${list.data?.workflows.length} workflow(s) a migration is created from`,
  });
  expect(detail.status, detail.error).toBe(200);
});

test('that user creates their own migration and owns it', async ({ apiAs }) => {
  // Requirement 2, end to end: no roles, yet a migration of their own — and full rights
  // inside it, which come from ownership (R3) rather than from anything the Users role grants.
  const outsider = await apiAs('outsider');
  const admin = await apiAs('sysadmin');

  const workflows = await outsider.query<{ workflows: Workflow[] }>(
    'workflows.list',
    {},
  );
  const workflow = workflows.data?.workflows[0];
  test.skip(!workflow, 'no workflow registered on this instance');
  if (!workflow) return; // unreachable — test.skip stops the test

  const created = await outsider.mutate<{ migrationId: string }>(
    'migrations.start',
    {
      workflowId: workflow.workflowId,
      version: workflow.version ?? 'latest',
      name: `e2e-users-role-${Math.floor(Date.now() / 1000)}`,
    },
  );
  record({
    who: 'outsider',
    call: 'migrations.start',
    status: created.status,
    error: created.error,
    shows: 'any signed-in user may create a migration of their own',
  });
  expect(created.status, created.error).toBe(200);
  const migrationId = created.data?.migrationId;
  expect(migrationId).toBeTruthy();
  if (!migrationId) return; // unreachable

  try {
    // Theirs to read, and theirs to administer: the owner holds Migration Admin.
    const read = await outsider.query('migrations.getMigration', {
      migrationId,
    });
    expect(read.status, read.error).toBe(200);

    const roles = await outsider.query<{ roles: { name: string }[] }>(
      'permissions.listMigrationRoles',
      { migrationId },
    );
    expect(roles.status, roles.error).toBe(200);
    expect(roles.data?.roles.map((role) => role.name)).toContain(
      'Migration Admin',
    );

    // And still nothing at the platform level: the floor is a floor.
    for (const path of [
      'engines.listEngines',
      'permissions.listSystemRoles',
    ] as const) {
      const refused = await outsider.query(path);
      expect(refused.status, path).toBe(403);
    }
    // Deleting a migration is a platform permission the creator does not get, even for
    // their own — `platform:migration.delete` is not part of the floor. A mutation, so
    // it has to be posted rather than queried.
    const deleted = await outsider.mutate('migrations.delete', { migrationId });
    record({
      who: 'outsider',
      call: 'migrations.delete (their own migration)',
      status: deleted.status,
      error: deleted.error,
      shows:
        'creating a migration does not bring the platform-level delete with it',
    });
    expect(deleted.status).toBe(403);
  } finally {
    // Clean up as someone who may: the creator deliberately cannot delete migrations.
    await admin.mutate('migrations.delete', { migrationId });
  }
});

test('the floor opens no administrative page: the Admin section stays hidden', async ({
  as,
}) => {
  // The risk in granting a workflow read to everyone is that the Workflows *page* comes
  // with it. It does not: the page is gated on `platform:workflow.view`, while the Users
  // role holds the narrower `platform:workflow.choose`.
  const outsider = await as('outsider');
  await outsider.goto('/');

  const entries = await outsider.navEntries();
  await shot(outsider.page, 'users-role-outsider-nav');
  record({
    who: 'outsider',
    call: 'side navigation',
    status: 200,
    shows: `sees ${entries.join(', ')} — no administrative section`,
  });

  expect(await outsider.hasAdminSection()).toBe(false);
  expect(await outsider.isRefused('/workflows')).toBe(true);
});

test('the create-migration page is usable by a user with no roles', async ({
  as,
}) => {
  const outsider = await as('outsider');
  await outsider.goto('/migrations/create');

  // The form itself, not the no-access state.
  await expect(
    outsider.page.getByRole('heading', { name: /enter migration details/i }),
  ).toBeVisible({ timeout: 30_000 });

  // And the workflow dropdown actually populated, which is the read requirement 3 is
  // about: opening it has to offer something, or the form is a dead end.
  await outsider.page
    .getByRole('button', { name: /^workflow/i })
    .first()
    .click();
  const options = outsider.page.getByRole('option');
  await expect(options.first()).toBeVisible({ timeout: 30_000 });

  await shot(outsider.page, 'users-role-outsider-create-form');
  record({
    who: 'outsider',
    call: 'GET /migrations/create',
    status: 200,
    shows: `the form renders and offers ${await options.count()} workflow(s) to a user with no roles`,
  });
});

test('Users appears in the system roles with its baseline, held by everyone', async ({
  apiAs,
}) => {
  // Requirement 4's read half.
  const admin = await apiAs('sysadmin');

  const roles = await admin.query<{ roles: SystemRole[] }>(
    'permissions.listSystemRoles',
  );
  expect(roles.status, roles.error).toBe(200);

  const users = roles.data?.roles.find((role) => role.name === 'Users');
  expect(users, 'the Users role should be listed').toBeDefined();
  if (!users) return; // unreachable

  record({
    who: 'sysadmin',
    call: 'permissions.listSystemRoles',
    status: roles.status,
    shows:
      `Users is universal=${users.universal} with baseline ` +
      `${(users.baselinePermissions ?? []).join(', ')}`,
  });

  expect(users.universal).toBe(true);
  expect([...(users.baselinePermissions ?? [])].sort()).toStrictEqual([
    // The two dashboard/metric reads are in the floor because the console offers
    // both pages to everyone and gates them on *global* permissions — and a
    // migration's own dashboards tab calls `listDashboards` too, where no
    // migration role could ever satisfy one. Viewing is the floor; authoring
    // stays with Report Manager.
    'platform:dashboard.view',
    'platform:metric.view',
    'platform:migration.create',
    'platform:migration.start',
    'platform:workflow.choose',
  ]);
});

test('Users cannot be granted or revoked, and cannot lose its baseline', async ({
  apiAs,
}) => {
  const admin = await apiAs('sysadmin');

  const roles = await admin.query<{ roles: SystemRole[] }>(
    'permissions.listSystemRoles',
  );
  const users = roles.data?.roles.find((role) => role.name === 'Users');
  test.skip(!users, 'no Users role on this instance');
  if (!users) return; // unreachable

  // Membership is not a fact anyone can change.
  const granted = await admin.mutate('permissions.assignSystemRole', {
    roleId: users.id,
    userId: 'rbac-e2e-outsider@example.com',
  });
  record({
    who: 'sysadmin',
    call: 'permissions.assignSystemRole (Users)',
    status: granted.status,
    error: granted.error,
    shows: 'a role everyone already holds cannot be granted',
  });
  expect(granted.status).toBe(400);

  // Nor can the floor be removed from under everyone.
  const stripped = await admin.mutate('permissions.setSystemRolePermissions', {
    roleId: users.id,
    permissions: ['platform:workflow.choose'],
  });
  record({
    who: 'sysadmin',
    call: 'permissions.setSystemRolePermissions (dropping the baseline)',
    status: stripped.status,
    error: stripped.error,
    shows:
      'the baseline is a floor: removing it is refused, with the keys named',
  });
  expect(stripped.status).toBe(400);
  expect(stripped.error ?? '').toMatch(/platform:migration\.create/);
});

test('an operator can add a permission to Users', async ({ apiAs }) => {
  // Requirement 4's write half. The key used gates no endpoint, so the instance is not
  // actually widened while the test runs; it is restored either way.
  const admin = await apiAs('sysadmin');

  const before = await admin.query<{ roles: SystemRole[] }>(
    'permissions.listSystemRoles',
  );
  const users = before.data?.roles.find((role) => role.name === 'Users');
  test.skip(!users, 'no Users role on this instance');
  if (!users) return; // unreachable
  const original = [...users.permissions];

  try {
    const added = await admin.mutate('permissions.setSystemRolePermissions', {
      roleId: users.id,
      permissions: [...original, HARMLESS_EXTRA],
    });
    expect(added.status, added.error).toBe(200);

    const after = await admin.query<{ roles: SystemRole[] }>(
      'permissions.listSystemRoles',
    );
    const updated = after.data?.roles.find((role) => role.name === 'Users');
    record({
      who: 'sysadmin',
      call: 'permissions.setSystemRolePermissions (adding one)',
      status: added.status,
      shows: `Users now grants ${updated?.permissions.length} permission(s)`,
    });
    expect(updated?.permissions).toContain(HARMLESS_EXTRA);
    // The baseline is still there alongside the addition.
    for (const key of updated?.baselinePermissions ?? []) {
      expect(updated?.permissions, key).toContain(key);
    }
  } finally {
    await admin.mutate('permissions.setSystemRolePermissions', {
      roleId: users.id,
      permissions: original,
    });
  }
});
