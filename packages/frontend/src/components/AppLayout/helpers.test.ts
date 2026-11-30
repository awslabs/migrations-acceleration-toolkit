/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';

import type { SideNavigationProps } from '@cloudscape-design/components';
import { createRouter } from '@tanstack/react-router';

import { matchesRoutePattern } from '../../utils/match-route-pattern';
import { routeTree } from '../../routeTree.gen';
import {
  ADMIN_NAV_ENTRIES,
  adminNavItems,
  collectNavHrefs,
  formatVersionLabel,
  getRootBreadcrumb,
  getTaskBreadcrumbs,
  isAdminSectionPath,
  resolveActiveHref,
} from './helpers';

const navItems: SideNavigationProps.Item[] = [
  { text: 'Migrations', type: 'link', href: '/' },
  { text: 'My Tasks', type: 'link', href: '/tasks' },
  { text: 'Resources', type: 'link', href: '/resources' },
  {
    type: 'section',
    text: 'Admin',
    items: [
      { text: 'Workflows', type: 'link', href: '/workflows' },
      { text: 'Engines', type: 'link', href: '/engines' },
    ],
  },
];

/**
 * The breadcrumbs substitute a display name for an id path segment, which means
 * resolving the id from the URL. `AppLayout` reads it from the router's own match
 * (`useParams({ strict: false })`); these assert the matching that read relies on,
 * against the **real generated route tree**, without having to render the layout.
 *
 * The bug they exist for: a raw single-pattern matcher (`matchesRoutePattern`,
 * and `matchByPath` before Router 1.170 removed it) knows
 * nothing about the route tree, so a `$executionId` pattern happily captured the
 * literal "create" from /migrations/create, and the shell asked the backend for a
 * migration with that id. The backend reported it as a permission denial against
 * a migration nobody owns, which was 97.5% of the denial log on the deployed
 * instance. The last case here is that difference, stated directly.
 */
describe('breadcrumb ids come from the route tree', () => {
  const router = createRouter({ routeTree });

  const paramsOf = (pathname: string): Record<string, string> =>
    Object.assign(
      {},
      ...router.matchRoutes(pathname, {}).map((match) => match.params ?? {}),
    );

  const MIGRATION = '11111111-2222-3333-4444-555555555555';

  it('captures no id on a static route that sits beside an id route', () => {
    // Each of these has a `$param` sibling one segment up. A static route wins,
    // so there is no id — and therefore no detail query to issue.
    expect(paramsOf('/migrations/create')).toStrictEqual({});
    expect(paramsOf('/engines/register')).toStrictEqual({});
    expect(paramsOf('/workflows/create')).toStrictEqual({});
  });

  it('still captures a real id, including on sub-routes', () => {
    // What `fuzzy: true` was for: the id resolves on the detail page *and* below
    // it, so the crumb trail keeps the migration's name on its sub-pages.
    expect(paramsOf(`/migrations/${MIGRATION}`).executionId).toBe(MIGRATION);
    expect(paramsOf(`/migrations/${MIGRATION}/execution`).executionId).toBe(
      MIGRATION,
    );
    expect(paramsOf(`/migrations/${MIGRATION}/plan-waves`).executionId).toBe(
      MIGRATION,
    );
    expect(paramsOf(`/migrations/${MIGRATION}/edit`).executionId).toBe(
      MIGRATION,
    );
    expect(paramsOf('/engines/mat-database').engineId).toBe('mat-database');
    expect(paramsOf('/workflows/wf-1').workflowId).toBe('wf-1');
    expect(paramsOf('/workflows/wf-1/edit').workflowId).toBe('wf-1');
    expect(paramsOf('/tasks/token-1').token).toBe('token-1');
  });

  it('captures the workflow id and version together', () => {
    // One params read replaces the two overlapping matchers this used to need.
    expect(paramsOf('/workflows/wf-1/versions/3')).toStrictEqual({
      workflowId: 'wf-1',
      version: '3',
    });
  });

  it('captures no id on a route that has none', () => {
    expect(paramsOf('/tasks')).toStrictEqual({});
    expect(paramsOf('/dashboards')).toStrictEqual({});
  });

  it('is the difference from matching one pattern at a time', () => {
    // Left in as the regression this guards: the matcher the layout used to call
    // reads "create" as a migration id, because on its own it cannot know that
    // /migrations/create is a route in its own right.
    expect(
      matchesRoutePattern('/migrations/create', '/migrations/$executionId'),
    ).toBe(true);

    expect(paramsOf('/migrations/create').executionId).toBeUndefined();
  });
});

describe('collectNavHrefs', () => {
  it('flattens links including those nested in sections', () => {
    expect(collectNavHrefs(navItems)).toEqual([
      '/',
      '/tasks',
      '/resources',
      '/workflows',
      '/engines',
    ]);
  });

  it('ignores divider items and returns [] for empty input', () => {
    expect(collectNavHrefs([{ type: 'divider' }])).toEqual([]);
    expect(collectNavHrefs([])).toEqual([]);
  });
});

describe('resolveActiveHref', () => {
  it('matches a top-level route exactly', () => {
    expect(resolveActiveHref(navItems, '/tasks')).toBe('/tasks');
  });

  it('highlights the parent for a nested route', () => {
    expect(resolveActiveHref(navItems, '/resources/abc')).toBe('/resources');
    expect(resolveActiveHref(navItems, '/engines/sha256hash')).toBe('/engines');
  });

  it('highlights Migrations on the root path', () => {
    expect(resolveActiveHref(navItems, '/')).toBe('/');
  });

  it('falls back to root for migration detail pages', () => {
    expect(
      resolveActiveHref(navItems, '/migrations/bb33494d-6908-4a23-8c24'),
    ).toBe('/');
  });

  it('falls back to root for any unclaimed path', () => {
    expect(resolveActiveHref(navItems, '/does-not-exist')).toBe('/');
  });

  it('does not match a prefix that is not a path boundary', () => {
    expect(resolveActiveHref(navItems, '/tasksomething')).toBe('/');
  });

  it('prefers the longest matching prefix', () => {
    const nested: SideNavigationProps.Item[] = [
      { text: 'A', type: 'link', href: '/a' },
      { text: 'A/B', type: 'link', href: '/a/b' },
    ];
    expect(resolveActiveHref(nested, '/a/b/c')).toBe('/a/b');
  });
});

describe('isAdminSectionPath', () => {
  it('claims the Admin section pages and their sub-pages', () => {
    expect(isAdminSectionPath('/workflows')).toBe(true);
    expect(
      isAdminSectionPath('/workflows/mat-core:sample/versions/latest'),
    ).toBe(true);
    expect(isAdminSectionPath('/engines')).toBe(true);
    expect(isAdminSectionPath('/engines/sha256hash')).toBe(true);
    expect(isAdminSectionPath('/system-admin')).toBe(true);
  });

  it('leaves non-admin pages alone', () => {
    expect(isAdminSectionPath('/')).toBe(false);
    expect(isAdminSectionPath('/tasks')).toBe(false);
    expect(isAdminSectionPath('/migrations/abc')).toBe(false);
  });

  it('does not match a prefix that is not a path boundary', () => {
    expect(isAdminSectionPath('/workflowsomething')).toBe(false);
  });
});

describe('getRootBreadcrumb', () => {
  const labels = { migrationsLabel: 'Migrations', adminLabel: 'Admin' };

  it('roots Admin pages at Admin, pointing into the section', () => {
    expect(getRootBreadcrumb({ pathname: '/workflows', ...labels })).toEqual({
      text: 'Admin',
      href: '/workflows',
    });
    expect(getRootBreadcrumb({ pathname: '/engines/abc', ...labels })).toEqual({
      text: 'Admin',
      href: '/workflows',
    });
  });

  it('roots everything else at Migrations', () => {
    expect(getRootBreadcrumb({ pathname: '/', ...labels })).toEqual({
      text: 'Migrations',
      href: '/',
    });
    expect(getRootBreadcrumb({ pathname: '/tasks', ...labels })).toEqual({
      text: 'Migrations',
      href: '/',
    });
  });
});

describe('getTaskBreadcrumbs', () => {
  it('crumbs an open task against its migration, not the task list', () => {
    expect(
      getTaskBreadcrumbs({
        migrationsLabel: 'Migrations',
        token: 'b8ffeb78-d18a-4795-8725-6dd0cf98d6b7',
        taskLabel: 'Discover Inventory',
        migrationId: 'c2109f2d-c936-4b53-9824-7b65be37cb05',
        migrationName: 'SQLServer Uplift Test',
      }),
    ).toEqual([
      { text: 'Migrations', href: '/' },
      {
        text: 'SQLServer Uplift Test',
        href: '/migrations/c2109f2d-c936-4b53-9824-7b65be37cb05',
      },
      {
        text: 'Discover Inventory',
        href: '/tasks/b8ffeb78-d18a-4795-8725-6dd0cf98d6b7',
      },
    ]);
  });

  it('omits the migration crumb while the task is still loading', () => {
    expect(
      getTaskBreadcrumbs({ migrationsLabel: 'Migrations', token: 'tok' }),
    ).toEqual([
      { text: 'Migrations', href: '/' },
      { text: 'tok', href: '/tasks/tok' },
    ]);
  });

  it('falls back to the migration id when the migration has no name', () => {
    expect(
      getTaskBreadcrumbs({
        migrationsLabel: 'Migrations',
        token: 'tok',
        taskLabel: 'Assess',
        migrationId: 'mig-1',
      }),
    ).toEqual([
      { text: 'Migrations', href: '/' },
      { text: 'mig-1', href: '/migrations/mig-1' },
      { text: 'Assess', href: '/tasks/tok' },
    ]);
  });
});

describe('formatVersionLabel', () => {
  it('prefixes a numeric release version with "v"', () => {
    expect(formatVersionLabel('1.2.3')).toBe('v1.2.3');
    expect(formatVersionLabel('0.16.0')).toBe('v0.16.0');
  });

  it('leaves a non-numeric build label alone rather than producing "vdev"', () => {
    expect(formatVersionLabel('dev')).toBe('dev');
    expect(formatVersionLabel('local')).toBe('local');
  });

  it('returns an empty version unchanged', () => {
    expect(formatVersionLabel('')).toBe('');
  });
});

describe('adminNavItems (R12)', () => {
  const t = (key: string) => key;
  const holding =
    (...permissions: string[]) =>
    (permission: string) =>
      permissions.includes(permission);

  it('offers only the entries the caller may use', () => {
    expect(adminNavItems(holding('platform:engine.view'), t)).toEqual([
      { type: 'link', text: 'nav.engines', href: '/engines' },
    ]);
  });

  it('offers every entry to an operator holding them all', () => {
    const items = adminNavItems(
      holding(...ADMIN_NAV_ENTRIES.map((entry) => entry.permission)),
      t,
    );

    expect(items.map((item) => (item as { href: string }).href)).toEqual([
      '/workflows',
      '/engines',
      '/role-templates',
      '/system-admin',
    ]);
  });

  it('offers nothing to a caller with no administrative permission', () => {
    // The caller of this returns no section at all for an empty list, so a user
    // who may reach none of these pages sees no "Admin" header leading nowhere.
    expect(adminNavItems(holding('migration:details.view'), t)).toEqual([]);
    expect(adminNavItems(() => false, t)).toEqual([]);
  });

  it('gates each entry on the permission that gates its page', () => {
    // The same keys the backend's policy table uses, so the link and the page
    // cannot come to disagree about who may see it.
    expect(
      ADMIN_NAV_ENTRIES.map((entry) => [entry.href, entry.permission]),
    ).toEqual([
      ['/workflows', 'platform:workflow.view'],
      ['/engines', 'platform:engine.view'],
      ['/role-templates', 'platform:roleTemplate.view'],
      ['/system-admin', 'platform:system.settings.view'],
    ]);
  });

  it('crumbs exactly the pages it gates', () => {
    // ADMIN_SECTION_HREFS is derived from these entries, so an administrative
    // page cannot be gated without being crumbed under Admin as well.
    for (const entry of ADMIN_NAV_ENTRIES) {
      expect(isAdminSectionPath(entry.href)).toBe(true);
    }
  });
});
