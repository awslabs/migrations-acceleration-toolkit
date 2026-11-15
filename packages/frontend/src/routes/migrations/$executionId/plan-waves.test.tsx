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
import { Route as PlanWavesRoute, buildBaselineWaves } from './plan-waves';

const MIGRATION_ID = '11111111-2222-3333-4444-555555555555';

const mockPlanWaves = vi.fn();

interface TestEntity {
  id: string;
  name: string;
  metadata?: Record<string, unknown>;
}

interface TestMigration {
  id: string;
  name: string;
  workflowId: string;
  workflowVersion: string;
  phase: string;
  status: string;
  entities: TestEntity[];
  wavePlan?: {
    waves: Array<{
      id: string;
      name: string;
      description?: string;
      order: number;
      entityIds: string[];
      status?: string;
    }>;
    updatedAt: string;
  };
  draftWavePlan?: TestMigration['wavePlan'];
  createdAt: string;
  updatedAt: string;
}

/** The migration the mocked getMigration query resolves to, per test. */
let currentMigration: TestMigration;

function baseMigration(overrides: Partial<TestMigration> = {}): TestMigration {
  return {
    id: MIGRATION_ID,
    name: 'Prod cutover',
    workflowId: 'mat-database:oracle-db-migration',
    workflowVersion: '1.0.0',
    phase: 'planning',
    status: 'running',
    entities: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const ENTITIES: TestEntity[] = [
  { id: 'e1', name: 'orcl-prod-1' },
  { id: 'e2', name: 'orcl-prod-2' },
];

function savedPlan(entityIds: string[], updatedAt: string) {
  return {
    waves: [
      {
        id: 'wave-saved-1',
        name: 'Wave 1',
        order: 1,
        entityIds,
        status: 'planned',
      },
    ],
    updatedAt,
  };
}

vi.mock('../../../hooks/useBackend', () => ({
  useBackend: () => ({
    migrations: {
      getMigration: {
        queryOptions: ({ migrationId }: { migrationId: string }) => ({
          queryKey: ['migrations', 'get', migrationId],
          // Read at call time so a test can change the migration mid-flight,
          // the way the backend's assessment listener does.
          queryFn: () => ({ migration: currentMigration }),
        }),
      },
      planWaves: {
        mutationOptions: () => ({
          mutationFn: async (input: unknown) => {
            mockPlanWaves(input);
            return { migration: currentMigration };
          },
        }),
      },
      clearDraftWavePlan: {
        mutationOptions: () => ({
          mutationFn: async () => ({ migration: currentMigration }),
        }),
      },
    },
  }),
}));

function renderPage() {
  const rootRoute = createRootRoute();
  const route = PlanWavesRoute.update({
    id: '/migrations/$executionId/plan-waves',
    path: '/migrations/$executionId/plan-waves',
    getParentRoute: () => rootRoute,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
  const router = createRouter({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    routeTree: rootRoute.addChildren([route] as any),
    history: createMemoryHistory({
      initialEntries: [`/migrations/${MIGRATION_ID}/plan-waves`],
    }),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const utils = render(
    <QueryClientProvider client={queryClient}>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <RouterProvider router={router as any} />
    </QueryClientProvider>,
  );

  return { ...utils, router };
}

describe('buildBaselineWaves', () => {
  it('uses the saved wave plan when there is one', () => {
    const baseline = buildBaselineWaves(
      baseMigration({
        entities: ENTITIES,
        wavePlan: savedPlan(['e1', 'e2'], '2026-01-02T00:00:00.000Z'),
      }),
    );

    expect(baseline.waves).toEqual([
      {
        id: 'wave-saved-1',
        name: 'Wave 1',
        description: undefined,
        entityIds: ['e1', 'e2'],
        status: 'planned',
      },
    ]);
    expect(baseline.key).toBe('plan:2026-01-02T00:00:00.000Z');
  });

  it('defaults to one wave holding every entity when no plan is saved', () => {
    const baseline = buildBaselineWaves(baseMigration({ entities: ENTITIES }));

    expect(baseline.waves).toHaveLength(1);
    expect(baseline.waves[0].entityIds).toEqual(['e1', 'e2']);
    expect(baseline.waves[0].status).toBe('planned');
    expect(baseline.key).toBe('entities:e1,e2');
  });

  it('keys the baseline on the entities, so late-arriving ones are a change', () => {
    const before = buildBaselineWaves(baseMigration({ entities: [] }));
    const after = buildBaselineWaves(baseMigration({ entities: ENTITIES }));

    expect(before.key).not.toBe(after.key);
    expect(before.waves[0].entityIds).toEqual([]);
  });
});

describe('Plan waves page — default wave contents', () => {
  beforeEach(() => {
    mockPlanWaves.mockClear();
  });

  it('shows every entity in the default wave without a refresh when the assessment data lands late', async () => {
    // The page is reached straight from "Finalize assessment", before the
    // backend's assessment listener has written entities and the auto plan.
    currentMigration = baseMigration({ entities: [] });
    renderPage();

    expect(
      await screen.findByText('No entities in this wave'),
    ).toBeInTheDocument();

    currentMigration = baseMigration({
      entities: ENTITIES,
      wavePlan: savedPlan(['e1', 'e2'], '2026-01-02T00:00:00.000Z'),
    });

    // The page polls getMigration, so the entities must appear on their own.
    expect(
      await screen.findByText('orcl-prod-1', undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByText('orcl-prod-2')).toBeInTheDocument();
    expect(screen.queryByText('No entities in this wave')).toBeNull();
  });

  it('enables Save for the unsaved default plan', async () => {
    currentMigration = baseMigration({ entities: ENTITIES });
    renderPage();

    expect(await screen.findByText('orcl-prod-1')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Save wave plan' }),
    ).toBeEnabled();
  });

  it('disables Save while the plan matches what is already saved', async () => {
    currentMigration = baseMigration({
      entities: ENTITIES,
      wavePlan: savedPlan(['e1', 'e2'], '2026-01-02T00:00:00.000Z'),
    });
    renderPage();

    expect(await screen.findByText('orcl-prod-1')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Save wave plan' }),
    ).toBeDisabled();
  });

  it('does not overwrite the user’s own edits when the migration refetches', async () => {
    const user = userEvent.setup();
    currentMigration = baseMigration({
      entities: ENTITIES,
      wavePlan: savedPlan(['e1', 'e2'], '2026-01-02T00:00:00.000Z'),
    });
    renderPage();

    expect(await screen.findByText('orcl-prod-1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add wave' }));
    expect(await screen.findByText('Wave 2')).toBeInTheDocument();

    // A third entity shows up server-side and gets planned into wave 1.
    currentMigration = baseMigration({
      entities: [
        ...ENTITIES,
        { id: 'e3', name: 'orcl-prod-3', metadata: { engine: 'oracle' } },
      ],
      wavePlan: savedPlan(['e1', 'e2', 'e3'], '2026-01-03T00:00:00.000Z'),
    });

    // The metadata column proves the refetched migration reached the page...
    expect(
      await screen.findByText('Engine', undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
    // ...while the local draft (two waves, e3 unassigned) is left alone.
    expect(screen.getByText('Wave 2')).toBeInTheDocument();
    expect(screen.queryByText('orcl-prod-3')).toBeNull();
  });

  it('leaves an AI draft plan in place when the saved plan changes', async () => {
    currentMigration = baseMigration({
      entities: ENTITIES,
      wavePlan: savedPlan(['e1', 'e2'], '2026-01-02T00:00:00.000Z'),
    });
    renderPage();

    expect(await screen.findByText('orcl-prod-1')).toBeInTheDocument();

    // The agent proposes a plan, which the page picks up.
    currentMigration = {
      ...currentMigration,
      draftWavePlan: {
        waves: [
          {
            id: 'draft-1',
            name: 'AI wave A',
            order: 1,
            entityIds: ['e1'],
            status: 'planned',
          },
          {
            id: 'draft-2',
            name: 'AI wave B',
            order: 2,
            entityIds: ['e2'],
            status: 'planned',
          },
        ],
        updatedAt: '2026-01-02T01:00:00.000Z',
      },
    };

    expect(
      await screen.findByText('AI wave A', undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByText('AI wave B')).toBeInTheDocument();

    // A saved-plan change must not pull the page off the pending draft.
    currentMigration = {
      ...currentMigration,
      wavePlan: savedPlan(['e1', 'e2'], '2026-01-04T00:00:00.000Z'),
    };

    await waitFor(
      () => expect(screen.getByText('AI wave B')).toBeInTheDocument(),
      { timeout: 2500 },
    );
  });
});

describe('Plan waves page — saving', () => {
  beforeEach(() => {
    mockPlanWaves.mockClear();
  });

  it('stays on the wave plan page and confirms the save', async () => {
    const user = userEvent.setup();
    currentMigration = baseMigration({
      entities: ENTITIES,
      wavePlan: savedPlan(['e1', 'e2'], '2026-01-02T00:00:00.000Z'),
    });
    const { router } = renderPage();

    expect(await screen.findByText('orcl-prod-1')).toBeInTheDocument();

    // Rename wave 1, which makes the plan savable.
    await user.click(screen.getByRole('button', { name: 'Edit wave name' }));
    const nameInput = await screen.findByDisplayValue('Wave 1');
    await user.clear(nameInput);
    await user.type(nameInput, 'Pilot wave');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    const save = screen.getByRole('button', { name: 'Save wave plan' });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);

    await waitFor(() =>
      expect(mockPlanWaves).toHaveBeenCalledWith({
        migrationId: MIGRATION_ID,
        waves: [
          {
            id: undefined,
            name: 'Pilot wave',
            description: undefined,
            order: 1,
            entityIds: ['e1', 'e2'],
          },
        ],
      }),
    );

    expect(await screen.findByText('Wave plan saved')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(
      `/migrations/${MIGRATION_ID}/plan-waves`,
    );
    // Still showing the plan, not a navigation away from it.
    expect(screen.getByText('orcl-prod-1')).toBeInTheDocument();
  });

  it('settles back to clean after a save, following the stored plan', async () => {
    const user = userEvent.setup();
    currentMigration = baseMigration({
      entities: ENTITIES,
      wavePlan: savedPlan(['e1', 'e2'], '2026-01-02T00:00:00.000Z'),
    });
    renderPage();

    expect(await screen.findByText('orcl-prod-1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add wave' }));
    expect(await screen.findByText('Wave 2')).toBeInTheDocument();

    // The backend stores the plan and re-issues wave ids, as planWaves does.
    currentMigration = {
      ...currentMigration,
      wavePlan: {
        waves: [
          {
            id: 'wave-new-1',
            name: 'Wave 1',
            order: 1,
            entityIds: ['e1', 'e2'],
            status: 'planned',
          },
        ],
        updatedAt: '2026-01-05T00:00:00.000Z',
      },
    };
    await user.click(screen.getByRole('button', { name: 'Save wave plan' }));

    expect(await screen.findByText('Wave plan saved')).toBeInTheDocument();
    // Re-syncs onto the stored plan, so Save goes back to disabled rather than
    // staying enabled on ids the backend has replaced.
    await waitFor(
      () =>
        expect(
          screen.getByRole('button', { name: 'Save wave plan' }),
        ).toBeDisabled(),
      { timeout: 5000 },
    );
    expect(screen.queryByText('Wave 2')).toBeNull();
  });
});

describe('Plan waves page — header actions', () => {
  it('offers Migration overview instead of Cancel, as the right-most action', async () => {
    currentMigration = baseMigration({
      entities: ENTITIES,
      wavePlan: savedPlan(['e1', 'e2'], '2026-01-02T00:00:00.000Z'),
    });
    renderPage();

    expect(await screen.findByText('orcl-prod-1')).toBeInTheDocument();

    const overview = screen.getByRole('button', {
      name: 'Migration overview',
    });
    expect(overview).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();

    // Right-most: it comes after Save in document order.
    const save = screen.getByRole('button', { name: 'Save wave plan' });
    expect(
      save.compareDocumentPosition(overview) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('navigates to the migration from the Migration overview button', async () => {
    const user = userEvent.setup();
    currentMigration = baseMigration({
      entities: ENTITIES,
      wavePlan: savedPlan(['e1', 'e2'], '2026-01-02T00:00:00.000Z'),
    });
    const { router } = renderPage();

    expect(await screen.findByText('orcl-prod-1')).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Migration overview' }),
    );

    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        `/migrations/${MIGRATION_ID}`,
      ),
    );
  });
});
