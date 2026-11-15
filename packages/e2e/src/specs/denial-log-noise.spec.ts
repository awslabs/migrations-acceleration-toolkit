/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type { Page } from '@playwright/test';

import { expect, test } from '../fixtures';
import type { ConsolePage } from '../pages/ConsolePage';
import { record, shot } from '../helpers/evidence';
import { wasRefused } from '../helpers/api';

/**
 * The denial log is the signal an operator reads to answer "why can't this user do
 * X" (`middleware/authz.ts`), and on the deployed instance it had stopped being
 * readable: over seven days, 156 of 160 `[Authz] denied` lines named a migration
 * called **`create`** — the literal URL segment of `/migrations/create`, captured
 * as a route param by the breadcrumb matcher and then queried as a migration id.
 * Not one denial in the window named a real migration.
 *
 * Two independent causes, so two groups of specs:
 *
 * 1. The console asked for ids that cannot exist (three routes with a static
 *    segment beside a `$param` one).
 * 2. The backend could not tell "no such migration" from "you may not", so it
 *    reported the former as the latter.
 *
 * Plus the second finding behind the same noise: `resources.listDashboards` needed
 * a permission ordinary users never held, while the console called it regardless —
 * including from inside a migration, where no migration role could ever supply a
 * *global* permission.
 *
 * These are deployed-only like the rest of the suite: local mode grants
 * ALL_PERMISSIONS (R2), so there is no denial to avoid there.
 */

/** `httpLink`, not `httpBatchLink`, so one procedure per URL. */
const procedureOf = (url: string): string | undefined =>
  /\/api\/([A-Za-z.]+)(\?|$)/.exec(url)?.[1];

/** tRPC procedure paths this page asked the backend for, in order. */
function recordCalls(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', (request) => {
    const procedure = procedureOf(request.url());
    if (procedure) calls.push(procedure);
  });
  return calls;
}

/**
 * What the backend answered **this page's own** requests, per procedure.
 *
 * Requests alone cannot show that a panel "asks without being refused", and a separate
 * API call made by the spec is a different request that proves nothing about what the
 * page got. The status the page itself received is the only thing that does.
 */
function recordResponses(page: Page): Map<string, number[]> {
  const byProcedure = new Map<string, number[]>();
  page.on('response', (response) => {
    const procedure = procedureOf(response.url());
    if (!procedure) return;
    const seen = byProcedure.get(procedure) ?? [];
    seen.push(response.status());
    byProcedure.set(procedure, seen);
  });
  return byProcedure;
}

/** The three routes whose static segment sat beside an id route. */
const PHANTOM_ROUTES = [
  {
    path: '/migrations/create',
    procedure: 'migrations.getMigration',
    crumbs: ['Migrations', 'Create'],
  },
  {
    path: '/engines/register',
    procedure: 'engines.getEngine',
    crumbs: ['Admin', 'Migration Engines', 'Register'],
  },
  {
    path: '/workflows/create',
    procedure: 'workflows.get',
    crumbs: ['Admin', 'Workflows', 'Create'],
  },
] as const;

/** Roughly double TanStack Query's default retry tail (~1s + 2s + 4s). */
const RETRY_WINDOW_MS = 9_000;

/**
 * Visit one phantom route and assert it never asked for `route.procedure` —
 * **settling and asserting this route before any other navigation happens.**
 *
 * Doing it per route rather than once after a loop is the whole point. Each `goto`
 * tears the previous page down, and the phantom query fired on *mount*, so on the
 * earlier routes the next navigation could replace the page before that request left
 * the browser. The recorder would then see nothing and the assertion would pass — for
 * a page that was still broken. Only the final route ever got the full wait. That is
 * the same "'no calls' must mean it, not 'not yet'" trap this file warns about
 * elsewhere, and it had been left in the headline test.
 *
 * Two positive signals before the negative claim, so "nothing was asked" is only
 * believed once the page demonstrably got far enough to ask:
 *
 * 1. the crumb trail rendered for this path — that trail is produced by the very
 *    component whose matcher used to invent the phantom id, so it is proof that the
 *    code under test ran for this route;
 * 2. the page issued at least one API request of its own after the navigation — proof
 *    it is talking to the backend at all, rather than sitting on a blank shell.
 */
async function expectNoPhantomQuery(
  ui: ConsolePage,
  route: (typeof PHANTOM_ROUTES)[number],
  calls: string[],
): Promise<void> {
  const before = calls.length;

  await ui.page.goto(`${ui.baseUrl}${route.path}`, {
    waitUntil: 'domcontentloaded',
  });
  await ui.waitForShell();
  await ui.expectBreadcrumbToContain(route.crumbs[route.crumbs.length - 1]);

  await expect
    .poll(() => calls.length - before, {
      timeout: 30_000,
      message:
        `${route.path} made no API request of its own, so "it never asked for ` +
        `${route.procedure}" would prove nothing`,
    })
    .toBeGreaterThan(0);

  // Past the retry tail, so a late or repeated request is still caught.
  await ui.page.waitForTimeout(RETRY_WINDOW_MS);

  expect(
    calls.slice(before).filter((call) => call === route.procedure),
    `${route.path} must not ask for ${route.procedure}: ` +
      `"${route.path.split('/').pop()}" is a route, not an id. Calls seen on this ` +
      `page: ${[...new Set(calls.slice(before))].join(', ')}`,
  ).toHaveLength(0);
}

/**
 * The headline assertion, and deliberately about the *request* rather than the
 * denial: a page that asks for a migration named `create` is wrong even when the
 * caller is allowed to ask. Checking only that the denial stopped would have
 * passed with the sysadmin, who was never denied in the first place — which is
 * exactly why this went unnoticed in the admin group.
 */
test('a reserved URL segment is never queried as an id — as a plain user', async ({
  as,
}) => {
  const reader = await as('reader');
  const calls = recordCalls(reader.page);

  for (const route of PHANTOM_ROUTES) {
    await expectNoPhantomQuery(reader, route, calls);
    await shot(reader.page, `40-phantom${route.path.replace(/\//g, '-')}`);
  }
});

test('a reserved URL segment is never queried as an id — as a System Admin', async ({
  as,
}) => {
  // The same claim for the caller who *was* allowed to make the phantom request.
  // For them it never produced a denial line, so the four wasted round-trips per
  // page view were invisible; the request is still wrong.
  const sysadmin = await as('sysadmin');
  const calls = recordCalls(sysadmin.page);

  for (const route of PHANTOM_ROUTES) {
    await expectNoPhantomQuery(sysadmin, route, calls);
  }
});

test('the crumb trail still names the static pages', async ({ as }) => {
  // The fix must not have been bought by breaking the thing the matcher was for.
  const sysadmin = await as('sysadmin');

  for (const route of PHANTOM_ROUTES) {
    await sysadmin.page.goto(`${sysadmin.baseUrl}${route.path}`, {
      waitUntil: 'domcontentloaded',
    });
    await sysadmin.waitForShell();
    for (const crumb of route.crumbs) {
      await sysadmin.expectBreadcrumbToContain(crumb);
    }
    await shot(sysadmin.page, `41-crumbs${route.path.replace(/\//g, '-')}`);
  }
});

test('the crumb trail still resolves a real migration to its name, including on sub-routes', async ({
  as,
  world,
}) => {
  // The `fuzzy` sub-route behaviour is what was most at risk: the id has to keep
  // resolving *below* the detail page, or the trail falls back to a bare UUID.
  const owner = await as('owner');

  for (const path of [
    `/migrations/${world.shared.id}`,
    `/migrations/${world.shared.id}/execution`,
    `/migrations/${world.shared.id}/plan-waves`,
  ]) {
    await owner.page.goto(`${owner.baseUrl}${path}`, {
      waitUntil: 'domcontentloaded',
    });
    await owner.waitForShell();
    // Order matters: waiting for the *name* is what proves the lookup resolved. Only
    // then does "the raw id is absent" mean anything — asserted on its own it would
    // pass while the trail was still empty.
    await owner.expectBreadcrumbToContain(world.shared.name);
    await owner.expectBreadcrumbNotToContain(world.shared.id);
    await shot(owner.page, `42-crumbs-real${path.replace(/\//g, '-')}`);
  }
});

/**
 * Finding 1's backend half is **deliberately not observable here**, and saying so is
 * the point of this comment.
 *
 * Both paths answer identically, on purpose: the authz denial raises
 * `NOT_FOUND "Migration <id> not found"` (`middleware/authz.ts`) and so does the
 * procedure's own `requireAccessibleMigration` (`services/migration-guard.ts`) — the
 * same code and the same message, byte for byte, because confirming that a migration
 * exists to someone who may not see it would itself leak. There is therefore no
 * status, body or timing an HTTP client can use to tell "denied" from "passed through
 * to the not-found guard". The only thing that differs is whether a line is written to
 * the denial log, which this suite cannot read.
 *
 * So the behavioural assertion for that half lives where the log is observable:
 * `backend/src/middleware/authz.test.ts` → "an id that names no migration … is passed
 * on to the procedure, and logged as nothing", which spies on `console.warn` (the
 * channel `authz.ts` logs denials through) and asserts it is never called. An earlier
 * draft of this spec matched `/not found/i` here and claimed to cover it; that
 * assertion passed against the unfixed backend too, so it has been removed rather
 * than left to look like coverage it was not.
 *
 * What is still worth pinning at this level is the **contract**: an unknown id is
 * refused rather than served or erroring, and refused as `NOT_FOUND` rather than
 * `FORBIDDEN`.
 */
test('an id that names no migration is refused, and refused without leaking', async ({
  apiAs,
}) => {
  const api = await apiAs('reader');

  const read = await api.query('migrations.getMigration', {
    migrationId: 'create',
  });
  record({
    who: 'reader',
    call: 'migrations.getMigration',
    status: read.status,
    error: read.error,
    shows:
      'an unknown migration id is refused as 404 — indistinguishable from "may not see it", by design',
  });

  // 404, never 403: the status must not reveal that the id names nothing, which is
  // also why this spec cannot tell the two paths apart (see the comment above).
  expect(
    read.status,
    `an unknown migration id must be refused as NOT_FOUND, got ${read.status} ${read.error ?? ''}`,
  ).toBe(404);
  expect(wasRefused(read), 'an unknown migration id must never be served').toBe(
    true,
  );
});

test('an unknown id is still refused on the paths that do not guard themselves', async ({
  apiAs,
}) => {
  // The limit of the change, asserted so it cannot drift: `notes.*` guard with
  // `assertMigrationAccessIfKnown`, which returns *silently* for a migration that
  // does not exist. Passed through, this would persist a note against an id that
  // names nothing — so these keep denying outright.
  const api = await apiAs('reader');

  for (const [path, input] of [
    ['notes.create', { migrationId: 'create', content: 'rbac-e2e probe' }],
    ['notes.list', { migrationId: 'create' }],
  ] as const) {
    const result =
      path === 'notes.create'
        ? await api.mutate(path, input)
        : await api.query(path, input);
    record({
      who: 'reader',
      call: path,
      status: result.status,
      error: result.error,
      shows:
        'an unknown migration id stays denied where the procedure would not refuse it itself',
    });
    expect(
      wasRefused(result),
      `${path} must refuse an unknown migration id, got ${result.status} ${result.error ?? ''}`,
    ).toBe(true);
  }
});

/**
 * Finding 2. `resources.listDashboards` is gated on a **global** permission, and
 * the dashboards tab inside a migration called it for any member — a permission no
 * migration role could ever carry, so the refusal was not something a role could
 * have fixed.
 */
test('a migration member can read dashboards, and the tab asks without being refused', async ({
  as,
  world,
}) => {
  const reader = await as('reader');
  const responses = recordResponses(reader.page);

  await reader.openMigration(world.shared.id, world.shared.name);

  // Asserted, not probed: if the tab is renamed, hidden or simply slow, this spec must
  // fail rather than quietly skip the only thing it is here to check.
  const tab = reader.page.getByRole('tab', { name: /dashboard/i });
  await expect(
    tab,
    `the migration's Dashboards tab should be offered to a read-only member — ` +
      `tabs seen: ${(await reader.migrationTabs()).join(', ')}`,
  ).toBeVisible({ timeout: 60_000 });
  await tab.click();

  // Wait for the tab's *own* request to come back, rather than sleeping and hoping.
  await expect
    .poll(() => responses.get('resources.listDashboards')?.length ?? 0, {
      timeout: 30_000,
      message:
        'the Dashboards tab should read saved dashboards once it is permitted to',
    })
    .toBeGreaterThan(0);
  await shot(reader.page, '43-member-dashboards-tab');

  const statuses = responses.get('resources.listDashboards') ?? [];
  record({
    who: 'reader',
    call: 'resources.listDashboards',
    status: statuses[0],
    shows:
      "the Dashboards tab's own request succeeded for an ordinary migration member",
  });

  // The claim in this test's name: the tab asks, and what *it* got back was not a
  // refusal. Before this change the same page issued the same call and was refused,
  // with no role anyone could have granted to fix it.
  expect(
    statuses,
    `every listDashboards request the Dashboards tab made must succeed; got ${statuses.join(', ')}`,
  ).not.toHaveLength(0);
  for (const status of statuses) {
    expect(
      status,
      `the Dashboards tab's listDashboards must not be refused, got ${status}`,
    ).toBe(200);
  }
});

test('metric dimensions are readable by an ordinary user too', async ({
  apiAs,
}) => {
  // `/metrics` has the same shape as `/dashboards` — an unconditional nav link onto
  // a page whose read needed a permission nobody held — and would have produced the
  // same denials as soon as anyone visited it.
  const api = await apiAs('outsider');

  const result = await api.query('resources.listDimensions');
  record({
    who: 'outsider',
    call: 'resources.listDimensions',
    status: result.status,
    error: result.error,
    shows: 'platform:metric.view is in the Users floor role, so /metrics loads',
  });

  expect(
    result.status,
    `the /metrics page's read must work for a signed-in user, got ${result.status} ` +
      `${result.error ?? ''}`,
  ).toBe(200);
});

test('authoring a dashboard is still privileged', async ({ apiAs }) => {
  // The counterweight: viewing moved into the floor role, authoring did not.
  const api = await apiAs('reader');

  const result = await api.mutate('resources.saveDashboard', {
    dashboard: { name: 'rbac-e2e should not exist', widgets: [] },
  });
  record({
    who: 'reader',
    call: 'resources.saveDashboard',
    status: result.status,
    error: result.error,
    shows:
      'viewing dashboards is the floor; authoring stays with Report Manager',
  });

  expect(
    wasRefused(result),
    `saving a dashboard must stay refused for an ordinary user, got ${result.status}`,
  ).toBe(true);
});
