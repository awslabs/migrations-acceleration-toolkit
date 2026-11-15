/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect, test } from '../fixtures';
import { record, shot } from '../helpers/evidence';
import type { ConsolePage } from '../pages/ConsolePage';
import type { SeededWorld } from '../helpers/seed';

/**
 * The Access tab as a person actually meets it: the roles table has to be readable, and the
 * tab has to explain itself like every other tab on the page.
 *
 * Both were review findings, and both are the kind of thing a unit test can assert the shape
 * of but not the effect: whether a column fits on screen, and whether an info icon opens a
 * panel, are questions for a browser.
 */

/** Only the owner administers access in the fixture migration (R3). */
async function openAccessTab(
  as: (who: 'owner') => Promise<ConsolePage>,
  world: SeededWorld,
) {
  const owner = await as('owner');
  await owner.openMigration(world.shared.id, world.shared.name);
  await owner.page.getByRole('tab', { name: /access/i }).click();
  await expect(
    owner.page.getByRole('heading', { name: /roles/i }).first(),
  ).toBeVisible({ timeout: 30_000 });
  return owner;
}

test('a role’s permissions are listed one by one, not as a single wide line', async ({
  as,
  world,
}) => {
  const owner = await openAccessTab(as, world);

  // The predefined Migration Admin role carries several permissions; each has to be its own
  // element, which is what lets the cell wrap instead of stretching the column.
  const cells = owner.page.locator('td:has-text("migration:")');
  const first = cells.first();
  await expect(first).toBeVisible();

  // Counted through locators rather than in-page script: this project's TypeScript has no
  // DOM lib, and one badge per permission is exactly what a locator can see.
  const cellCount = await cells.count();
  const perCellCounts: number[] = [];
  for (let index = 0; index < cellCount; index++) {
    perCellCounts.push(
      await cells.nth(index).locator('[class*="badge"]').count(),
    );
  }
  const joinedText = (await first.innerText()).trim();

  record({
    who: 'owner',
    call: 'Access tab → Roles table',
    status: 200,
    shows:
      `permission badges per role cell: ${perCellCounts.join(', ')} — each permission is ` +
      `its own element, so the cell wraps`,
  });

  expect(
    Math.max(...perCellCounts),
    'at least one role should render several permission badges',
  ).toBeGreaterThan(1);
  expect(
    joinedText,
    'the cell should not be one comma-joined line any more',
  ).not.toMatch(/,\s*\w+:/);
});

test('the permissions column stays within the width of the table', async ({
  as,
  world,
}) => {
  const owner = await openAccessTab(as, world);

  const table = owner.page.locator('table').first();
  const cell = owner.page.locator('td:has-text("migration:")').first();
  await expect(cell).toBeVisible();

  const tableBox = await table.boundingBox();
  const cellBox = await cell.boundingBox();
  const viewportWidth = owner.page.viewportSize()?.width ?? 1280;

  await shot(owner.page, 'access-roles-table-readable');
  record({
    who: 'owner',
    call: 'Access tab → Roles table geometry',
    status: 200,
    shows:
      `permissions cell ${Math.round(cellBox?.width ?? 0)}px of a ` +
      `${Math.round(tableBox?.width ?? 0)}px table in a ${viewportWidth}px viewport`,
  });

  expect(cellBox, 'the permissions cell should be measurable').not.toBeNull();
  if (!cellBox) return; // unreachable — the assertion above stops the test
  expect(
    cellBox.width,
    'the permissions column should be bounded, not sized to its longest role',
  ).toBeLessThan(480);
  expect(
    cellBox.width / (tableBox?.width ?? 1),
    'the permissions column should not dominate the table',
  ).toBeLessThan(0.6);
  expect(
    tableBox?.width ?? Number.POSITIVE_INFINITY,
    'the table itself should fit the window rather than scroll sideways',
  ).toBeLessThanOrEqual(viewportWidth);

  // And it has to survive the page getting narrower. Bounding the permissions column with a
  // fixed width instead of a maximum looked right until the help drawer opened, at which
  // point the actions column collapsed to one letter per line.
  await owner.page.getByRole('button', { name: /open help/i }).click();
  await expect(
    owner.page.getByRole('complementary', { name: /help/i }),
  ).toBeVisible({ timeout: 30_000 });

  const actionsCell = owner.page
    .locator('td:has-text("Edit permissions")')
    .first();
  await expect(actionsCell).toBeVisible();
  const actionsBox = await actionsCell.boundingBox();

  await shot(owner.page, 'access-roles-table-with-help-open');
  record({
    who: 'owner',
    call: 'Access tab → Roles table with the help drawer open',
    status: 200,
    shows: `actions column ${Math.round(actionsBox?.width ?? 0)}px with the page narrowed`,
  });

  const narrowCellBox = await owner.page
    .locator('td:has-text("migration:")')
    .first()
    .boundingBox();

  expect(
    actionsBox?.width ?? 0,
    'the actions column must stay wide enough to read when the page narrows',
  ).toBeGreaterThan(120);
  expect(
    narrowCellBox?.width ?? 0,
    'the permissions column has a floor, below which the keys break mid-word',
  ).toBeGreaterThanOrEqual(160);
});

test('the Access tab carries an info icon that opens its own help panel', async ({
  as,
  world,
}) => {
  const owner = await openAccessTab(as, world);

  // Every other tab on this page offers one; Access was the exception.
  const info = owner.page.getByRole('button', {
    name: /information about access/i,
  });
  await expect(
    info,
    'the Access tab should offer an info icon like every other tab',
  ).toBeVisible();

  await info.click();

  // The shell renders its help drawer as a `complementary` landmark named "Help"; the
  // content inside it is the topic's, not the page's.
  const panel = owner.page.getByRole('complementary', { name: /help/i });
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await expect(
    panel.getByText(/access granted only applies to this migration/i),
    'the panel should show the Access topic rather than the migration page’s own help',
  ).toBeVisible();

  await shot(owner.page, 'access-tab-help-panel');
  record({
    who: 'owner',
    call: 'Access tab → info icon → help panel',
    status: 200,
    shows:
      'the info icon opens the migration.access topic, which explains roles, membership ' +
      'and that access here is scoped to this migration',
  });
});
