/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect, test } from '../fixtures';
import { record, shot } from '../helpers/evidence';
import { wasRefused } from '../helpers/api';

/**
 * Actions *inside* a migration a user may see.
 *
 * This is where the reported discrepancy lived — "the user can't perform the task but the
 * button on the UI is enabled" — so each test pairs the control's state with what the
 * endpoint behind it actually does. A control that is offered must work; a control that is
 * shown-but-disabled must correspond to a refusal.
 */

test('the owner is offered the actions their role carries, and they work', async ({
  as,
  apiAs,
  world,
}) => {
  const owner = await as('owner');
  await owner.openMigration(world.shared.id, world.shared.name);

  await owner.expectUsable(/edit migration/i);
  await shot(owner.page, '20-migration-page-owner');

  // Offered *and* allowed: the pairing is the point.
  const api = await apiAs('owner');
  const result = await api.mutate('migrations.update', {
    migrationId: world.shared.id,
    description: 'set by the owner in an e2e run',
  });
  record({
    who: 'owner',
    call: 'migrations.update',
    status: result.status,
    shows:
      'the control the owner is offered actually works (offered ⇒ allowed)',
  });
  expect(result.status, result.error).toBe(200);
});

test('a read-only member sees the actions and cannot use them', async ({
  as,
  apiAs,
  world,
}) => {
  const reader = await as('reader');
  await reader.openMigration(world.shared.id, world.shared.name);

  // MAT's convention: shown but disabled, so the boundary is visible.
  await reader.expectOfferedButDisabled(/edit migration/i);
  await shot(reader.page, '21-migration-page-reader-actions-disabled');

  const api = await apiAs('reader');
  const edit = await api.mutate('migrations.update', {
    migrationId: world.shared.id,
    description: 'a reader should not be able to write this',
  });
  record({
    who: 'reader',
    call: 'migrations.update',
    status: edit.status,
    error: edit.error,
    shows: 'the disabled Edit control corresponds to an actual refusal',
  });
  expect(
    wasRefused(edit),
    'the disabled Edit control must correspond to a refusal, not to a whim',
  ).toBe(true);
});

test('a read-only member is not offered the migration’s Access tab', async ({
  as,
  apiAs,
  world,
}) => {
  const reader = await as('reader');
  await reader.openMigration(world.shared.id, world.shared.name);

  const readerTabs = await reader.migrationTabs();
  await shot(reader.page, '22-migration-tabs-reader-no-access-tab');
  expect(readerTabs).not.toContain('Access');

  const api = await apiAs('reader');
  for (const path of [
    'permissions.listMigrationRoles',
    'permissions.listMigrationMembers',
  ]) {
    expect(
      wasRefused(await api.query(path, { migrationId: world.shared.id })),
      `${path} must refuse a member who does not administer this migration`,
    ).toBe(true);
  }
});

test('the owner administers roles in their own migration (criterion 2)', async ({
  as,
  apiAs,
  world,
}) => {
  const owner = await as('owner');
  await owner.openMigration(world.shared.id, world.shared.name);

  const ownerTabs = await owner.migrationTabs();
  expect(ownerTabs).toContain('Access');
  // The tab's own content: roles, members and the controls that change them.
  await owner.page.getByRole('tab', { name: /access/i }).click();
  await owner.page.waitForTimeout(2_000);
  await shot(owner.page, '23-migration-access-tab-owner');

  // The grant path itself: add the outsider to the reader role, confirm the effect, then
  // take it away again so the rest of the suite sees the world it expects.
  const api = await apiAs('owner');
  const grant = await api.mutate('permissions.assignMigrationRole', {
    migrationId: world.shared.id,
    roleId: world.sharedRoles.reader,
    userId: 'rbac-e2e-outsider@example.com',
  });
  expect(grant.status, grant.error).toBe(200);

  const outsider = await apiAs('outsider');
  const nowVisible = await outsider.query('migrations.getMigration', {
    migrationId: world.shared.id,
  });
  record({
    who: 'outsider (just granted the reader role)',
    call: 'migrations.getMigration',
    status: nowVisible.status,
    shows:
      'a grant made by the owner takes effect on the next request (criterion 2)',
  });
  expect(
    nowVisible.status,
    'a freshly granted role should take effect on the next request',
  ).toBe(200);

  const revoke = await api.mutate('permissions.revokeMigrationRole', {
    migrationId: world.shared.id,
    roleId: world.sharedRoles.reader,
    userId: 'rbac-e2e-outsider@example.com',
  });
  expect(revoke.status, revoke.error).toBe(200);

  const refusedAgain = await outsider.query('migrations.getMigration', {
    migrationId: world.shared.id,
  });
  record({
    who: 'outsider (role just revoked)',
    call: 'migrations.getMigration',
    status: refusedAgain.status,
    error: refusedAgain.error,
    shows: 'revoking is as immediate as granting',
  });
  expect(
    wasRefused(refusedAgain),
    'revoking a role should take effect just as immediately',
  ).toBe(true);
});

test('deleting a migration needs the platform permission, not membership', async ({
  apiAs,
  world,
}) => {
  // Being a migration's *owner* does not carry `platform:migration.delete`; the owner in
  // this cast holds Migration Manager, which does. The reader holds neither.
  const reader = await apiAs('reader');
  expect(
    wasRefused(
      await reader.mutate('migrations.delete', {
        migrationId: world.shared.id,
      }),
    ),
  ).toBe(true);
});

test('notes are membership-scoped, and the composer follows the permission', async ({
  as,
  apiAs,
  world,
}) => {
  // The reader's role carries `migration:details.view` only, so notes are refused. O7 made
  // that deliberate: notes are commentary, not metadata.
  const api = await apiAs('reader');
  expect(
    wasRefused(await api.query('notes.list', { migrationId: world.shared.id })),
  ).toBe(true);
  expect(
    wasRefused(
      await api.mutate('notes.create', {
        migrationId: world.shared.id,
        content: 'a reader should not be able to write this',
      }),
    ),
  ).toBe(true);

  // And the console says so rather than offering a composer whose submit would be refused.
  // Notes live in the side panel, which opens when the page is reached with a note link —
  // the same way a shared note URL arrives.
  const reader = await as('reader');
  await reader.page.goto(
    `${reader.baseUrl}/migrations/${world.shared.id}?noteId=probe`,
  );
  await expect(
    reader.page.getByText(/do not have access to the notes/i),
    'a member without note permissions should be told, not shown an empty composer',
  ).toBeVisible({ timeout: 60_000 });
  await shot(reader.page, '24-notes-panel-reader-refused');
});
