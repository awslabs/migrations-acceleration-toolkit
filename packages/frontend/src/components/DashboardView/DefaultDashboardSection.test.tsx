/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { DefaultDashboardSection } from './DefaultDashboardSection';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// What the caller may call, per test — by procedure path, as the component asks.
let allowedCalls: string[] = [];
// Whether the permission answer has arrived, is still coming, or never will.
// `useCanCall` reports `false` for all three, so the component has to ask separately;
// the tests below drive them apart.
let permissions: 'loading' | 'ready' | 'unavailable' = 'ready';
vi.mock('../../hooks/useCanCall', () => ({
  // The real rule, mirrored: read when known-allowed, or when there is no way to find
  // out. Mocking `useReadGate` rather than its two inputs keeps these tests about the
  // component's handling of the three answers; the rule itself is covered in
  // `useCanCall.test.tsx`.
  useReadGate: () => ({
    shouldRead: (path: string) =>
      permissions === 'unavailable' ||
      (permissions === 'ready' && allowedCalls.includes(path)),
    waiting: permissions === 'loading',
  }),
}));

const listDashboards = vi.fn();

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
  }),
}));

// The dashboard body is not what these are about, and rendering it pulls in the
// whole widget tree.
vi.mock('./index', () => ({
  DashboardView: ({ dashboard }: { dashboard: { name: string } }) => (
    <div data-testid="dashboard-view">{dashboard.name}</div>
  ),
}));

// `retry: false` so a refused read fails once; the real shell's default of 3 is what
// turned one phantom request into four log lines.
const section = () => (
  <QueryClientProvider
    client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
  >
    <DefaultDashboardSection source="platform" />
  </QueryClientProvider>
);

const renderSection = () => render(section());

beforeEach(() => {
  listDashboards.mockReset();
  permissions = 'ready';
  listDashboards.mockResolvedValue({
    dashboards: [{ dashboard: { name: 'Fleet overview' } }],
  });
});

/**
 * This section is embedded in a migration's page and on an engine's page, and
 * `resources.listDashboards` needs a **global** permission — one no migration role
 * can carry. So a legitimate migration member could reach a panel whose only read
 * was certain to be refused, and each refusal was logged as a permission denial.
 *
 * The three states are told apart by what the user is shown rather than by looking for
 * the spinner: Cloudscape's `Spinner` renders bare `<span>`s with no role and no aria
 * attributes, so `getByRole('progressbar')` would match nothing and every assertion
 * built on it would pass without checking anything.
 */
const shows = {
  dashboard: () => screen.queryByTestId('dashboard-view'),
  emptyState: () => screen.queryByText(/no dashboard available/i),
};

describe('DefaultDashboardSection', () => {
  it('reads dashboards when the caller may', async () => {
    allowedCalls = ['resources.listDashboards'];

    renderSection();

    expect((await screen.findByTestId('dashboard-view')).textContent).toBe(
      'Fleet overview',
    );
    expect(listDashboards).toHaveBeenCalledTimes(1);
  });

  it('issues no request at all when the caller may not', async () => {
    allowedCalls = [];

    renderSection();

    // The assertion that matters: not that the refusal is handled gracefully, but
    // that there is no request to refuse.
    await waitFor(() => expect(shows.emptyState()).not.toBeNull());
    expect(listDashboards).not.toHaveBeenCalled();
  });

  it('settles on the empty state rather than waiting forever', async () => {
    allowedCalls = [];

    renderSection();

    // A disabled query stays `isPending`, so keying the wait off that alone would
    // leave this panel loading for the rest of the session.
    expect(await screen.findByText(/no dashboard available/i)).toBeDefined();
    expect(shows.dashboard()).toBeNull();
  });

  it('waits rather than claiming there is nothing while permissions are unknown', async () => {
    // The cold-load case, and the one the reviewer of !435 caught. `useCanCall`
    // reports `false` both while the policy table is in flight and when the caller is
    // refused, so keying the empty state off it alone showed *every* caller —
    // including one who does hold the permission — "No dashboard available yet."
    // first, and only then the dashboard. A wrong answer where waiting was the
    // truthful one.
    //
    // `allowedCalls` is empty here on purpose: that is what `useCanCall` really
    // answers during the loading window, and it is what made the two cases
    // indistinguishable.
    permissions = 'loading';
    allowedCalls = [];

    renderSection();

    // Neither answer yet — which is the whole point.
    await waitFor(() => expect(listDashboards).not.toHaveBeenCalled());
    expect(shows.emptyState()).toBeNull();
    expect(shows.dashboard()).toBeNull();
  });

  it('shows the dashboard, not the empty state, once permissions arrive', async () => {
    // The other half of the cold load: the empty state must not have been rendered on
    // the way to the real answer.
    permissions = 'loading';
    allowedCalls = [];

    const { rerender } = renderSection();
    expect(shows.emptyState()).toBeNull();

    permissions = 'ready';
    allowedCalls = ['resources.listDashboards'];
    rerender(section());

    expect((await screen.findByTestId('dashboard-view')).textContent).toBe(
      'Fleet overview',
    );
  });

  /**
   * The failure mode the second review round caught: gating the wait on a two-state
   * "ready?" collapses "could not be read" into "not yet", and because both underlying
   * reads are `staleTime: Infinity` they never retry — so the section waited for an
   * answer that was never coming, for the rest of the session.
   *
   * Worse than the flash it replaced, and a regression against the pre-gate behaviour:
   * before any of this, a failed policy-table read had no effect on the dashboard.
   */
  describe('when the permission answer can never arrive', () => {
    it('reads anyway and lets the endpoint decide, rather than waiting forever', async () => {
      permissions = 'unavailable';
      // Empty, as `useCanCall` necessarily answers with no policy table to consult.
      allowedCalls = [];

      renderSection();

      // The gate is an optimization against a *predictable* refusal. With nothing to
      // predict from, asking is correct — the endpoint enforces regardless (R9).
      expect((await screen.findByTestId('dashboard-view')).textContent).toBe(
        'Fleet overview',
      );
      expect(listDashboards).toHaveBeenCalledTimes(1);
    });

    it('settles instead of waiting when that read is itself refused', async () => {
      permissions = 'unavailable';
      allowedCalls = [];
      listDashboards.mockRejectedValue(new Error('FORBIDDEN'));

      renderSection();

      // Either answer is acceptable; waiting forever is not.
      await waitFor(() => expect(shows.emptyState()).not.toBeNull());
      expect(shows.dashboard()).toBeNull();
    });
  });
});
