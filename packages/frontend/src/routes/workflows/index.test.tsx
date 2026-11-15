/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import '@testing-library/jest-dom/vitest';
// Initialises the shared i18n instance as a side effect, so the page renders
// real labels ("Search workflows", "Name", ...) instead of raw translation keys.
import '../../i18n/config';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { I18nProvider } from '@cloudscape-design/components/i18n';
import cloudscapeMessages from '@cloudscape-design/components/i18n/messages/all.en';
import { Route } from './index';

// Mock the useBackend hook
const mockListWorkflows = vi.fn();
const mockDeleteWorkflow = vi.fn();

// The route is gated on platform:workflow.view (R12). These tests are about the page's
// content, so the caller holds it; RequirePermission's own tests cover refusal.
vi.mock('../../components/UserProvider', () => ({
  useCurrentUser: () => ({
    name: 'admin',
    claims: {},
    groups: [],
    systemRoles: ['System Admin'],
    permissions: ['platform:workflow.view'],
    can: (permission: string) => permission === 'platform:workflow.view',
  }),
}));

vi.mock('../../hooks/useBackend', () => ({
  useBackend: () => ({
    workflows: {
      list: {
        queryOptions: () => ({
          queryKey: ['workflows', 'list'],
          queryFn: mockListWorkflows,
        }),
      },
      delete: {
        mutationOptions: () => ({
          mutationFn: mockDeleteWorkflow,
        }),
      },
    },
  }),
}));

const mockWorkflows = [
  {
    workflowId: 'mat-core:sample-migration',
    version: '1.0.0',
    name: 'Sample Migration Workflow',
    description: 'A sample workflow for testing',
    tags: ['production', 'migration'],
    createdAt: '2024-01-15T10:00:00Z',
    createdBy: 'john.doe',
    isLatest: true,
  },
  {
    workflowId: 'oracle-engine:db-migration',
    version: '2.1.0',
    name: 'Oracle DB Migration',
    description: 'Oracle database migration workflow',
    tags: ['database', 'oracle'],
    createdAt: '2024-02-20T14:30:00Z',
    createdBy: 'jane.smith',
    isLatest: true,
  },
  {
    workflowId: 'postgres-engine:data-sync',
    version: '1.5.0',
    name: 'PostgreSQL Data Sync',
    description: 'Sync data to PostgreSQL',
    tags: ['database', 'sync'],
    createdAt: '2024-03-10T09:15:00Z',
    createdBy: 'john.doe',
    isLatest: true,
  },
];

function createTestRouter() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  // Re-parent the generated file route: added as-is it still carries its own
  // root, and the router rejects the tree as having two.
  const rootRoute = createRootRoute();
  const workflowsRoute = Route.update({
    id: '/workflows/',
    path: '/workflows/',
    getParentRoute: () => rootRoute,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
  const router = createRouter({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    routeTree: rootRoute.addChildren([workflowsRoute] as any),
    history: createMemoryHistory({ initialEntries: ['/workflows/'] }),
  });

  return { router, queryClient };
}

function renderWithRouter() {
  const { router, queryClient } = createTestRouter();

  return {
    ...render(
      // Cloudscape's own control labels (pagination's "Next page", token
      // dismiss, ...) come from this provider in the app too — without it they
      // render blank and cannot be found by label.
      <I18nProvider locale="en" messages={[cloudscapeMessages]}>
        <QueryClientProvider client={queryClient}>
          {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
          <RouterProvider router={router as any} />
        </QueryClientProvider>
      </I18nProvider>,
    ),
    queryClient,
  };
}

/**
 * Commit each `text` as a filter token, the way a user does.
 *
 * Two PropertyFilter behaviours drive this: typed text is matched against the
 * property *label* ("Name", "Created By", ...) rather than its key, and it only
 * becomes a token once the autosuggest's entered-text option is chosen — so
 * click that option. Passing several texts builds several tokens (ANDed).
 */
async function applyFilter(
  user: ReturnType<typeof userEvent.setup>,
  ...texts: string[]
) {
  for (const text of texts) {
    const filterInput = await screen.findByPlaceholderText('Search workflows');
    await user.click(filterInput);
    await user.type(filterInput, text);
    await user.click(await screen.findByRole('option', { name: /^Use:/ }));
  }
}

/**
 * The names shown in the table, in the order the rows are rendered. The first
 * cell of each row is the selection checkbox, so Name is the second.
 */
function renderedNames(): string[] {
  return Array.from(document.querySelectorAll('tbody tr')).map(
    (row) => row.querySelectorAll('td')[1]?.textContent?.trim() ?? '',
  );
}

/** Click a sortable column header, the way a user sorts the table. */
async function sortBy(
  user: ReturnType<typeof userEvent.setup>,
  header: string,
) {
  const columnHeader = await screen.findByRole('columnheader', {
    // Anchored both ends: "Created" would otherwise also match "Created by".
    name: new RegExp(`^${header}$`),
  });
  await user.click(within(columnHeader).getByRole('button'));
}

describe('Workflows Index - sorting', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListWorkflows.mockResolvedValue({
      workflows: mockWorkflows,
      total: mockWorkflows.length,
    });
  });

  it('sorts by name, and reverses on a second click', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Sample Migration Workflow')).toBeInTheDocument();
    });

    await sortBy(user, 'Name');
    await waitFor(() => {
      expect(renderedNames()).toEqual([
        'Oracle DB Migration',
        'PostgreSQL Data Sync',
        'Sample Migration Workflow',
      ]);
    });

    await sortBy(user, 'Name');
    await waitFor(() => {
      expect(renderedNames()).toEqual([
        'Sample Migration Workflow',
        'PostgreSQL Data Sync',
        'Oracle DB Migration',
      ]);
    });
  });

  it('sorts by created date chronologically', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Sample Migration Workflow')).toBeInTheDocument();
    });

    // Created: Sample 2024-01-15, Oracle 2024-02-20, PostgreSQL 2024-03-10.
    await sortBy(user, 'Created');
    await waitFor(() => {
      expect(renderedNames()).toEqual([
        'Sample Migration Workflow',
        'Oracle DB Migration',
        'PostgreSQL Data Sync',
      ]);
    });

    await sortBy(user, 'Created');
    await waitFor(() => {
      expect(renderedNames()).toEqual([
        'PostgreSQL Data Sync',
        'Oracle DB Migration',
        'Sample Migration Workflow',
      ]);
    });
  });

  it('resets to page 1 when the sort changes', async () => {
    const user = userEvent.setup();
    // Names sort the reverse of the API order, so ascending by name puts
    // "Workflow 0" (last from the API) on the first page.
    const manyWorkflows = Array.from({ length: 25 }, (_, i) => ({
      ...mockWorkflows[0],
      workflowId: `workflow-${i}`,
      name: `Workflow ${24 - i}`,
    }));
    mockListWorkflows.mockResolvedValue({
      workflows: manyWorkflows,
      total: manyWorkflows.length,
    });

    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Workflow 24')).toBeInTheDocument();
    });

    // Go to page 2, which leaves the first page's workflows behind.
    await user.click(await screen.findByRole('button', { name: /next page/i }));
    await waitFor(() => {
      expect(screen.queryByText('Workflow 24')).not.toBeInTheDocument();
    });

    await sortBy(user, 'Name');

    await waitFor(() => {
      expect(renderedNames()[0]).toBe('Workflow 0');
    });
  });
});

describe('Workflows Index - PropertyFilter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListWorkflows.mockResolvedValue({
      workflows: mockWorkflows,
      total: mockWorkflows.length,
    });
  });

  it('should render the workflows table with all workflows', async () => {
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Sample Migration Workflow')).toBeInTheDocument();
      expect(screen.getByText('Oracle DB Migration')).toBeInTheDocument();
      expect(screen.getByText('PostgreSQL Data Sync')).toBeInTheDocument();
    });
  });

  it('should filter workflows by name', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Sample Migration Workflow')).toBeInTheDocument();
    });

    await applyFilter(user, 'Name:Oracle');

    await waitFor(() => {
      expect(screen.getByText('Oracle DB Migration')).toBeInTheDocument();
      expect(
        screen.queryByText('Sample Migration Workflow'),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText('PostgreSQL Data Sync'),
      ).not.toBeInTheDocument();
    });
  });

  it('should filter workflows by engine', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Sample Migration Workflow')).toBeInTheDocument();
    });

    await applyFilter(user, 'Engine=mat-core');

    await waitFor(() => {
      expect(screen.getByText('Sample Migration Workflow')).toBeInTheDocument();
      expect(screen.queryByText('Oracle DB Migration')).not.toBeInTheDocument();
      expect(
        screen.queryByText('PostgreSQL Data Sync'),
      ).not.toBeInTheDocument();
    });
  });

  it('should filter workflows by tags', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Sample Migration Workflow')).toBeInTheDocument();
    });

    await applyFilter(user, 'Tags:database');

    await waitFor(() => {
      expect(screen.getByText('Oracle DB Migration')).toBeInTheDocument();
      expect(screen.getByText('PostgreSQL Data Sync')).toBeInTheDocument();
      expect(
        screen.queryByText('Sample Migration Workflow'),
      ).not.toBeInTheDocument();
    });
  });

  it('should filter workflows by version', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Sample Migration Workflow')).toBeInTheDocument();
    });

    await applyFilter(user, 'Version:2.');

    await waitFor(() => {
      expect(screen.getByText('Oracle DB Migration')).toBeInTheDocument();
      expect(
        screen.queryByText('Sample Migration Workflow'),
      ).not.toBeInTheDocument();
    });
  });

  it('should filter workflows by creator', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Sample Migration Workflow')).toBeInTheDocument();
    });

    await applyFilter(user, 'Created By:john');

    await waitFor(() => {
      expect(screen.getByText('Sample Migration Workflow')).toBeInTheDocument();
      expect(screen.getByText('PostgreSQL Data Sync')).toBeInTheDocument();
      expect(screen.queryByText('Oracle DB Migration')).not.toBeInTheDocument();
    });
  });

  it('should support free text search', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Sample Migration Workflow')).toBeInTheDocument();
    });

    await applyFilter(user, 'PostgreSQL');

    await waitFor(() => {
      expect(screen.getByText('PostgreSQL Data Sync')).toBeInTheDocument();
      expect(
        screen.queryByText('Sample Migration Workflow'),
      ).not.toBeInTheDocument();
    });
  });

  it('should support multiple filter tokens', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Sample Migration Workflow')).toBeInTheDocument();
    });

    await applyFilter(user, 'Tags:database', 'Created By:jane');

    await waitFor(() => {
      expect(screen.getByText('Oracle DB Migration')).toBeInTheDocument();
      expect(
        screen.queryByText('PostgreSQL Data Sync'),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText('Sample Migration Workflow'),
      ).not.toBeInTheDocument();
    });
  });

  it('should display match count', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Sample Migration Workflow')).toBeInTheDocument();
    });

    await applyFilter(user, 'Tags:database');

    await waitFor(() => {
      // The count is rendered twice — once on show, once in the live region
      // that announces it — so both copies count as a pass.
      expect(screen.getAllByText(/2 matches/i)).not.toHaveLength(0);
    });
  });

  it('should filter by description', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Sample Migration Workflow')).toBeInTheDocument();
    });

    await applyFilter(user, 'Description:Sync');

    await waitFor(() => {
      expect(screen.getByText('PostgreSQL Data Sync')).toBeInTheDocument();
      expect(
        screen.queryByText('Sample Migration Workflow'),
      ).not.toBeInTheDocument();
    });
  });

  it('should handle empty results gracefully', async () => {
    const user = userEvent.setup();
    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Sample Migration Workflow')).toBeInTheDocument();
    });

    await applyFilter(user, 'Name:NonExistent');

    await waitFor(() => {
      expect(screen.getAllByText(/0 matches/i)).not.toHaveLength(0);
      expect(
        screen.queryByText('Sample Migration Workflow'),
      ).not.toBeInTheDocument();
    });
  });

  it('should reset to page 1 when filter changes', async () => {
    const user = userEvent.setup();
    const manyWorkflows = Array.from({ length: 25 }, (_, i) => ({
      ...mockWorkflows[0],
      workflowId: `workflow-${i}`,
      name: `Workflow ${i}`,
    }));
    mockListWorkflows.mockResolvedValue({
      workflows: manyWorkflows,
      total: manyWorkflows.length,
    });

    renderWithRouter();

    await waitFor(() => {
      expect(screen.getByText('Workflow 0')).toBeInTheDocument();
    });

    // Go to page 2, which leaves the first page's workflows behind.
    await user.click(await screen.findByRole('button', { name: /next page/i }));
    await waitFor(() => {
      expect(screen.queryByText('Workflow 0')).not.toBeInTheDocument();
    });

    // Filtering resets to page 1, so the single match is on show even though
    // the table was left on a later page.
    await applyFilter(user, 'Name=Workflow 0');

    await waitFor(() => {
      expect(screen.getByText('Workflow 0')).toBeInTheDocument();
    });
  });
});
