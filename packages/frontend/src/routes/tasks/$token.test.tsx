/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';

import { Route } from './$token';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

let currentTask: Record<string, unknown> | undefined;

vi.mock('../../hooks/useBackend', () => ({
  useBackend: () => ({
    tasks: {
      get: {
        queryOptions: (params: unknown) => ({
          queryKey: ['tasks', 'get', params],
          queryFn: () => ({ task: currentTask }),
        }),
      },
      subscribe: { subscriptionOptions: () => ({}) },
    },
    migrations: {
      getMigration: {
        queryOptions: (params: unknown) => ({
          queryKey: ['migrations', 'getMigration', params],
          queryFn: () => ({ migration: undefined }),
        }),
      },
    },
  }),
  useBackendClient: () => ({
    tasks: { list: { query: async () => ({ tasks: [] }) } },
  }),
}));

vi.mock('../../hooks/useAppLayout', () => ({
  useAppLayout: () => ({
    setSplitPanel: () => {},
    setSplitPanelOpen: () => {},
  }),
}));

vi.mock('../../hooks/useEnginesQuery', () => ({
  // The page resolves the engine's pilet URL from the public read now, because a
  // member working a task holds no global engine permission.
  useReadyEnginesQuery: () => ({
    data: {
      engines: [{ name: 'mat-database', engineUrl: 'http://localhost:3000' }],
    },
  }),
}));

// The page never subscribes for a finished task, and the diagram it used to
// subscribe for is gone — return nothing either way.
vi.mock('@trpc/tanstack-react-query', () => ({
  useSubscription: () => ({ data: undefined }),
}));

vi.mock('piral-core', () => ({
  ExtensionSlot: ({ name }: { name: string }) => (
    <div data-testid="extension-slot">{name}</div>
  ),
}));

// Mounted only by a workflow diagram — its absence is what this suite guards.
vi.mock('../../components/XyBpmnViewer/index.js', () => ({
  XyBpmnViewer: () => <div data-testid="bpmn-viewer" />,
}));

vi.mock('../../components/MigrationNotes', () => ({
  default: () => <div data-testid="migration-notes" />,
}));

const task = {
  token: 'task-001',
  name: 'Review inventory',
  type: 'user',
  instanceId: 'inst-001',
  migrationId: 'mig-001',
  migrationName: 'Oracle Migration',
  itemId: 'item-1',
  taskDefinitionName: 'review-inventory',
  engineName: 'mat-database',
  extensionSlot: 'mat-database-review',
  status: 'started',
  startedAt: '2024-01-15T10:00:00Z',
};

function renderTaskRoute() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rootRoute = createRootRoute();
  // A file route normally gets its path and parent from the generated route
  // tree, which only the Vite plugin builds — supply them for the test router.
  const taskRoute = Route.update({
    path: '/tasks/$token',
    getParentRoute: () => rootRoute,
  } as never);
  const router = createRouter({
    routeTree: rootRoute.addChildren([taskRoute]),
    history: createMemoryHistory({ initialEntries: ['/tasks/task-001'] }),
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** The workflow diagram now lives on the migration's Workflow tab, not here. */
function expectNoWorkflowDiagram() {
  expect(screen.queryByTestId('bpmn-viewer')).toBeNull();
  expect(screen.queryByText('workflow.workflowDiagram')).toBeNull();
  expect(screen.queryByText(/workflow diagram/i)).toBeNull();
}

describe('Task detail page', () => {
  beforeEach(() => {
    currentTask = { ...task };
  });

  it('renders the engine extension without a workflow diagram', async () => {
    renderTaskRoute();

    await waitFor(() => {
      expect(screen.getByTestId('extension-slot').textContent).toBe(
        'mat-database-review',
      );
    });
    expectNoWorkflowDiagram();
  });

  it('renders the no-extension summary without a workflow diagram', async () => {
    currentTask = { ...task, extensionSlot: undefined };
    renderTaskRoute();

    await waitFor(() => {
      expect(screen.getByText('detail.noExtension')).toBeTruthy();
    });
    expectNoWorkflowDiagram();
  });
});
