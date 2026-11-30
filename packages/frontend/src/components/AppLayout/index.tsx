/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import * as React from 'react';

import {
  BreadcrumbGroup,
  BreadcrumbGroupProps,
  SideNavigation,
  SideNavigationProps,
  TopNavigation,
} from '@cloudscape-design/components';
import CloudscapeAppLayout, {
  AppLayoutToolbarProps,
} from '@cloudscape-design/components/app-layout-toolbar';
import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useLocation, useNavigate, useParams } from '@tanstack/react-router';

import { matchesRoutePattern } from '../../utils/match-route-pattern';
import { useQueries } from '@tanstack/react-query';

import AgentChatDrawer from '../AgentChatDrawer';
import Config from '../../config';
import {
  adminNavItems,
  formatVersionLabel,
  getRootBreadcrumb,
  getTaskBreadcrumbs,
  resolveActiveHref,
} from './helpers';
import HelpDrawer from '../HelpDrawer';
import { PLATFORM_VERSION } from '../../version';
import PermissionStoreStatusAlert from '../PermissionStoreStatusAlert';
import { useBackend } from '../../hooks/useBackend';
import { useLanguageSelectorUtility } from '../LanguageSelector';
import { useTaskLabel } from '../../utils/useTaskLabel';
import { useTranslation } from 'react-i18next';
import { useCurrentUser } from '../UserProvider';
import { useUserMenuUtility } from '../UserButton';

// Title-case a static path segment, splitting kebab-case into words
// (e.g. "plan-waves" → "Plan Waves").
//
// Identifier segments are returned as-is: engine/workflow/migration ids are not
// English words, so title-casing them produces nonsense
// (e.g. "mat-core:sample" → "Mat Core:sample"). Ids are normally replaced by a
// display name from the corresponding detail query; this is the fallback for
// when that query has not resolved yet (or has no name to offer).
const isIdentifierSegment = (segment: string): boolean =>
  segment.includes(':') || // engine-scoped ids, e.g. "mat-core:sample"
  /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(segment) || // UUIDs
  /^\d+\.\d+\.\d+$/.test(segment) || // semver versions
  /[^a-zA-Z-]/.test(segment); // anything else that isn't a kebab-case word

const titleCase = (segment: string): string =>
  isIdentifierSegment(segment)
    ? segment
    : segment
        .split('-')
        .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
        .join(' ');

// Static path segments that name a navigation destination, mapped to the
// translation key the side navigation uses for the same page. Without this the
// crumbs fall back to title-casing the raw English segment.
const STATIC_SEGMENT_NAV_KEYS: Record<string, string> = {
  versions: 'nav.versions',
  tasks: 'nav.myTasks',
  workflows: 'nav.workflows',
  engines: 'nav.engines',
  metrics: 'nav.metrics',
  dashboards: 'nav.dashboards',
  resources: 'nav.resources',
  'role-templates': 'nav.roleTemplates',
  'system-admin': 'nav.systemAdmin',
};

// Path segments arrive percent-encoded. Malformed escapes would make
// decodeURIComponent throw, so fall back to the raw segment.
const decodeSegment = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

const getBreadcrumbs = (
  pathName: string,
  search: string,
  root: BreadcrumbGroupProps.Item,
  resolveSegment?: (segment: string) => string,
  availableRoutes?: string[],
) => {
  const segments = [
    root.text,
    ...pathName.split('/').filter((segment) => segment !== ''),
  ].filter(
    // Dedupe adjacent crumbs that are the same since our root page is not the actual file at /
    (crumb, i, arr) =>
      i === 0 || crumb.toLowerCase() !== arr[i - 1].toLowerCase(),
  );

  return segments.map((segment, i) => {
    const href =
      i === 0
        ? root.href
        : `/${segments
            .slice(1, i + 1)
            .join('/')
            .replace('//', '/')}`;

    // No caller passes `availableRoutes` today, so every crumb stays linked.
    // When one does, a crumb is only linked if some available route matches it.
    const matched =
      !availableRoutes ||
      availableRoutes.some((route) => matchesRoutePattern(href, route));

    // The href keeps the encoded segment (it has to round-trip through the
    // router), but the label is decoded: ids like "mat-core:sample" arrive as
    // "mat-core%3Asample", which both reads as noise and stops the display-name
    // lookup in resolveSegment from matching the decoded route param.
    const label = decodeSegment(segment);

    return {
      href: matched ? `${href}${search}` : '#',
      // Substitute human-readable names for id segments and tidy known
      // static segments; fall back to the decoded segment.
      text: resolveSegment ? resolveSegment(label) : label,
    };
  });
};

export interface AppLayoutContext {
  appLayoutProps: AppLayoutToolbarProps;
  setContentType: (contentType: AppLayoutToolbarProps['contentType']) => void;
  setSplitPanel: (splitPanel: AppLayoutToolbarProps['splitPanel']) => void;
  setSplitPanelOpen: (open: boolean) => void;
  setSplitPanelPreferences: (
    preferences: AppLayoutToolbarProps['splitPanelPreferences'],
  ) => void;
  setActiveDrawerId: (drawerId: string | null) => void;
  setDisableContentPaddings: (disable: boolean) => void;
  displayHelpPanel: (helpContent: React.ReactNode) => void;
  /** Topic whose help panel is showing, or null for the current route's own. */
  helpTopic: string | null;
  /** Show a topic's help panel in the info drawer and open the drawer. */
  openHelpTopic: (topic: string) => void;
  /**
   * Help panel supplied by the page itself rather than named by topic, or null
   * for the current route's own. This is how a pilet gets into the info drawer:
   * the help text for an engine's own vocabulary belongs to that engine, so it
   * hands the shell rendered content instead of a topic the shell would have to
   * know.
   */
  helpContent: React.ReactNode | null;
  /** Show page-supplied content in the info drawer and open the drawer. */
  openHelpContent: (content: React.ReactNode) => void;
}

/**
 * Context for updating/retrieving the AppLayout.
 */
export const AppLayoutContext = createContext<AppLayoutContext>({
  appLayoutProps: {},
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  setContentType: (_: AppLayoutToolbarProps['contentType']) => {},
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  setSplitPanel: (_: AppLayoutToolbarProps['splitPanel']) => {},
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  setSplitPanelOpen: (_: boolean) => {},

  setSplitPanelPreferences: (
    _: AppLayoutToolbarProps['splitPanelPreferences'],
  ) => {},
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  setActiveDrawerId: (_: string | null) => {},
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  setDisableContentPaddings: (_: boolean) => {},
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  displayHelpPanel: (_: React.ReactNode) => {},
  helpTopic: null,
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  openHelpTopic: (_: string) => {},
  helpContent: null,
  // eslint-disable-next-line @typescript-eslint/no-empty-function
  openHelpContent: (_: React.ReactNode) => {},
});

/**
 * Defines the App layout and contains logic for routing.
 */
const AppLayout: React.FC<React.PropsWithChildren> = ({ children }) => {
  const appLayout = React.useRef<AppLayoutToolbarProps.Ref>(null);
  const { t } = useTranslation();
  const languageUtility = useLanguageSelectorUtility();
  const userMenuUtility = useUserMenuUtility();

  // Separate states for each property
  const [contentType, setContentType] =
    useState<AppLayoutToolbarProps['contentType']>();
  const [splitPanel, setSplitPanel] =
    useState<AppLayoutToolbarProps['splitPanel']>();
  const [splitPanelOpen, setSplitPanelOpen] = useState<boolean>(false);

  // Load split panel size from localStorage
  const [splitPanelSize, setSplitPanelSizeState] = useState<number>(() => {
    const saved = localStorage.getItem('splitPanelSize');
    if (saved) {
      try {
        return parseInt(saved, 10);
      } catch {
        // Ignore parse errors
      }
    }
    // Default size
    return 400;
  });

  // Save split panel size to localStorage when it changes
  const setSplitPanelSize = useCallback((size: number) => {
    setSplitPanelSizeState(size);
    localStorage.setItem('splitPanelSize', size.toString());
  }, []);

  // Handle split panel resize from user interaction
  const handleSplitPanelResize = useCallback(
    (event: { detail: AppLayoutToolbarProps.SplitPanelResizeDetail }) => {
      setSplitPanelSize(event.detail.size);
    },
    [setSplitPanelSize],
  );

  // Load split panel preferences from localStorage
  const [splitPanelPreferences, setSplitPanelPreferencesState] = useState<
    AppLayoutToolbarProps['splitPanelPreferences']
  >(() => {
    const saved = localStorage.getItem('splitPanelPreferences');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch {
        // Ignore parse errors
      }
    }
    // Default to side position (right panel)
    return { position: 'side' };
  });

  // Save preferences to localStorage when they change
  const setSplitPanelPreferences = useCallback(
    (preferences: AppLayoutToolbarProps['splitPanelPreferences']) => {
      setSplitPanelPreferencesState(preferences);
      if (preferences) {
        localStorage.setItem(
          'splitPanelPreferences',
          JSON.stringify(preferences),
        );
      }
    },
    [],
  );

  // Handle split panel preferences change from user interaction
  const handleSplitPanelPreferencesChange = useCallback(
    (event: { detail: AppLayoutToolbarProps['splitPanelPreferences'] }) => {
      setSplitPanelPreferences(event.detail);
    },
    [setSplitPanelPreferences],
  );

  const [activeDrawerId, setActiveDrawerId] = useState<string | null>(null);
  const [helpTopic, setHelpTopic] = useState<string | null>(null);
  const [helpContent, setHelpContent] = useState<React.ReactNode | null>(null);
  const [disableContentPaddings, setDisableContentPaddings] =
    useState<boolean>(false);
  const [tools, setTools] = useState<React.ReactNode>();
  const [toolsHide, setToolsHide] = useState<boolean>(true);

  const navigate = useNavigate();
  const taskLabel = useTaskLabel();
  const [activeBreadcrumbs, setActiveBreadcrumbs] = useState<
    BreadcrumbGroupProps.Item[]
  >([{ text: '/', href: '/' }]);
  const { pathname, search } = useLocation();
  const api = useBackend();

  // Resolve id path segments to human-readable names for breadcrumbs. Engine
  // ids are sha256 hashes and workflow/migration/execution/task ids are UUIDs,
  // so a raw path split shows opaque ids. Each id-bearing route's param is
  // substituted with the display name from the corresponding detail query.
  //
  // The ids come from the router's own match for this path, not from
  // `matchByPath`: that is the raw single-pattern matcher, which knows nothing
  // about the route tree and so cannot tell a `$param` from a static sibling
  // route. On /migrations/create it captured the literal "create" as an
  // `$executionId` and the shell then asked the backend for a migration by that
  // id — four times over, with TanStack Query's default retries — which the
  // backend reported as a permission denial against a migration nobody owns.
  // /engines/register and /workflows/create have the same shape. The router has
  // the whole tree, so a static route always wins over a param, including for
  // any reserved segment added later. Params of parent id-routes are still in
  // scope on their sub-routes, which is what the breadcrumbs rely on
  // (/workflows/$id/edit, /migrations/$id/execution).
  const {
    engineId,
    workflowId,
    version,
    executionId: migrationId,
    token: taskToken,
  } = useParams({ strict: false });

  const [engineQuery, workflowQuery, migrationQuery, taskQuery] = useQueries({
    queries: [
      {
        ...api.engines.getEngine.queryOptions({ engineId: engineId ?? '' }),
        enabled: !!engineId,
      },
      {
        ...api.workflows.get.queryOptions({
          workflowId: workflowId ?? '',
          version: version && version !== 'latest' ? version : undefined,
        }),
        enabled: !!workflowId,
      },
      {
        ...api.migrations.getMigration.queryOptions({
          migrationId: migrationId ?? '',
        }),
        enabled: !!migrationId,
      },
      {
        ...api.tasks.get.queryOptions({ token: taskToken ?? '' }),
        enabled: !!taskToken,
      },
    ],
  });

  const resolveBreadcrumbSegment = useCallback(
    (segment: string): string => {
      if (segment === engineId && engineQuery.data?.engine?.name) {
        return engineQuery.data.engine.name;
      }
      if (segment === workflowId && workflowQuery.data?.version.name) {
        return workflowQuery.data.version.name;
      }
      if (segment === migrationId && migrationQuery.data?.migration.name) {
        return migrationQuery.data.migration.name;
      }
      if (segment === taskToken && taskQuery.data?.task.name) {
        return taskQuery.data.task.name;
      }
      // Static segments that correspond to a navigation destination reuse the
      // side-nav label so the crumb is translated rather than title-cased
      // English.
      const navKey = STATIC_SEGMENT_NAV_KEYS[segment];
      if (navKey) {
        return t(navKey);
      }
      // Fall back to the raw segment, title-cased (e.g. "plan-waves" →
      // "Plan Waves") so static route segments read as proper crumb labels.
      return titleCase(segment);
    },
    [
      engineId,
      engineQuery.data,
      workflowId,
      workflowQuery.data,
      migrationId,
      migrationQuery.data,
      taskToken,
      taskQuery.data,
      t,
    ],
  );

  // A topic (or a page's own panel) belongs to the page it was opened from, so
  // leaving the page drops back to that page's own help panel.
  useEffect(() => {
    setHelpTopic(null);
    setHelpContent(null);
  }, [pathname]);

  // Opening either kind of panel clears the other: the drawer shows one thing,
  // and whichever was asked for last is it.
  const openHelpTopic = useCallback((topic: string) => {
    setHelpContent(null);
    setHelpTopic(topic);
    setActiveDrawerId('help');
  }, []);

  const openHelpContent = useCallback((content: React.ReactNode) => {
    setHelpTopic(null);
    setHelpContent(content);
    setActiveDrawerId('help');
  }, []);

  // The task shown on the task-detail route, if that is the current page. Its
  // fields are read out here rather than in the effect below so the effect
  // depends on plain strings: useTaskLabel returns a fresh function on every
  // render, and depending on it would re-run the effect (and so re-set state)
  // in a loop.
  const openTask = taskToken ? taskQuery.data?.task : undefined;
  const openTaskLabel = openTask ? taskLabel(openTask) : undefined;
  const openTaskMigrationId = openTask?.migrationId;
  const openTaskMigrationName = openTask?.migrationName;

  useEffect(() => {
    // An open task is crumbed against its migration rather than against the
    // task list, so the trail leads back to the work the task is part of.
    const breadcrumbs = taskToken
      ? getTaskBreadcrumbs({
          migrationsLabel: t('nav.migrations'),
          token: taskToken,
          taskLabel: openTaskLabel,
          migrationId: openTaskMigrationId,
          migrationName: openTaskMigrationName,
        })
      : getBreadcrumbs(
          pathname,
          Object.entries(search).reduce((p, [k, v]) => p + `${k}=${v}`, ''),
          getRootBreadcrumb({
            pathname,
            migrationsLabel: t('nav.migrations'),
            adminLabel: t('nav.admin'),
          }),
          resolveBreadcrumbSegment,
        );
    setActiveBreadcrumbs(breadcrumbs);
  }, [
    pathname,
    search,
    resolveBreadcrumbSegment,
    t,
    taskToken,
    openTaskLabel,
    openTaskMigrationId,
    openTaskMigrationName,
  ]);

  const onNavigate = useCallback(
    (e: CustomEvent<{ href: string; external?: boolean }>) => {
      if (!e.detail.external) {
        e.preventDefault();
        setContentType(undefined);
        navigate({ to: e.detail.href });
      }
    },
    [navigate],
  );

  const drawers = useMemo(
    (): AppLayoutToolbarProps['drawers'] => [
      {
        id: 'agent-chat',
        content: <AgentChatDrawer />,
        ariaLabels: {
          drawerName: t('drawer.agentChat'),
          closeButton: t('drawer.closeAgentChat'),
          triggerButton: t('drawer.openAgentChat'),
          resizeHandle: t('drawer.resizeAgentChat'),
        },
        trigger: {
          iconName: 'gen-ai',
        },
        resizable: true,
        defaultSize: 600,
      },
      {
        id: 'help',
        content: <HelpDrawer />,
        ariaLabels: {
          drawerName: t('drawer.help'),
          closeButton: t('drawer.closeHelp'),
          triggerButton: t('drawer.openHelp'),
          resizeHandle: t('drawer.resizeHelp'),
        },
        trigger: {
          iconName: 'status-info',
        },
        resizable: true,
        defaultSize: 350,
      },
    ],
    [t],
  );

  // Combine all states into appLayoutProps
  const appLayoutProps: AppLayoutToolbarProps = {
    contentType,
    splitPanel,
    splitPanelOpen,
    splitPanelSize,
    splitPanelPreferences,
    drawers,
    activeDrawerId,
    disableContentPaddings,
    tools,
    toolsHide,
  };

  return (
    <AppLayoutContext.Provider
      value={{
        appLayoutProps,
        setContentType,
        setSplitPanel,
        setSplitPanelOpen,
        setSplitPanelPreferences,
        setActiveDrawerId,
        setDisableContentPaddings,
        displayHelpPanel: (helpContent: React.ReactNode) => {
          setTools(helpContent);
          setToolsHide(false);
          appLayout.current?.openTools();
        },
        helpTopic,
        openHelpTopic,
        helpContent,
        openHelpContent,
      }}
    >
      <div id="h" style={{ position: 'sticky', top: 0, zIndex: 1001 }}>
        <TopNavigation
          identity={{
            href: '/',
            title: Config.applicationName,
          }}
          utilities={[userMenuUtility, languageUtility]}
        />
      </div>
      <CloudscapeAppLayout
        ref={appLayout}
        headerSelector="#h"
        breadcrumbs={
          // Labelled because the shell renders two `nav` landmarks — this and the
          // side navigation — and an unlabelled one is announced only as
          // "navigation".
          <BreadcrumbGroup
            ariaLabel={t('nav.breadcrumbs')}
            onFollow={onNavigate}
            items={activeBreadcrumbs}
          />
        }
        navigation={
          <AppSideNavigation pathname={pathname} onNavigate={onNavigate} />
        }
        // Renders nothing unless role data is unreadable, in which case it has to
        // be here rather than on an administrative page: that failure also empties
        // the caller's permissions, hiding the pages that would explain it (§7.4).
        notifications={<PermissionStoreStatusAlert />}
        content={children}
        onDrawerChange={(e) => setActiveDrawerId(e.detail.activeDrawerId)}
        onSplitPanelToggle={(e) => setSplitPanelOpen(e.detail.open)}
        onSplitPanelResize={handleSplitPanelResize}
        onSplitPanelPreferencesChange={handleSplitPanelPreferencesChange}
        {...appLayoutProps}
      />
    </AppLayoutContext.Provider>
  );
};

/**
 * Dynamic side navigation that fetches running migrations
 * and displays them under the Migrations section.
 */
function AppSideNavigation({
  pathname,
  onNavigate,
}: {
  pathname: string;
  onNavigate: (e: CustomEvent<{ href: string; external?: boolean }>) => void;
}) {
  const { t } = useTranslation();
  const user = useCurrentUser();
  // `false` until the user is known, so an entry appears once it is known to be
  // allowed rather than flickering in and out.
  const can = useCallback(
    (permission: string) => user?.can(permission) ?? false,
    [user],
  );

  // Which administrative entries this user may see (R12).
  const adminItems = useMemo<SideNavigationProps.Item[]>(
    () => adminNavItems(can, t),
    [can, t],
  );

  const navItems = useMemo<SideNavigationProps.Item[]>(
    () => [
      { text: t('nav.migrations'), type: 'link', href: '/' },
      {
        text: t('nav.myTasks'),
        type: 'link',
        href: '/tasks',
      },
      { text: t('nav.metrics'), type: 'link', href: '/metrics' },
      { text: t('nav.dashboards'), type: 'link', href: '/dashboards' },
      // R12: an administrative entry appears only for a user who may use what is
      // behind it, and the section itself disappears when none of them does. The
      // permissions are the same keys the backend's policy table gates those pages
      // with, so the nav cannot come to disagree with what the pages allow.
      ...(adminItems.length
        ? ([
            {
              type: 'section',
              text: t('nav.admin'),
              items: adminItems,
            },
          ] as SideNavigationProps.Item[])
        : []),
    ],
    [t, adminItems],
  );

  const activeHref = useMemo(
    () => resolveActiveHref(navItems, pathname),
    [navItems, pathname],
  );

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: '100%',
      }}
    >
      <div style={{ flex: '1 1 auto' }}>
        <SideNavigation
          header={{ text: Config.shortName, href: '/' }}
          activeHref={activeHref}
          onFollow={onNavigate}
          items={navItems}
        />
      </div>
      <div
        style={{
          borderTop: '1px solid var(--color-border-divider-default, #eaeded)',
          color: 'var(--color-text-body-secondary, #5f6b7a)',
          flexShrink: 0,
          fontSize: '12px',
          lineHeight: '16px',
          padding: '12px 20px 16px',
        }}
      >
        {formatVersionLabel(PLATFORM_VERSION)}
      </div>
    </div>
  );
}

export default AppLayout;
