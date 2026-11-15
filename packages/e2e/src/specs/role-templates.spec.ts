/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect, test } from '../fixtures';
import { record, shot } from '../helpers/evidence';

/**
 * Migration role templates: who may curate them, and what a migration created from one
 * actually gets.
 *
 * The last case is the feature's whole point, and it is the one only an end-to-end test can
 * make: a template is created, a migration is created *from* it, and the roles show up
 * inside that migration. Everything between those two points — the choices read, the
 * `roleTemplateId` on the create call, the copy at seeding time — has to work for it to pass.
 */

interface Template {
  id: string;
  name: string;
  isDefault: boolean;
  roles: { id: string; name: string; permissions: string[] }[];
}

interface MigrationRole {
  id: string;
  name: string;
  source: string;
  permissions: string[];
}

/** Stamped, so a re-run never collides with a template a previous run left behind. */
const stamp = () => `e2e-${Math.floor(Date.now() / 1000)}`;

/** The id a create/duplicate returned, or a failure that names what went missing. */
function templateIdOf(result: {
  data?: { template: Template };
  error?: string;
}): string {
  const id = result.data?.template.id;
  if (!id) throw new Error(`no template in the response (${result.error})`);
  return id;
}

test('a System Admin curates templates: create, add a role, duplicate, delete', async ({
  apiAs,
}) => {
  const admin = await apiAs('sysadmin');
  const name = `${stamp()}-standard`;

  const created = await admin.mutate<{ template: Template }>(
    'roleTemplates.create',
    { name, description: 'Created by the e2e suite' },
  );
  expect(created.status, created.error).toBe(200);
  const templateId = templateIdOf(created);

  const role = await admin.mutate<{ role: { id: string } }>(
    'roleTemplates.createRole',
    {
      templateId,
      name: 'E2E Reviewer',
      description: 'Reads and comments',
      permissions: ['migration:details.view', 'migration:note.view'],
    },
  );
  expect(role.status, role.error).toBe(200);

  const copy = await admin.mutate<{ template: Template }>(
    'roleTemplates.duplicate',
    { templateId, name: `${name}-copy` },
  );
  expect(copy.status, copy.error).toBe(200);
  // A duplicate carries the roles and is never the default.
  expect(copy.data?.template.roles.map((r) => r.name)).toEqual([
    'E2E Reviewer',
  ]);
  expect(copy.data?.template.isDefault).toBe(false);

  record({
    who: 'sysadmin',
    call: 'roleTemplates.create → createRole → duplicate',
    status: 200,
    shows:
      'a curator can build a template and copy it; the copy carries the roles and ' +
      'does not become the default',
  });

  for (const id of [templateIdOf(copy), templateId]) {
    const deleted = await admin.mutate('roleTemplates.delete', {
      templateId: id,
    });
    expect(deleted.status, deleted.error).toBe(200);
  }
});

test('a Migration Manager may curate them too, and the default cannot be deleted', async ({
  apiAs,
}) => {
  // Requirement 2: the page is for System Admin *and* Migration Manager.
  const manager = await apiAs('migrationManager');

  const templates = await manager.query<{ templates: Template[] }>(
    'roleTemplates.list',
  );
  expect(templates.status, templates.error).toBe(200);

  const fallback = templates.data?.templates.find(
    (template) => template.isDefault,
  );
  test.skip(!fallback, 'no default template on this instance');
  if (!fallback) return; // unreachable — test.skip stops the test

  const refused = await manager.mutate('roleTemplates.delete', {
    templateId: fallback.id,
  });
  record({
    who: 'migrationManager',
    call: 'roleTemplates.delete (the default)',
    status: refused.status,
    error: refused.error,
    shows:
      'deleting the default is refused: the create-migration form preselects it, so ' +
      'there would be nothing to seed a new migration from',
  });
  expect(refused.status).toBe(400);

  // And it is a refusal about *which* template, not about permission: the same caller
  // can create one.
  const name = `${stamp()}-manager`;
  const created = await manager.mutate<{ template: Template }>(
    'roleTemplates.create',
    { name },
  );
  expect(created.status, created.error).toBe(200);
  await manager.mutate('roleTemplates.delete', {
    templateId: templateIdOf(created),
  });
});

test('a member with no global permissions can neither see nor curate templates', async ({
  as,
  apiAs,
}) => {
  const reader = await apiAs('reader');

  for (const path of [
    'roleTemplates.list',
    'roleTemplates.listPermissionChoices',
  ]) {
    const result = await reader.query(path);
    record({
      who: 'reader',
      call: path,
      status: result.status,
      error: result.error,
      shows: 'templates are administrative: a plain member reads none of them',
    });
    expect(result.status, path).toBe(403);
  }

  const created = await reader.mutate('roleTemplates.create', {
    name: 'should never exist',
  });
  expect(created.status).toBe(403);

  // The *choices* read is a different matter: choosing a template is part of creating a
  // migration, and every signed-in user may do that (the Users role). It carries names
  // and the default flag only — not what any template grants.
  const choices = await reader.query<{ templates: { name: string }[] }>(
    'roleTemplates.listChoices',
  );
  record({
    who: 'reader',
    call: 'roleTemplates.listChoices',
    status: choices.status,
    shows:
      'a plain member may choose a template, because they may create a migration — ' +
      'without being able to read or curate the templates themselves',
  });
  expect(choices.status, choices.error).toBe(200);

  // And the console offers no way in.
  const console_ = await as('reader');
  await console_.goto('/');
  const nav = await console_.navEntries();
  expect(nav.join(' ')).not.toMatch(/role template/i);
  expect(await console_.isRefused('/role-templates')).toBe(true);
  await shot(console_.page, 'role-templates-reader-refused');
});

test('a migration created from a template starts with that template’s roles', async ({
  apiAs,
}) => {
  // The feature end to end. The distinctive role name is what proves the roles in the
  // migration came from *this* template and not from the default.
  const admin = await apiAs('sysadmin');
  const marker = `E2E Only In Template ${stamp()}`;
  const templateName = `${stamp()}-for-a-migration`;

  const created = await admin.mutate<{ template: Template }>(
    'roleTemplates.create',
    { name: templateName },
  );
  expect(created.status, created.error).toBe(200);
  const templateId = templateIdOf(created);

  await admin.mutate('roleTemplates.createRole', {
    templateId,
    name: marker,
    permissions: ['migration:details.view', 'migration:note.view'],
  });

  const workflows = await admin.query<{
    workflows: { workflowId: string; version: string }[];
  }>('workflows.list', {});
  const workflow = workflows.data?.workflows[0];
  test.skip(!workflow, 'no workflow registered on this instance');
  if (!workflow) return; // unreachable — test.skip stops the test

  const migration = await admin.mutate<{ migrationId: string }>(
    'migrations.start',
    {
      workflowId: workflow.workflowId,
      version: workflow.version ?? 'latest',
      name: `${stamp()}-from-template`,
      roleTemplateId: templateId,
    },
  );
  expect(migration.status, migration.error).toBe(200);
  const migrationId = migration.data?.migrationId;
  expect(migrationId, 'the migration should have been created').toBeTruthy();
  if (!migrationId) return; // unreachable — the assertion above stops the test

  const roles = await admin.query<{ roles: MigrationRole[] }>(
    'permissions.listMigrationRoles',
    { migrationId },
  );
  expect(roles.status, roles.error).toBe(200);
  const seeded = roles.data?.roles ?? [];

  record({
    who: 'sysadmin',
    call: `migrations.start with roleTemplateId → permissions.listMigrationRoles`,
    status: roles.status,
    shows: `the new migration has ${seeded.length} role(s): ${seeded
      .map((role) => role.name)
      .join(', ')}`,
  });

  const fromTemplate = seeded.find((role) => role.name === marker);
  expect(
    fromTemplate,
    'the role the chosen template defines must exist in the new migration',
  ).toBeDefined();
  expect(fromTemplate?.permissions.sort()).toEqual([
    'migration:details.view',
    'migration:note.view',
  ]);
  // Copied, not referenced: the migration owns it, so a Migration Admin may edit it.
  expect(fromTemplate?.source).toBe('custom');
  // And the owner's own role is still the code-owned one.
  expect(seeded.find((role) => role.name === 'Migration Admin')?.source).toBe(
    'platform',
  );

  // Deleting the template afterwards leaves the migration alone.
  await admin.mutate('roleTemplates.delete', { templateId });
  const after = await admin.query<{ roles: MigrationRole[] }>(
    'permissions.listMigrationRoles',
    { migrationId },
  );
  expect(after.data?.roles.some((role) => role.name === marker)).toBe(true);

  // Tidy up: this case starts a real workflow, so leaving the migration behind would
  // add one running migration to the instance on every run.
  await admin.mutate('migrations.delete', { migrationId });
});
