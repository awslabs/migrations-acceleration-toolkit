/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import '@testing-library/jest-dom/vitest';
// Initialises the shared i18n instance as a side effect, so the page renders
// real labels instead of raw translation keys.
import '../../i18n/config';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@cloudscape-design/components/i18n';
import cloudscapeMessages from '@cloudscape-design/components/i18n/messages/all.en';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { Route } from './index';

// Mock the useBackend hook
const mockListTasks = vi.fn();
const mockListMigrations = vi.fn();

vi.mock('../../hooks/useBackend', () => ({
  useBackend: () => ({
    tasks: {
      list: {
        queryOptions: (params: any) => ({
          queryKey: ['tasks', 'list', params],
          queryFn: () => mockListTasks(params),
        }),
      },
    },
    migrations: {
      listMigrations: {
        queryOptions: (params: any) => ({
          queryKey: ['migrations', 'list', params],
          queryFn: () => mockListMigrations(params),
        }),
      },
    },
  }),
}));

const mockTasks = [
  {
    token: 'task-001',
    name: 'Extract Data',
    type: 'sync' as const,
    instanceId: 'inst-001',
    migrationId: 'mig-001',
    migrationName: 'Production Migration',
    taskDefinitionName: 'extract-task',
    engineName: 'mat-core',
    extensionSlot: undefined,
    status: 'started' as const,
    startedAt: '2024-01-15T10:00:00Z',
    finishedAt: undefined,
    error: undefined,
  },
  {
    token: 'task-002',
    name: 'Transform Data',
    type: 'async' as const,
    instanceId: 'inst-001',
    migrationId: 'mig-001',
    migrationName: 'Production Migration',
    taskDefinitionName: 'transform-task',
    engineName: 'mat-core',
    extensionSlot: 'data-processing',
    status: 'completed' as const,
    startedAt: '2024-01-15T09:00:00Z',
    finishedAt: '2024-01-15T09:30:00Z',
    error: undefined,
  },
  {
    token: 'task-003',
    name: 'Load Data',
    type: 'user' as const,
    instanceId: 'inst-002',
    migrationId: 'mig-002',
    migrationName: 'Oracle DB Sync',
    taskDefinitionName: 'load-task',
    engineName: 'oracle-engine',
    extensionSlot: undefined,
    status: 'failed' as const,
    startedAt: '2024-01-14T14:00:00Z',
    finishedAt: '2024-01-14T14:15:00Z',
    error: 'Connection timeout',
  },
  {
    token: 'task-004',
    name: 'Validate Schema',
    type: 'sync' as const,
    instanceId: 'inst-003',
    migrationId: undefined,
    migrationName: undefined,
    taskDefinitionName: 'validate-task',
    engineName: 'postgres-engine',
    extensionSlot: undefined,
    status: 'started' as const,
    startedAt: '2024-01-16T08:00:00Z',
    finishedAt: undefined,
    error: undefined,
  },
];

const mockMigrations = [
  {
    id: 'mig-001',
    name: 'Production Migration',
    workflowId: 'mat-core:sample',
    workflowVersion: '1.0.0',
    workflowName: 'Sample Workflow',
    engineName: 'mat-core',
    phase: 'assessment' as const,
    status: 'running' as const,
    entities: [{ id: 'e1' }, { id: 'e2' }],
    createdAt: '2024-01-15T08:00:00Z',
    updatedAt: '2024-01-15T10:00:00Z',
  },
  {
    id: 'mig-002',
    name: 'Oracle DB Sync',
    workflowId: 'db:oracle',
    workflowVersion: '1.0.0',
    workflowName: 'Oracle Assessment',
    engineName: 'oracle-engine',
    phase: 'executing' as const,
    status: 'failed' as const,
    entities: [],
    createdAt: '2024-01-14T13:00:00Z',
    updatedAt: '2024-01-14T14:15:00Z',
  },
];

function createTestRouter() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  // Re-create the route from the file route's options rather than mounting the
  // file route itself: a generated file route already belongs to the generated
  // tree, and re-parenting it here makes the router reject the tree as having
  // two roots.
  const rootRoute = createRootRoute();
  const tasksRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/tasks/',
    component: Route.options.component,
    validateSearch: Route.options.validateSearch,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([tasksRoute]),
    history: createMemoryHistory({ initialEntries: ['/tasks/'] }),
  });

  return { router, queryClient };
}

function renderWithRouter() {
  const { router, queryClient } = createTestRouter();

  return {
    ...render(
      // Cloudscape's own control labels ("Clear filters", token dismiss, ...)
      // come from this provider in the app too — without it they render blank.
      <I18nProvider locale="en" messages={[cloudscapeMessages]}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nProvider>,
    ),
    queryClient,
  };
}

/**
 * Replace the whole filter query with `text` and commit it as a token.
 *
 * PropertyFilter matches typed text against the property *label*, so pass e.g.
 * `Task Name:Transform` rather than the `name` key. Typed text only becomes a
 * token once the autosuggest's entered-text option is chosen, so click it.
 */
async function applyFilter(
  user: ReturnType<typeof userEvent.setup>,
  ...texts: string[]
) {
  const clearFilters = await screen.findByRole('button', {
    name: /clear filters/i,
  });
  await user.click(clearFilters);

  for (const text of texts) {
    const filterInput = await screen.findByPlaceholderText('Search tasks');
    await user.click(filterInput);
    await user.type(filterInput, text);
    await user.click(await screen.findByRole('option', { name: /^Use:/ }));
  }
}

/** Expand every migration group via the header action. */
async function expandAllGroups(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Expand all' }));
}

/** Collapse every migration group via the header action. */
async function collapseAllGroups(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Collapse all' }));
}

describe('Tasks Index - page header', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListTasks.mockResolvedValue({ tasks: mockTasks });
    mockListMigrations.mockResolvedValue({ migrations: mockMigrations });
  });

  it('should title the page "My Tasks"', async () => {
    renderWithRouter();

    const heading = await screen.findByRole('heading', { level: 1 });
    expect(heading).toHaveTextContent('My Tasks');
  });
});

describe('Tasks Index - grouping by migration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListTasks.mockResolvedValue({ tasks: mockTasks });
    mockListMigrations.mockResolvedValue({ migrations: mockMigrations });
  });

  it('should show one group row per migration, summarising its tasks', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    // Default filter is status = started: Production Migration (Extract Data)
    // and the migration-less instance (Validate Schema).
    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
      expect(screen.getByText('inst-003...')).toBeInTheDocument();
    });

    // The group row summarises how many tasks it holds.
    expect(screen.getAllByText('1 task')).toHaveLength(2);

    // Collapsing hides the tasks; expanding brings them back.
    await collapseAllGroups(user);
    await waitFor(() => {
      expect(screen.queryByText('Extract Data')).not.toBeInTheDocument();
      expect(screen.queryByText('Validate Schema')).not.toBeInTheDocument();
    });

    await expandAllGroups(user);
    await waitFor(() => {
      expect(screen.getByText('Extract Data')).toBeInTheDocument();
      expect(screen.getByText('Validate Schema')).toBeInTheDocument();
    });
  });

  it('should reveal the migration tasks when the group is expanded', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await collapseAllGroups(user);

    await waitFor(() =>
      expect(screen.getByText('Production Migration')).toBeInTheDocument(),
    );

    await user.click(
      screen.getByRole('button', {
        name: 'Expand tasks of Production Migration',
      }),
    );

    await waitFor(() =>
      expect(screen.getByText('Extract Data')).toBeInTheDocument(),
    );

    // Collapsing hides them again.
    await user.click(
      screen.getByRole('button', {
        name: 'Collapse tasks of Production Migration',
      }),
    );

    await waitFor(() =>
      expect(screen.queryByText('Extract Data')).not.toBeInTheDocument(),
    );
  });

  it('should open migrations with work in progress and keep terminal ones collapsed', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    // No filter: all three groups are shown.
    await applyFilter(user);

    await waitFor(() =>
      expect(screen.getByText('Oracle DB Sync')).toBeInTheDocument(),
    );

    // Production Migration is running with a started task -> open, so its tasks
    // (including the completed one) are visible without any interaction.
    expect(screen.getByText('Extract Data')).toBeInTheDocument();
    expect(screen.getByText('Transform Data')).toBeInTheDocument();
    // Same for the migration-less instance, whose only task is started.
    expect(screen.getByText('Validate Schema')).toBeInTheDocument();

    // Oracle DB Sync has failed — nothing left to act on, so it stays collapsed.
    expect(screen.queryByText('Load Data')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Expand tasks of Oracle DB Sync' }),
    ).toBeInTheDocument();
  });

  it('should keep a terminal migration collapsed even with a task left running', async () => {
    const user = userEvent.setup();
    // A cancelled migration can leave a task mid-flight; the migration's own
    // terminal status still decides that the group opens collapsed.
    mockListTasks.mockResolvedValue({
      tasks: [
        { ...mockTasks[0], migrationId: 'mig-003', migrationName: 'Abandoned' },
      ],
    });
    mockListMigrations.mockResolvedValue({
      migrations: [
        {
          ...mockMigrations[0],
          id: 'mig-003',
          name: 'Abandoned',
          status: 'cancelled' as const,
        },
      ],
    });

    renderWithRouter();

    await waitFor(() =>
      expect(screen.getByText('Abandoned')).toBeInTheDocument(),
    );
    expect(screen.queryByText('Extract Data')).not.toBeInTheDocument();

    // ...and it can still be opened by hand.
    await user.click(
      screen.getByRole('button', { name: 'Expand tasks of Abandoned' }),
    );
    await waitFor(() =>
      expect(screen.getByText('Extract Data')).toBeInTheDocument(),
    );
  });

  it('should expand and collapse every group from the header actions', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await applyFilter(user);

    await waitFor(() =>
      expect(screen.getByText('Oracle DB Sync')).toBeInTheDocument(),
    );

    await expandAllGroups(user);
    await waitFor(() => {
      expect(screen.getByText('Load Data')).toBeInTheDocument();
      expect(screen.getByText('Extract Data')).toBeInTheDocument();
      expect(screen.getByText('Validate Schema')).toBeInTheDocument();
    });

    await collapseAllGroups(user);
    await waitFor(() => {
      expect(screen.queryByText('Load Data')).not.toBeInTheDocument();
      expect(screen.queryByText('Extract Data')).not.toBeInTheDocument();
      expect(screen.queryByText('Validate Schema')).not.toBeInTheDocument();
    });

    // Every group row is still there.
    expect(screen.getByText('Production Migration')).toBeInTheDocument();
    expect(screen.getByText('Oracle DB Sync')).toBeInTheDocument();
  });

  it('should group every task of a migration under a single group row', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    // Drop the default status filter so both Production Migration tasks match.
    await applyFilter(user, 'Migration:Production');

    await waitFor(() =>
      expect(screen.getByText('2 tasks')).toBeInTheDocument(),
    );

    await expandAllGroups(user);

    await waitFor(() => {
      expect(screen.getByText('Extract Data')).toBeInTheDocument();
      expect(screen.getByText('Transform Data')).toBeInTheDocument();
    });

    // One group row for the two tasks.
    expect(screen.getAllByText('Production Migration')).toHaveLength(1);
  });

  it('should show details of the migration itself on the group row', async () => {
    renderWithRouter();

    await waitFor(() =>
      expect(
        screen.getByText('Sample Workflow · Assessment · 2 entities'),
      ).toBeInTheDocument(),
    );
  });

  it('should show the migration as the first column', async () => {
    renderWithRouter();

    await waitFor(() =>
      expect(screen.getByText('Production Migration')).toBeInTheDocument(),
    );

    const headers = screen.getAllByRole('columnheader');
    expect(within(headers[0]).getByText('Migration')).toBeInTheDocument();
    expect(within(headers[1]).getByText('Task Name')).toBeInTheDocument();
  });

  it('should aggregate the task statuses on the group row', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await applyFilter(user, 'Migration:Oracle');

    // Oracle DB Sync's only matching task failed.
    await waitFor(() =>
      expect(screen.getByText('1 failed')).toBeInTheDocument(),
    );
  });
});

describe('Tasks Index - PropertyFilter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListTasks.mockResolvedValue({ tasks: mockTasks });
    mockListMigrations.mockResolvedValue({ migrations: mockMigrations });
  });

  it('should render the tasks table with started tasks by default', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() =>
      expect(screen.getByText('Production Migration')).toBeInTheDocument(),
    );
    await expandAllGroups(user);

    await waitFor(() => {
      expect(screen.getByText('Extract Data')).toBeInTheDocument();
      expect(screen.getByText('Validate Schema')).toBeInTheDocument();
      expect(screen.queryByText('Transform Data')).not.toBeInTheDocument();
      expect(screen.queryByText('Load Data')).not.toBeInTheDocument();
    });
  });

  it('should filter tasks by name using PropertyFilter', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await applyFilter(user, 'Task Name:Transform');
    await expandAllGroups(user);

    await waitFor(() => {
      expect(screen.getByText('Transform Data')).toBeInTheDocument();
      expect(screen.queryByText('Extract Data')).not.toBeInTheDocument();
    });
  });

  it('should filter tasks by status using PropertyFilter', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await applyFilter(user, 'Status=completed');
    await expandAllGroups(user);

    await waitFor(() => {
      expect(screen.getByText('Transform Data')).toBeInTheDocument();
      expect(screen.queryByText('Extract Data')).not.toBeInTheDocument();
    });
  });

  it('should filter tasks by migration name', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await applyFilter(user, 'Migration:Oracle');
    await expandAllGroups(user);

    await waitFor(() => {
      expect(screen.getByText('Load Data')).toBeInTheDocument();
      expect(screen.queryByText('Extract Data')).not.toBeInTheDocument();
    });
  });

  it('should filter tasks by type', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await applyFilter(user, 'Type=async');
    await expandAllGroups(user);

    await waitFor(() => {
      expect(screen.getByText('Transform Data')).toBeInTheDocument();
      expect(screen.queryByText('Extract Data')).not.toBeInTheDocument();
    });
  });

  it('should offer only the task-facing properties in the search box', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await user.click(await screen.findByPlaceholderText('Search tasks'));

    const properties = (await screen.findAllByRole('option')).map(
      (option) => option.textContent,
    );
    expect(properties).toEqual(['Task Name', 'Status', 'Migration', 'Type']);
    // Engine and task definition are engine-internal names, not search terms.
    expect(properties).not.toContain('Engine');
    expect(properties).not.toContain('Task Definition');
  });

  it('should support free text search across all fields', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await applyFilter(user, 'postgres');
    await expandAllGroups(user);

    await waitFor(() => {
      expect(screen.getByText('Validate Schema')).toBeInTheDocument();
      expect(screen.queryByText('Extract Data')).not.toBeInTheDocument();
    });
  });

  it('should still match engine and task definition names by free text', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    // The engine name of the Oracle DB Sync task.
    await applyFilter(user, 'oracle-engine');
    await expandAllGroups(user);
    await waitFor(() => {
      expect(screen.getByText('Load Data')).toBeInTheDocument();
      expect(screen.queryByText('Extract Data')).not.toBeInTheDocument();
    });

    // ...and a task definition name.
    await applyFilter(user, 'validate-task');
    await expandAllGroups(user);
    await waitFor(() => {
      expect(screen.getByText('Validate Schema')).toBeInTheDocument();
      expect(screen.queryByText('Load Data')).not.toBeInTheDocument();
    });
  });

  it('should support multiple filter tokens', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await applyFilter(user, 'Migration:Production', 'Status=started');
    await expandAllGroups(user);

    await waitFor(() => {
      expect(screen.getByText('Extract Data')).toBeInTheDocument();
      expect(screen.queryByText('Transform Data')).not.toBeInTheDocument();
    });
  });

  it('should display match count', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    // The count is also announced to screen readers, so it appears more than
    // once in the DOM.
    await waitFor(() => {
      expect(screen.getAllByText(/2 matches/i).length).toBeGreaterThan(0);
    });

    await applyFilter(user, 'Migration:Production');

    await waitFor(() => {
      expect(screen.getAllByText(/2 matches/i).length).toBeGreaterThan(0);
    });
  });

  it('should handle empty results', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await applyFilter(user, 'Task Name:NonExistent');

    await waitFor(() => {
      expect(screen.getAllByText(/0 matches/i).length).toBeGreaterThan(0);
    });
  });

  it('should reset to page 1 when filter changes', async () => {
    const user = userEvent.setup();
    // 25 migrations, one task each — pagination is per migration group.
    const manyTasks = Array.from({ length: 25 }, (_, i) => ({
      ...mockTasks[0],
      token: `task-${i}`,
      name: `Task ${i}`,
      migrationId: `mig-many-${i}`,
      migrationName: `Migration ${i}`,
    }));
    mockListTasks.mockResolvedValue({ tasks: manyTasks });

    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Migration 0')).toBeInTheDocument();
    });

    // Go to page 2
    const nextButton = screen.getByLabelText(/next page/i);
    await user.click(nextButton);

    await waitFor(() => {
      expect(screen.queryByText('Migration 0')).not.toBeInTheDocument();
    });

    // Apply filter - should reset to page 1
    await applyFilter(user, 'Task Name:Task 0');

    await waitFor(() => {
      expect(screen.getByText('Migration 0')).toBeInTheDocument();
    });
  });
});

describe('Tasks Index - sorting', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListTasks.mockResolvedValue({ tasks: mockTasks });
    mockListMigrations.mockResolvedValue({ migrations: mockMigrations });
  });

  it('should sort the migration groups when a column header is clicked', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    // Show every task so there are three groups to order, collapsed so that
    // only group rows are on screen.
    await applyFilter(user);
    await collapseAllGroups(user);

    await waitFor(() =>
      expect(screen.getByText('Oracle DB Sync')).toBeInTheDocument(),
    );

    /** The migration each group row names, in display order. */
    const groupOrder = () =>
      screen
        .getAllByRole('row')
        .slice(1)
        .map(
          (row) =>
            ['inst-003...', 'Oracle DB Sync', 'Production Migration'].find(
              (name) => row.textContent?.includes(name),
            ) ?? '?',
        );

    // Default: the group whose task started most recently leads.
    expect(groupOrder()).toEqual([
      'inst-003...',
      'Production Migration',
      'Oracle DB Sync',
    ]);

    const migrationHeader = screen.getByRole('button', { name: /^Migration/ });

    await user.click(migrationHeader);
    await waitFor(() =>
      expect(groupOrder()).toEqual([
        'inst-003...',
        'Oracle DB Sync',
        'Production Migration',
      ]),
    );

    await user.click(migrationHeader);
    await waitFor(() =>
      expect(groupOrder()).toEqual([
        'Production Migration',
        'Oracle DB Sync',
        'inst-003...',
      ]),
    );
  });
});
