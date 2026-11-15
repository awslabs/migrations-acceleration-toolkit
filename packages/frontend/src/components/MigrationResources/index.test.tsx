/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MigrationResources } from './index';
import type { ResourceRow } from '../ResourceTable';

// These tests are about the component's own behaviour, so the caller may make every
// call; gating itself is covered by useCanCall's tests and by the specs that vary it.
vi.mock('../../hooks/useCanCall', () => ({
  useCanCall: () => () => true,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

function row(userTags: Record<string, string>): ResourceRow {
  return {
    resource_id: 'db-1',
    execution_id: 'mig-1',
    engine_name: 'mat-database',
    name: 'orders',
    resource_type: 'database',
    status: 'assessed',
    engine_tags: {},
    user_tags: userTags,
  } as unknown as ResourceRow;
}

// Mutable so a test can simulate the list refetching with updated tags.
let currentRows: ResourceRow[] = [];

vi.mock('../../hooks/useBackend', () => ({
  useBackend: () => ({
    resources: {
      list: {
        queryOptions: () => ({
          queryKey: ['resources', 'list'],
          queryFn: () => ({
            resources: currentRows,
            total: currentRows.length,
          }),
        }),
      },
      // Read by RegistryStatusAlert, which the empty state renders.
      getRegistryStatus: {
        queryOptions: () => ({
          queryKey: ['resources', 'getRegistryStatus'],
          queryFn: () => ({
            available: true,
            version: 1,
            expectedVersion: 1,
          }),
        }),
      },
    },
  }),
}));

// Expose a select action and nothing else; the bug under test is the wiring
// between selection, the list data and the editor's props.
vi.mock('../ResourceTable', async () => {
  const actual =
    await vi.importActual<typeof import('../ResourceTable')>(
      '../ResourceTable',
    );
  return {
    ...actual,
    EngineResourceTable: ({
      rows,
      onSelectionChange,
      actions,
    }: {
      rows: ResourceRow[];
      onSelectionChange?: (r: ResourceRow | undefined) => void;
      actions?: React.ReactNode;
    }) => (
      <div>
        <button onClick={() => onSelectionChange?.(rows[0])}>select</button>
        {actions}
      </div>
    ),
  };
});

// Renders whatever user_tags the editor was handed, so staleness is observable.
vi.mock('../ResourceTable/ResourceTagsModal', () => ({
  ResourceTagsModal: ({ resource }: { resource: ResourceRow }) => (
    <div data-testid="editor-tags">{JSON.stringify(resource.user_tags)}</div>
  ),
}));

function renderResources() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <MigrationResources migrationId="mig-1" />
      </QueryClientProvider>,
    ),
  };
}

beforeEach(() => {
  currentRows = [row({ owner: 'platform' })];
});

describe('MigrationResources', () => {
  // Regression: holding the row object in state left the editor showing the
  // pre-save tags after the list refetched.
  it('hands the editor the refetched row, not the one captured on open', async () => {
    const user = userEvent.setup();
    const { queryClient } = renderResources();
    await user.click(await screen.findByRole('button', { name: 'select' }));
    await user.click(screen.getByRole('button', { name: 'editTags.action' }));
    expect(screen.getByTestId('editor-tags').textContent).toBe(
      '{"owner":"platform"}',
    );

    currentRows = [row({ owner: 'data', tier: 'gold' })];
    await queryClient.invalidateQueries();

    await waitFor(() =>
      expect(screen.getByTestId('editor-tags').textContent).toBe(
        '{"owner":"data","tier":"gold"}',
      ),
    );
  });
});
