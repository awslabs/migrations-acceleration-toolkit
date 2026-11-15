/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  BreadcrumbGroupProps,
  SideNavigationProps,
} from '@cloudscape-design/components';

export const collectNavHrefs = (
  items: readonly SideNavigationProps.Item[],
): string[] => {
  const hrefs: string[] = [];
  for (const item of items) {
    if (item.type === 'link') hrefs.push(item.href);
    if (item.type === 'section') hrefs.push(...collectNavHrefs(item.items));
  }
  return hrefs;
};

/**
 * Formats the platform version for the side-nav footer.
 *
 * Release builds get a semver-ish version to prefix with "v" (e.g. "1.2.3" →
 * "v1.2.3"). Local and dev builds fall back to a word (e.g. "dev"), where the
 * prefix would read as a typo ("vdev"), so those are shown verbatim.
 */
export const formatVersionLabel = (version: string): string =>
  /^\d/.test(version) ? `v${version}` : version;

/**
 * The side navigation's "Admin" section: each destination with the permission that
 * gates the page behind it (R12) and the key its label is translated under.
 *
 * The permissions are the same keys the backend's policy table gates those pages
 * with, and the route trees name them again in their own guards, so a page and its
 * link cannot come to disagree about who may see it.
 */
export const ADMIN_NAV_ENTRIES = [
  {
    permission: 'platform:workflow.view',
    labelKey: 'nav.workflows',
    href: '/workflows',
  },
  {
    permission: 'platform:engine.view',
    labelKey: 'nav.engines',
    href: '/engines',
  },
  {
    permission: 'platform:roleTemplate.view',
    labelKey: 'nav.roleTemplates',
    href: '/role-templates',
  },
  {
    permission: 'platform:system.settings.view',
    labelKey: 'nav.systemAdmin',
    href: '/system-admin',
  },
] as const;

/**
 * Pages that sit under the side navigation's "Admin" section. Their crumb trail
 * is rooted at Admin rather than at Migrations, so the trail matches where the
 * page is found in the navigation. Derived from the entries above so a new
 * administrative page is crumbed and gated from one declaration.
 */
const ADMIN_SECTION_HREFS = ADMIN_NAV_ENTRIES.map((entry) => entry.href);

/**
 * The administrative entries a caller may see, as nav items (R12).
 *
 * Empty means the whole section is dropped: a user who may reach none of its pages
 * is not shown a section header leading nowhere.
 *
 * Presentation only — the pages and the endpoints behind them refuse on their own.
 */
export const adminNavItems = (
  can: (permission: string) => boolean,
  t: (key: string) => string,
): SideNavigationProps.Item[] =>
  ADMIN_NAV_ENTRIES.filter((entry) => can(entry.permission)).map((entry) => ({
    type: 'link',
    text: t(entry.labelKey),
    href: entry.href,
  }));

/** The Admin section is a nav grouping with no page of its own, so its crumb
 * points at the section's first destination. */
const ADMIN_SECTION_HREF = '/workflows';

export const isAdminSectionPath = (pathname: string): boolean =>
  ADMIN_SECTION_HREFS.some(
    (href) => pathname === href || pathname.startsWith(`${href}/`),
  );

/**
 * The first crumb of a path-derived trail. Admin pages (Workflows, Engines,
 * System) are crumbed "Admin > ...", everything else "Migrations > ...".
 */
export const getRootBreadcrumb = ({
  pathname,
  migrationsLabel,
  adminLabel,
}: {
  pathname: string;
  migrationsLabel: string;
  adminLabel: string;
}): BreadcrumbGroupProps.Item =>
  isAdminSectionPath(pathname)
    ? { text: adminLabel, href: ADMIN_SECTION_HREF }
    : { text: migrationsLabel, href: '/' };

/**
 * Crumbs for an open task, which belongs to a migration rather than to the task
 * list it happened to be opened from: "Migrations > <migration> > <task>". The
 * generic path-derived crumbs would read "Migrations > My Tasks > <task>", which
 * points back at a personal list instead of the migration the task is part of.
 *
 * The migration crumb is dropped while the task (and with it the migration it
 * belongs to) is still loading, so the trail grows into place rather than
 * showing a placeholder or an opaque id.
 */
export const getTaskBreadcrumbs = ({
  migrationsLabel,
  token,
  taskLabel,
  migrationId,
  migrationName,
}: {
  migrationsLabel: string;
  token: string;
  taskLabel?: string;
  migrationId?: string;
  migrationName?: string;
}): BreadcrumbGroupProps.Item[] => [
  { text: migrationsLabel, href: '/' },
  ...(migrationId
    ? [
        {
          text: migrationName || migrationId,
          href: `/migrations/${migrationId}`,
        },
      ]
    : []),
  { text: taskLabel || token, href: `/tasks/${token}` },
];

/**
 * The longest-prefix href wins so nested routes highlight their parent. The
 * root item ("/") is the default owning any path no more specific item claims,
 * so /migrations/* detail pages still highlight Migrations.
 */
export const resolveActiveHref = (
  items: readonly SideNavigationProps.Item[],
  pathname: string,
): string => {
  const match = collectNavHrefs(items)
    .filter((href) => href !== '/')
    .filter((href) => pathname === href || pathname.startsWith(`${href}/`))
    .sort((a, b) => b.length - a.length)[0];

  return match ?? '/';
};
