/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import '@testing-library/jest-dom/vitest';
// Initialises the shared i18n instance as a side effect, so the page renders
// real labels instead of raw translation keys.
import '../../../i18n/config';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { Route as EditRoute } from './edit';

const MIGRATION_ID = '11111111-2222-3333-4444-555555555555';

const mockUpdate = vi.fn();

const migration = {
  id: MIGRATION_ID,
  name: 'Prod cutover',
  description: 'Move the prod estate',
  tags: ['env:prod', 'urgent'],
  workflowId: 'mat-database:oracle-db-migration',
  workflowVersion: '1.0.0',
  phase: 'assessment',
  status: 'running',
  entities: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

vi.mock('../../../hooks/useBackend', () => ({
  useBackend: () => ({
    migrations: {
      getMigration: {
        queryOptions: ({ migrationId }: { migrationId: string }) => ({
          queryKey: ['migrations', 'get', migrationId],
          queryFn: () => ({ migration }),
        }),
      },
      update: {
        mutationOptions: () => ({
          mutationFn: async (input: unknown) => {
            mockUpdate(input);
            return { migration };
          },
        }),
      },
      // The workflow is read through the migration now, so a member of it needs no
      // global workflow permission.
      getWorkflow: {
        queryOptions: ({ migrationId }: { migrationId: string }) => ({
          queryKey: ['migrations', 'getWorkflow', migrationId],
          queryFn: () => ({
            versions: [{ version: '1.0.0', isLatest: true }],
            version: {
              name: 'Oracle DB Migration',
              description: 'Migrate Oracle databases to AWS',
            },
          }),
        }),
      },
    },
  }),
}));

function renderPage() {
  const rootRoute = createRootRoute();
  const route = EditRoute.update({
    id: '/migrations/$executionId/edit',
    path: '/migrations/$executionId/edit',
    getParentRoute: () => rootRoute,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
  const router = createRouter({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    routeTree: rootRoute.addChildren([route] as any),
    history: createMemoryHistory({
      initialEntries: [`/migrations/${MIGRATION_ID}/edit`],
    }),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <RouterProvider router={router as any} />
    </QueryClientProvider>,
  );
}

describe('Edit migration page', () => {
  beforeEach(() => {
    mockUpdate.mockClear();
  });

  it('prefills name, description and tags from the migration', async () => {
    renderPage();

    expect(
      await screen.findByRole('heading', { name: 'Edit migration' }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByLabelText('Migration name')).toHaveValue(
        'Prod cutover',
      ),
    );
    expect(screen.getByLabelText('Migration description')).toHaveValue(
      'Move the prod estate',
    );
    // Tags arrive as flat strings and are split back into key/value rows; a tag
    // without a ":" keeps its whole text as the key.
    expect(screen.getByDisplayValue('env')).toBeInTheDocument();
    expect(screen.getByDisplayValue('prod')).toBeInTheDocument();
    expect(screen.getByDisplayValue('urgent')).toBeInTheDocument();
  });

  it('shows the workflow and version read-only', async () => {
    renderPage();

    expect(await screen.findByText('Oracle DB Migration')).toBeInTheDocument();
    expect(screen.getByText('v1.0.0')).toBeInTheDocument();
    expect(
      screen.getByText(
        'The workflow and version this migration runs cannot be changed.',
      ),
    ).toBeInTheDocument();
    // Only the three editable fields have inputs — the workflow and version are
    // plain text, not selects.
    expect(screen.queryByText('Select a workflow')).not.toBeInTheDocument();
    expect(screen.queryByText('Select a version')).not.toBeInTheDocument();
  });

  it('saves the edited name, description and tags', async () => {
    const user = userEvent.setup();
    renderPage();

    const name = await screen.findByLabelText('Migration name');
    await waitFor(() => expect(name).toHaveValue('Prod cutover'));
    await user.clear(name);
    await user.type(name, 'Prod cutover v2');

    const description = screen.getByLabelText('Migration description');
    await user.clear(description);
    await user.type(description, 'Now with waves');

    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith({
        migrationId: MIGRATION_ID,
        name: 'Prod cutover v2',
        description: 'Now with waves',
        tags: ['env:prod', 'urgent'],
      }),
    );
  });

  it('rejects an empty name', async () => {
    const user = userEvent.setup();
    renderPage();

    const name = await screen.findByLabelText('Migration name');
    await waitFor(() => expect(name).toHaveValue('Prod cutover'));
    await user.clear(name);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(
      await screen.findByText('Enter a name for this migration.'),
    ).toBeInTheDocument();
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});
