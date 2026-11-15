/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Migration } from '../schema/migrations.js';
import {
  ALICE,
  BOB,
  MIGRATION,
  OTHER_MIGRATION,
  type TestPermissionStore,
  createTestStore,
} from '../services/permissions/test-support.js';

/**
 * `IS_AWS_DEPLOYMENT` is read at module load, so the module under test is imported
 * fresh per test with the environment stubbed.
 */
async function loadVisibility(deployed = true) {
  vi.resetModules();
  vi.stubEnv('AWS_DEPLOYMENT', deployed ? '1' : '');
  return import('./visibility.js');
}

const user = (username: string, groups: string[] = []) => ({
  username,
  email: `${username}@example.com`,
  userClaims: { 'cognito:groups': groups },
  isAdmin: false,
});

const migration = (
  id: string,
  createdBy?: string,
  executions: { assessment?: string; waves?: string[] } = {},
): Migration =>
  ({
    id,
    name: id,
    createdBy,
    status: 'running',
    phase: 'assessment',
    workflowId: 'wf',
    workflowVersion: '1.0.0',
    entities: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    assessmentExecutionId: executions.assessment,
    wavePlan: executions.waves
      ? {
          waves: executions.waves.map((executionId, index) => ({
            id: `wave-${index}`,
            name: `Wave ${index}`,
            order: index,
            entityIds: [],
            status: 'planned',
            executionId,
          })),
        }
      : undefined,
  }) as Migration;

const MIGRATIONS: Migration[] = [
  migration(MIGRATION, ALICE, { assessment: 'exec-a', waves: ['exec-a-wave'] }),
  migration(OTHER_MIGRATION, BOB, { assessment: 'exec-b' }),
  migration('mig-legacy', undefined, { assessment: 'exec-legacy' }),
];

let harness: TestPermissionStore;

beforeEach(() => {
  harness = createTestStore();
});

afterEach(() => {
  harness.close();
  vi.unstubAllEnvs();
});

const deps = (migrations: Migration[] = MIGRATIONS) => ({
  store: harness.store,
  listMigrations: async () => migrations,
});

describe('migrationVisibility (R10, §7.1)', () => {
  it('is "all" in local mode', async () => {
    const { migrationVisibility } = await loadVisibility(false);

    expect(
      (await migrationVisibility(undefined, undefined, deps())).visible,
    ).toBe('all');
  });

  it('is "all" for an operator with viewAll, without reading migrations', async () => {
    const { migrationVisibility } = await loadVisibility();
    const operator = harness.systemRole('Ops', ['platform:migration.viewAll']);
    harness.store.assignUserRole({ userId: ALICE, roleId: operator.id });
    const listMigrations = vi.fn(async () => MIGRATIONS);

    const result = await migrationVisibility(user(ALICE), undefined, {
      store: harness.store,
      listMigrations,
    });

    expect(result.visible).toBe('all');
    // The fast path exists so an operator's list does not pay for the scan.
    expect(listMigrations).not.toHaveBeenCalled();
  });

  it('includes the migrations a caller owns (R3)', async () => {
    const { migrationVisibility } = await loadVisibility();

    const { visible } = await migrationVisibility(
      user(ALICE),
      undefined,
      deps(),
    );

    expect(visible).toStrictEqual(new Set([MIGRATION]));
  });

  it('includes migrations a role grants view on, found by indexed query', async () => {
    const { migrationVisibility } = await loadVisibility();
    const reader = harness.migrationRole(
      'Reader',
      ['migration:details.view'],
      OTHER_MIGRATION,
    );
    harness.store.assignUserRole({ userId: ALICE, roleId: reader.id });

    const { visible } = await migrationVisibility(
      user(ALICE),
      undefined,
      deps(),
    );

    expect(visible).toStrictEqual(new Set([MIGRATION, OTHER_MIGRATION]));
  });

  it('keeps the owner visible even when their role assignment is gone (R3)', async () => {
    const { migrationVisibility } = await loadVisibility();
    // No user_roles row at all — the indexed half finds nothing, and ownership
    // from the record is what makes it visible.
    expect(harness.count('user_roles')).toBe(0);

    const { visible } = await migrationVisibility(
      user(ALICE),
      undefined,
      deps(),
    );

    expect(visible).toStrictEqual(new Set([MIGRATION]));
  });

  it('excludes ownerless legacy migrations from a plain user (D3, O4)', async () => {
    const { migrationVisibility } = await loadVisibility();

    const { visible } = await migrationVisibility(user(BOB), undefined, deps());

    expect(visible).toStrictEqual(new Set([OTHER_MIGRATION]));
  });

  it('is empty for a deployed request with no identity (D1)', async () => {
    const { migrationVisibility } = await loadVisibility();

    const { visible } = await migrationVisibility(undefined, undefined, deps());

    expect(visible).toStrictEqual(new Set());
  });

  it('is "all" for the MCP server presenting the service token (§8)', async () => {
    vi.stubEnv('MAT_SERVICE_TOKEN', 'test-service-token');
    const { migrationVisibility } = await loadVisibility();
    const ctx = {
      request: {
        headers: {
          'x-mat-service-token': 'test-service-token',
          'x-mat-service-name': 'mcp-server',
        },
      },
    };

    const { visible } = await migrationVisibility(undefined, ctx, deps());

    expect(visible).toBe('all');
  });

  it('gives a service without viewAll nothing, not everything', async () => {
    vi.stubEnv('MAT_SERVICE_TOKEN', 'test-service-token');
    const { migrationVisibility } = await loadVisibility();
    const ctx = {
      request: {
        headers: {
          'x-mat-service-token': 'test-service-token',
          'x-mat-service-name': 'chat-agent',
        },
      },
    };

    const { visible } = await migrationVisibility(undefined, ctx, deps());

    expect(visible).toStrictEqual(new Set());
  });

  it('rejects a guessed service token instead of treating it as anonymous', async () => {
    vi.stubEnv('MAT_SERVICE_TOKEN', 'test-service-token');
    const { migrationVisibility } = await loadVisibility();
    const ctx = {
      request: { headers: { 'x-mat-service-token': 'guessed' } },
    };

    await expect(
      migrationVisibility(undefined, ctx, deps()),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('reports every id that exists, so deleted references can be told apart', async () => {
    const { migrationVisibility, isVisible } = await loadVisibility();

    const visibility = await migrationVisibility(
      user(ALICE),
      undefined,
      deps(),
    );

    expect(visibility.knownIds).toStrictEqual(
      new Set([MIGRATION, OTHER_MIGRATION, 'mig-legacy']),
    );
    // A row pointing at a migration that no longer exists cannot be attributed to
    // anyone, so it stays visible rather than being treated as someone else's.
    expect(isVisible('deleted-migration', visibility)).toBe(true);
    expect(isVisible(OTHER_MIGRATION, visibility)).toBe(false);
    expect(isVisible(MIGRATION, visibility)).toBe(true);
    expect(isVisible(undefined, visibility)).toBe(true);
  });
});

describe('the per-request memo (defect D6)', () => {
  it('computes once per request, however many callers ask', async () => {
    const { migrationVisibility } = await loadVisibility();
    const listMigrations = vi.fn(async () => MIGRATIONS);
    const spy = vi.spyOn(harness.store, 'migrationIdsWithPermission');
    const ctx = {};

    await migrationVisibility(user(ALICE), ctx, {
      store: harness.store,
      listMigrations,
    });
    await migrationVisibility(user(ALICE), ctx, {
      store: harness.store,
      listMigrations,
    });
    await migrationVisibility(user(ALICE), ctx, {
      store: harness.store,
      listMigrations,
    });

    // This is the regression guard for D6: a per-request middleware plus several
    // guards must not multiply the directory read or the role query.
    expect(listMigrations).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('does not share an answer between requests', async () => {
    const { migrationVisibility } = await loadVisibility();
    const listMigrations = vi.fn(async () => MIGRATIONS);

    await migrationVisibility(
      user(ALICE),
      {},
      {
        store: harness.store,
        listMigrations,
      },
    );
    await migrationVisibility(
      user(ALICE),
      {},
      {
        store: harness.store,
        listMigrations,
      },
    );

    expect(listMigrations).toHaveBeenCalledTimes(2);
  });
});

describe('visibleExecutionIds (§7.2)', () => {
  it('is "all" for an unrestricted caller', async () => {
    const { visibleExecutionIds } = await loadVisibility(false);

    expect(await visibleExecutionIds(undefined, undefined, deps())).toBe('all');
  });

  it('covers the assessment run and every wave of a visible migration', async () => {
    const { visibleExecutionIds } = await loadVisibility();

    expect(
      await visibleExecutionIds(user(ALICE), undefined, deps()),
    ).toStrictEqual(new Set(['exec-a', 'exec-a-wave']));
  });

  it('excludes the executions of migrations the caller cannot see', async () => {
    const { visibleExecutionIds } = await loadVisibility();

    const ids = await visibleExecutionIds(user(BOB), undefined, deps());

    expect(ids).toStrictEqual(new Set(['exec-b']));
    expect((ids as Set<string>).has('exec-a')).toBe(false);
    expect((ids as Set<string>).has('exec-legacy')).toBe(false);
  });

  it('is an empty set — not "all" — when the caller sees nothing', async () => {
    const { visibleExecutionIds } = await loadVisibility();

    // The distinction the read paths depend on: empty means no rows, not no filter.
    expect(
      await visibleExecutionIds(user('nobody@example.com'), undefined, deps()),
    ).toStrictEqual(new Set());
  });

  it('reuses the request memo rather than re-reading', async () => {
    const { migrationVisibility, visibleExecutionIds } = await loadVisibility();
    const listMigrations = vi.fn(async () => MIGRATIONS);
    const ctx = {};

    await migrationVisibility(user(ALICE), ctx, {
      store: harness.store,
      listMigrations,
    });
    await visibleExecutionIds(user(ALICE), ctx, {
      store: harness.store,
      listMigrations,
    });

    expect(listMigrations).toHaveBeenCalledTimes(1);
  });
});
