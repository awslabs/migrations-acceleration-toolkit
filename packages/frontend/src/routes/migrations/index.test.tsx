/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import '@testing-library/jest-dom/vitest';
// Initialises the shared i18n instance as a side effect, so the page renders
// real labels instead of raw translation keys.
import '../../i18n/config';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { I18nProvider } from '@cloudscape-design/components/i18n';
import cloudscapeMessages from '@cloudscape-design/components/i18n/messages/all.en';
import { MigrationDashboard } from '../../components/MigrationDashboard';

// What the caller holds, per test. Creating a migration is a permission
// (`platform:migration.create`), so the landing page's New button is gated on it.
let permissions: string[] = ['platform:migration.create'];
vi.mock('../../components/UserProvider', () => ({
  useCan: (permission: string) => permissions.includes(permission),
}));

// Mock the useBackend hook
const mockListMigrations = vi.fn();

vi.mock('../../hooks/useBackend', () => ({
  useBackend: () => ({
    migrations: {
      listMigrations: {
        queryOptions: () => ({
          queryKey: ['migrations', 'listMigrations'],
          queryFn: mockListMigrations,
        }),
      },
    },
    // The page warns when no engine is ready. It asks the public bootstrap read,
    // which returns ready engines only, so one entry means "an engine is ready".
    engines: {
      listPilets: {
        queryOptions: () => ({
          queryKey: ['engines', 'listPilets'],
          queryFn: () =>
            Promise.resolve({
              engines: [
                {
                  id: 'e1',
                  name: 'mat-database',
                  engineUrl: 'http://localhost:3000',
                },
              ],
            }),
        }),
      },
    },
  }),
}));

const mockMigrations = [
  {
    id: 'mig-001',
    name: 'Production Migration',
    workflowId: 'mat-core:sample',
    workflowVersion: '1.0.0',
    engineName: 'mat-core',
    tags: ['env:prod'],
    phase: 'executing' as const,
    status: 'running' as const,
    entities: [],
    createdBy: 'jane.smith',
    createdAt: '2024-01-15T10:00:00Z',
    updatedAt: '2024-01-15T10:00:00Z',
  },
  {
    id: 'mig-002',
    name: 'Oracle DB Sync',
    workflowId: 'oracle-engine:db-migration',
    workflowVersion: '2.1.0',
    engineName: 'oracle-engine',
    tags: ['env:staging'],
    phase: 'executing' as const,
    status: 'completed' as const,
    entities: [],
    createdBy: 'john.doe',
    createdAt: '2024-01-14T09:00:00Z',
    updatedAt: '2024-01-14T10:30:00Z',
  },
  {
    id: 'mig-003',
    name: 'Failed Migration',
    workflowId: 'postgres-engine:data-sync',
    workflowVersion: '1.5.0',
    engineName: 'postgres-engine',
    phase: 'executing' as const,
    status: 'failed' as const,
    entities: [],
    createdBy: 'Local user',
    createdAt: '2024-01-13T14:00:00Z',
    updatedAt: '2024-01-13T14:15:00Z',
  },
  // No createdBy: a migration from before the platform recorded one.
  {
    id: 'mig-004',
    name: undefined,
    workflowId: 'mat-core:test',
    workflowVersion: '1.0.0',
    engineName: undefined,
    phase: 'assessment' as const,
    status: 'running' as const,
    entities: [],
    createdAt: '2024-01-16T08:00:00Z',
    updatedAt: '2024-01-16T08:00:00Z',
  },
];

function createTestRouter() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  // Build the route from the page component rather than importing the file
  // route: a generated file route already belongs to the generated tree, and
  // re-parenting it here makes the router reject the tree as having two roots.
  const rootRoute = createRootRoute();
  const migrationsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/migrations/',
    component: MigrationDashboard,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([migrationsRoute]),
    history: createMemoryHistory({ initialEntries: ['/migrations/'] }),
  });

  return { router, queryClient };
}

function renderWithRouter() {
  const { router, queryClient } = createTestRouter();

  return {
    ...render(
      // Cloudscape's own control labels (pagination's "Next page", token
      // dismiss, "Clear filters", ...) come from this provider in the app too —
      // without it they render blank and cannot be found by label.
      <I18nProvider locale="en" messages={[cloudscapeMessages]}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </I18nProvider>,
    ),
    queryClient,
  };
}

/** The name cell of every rendered row, in display order. */
function renderedNames(): string[] {
  return Array.from(document.querySelectorAll('tbody tr')).map(
    (row) => row.querySelector('td')?.textContent ?? '',
  );
}

/** The "Created by" cell of every rendered row, in display order. */
function renderedCreators(): string[] {
  return Array.from(document.querySelectorAll('tbody tr')).map(
    (row) => row.querySelectorAll('td')[4]?.textContent ?? '',
  );
}

/**
 * Commit each `text` as a filter token, the way a user does.
 *
 * Two PropertyFilter behaviours drive this: typed text is matched against the
 * property *label* ("Name", "Type", ...) rather than its key, and it only
 * becomes a token once the autosuggest's entered-text option is chosen — so
 * click that option. Passing several texts builds several tokens (ANDed).
 */
async function applyFilter(
  user: ReturnType<typeof userEvent.setup>,
  ...texts: string[]
) {
  for (const text of texts) {
    const filterInput = await screen.findByPlaceholderText('Search migrations');
    await user.click(filterInput);
    await user.type(filterInput, text);
    await user.click(await screen.findByRole('option', { name: /^Use:/ }));
  }
}

describe('Migrations Index - PropertyFilter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListMigrations.mockResolvedValue({
      migrations: mockMigrations,
    });
  });

  it('should render the migrations table with all migrations', async () => {
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
      expect(screen.getByText('Oracle DB Sync')).toBeInTheDocument();
      expect(screen.getByText('Failed Migration')).toBeInTheDocument();
    });
  });

  it('should filter migrations by name', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
    });

    await applyFilter(user, 'Name:Oracle');

    await waitFor(() => {
      expect(screen.getByText('Oracle DB Sync')).toBeInTheDocument();
      expect(
        screen.queryByText('Production Migration'),
      ).not.toBeInTheDocument();
      expect(screen.queryByText('Failed Migration')).not.toBeInTheDocument();
    });
  });

  it('should filter migrations by status', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
    });

    await applyFilter(user, 'Status=running');

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
      expect(screen.queryByText('Oracle DB Sync')).not.toBeInTheDocument();
      expect(screen.queryByText('Failed Migration')).not.toBeInTheDocument();
    });
  });

  it('should filter migrations by type', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
    });

    // "Type" is the engine/workflow the migration runs — oracle-engine here.
    await applyFilter(user, 'Type:oracle');

    await waitFor(() => {
      expect(screen.getByText('Oracle DB Sync')).toBeInTheDocument();
      expect(
        screen.queryByText('Production Migration'),
      ).not.toBeInTheDocument();
    });
  });

  it('should filter migrations by tag', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
    });

    await applyFilter(user, 'Tags:prod');

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
      // Tagged env:staging, so a "prod" tag filter must not match it.
      expect(screen.queryByText('Oracle DB Sync')).not.toBeInTheDocument();
    });
  });

  it('should filter migrations by creator', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
    });

    await applyFilter(user, 'Created by:jane');

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
      expect(screen.queryByText('Oracle DB Sync')).not.toBeInTheDocument();
      // Created by nobody, so no creator filter can match it.
      expect(screen.queryByText(/mig-004/i)).not.toBeInTheDocument();
    });
  });

  it('should filter migrations by name equality', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
    });

    await applyFilter(user, 'Name=Oracle DB Sync');

    await waitFor(() => {
      expect(screen.getByText('Oracle DB Sync')).toBeInTheDocument();
      expect(
        screen.queryByText('Production Migration'),
      ).not.toBeInTheDocument();
    });
  });

  it('should support free text search across all fields', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
    });

    // Matches nothing in the name column — only the Failed Migration's type
    // (its postgres-engine).
    await applyFilter(user, 'postgres');

    await waitFor(() => {
      expect(screen.getByText('Failed Migration')).toBeInTheDocument();
      expect(
        screen.queryByText('Production Migration'),
      ).not.toBeInTheDocument();
    });
  });

  it('should support multiple filter tokens', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
    });

    await applyFilter(user, 'Status=completed', 'Type:oracle');

    await waitFor(() => {
      expect(screen.getByText('Oracle DB Sync')).toBeInTheDocument();
      expect(
        screen.queryByText('Production Migration'),
      ).not.toBeInTheDocument();
      expect(screen.queryByText('Failed Migration')).not.toBeInTheDocument();
    });
  });

  it('should display match count', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
    });

    // Two migrations run on mat-core: one by engine name, one by workflow id.
    await applyFilter(user, 'Type:mat-core');

    await waitFor(() => {
      // The count is rendered twice — once on show, once in the live region
      // that announces it — so both copies count as a pass.
      expect(screen.getAllByText(/2 matches/i)).not.toHaveLength(0);
      expect(renderedNames()).toEqual(['Production Migration', 'mig-004']);
    });
  });

  it('should handle migrations without names', async () => {
    renderWithRouter();

    await waitFor(() => {
      // Nameless migrations fall back to rendering their id
      expect(screen.getByText(/mig-004/i)).toBeInTheDocument();
    });
  });

  it('should handle empty results', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
    });

    await applyFilter(user, 'Name:NonExistent');

    await waitFor(() => {
      expect(screen.getAllByText(/0 matches/i)).not.toHaveLength(0);
      // No rows left, so the table falls back to its empty state.
      expect(screen.getByText('No migrations')).toBeInTheDocument();
      expect(
        screen.queryByText('Production Migration'),
      ).not.toBeInTheDocument();
    });
  });

  it('should sort by name, ascending then descending', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
    });

    // Unsorted: the order the backend returned them in.
    expect(renderedNames()).toEqual([
      'Production Migration',
      'Oracle DB Sync',
      'Failed Migration',
      'mig-004',
    ]);

    const nameHeader = screen.getByRole('button', { name: 'Name' });
    await user.click(nameHeader);

    // Ascending. The nameless migration sorts by the id its cell renders.
    await waitFor(() => {
      expect(renderedNames()).toEqual([
        'Failed Migration',
        'mig-004',
        'Oracle DB Sync',
        'Production Migration',
      ]);
    });

    await user.click(nameHeader);

    await waitFor(() => {
      expect(renderedNames()).toEqual([
        'Production Migration',
        'Oracle DB Sync',
        'mig-004',
        'Failed Migration',
      ]);
    });
  });

  it('should show who created each migration', async () => {
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
    });

    // The last row's migration predates the platform recording a creator, so it
    // shows the placeholder rather than an empty cell.
    expect(renderedCreators()).toEqual([
      'jane.smith',
      'john.doe',
      'Local user',
      '-',
    ]);
  });

  it('should sort by the creator', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Created by' }));

    await waitFor(() => {
      expect(renderedCreators()).toEqual([
        '-',
        'jane.smith',
        'john.doe',
        'Local user',
      ]);
    });
  });

  it('should sort by the status label', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Status' }));

    // Completed, Failed, Running, Running — ties keep their original order.
    await waitFor(() => {
      expect(renderedNames()).toEqual([
        'Oracle DB Sync',
        'Failed Migration',
        'Production Migration',
        'mig-004',
      ]);
    });
  });

  it('should keep sorting applied when the table is filtered', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Production Migration')).toBeInTheDocument();
    });

    // Filter via the Running counter, which sets the query directly.
    await user.click(
      screen.getByRole('button', { name: 'Filter table by Running' }),
    );
    await user.click(screen.getByRole('button', { name: 'Name' }));

    await waitFor(() => {
      expect(renderedNames()).toEqual(['mig-004', 'Production Migration']);
    });
  });

  it('should reset to page 1 when filter changes', async () => {
    const user = userEvent.setup();
    // 25 migrations over a page size of 10 — three pages.
    const manyMigrations = Array.from({ length: 25 }, (_, i) => ({
      ...mockMigrations[0],
      id: `mig-${i}`,
      name: `Migration ${i}`,
    }));
    mockListMigrations.mockResolvedValue({
      migrations: manyMigrations,
    });

    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Migration 0')).toBeInTheDocument();
    });

    // Go to page 2, which leaves the first page's rows behind.
    await user.click(await screen.findByRole('button', { name: /next page/i }));
    await waitFor(() => {
      expect(screen.getByText('Migration 10')).toBeInTheDocument();
      expect(screen.queryByText('Migration 0')).not.toBeInTheDocument();
    });

    // Filtering resets to page 1, so the single match is on show even though
    // the table was left on a later page.
    await applyFilter(user, 'Name=Migration 0');

    await waitFor(() => {
      expect(renderedNames()).toEqual(['Migration 0']);
    });
  });
});

describe('Migrations index — creating a migration is gated', () => {
  beforeEach(() => {
    mockListMigrations.mockResolvedValue({
      migrations: mockMigrations,
      total: mockMigrations.length,
    });
  });

  it('offers New to a caller who may create a migration', async () => {
    permissions = ['platform:migration.create'];

    renderWithRouter();

    const button = await screen.findByRole('button', { name: /new/i });
    expect(button).toBeEnabled();
  });

  it('disables New for a caller who may not', async () => {
    // Disabled rather than hidden, as with the engine actions: the form behind it
    // reads the workflow catalogue, which the same caller is refused, so letting them
    // in would produce an empty form and a refusal on submit.
    permissions = [];

    renderWithRouter();

    const button = await screen.findByRole('button', { name: /new/i });
    expect(button).toBeDisabled();
  });
});
