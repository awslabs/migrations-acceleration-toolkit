/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/*
 * Platform feature — "Edit migration".
 *
 * A migration's label (name, description, tags) is editable after creation from
 * the details page. These specs cover the round trip: the form is seeded from
 * the migration, only those three fields can be changed, a save is persisted
 * (visible on the details page, in the list's tag badges, and back in the form
 * after a reload), and a cancel changes nothing.
 *
 * No assessment is needed, so the migration is created and left at its first
 * task — which keeps these specs quick compared to the assessment flows.
 */

import { expect, test } from '../fixtures';
import { workflows } from '../helpers/paths';

test('edits a migration name, description and tags, and persists them', async ({
  migrations,
  editMigration,
  tracker,
}) => {
  const originalName = `e2e-edit-${Date.now()}`;
  const migrationId = await migrations.createMigration(
    workflows.oracle,
    originalName,
  );
  // Track under the name the teardown will find it by after the rename.
  const editedName = `${originalName}-renamed`;
  tracker.track({ id: migrationId, name: editedName });

  await migrations.openEditMigration(migrationId);
  await editMigration.waitLoaded();

  // Seeded from the migration: the name it was created with, no description or
  // tags yet.
  expect(await editMigration.name()).toBe(originalName);
  expect(await editMigration.description()).toBe('');
  expect(await editMigration.tags()).toEqual([]);

  // The workflow it runs is shown for context but is not editable here.
  await editMigration.expectWorkflowReadOnly(workflows.oracle);

  const editedDescription = 'Edited by the edit-migration e2e spec';
  await editMigration.setName(editedName);
  await editMigration.setDescription(editedDescription);
  await editMigration.addTag({ key: 'env', value: 'e2e' });
  await editMigration.addTag({ key: 'owner', value: 'platform' });
  await editMigration.save(migrationId);

  // The details page reflects the edit (its heading reads from the migration
  // entity, which it refetches on an interval — so poll rather than read once).
  await expect
    .poll(() => migrations.migrationName(), {
      timeout: 60_000,
      intervals: [500, 1000, 2000],
    })
    .toBe(editedName);
  expect(await migrations.migrationDescription()).toBe(editedDescription);

  // Tags land on the migrations list as `key:value` badges.
  expect(await migrations.listedTags(editedName)).toEqual(
    expect.arrayContaining(['env:e2e', 'owner:platform']),
  );

  // Reopening the form shows the saved values, so the round trip through the
  // backend preserved all three fields (including tag key/value splitting).
  await migrations.openEditMigration(migrationId);
  await editMigration.waitLoaded();
  expect(await editMigration.name()).toBe(editedName);
  expect(await editMigration.description()).toBe(editedDescription);
  expect(await editMigration.tags()).toEqual([
    { key: 'env', value: 'e2e' },
    { key: 'owner', value: 'platform' },
  ]);
});

test('cancelling an edit leaves the migration unchanged', async ({
  migrations,
  editMigration,
  tracker,
}) => {
  const name = `e2e-edit-cancel-${Date.now()}`;
  const migrationId = await migrations.createMigration(workflows.oracle, name);
  tracker.track({ id: migrationId, name });

  await migrations.openEditMigration(migrationId);
  await editMigration.waitLoaded();
  await editMigration.setName(`${name}-discarded`);
  await editMigration.setDescription('should not be saved');
  await editMigration.cancel(migrationId);

  expect(await migrations.migrationName()).toBe(name);

  await migrations.openEditMigration(migrationId);
  await editMigration.waitLoaded();
  expect(await editMigration.name()).toBe(name);
  expect(await editMigration.description()).toBe('');
});
