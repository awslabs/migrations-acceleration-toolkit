/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { CAST } from '../helpers/cast';
import { expect, test } from '../fixtures';
import { record, shot } from '../helpers/evidence';
import { wasRefused } from '../helpers/api';

/**
 * What each user can *see* (R10, acceptance criterion 5).
 *
 * Every claim is made twice: once as the console renders it, and once against the API
 * directly. Only the second proves anything about access control — the first proves the
 * console agrees with it.
 */

test('the migration list shows a member their migration and not other people’s', async ({
  as,
  world,
}) => {
  // Membership-only users are the ones that show isolation. The *owner* cast member is not:
  // they hold Migration Manager, which carries `platform:migration.viewAll`, so they see
  // every migration by construction of the predefined roles (R8). (Creating a migration no
  // longer needs that role — every signed-in user may, through the Users role — but this
  // fixture's owner still holds it.)
  const reader = await as('reader');
  const operator = await as('operator');
  const outsider = await as('outsider');

  const readerSees = await reader.visibleMigrations();
  await shot(reader.page, '01-list-reader');
  expect(readerSees).toContain(world.shared.name);
  expect(readerSees).not.toContain(world.other.name);

  const operatorSees = await operator.visibleMigrations();
  await shot(operator.page, '02-list-operator');
  expect(operatorSees).toContain(world.shared.name);
  expect(operatorSees).not.toContain(world.other.name);

  // The outsider holds nothing anywhere. Other migrations may exist on a shared dev
  // instance, so this asserts absence of our fixtures rather than an empty table.
  const outsiderSees = await outsider.visibleMigrations();
  await shot(outsider.page, '03-list-outsider');
  expect(outsiderSees).not.toContain(world.shared.name);
  expect(outsiderSees).not.toContain(world.other.name);
});

test('the owner sees their own migration', async ({ as, world }) => {
  const owner = await as('owner');

  const seen = await owner.visibleMigrations();
  await shot(owner.page, '04-list-owner');
  expect(seen).toContain(world.shared.name);
});

test('a System Admin sees every migration, including ones they are not a member of', async ({
  as,
  world,
}) => {
  const sysadmin = await as('sysadmin');

  const seen = await sysadmin.visibleMigrations();
  await shot(sysadmin.page, '05-list-sysadmin');

  expect(seen).toContain(world.shared.name);
  expect(seen).toContain(world.other.name);
});

test('Migration Manager sees every migration without administering any', async ({
  as,
  apiAs,
  world,
}) => {
  // `platform:migration.viewAll` is the operator's "see everything", and O5 makes it a
  // *read*: it must not carry the power to edit or to manage roles.
  const manager = await as('migrationManager');
  const api = await apiAs('migrationManager');

  expect(await manager.visibleMigrations()).toContain(world.shared.name);
  await shot(manager.page, '06-list-migration-manager');

  const edit = await api.mutate('migrations.update', {
    migrationId: world.shared.id,
    name: 'renamed-by-a-viewer',
  });
  record({
    who: 'migrationManager',
    call: 'migrations.update',
    status: edit.status,
    error: edit.error,
    shows:
      'platform:migration.viewAll is a read: it does not carry editing (O5)',
  });
  expect(
    wasRefused(edit),
    'seeing every migration must not imply editing one',
  ).toBe(true);

  const roles = await api.query('permissions.listMigrationRoles', {
    migrationId: world.shared.id,
  });
  record({
    who: 'migrationManager',
    call: 'permissions.listMigrationRoles',
    status: roles.status,
    error: roles.error,
    shows: 'seeing every migration does not carry administering one',
  });
  expect(
    wasRefused(roles),
    'seeing every migration must not imply administering its roles',
  ).toBe(true);
});

test('a user with no roles is refused the migration, by the backend and not just the UI', async ({
  as,
  apiAs,
  world,
}) => {
  const outsider = await as('outsider');
  const api = await apiAs('outsider');

  // Acceptance criterion 1, at the API.
  const read = await api.query('migrations.getMigration', {
    migrationId: world.shared.id,
  });
  record({
    who: 'outsider',
    call: 'migrations.getMigration',
    status: read.status,
    error: read.error,
    shows:
      'a user with no roles is refused by the backend, not merely hidden from (criterion 1)',
  });
  expect(wasRefused(read)).toBe(true);

  // And the console says so plainly rather than loading forever. "Not found" rather than
  // "not allowed" is deliberate: the backend answers the same way for a migration that
  // does not exist and one the caller may not see, because distinguishing them would
  // confirm its existence.
  await outsider.page.goto(`${outsider.baseUrl}/migrations/${world.shared.id}`);
  await expect(
    outsider.page.getByRole('heading', { name: /migration not found/i }),
    'a migration a user may not see should be reported, not left spinning',
  ).toBeVisible({ timeout: 60_000 });
  await shot(outsider.page, '07-outsider-opens-a-migration-directly');
});

test('membership of one migration grants nothing in another', async ({
  apiAs,
  world,
}) => {
  const operator = await apiAs('operator');

  const allowed = await operator.query('migrations.getMigration', {
    migrationId: world.shared.id,
  });
  expect(
    allowed.status,
    `${CAST.operator.username} is a member of shared`,
  ).toBe(200);

  const refused = await operator.query('migrations.getMigration', {
    migrationId: world.other.id,
  });
  record({
    who: 'operator',
    call: 'migrations.getMigration (a migration they are not a member of)',
    status: refused.status,
    error: refused.error,
    shows: 'a role in one migration reaches nothing in another',
  });
  expect(
    wasRefused(refused),
    'a role in one migration must not reach another',
  ).toBe(true);
});

test('the shell loads for a user who holds nothing at all', async ({ as }) => {
  // Design §9.1: enforcement must cost a permissionless user their *options*, not the app.
  const outsider = await as('outsider');

  await outsider.goto('/');
  await shot(outsider.page, '08-shell-loads-for-a-user-with-nothing');

  expect(await outsider.hasAdminSection()).toBe(false);
  expect(await outsider.navEntries()).toContain('Migrations');
});
