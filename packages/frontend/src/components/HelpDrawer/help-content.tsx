/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { type ReactElement } from 'react';
import { matchesRoutePattern } from '../../utils/match-route-pattern';
import type { FileRouteTypes } from '../../routeTree.gen';
import Tasks from './contents/tasks';
import Metrics from './contents/metrics';
import Dashboards from './contents/dashboards';
import Resources from './contents/resources';
import SystemAdmin from './contents/system-admin';
import TaskDetails from './contents/task-details';
import Migrations from './contents/migrations';
import MigrationsOverview from './contents/migrations-overview';
import RoleTemplates from './contents/role-templates';
import MigrationCreate from './contents/migration-create';
import MigrationAccessTab from './contents/migration-access';
import MigrationDashboards from './contents/migration-dashboards';
import MigrationDetails from './contents/migration-details';
import MigrationResourcesTab from './contents/migration-resources';
import MigrationTaskBoard from './contents/migration-task-board';
import MigrationWorkflowTab from './contents/migration-workflow';
import PlatformDashboard from './contents/platform-dashboard';
import Workflows from './contents/workflows';
import WorkflowCreate from './contents/workflow-create';
import WorkflowEdit from './contents/workflow-edit';
import WorkflowVersion from './contents/workflow-version';
import Engines from './contents/engines';
import EngineRegister from './contents/engine-register';
import EngineDetails from './contents/engine-details';
import Fallback from './contents/fallback';

type RoutePath = FileRouteTypes['fullPaths'];

interface HelpEntry {
  readonly pattern: RoutePath;
  readonly content: ReactElement;
}

const helpEntries: readonly HelpEntry[] = [
  // "/" and "/migrations" both render MigrationDashboard (the side-nav
  // "Migrations" link points at "/"), so both get the Migrations help panel.
  { pattern: '/', content: <Migrations /> },
  // Index routes carry a trailing slash in the generated route types
  // (`/tasks/`, not `/tasks`). `matchesRoutePattern` ignores it, so these still
  // match the slashless pathname the router reports.
  { pattern: '/tasks/', content: <Tasks /> },
  { pattern: '/tasks/$token', content: <TaskDetails /> },
  { pattern: '/migrations/', content: <Migrations /> },
  { pattern: '/migrations/create', content: <MigrationCreate /> },
  { pattern: '/migrations/$executionId/', content: <MigrationDetails /> },
  { pattern: '/workflows/', content: <Workflows /> },
  { pattern: '/workflows/create', content: <WorkflowCreate /> },
  { pattern: '/workflows/$workflowId/edit', content: <WorkflowEdit /> },
  {
    pattern: '/workflows/$workflowId/versions/$version',
    content: <WorkflowVersion />,
  },
  { pattern: '/engines/', content: <Engines /> },
  { pattern: '/engines/register', content: <EngineRegister /> },
  { pattern: '/engines/$engineId', content: <EngineDetails /> },
  { pattern: '/metrics', content: <Metrics /> },
  { pattern: '/dashboards', content: <Dashboards /> },
  { pattern: '/resources', content: <Resources /> },
  { pattern: '/role-templates', content: <RoleTemplates /> },
  { pattern: '/system-admin', content: <SystemAdmin /> },
];

/**
 * Help panels for a specific thing on a page rather than for the page as a
 * whole — what an info icon next to a tab or a section heading opens. A route
 * can have several, so they are keyed by topic instead of by path.
 */
const helpTopics: Readonly<Record<string, ReactElement>> = {
  'migrations.overview': <MigrationsOverview />,
  'migrations.platformDashboard': <PlatformDashboard />,
  'migration.taskBoard': <MigrationTaskBoard />,
  'migration.resources': <MigrationResourcesTab />,
  'migration.access': <MigrationAccessTab />,
  'migration.dashboards': <MigrationDashboards />,
  'migration.workflow': <MigrationWorkflowTab />,
};

/** A topic id that {@link getHelpTopicContent} knows how to render. */
export type HelpTopic = keyof typeof helpTopics;

/**
 * Returns the help content for the given pathname.
 * Falls back to a generic help panel if no route matches.
 */
export function getHelpContent(pathname: string): ReactElement {
  const entry = helpEntries.find((e) =>
    matchesRoutePattern(pathname, e.pattern),
  );
  return entry?.content ?? <Fallback />;
}

/**
 * Returns the help content for a topic, or undefined if the topic is unknown —
 * callers fall back to the route's own help panel.
 */
export function getHelpTopicContent(topic: string): ReactElement | undefined {
  return helpTopics[topic];
}
