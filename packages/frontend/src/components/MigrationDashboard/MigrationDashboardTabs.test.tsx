/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { MigrationDashboardTabs } from './MigrationDashboardTabs';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// What the caller may call, per test — by procedure path, as the component asks.
let allowedCalls: string[] = [];
let permissions: 'loading' | 'ready' | 'unavailable' = 'ready';
vi.mock('../../hooks/useCanCall', () => ({
  useReadGate: () => ({
    shouldRead: (path: string) =>
      permissions === 'unavailable' ||
      (permissions === 'ready' && allowedCalls.includes(path)),
    waiting: permissions === 'loading',
  }),
}));

// No engine ships a migration dashboard here; the saved-dashboard read is what
// these tests are about.
vi.mock('../../hooks/useEnginesQuery', () => ({
  useReadyEnginesQuery: () => ({ data: { engines: [] } }),
}));

vi.mock('../DashboardView', () => ({
  DashboardView: ({ dashboard }: { dashboard: { name: string } }) => (
    <div data-testid="dashboard-view">{dashboard.name}</div>
  ),
}));

const listDashboards = vi.fn();
const getMigration = vi.fn();

vi.mock('../../hooks/useBackend', () => ({
  useBackend: () => ({
    resources: {
      listDashboards: {
        queryOptions: (input: unknown) => ({
          queryKey: ['resources', 'listDashboards', input],
          queryFn: () => listDashboards(input),
        }),
      },
    },
    migrations: {
      getMigration: {
        queryOptions: (input: unknown) => ({
          queryKey: ['migrations', 'getMigration', input],
          queryFn: () => getMigration(input),
        }),
        queryKey: () => ['migrations', 'getMigration'],
      },
      update: { mutationOptions: () => ({ mutationFn: async () => ({}) }) },
    },
  }),
}));

function renderTabs() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MigrationDashboardTabs migrationId="mig-1" engineNames={[]} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  permissions = 'ready';
  listDashboards.mockReset();
  getMigration.mockReset();
  listDashboards.mockResolvedValue({
    dashboards: [
      { dashboard: { id: 'dash-1', name: 'Fleet overview', widgets: [] } },
    ],
  });
  getMigration.mockResolvedValue({
    migration: { appliedDashboardIds: ['dash-1'] },
  });
});

/**
 * The sharpest edge of the dashboards permission gap: this panel renders *inside a
 * migration*, but `resources.listDashboards` is gated on a **global** permission,
 * and no migration-scoped role can ever satisfy one. So a legitimate member
 * opening their own migration's dashboards tab issued a read that was certain to
 * be refused — and logged as though they lacked a permission they could have been
 * granted.
 */
describe('MigrationDashboardTabs saved-dashboard read', () => {
  it('reads saved dashboards when the caller may', async () => {
    allowedCalls = ['resources.listDashboards'];

    renderTabs();

    expect((await screen.findByTestId('dashboard-view')).textContent).toBe(
      'Fleet overview',
    );
    expect(listDashboards).toHaveBeenCalledWith({ source: 'user' });
  });

  it('issues no request at all when the caller may not', async () => {
    allowedCalls = [];

    renderTabs();

    // Degrades to "no dashboards to show" without a doomed request behind it.
    expect(await screen.findByText('dashboard.noDashboards')).toBeDefined();
    await waitFor(() => expect(getMigration).toHaveBeenCalled());
    expect(listDashboards).not.toHaveBeenCalled();
  });

  it('still reads when the permission answer can never arrive', async () => {
    // Gated on `canCall` alone, a failed policy-table read silently removed the
    // saved-dashboard list from entitled members for the rest of the session, because
    // that read is `staleTime: Infinity` and never retries. With nothing to predict a
    // refusal from, the right move is to ask — the endpoint enforces anyway (R9).
    permissions = 'unavailable';
    allowedCalls = [];

    renderTabs();

    expect((await screen.findByTestId('dashboard-view')).textContent).toBe(
      'Fleet overview',
    );
    expect(listDashboards).toHaveBeenCalledWith({ source: 'user' });
  });
});
