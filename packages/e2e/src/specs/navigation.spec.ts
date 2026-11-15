/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { expect, test } from '../fixtures';
import { record, shot } from '../helpers/evidence';
import { wasRefused } from '../helpers/api';

/**
 * R12 — the administrative area is offered only to users who can use it, and the *pages*
 * are guarded, not just the links.
 *
 * The last test is the important one: it proves the hiding is cosmetic by calling the
 * endpoints behind the hidden pages directly. Without it, this file would only show that
 * the console is tidy, not that the platform is safe.
 */

const ADMIN_ENTRIES = ['Workflows', 'Migration Engines', 'System'];

test('a System Admin is offered the whole administrative section', async ({
  as,
}) => {
  const sysadmin = await as('sysadmin');

  await sysadmin.goto('/');

  const entries = await sysadmin.navEntries();
  await shot(sysadmin.page, '10-nav-sysadmin');
  for (const entry of ADMIN_ENTRIES) expect(entries).toContain(entry);
});

test('a user with no global permissions sees no administrative section at all', async ({
  as,
}) => {
  const outsider = await as('outsider');

  await outsider.goto('/');

  const entries = await outsider.navEntries();
  await shot(outsider.page, '11-nav-outsider');
  for (const entry of ADMIN_ENTRIES) expect(entries).not.toContain(entry);
});

test('each manager is offered exactly the entry their role is for', async ({
  as,
}) => {
  const workflowManager = await as('workflowManager');
  await workflowManager.goto('/');
  const workflowEntries = await workflowManager.navEntries();
  await shot(workflowManager.page, '12-nav-workflow-manager');
  expect(workflowEntries).toContain('Workflows');
  expect(workflowEntries).not.toContain('Migration Engines');
  expect(workflowEntries).not.toContain('System');

  // Migration Manager holds workflow *view* (a migration is created from a workflow), so
  // Workflows is offered — engines and system settings are not.
  const migrationManager = await as('migrationManager');
  await migrationManager.goto('/');
  const migrationEntries = await migrationManager.navEntries();
  await shot(migrationManager.page, '13-nav-migration-manager');
  expect(migrationEntries).not.toContain('Migration Engines');
  expect(migrationEntries).not.toContain('System');
});

test('typing an administrative path shows the no-access state, not the page', async ({
  as,
}) => {
  const reader = await as('reader');

  for (const path of ['/engines', '/workflows', '/system-admin']) {
    const refused = await reader.isRefused(path);
    await shot(reader.page, `14-deeplink${path.replace(/\//g, '-')}`);
    expect(
      refused,
      `${path} should render the no-access state for a user without the permission`,
    ).toBe(true);
  }
});

test('hiding the nav is cosmetic: the endpoints behind it refuse too', async ({
  apiAs,
}) => {
  const api = await apiAs('reader');

  for (const [path, input] of [
    ['engines.listEngines', undefined],
    // `workflows.list` is deliberately *not* here: listing workflows is what creating a
    // migration needs, so every signed-in user may do it (the Users role). What stays
    // behind the Workflows page is its authoring reads, which is what this asserts.
    ['workflows.export', { workflowId: 'any', version: '1.0.0' }],
    ['kiroCredentials.getStatus', {}],
    ['permissions.listSystemRoles', undefined],
    ['dockerImages.list', undefined],
  ] as const) {
    const result = await api.query(path, input);
    record({
      who: 'reader',
      call: path,
      status: result.status,
      error: result.error,
      shows:
        'the endpoint behind a hidden administrative page refuses too (criterion 1)',
    });
    expect(
      wasRefused(result),
      `${path} must refuse a user without the permission (acceptance criterion 1), ` +
        `got ${result.status} ${result.error ?? ''}`,
    ).toBe(true);
  }
});

test('the public bootstrap reads stay available to everyone', async ({
  apiAs,
}) => {
  // The counterweight to the test above: enforcement must not take away what the console
  // needs in order to load at all (design §9.1).
  const api = await apiAs('outsider');

  for (const call of [
    'engines.listPilets',
    'users.getCurrentUser',
    'permissions.getStoreStatus',
  ]) {
    const result = await api.query(call);
    record({
      who: 'outsider',
      call,
      status: result.status,
      shows:
        'a public bootstrap read stays open, so the console can still load (§9.1)',
    });
    expect(result.status, `${call} must stay available`).toBe(200);
  }
});
