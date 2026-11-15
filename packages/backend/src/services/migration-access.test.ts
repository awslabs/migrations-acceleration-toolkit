/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TRPCError } from '@trpc/server';
import {
  ALICE,
  BOB,
  MIGRATION,
  OTHER_MIGRATION,
  type TestPermissionStore,
  createTestStore,
} from './permissions/test-support.js';

/**
 * The migration-visibility rule. It had **no tests at all** before this stage,
 * which is why they are written here first: the rule is being replaced (owner-or-
 * admin → the permission model) and the behaviour changes need to be visible.
 *
 * `IS_AWS_DEPLOYMENT` is read at module load, so the module is imported fresh per
 * test with the environment stubbed.
 */
async function loadAccess(deployed: boolean) {
  vi.resetModules();
  vi.stubEnv('AWS_DEPLOYMENT', deployed ? '1' : '');
  return import('./migration-access.js');
}

const user = (username: string, groups: string[] = []) => ({
  username,
  email: `${username}@example.com`,
  userClaims: { 'cognito:groups': groups },
  isAdmin: groups.includes('mat-admins'),
});

const owned = { id: MIGRATION, createdBy: ALICE };
const ownerless = { id: MIGRATION };

let harness: TestPermissionStore;

beforeEach(() => {
  harness = createTestStore();
});

afterEach(() => {
  harness.close();
  vi.unstubAllEnvs();
});

const deps = () => ({ store: harness.store });

describe('canAccessMigration — local mode (R2)', () => {
  it('reaches every migration, owned or not', async () => {
    const { canAccessMigration } = await loadAccess(false);

    expect(canAccessMigration(owned, undefined, deps())).toBe(true);
    expect(canAccessMigration(ownerless, undefined, deps())).toBe(true);
  });
});

describe('canAccessMigration — deployed mode', () => {
  it('reaches a migration the caller owns (R3)', async () => {
    const { canAccessMigration } = await loadAccess(true);

    expect(canAccessMigration(owned, user(ALICE), deps())).toBe(true);
  });

  it('does not reach someone else’s migration', async () => {
    const { canAccessMigration } = await loadAccess(true);

    expect(canAccessMigration(owned, user(BOB), deps())).toBe(false);
  });

  it('reaches a migration a role grants view on', async () => {
    const { canAccessMigration } = await loadAccess(true);
    const reader = harness.migrationRole('Reader', ['migration:details.view']);
    harness.store.assignUserRole({ userId: BOB, roleId: reader.id });

    expect(canAccessMigration(owned, user(BOB), deps())).toBe(true);
  });

  it('does not carry a role from one migration to another', async () => {
    const { canAccessMigration } = await loadAccess(true);
    const reader = harness.migrationRole(
      'Reader',
      ['migration:details.view'],
      OTHER_MIGRATION,
    );
    harness.store.assignUserRole({ userId: BOB, roleId: reader.id });

    expect(canAccessMigration(owned, user(BOB), deps())).toBe(false);
  });

  // The D3 behaviour change: an absent owner used to mean "everyone".
  it('no longer lets everyone reach an ownerless migration (D3, O4)', async () => {
    const { canAccessMigration } = await loadAccess(true);

    expect(canAccessMigration(ownerless, user(BOB), deps())).toBe(false);
  });

  it('reaches an ownerless migration with platform:migration.viewAll (O4)', async () => {
    const { canAccessMigration } = await loadAccess(true);
    const operator = harness.systemRole('Migration Manager', [
      'platform:migration.viewAll',
    ]);
    harness.store.assignUserRole({ userId: BOB, roleId: operator.id });

    expect(canAccessMigration(ownerless, user(BOB), deps())).toBe(true);
    expect(canAccessMigration(owned, user(BOB), deps())).toBe(true);
  });

  it('reaches everything as a System Admin, including via the mat-admins group', async () => {
    const { canAccessMigration } = await loadAccess(true);
    const admin = harness.systemRole('System Admin', ['platform:*']);
    harness.store.setGroupRoleMapping({
      groupName: 'mat-admins',
      roleId: admin.id,
    });

    expect(canAccessMigration(owned, user(BOB, ['mat-admins']), deps())).toBe(
      true,
    );
    expect(
      canAccessMigration(ownerless, user(BOB, ['mat-admins']), deps()),
    ).toBe(true);
  });

  // The D1 behaviour change: no identity used to mean "local, allow everything".
  it('grants nothing to a request with no authenticated user (D1)', async () => {
    const { canAccessMigration } = await loadAccess(true);

    expect(canAccessMigration(owned, undefined, deps())).toBe(false);
    expect(canAccessMigration(ownerless, undefined, deps())).toBe(false);
  });
});

describe('canAccessMigration — internal components (§8)', () => {
  const serviceContext = (
    serviceName: string,
    token = 'test-service-token',
  ) => ({
    request: {
      headers: {
        'x-mat-service-token': token,
        'x-mat-service-name': serviceName,
      },
    },
  });

  it('lets the MCP server reach any migration through its viewAll grant', async () => {
    vi.stubEnv('MAT_SERVICE_TOKEN', 'test-service-token');
    const { canAccessMigration } = await loadAccess(true);

    const ctx = serviceContext('mcp-server');
    expect(canAccessMigration(owned, undefined, deps(), ctx)).toBe(true);
    expect(canAccessMigration(ownerless, undefined, deps(), ctx)).toBe(true);
  });

  it('gives a service without migration permissions nothing', async () => {
    vi.stubEnv('MAT_SERVICE_TOKEN', 'test-service-token');
    const { canAccessMigration } = await loadAccess(true);

    const ctx = serviceContext('chat-agent');
    expect(canAccessMigration(owned, undefined, deps(), ctx)).toBe(false);
  });

  it('rejects a guessed service token instead of treating it as anonymous', async () => {
    vi.stubEnv('MAT_SERVICE_TOKEN', 'test-service-token');
    const { canAccessMigration } = await loadAccess(true);

    const ctx = serviceContext('mcp-server', 'guessed');
    expect(() => canAccessMigration(owned, undefined, deps(), ctx)).toThrow(
      'Invalid service token',
    );
  });
});

describe('assertMigrationAccess', () => {
  it('says NOT_FOUND rather than FORBIDDEN, so a real id is not confirmed', async () => {
    const { assertMigrationAccess } = await loadAccess(true);

    let error: TRPCError | undefined;
    try {
      assertMigrationAccess(owned, user(BOB), deps());
    } catch (err) {
      error = err as TRPCError;
    }

    expect(error?.code).toBe('NOT_FOUND');
    expect(error?.message).toContain(MIGRATION);
  });

  it('passes silently for a caller who may reach it', async () => {
    const { assertMigrationAccess } = await loadAccess(true);

    expect(() =>
      assertMigrationAccess(owned, user(ALICE), deps()),
    ).not.toThrow();
  });
});

describe('accessibleMigrationIds', () => {
  const migrations = [
    { id: MIGRATION, createdBy: ALICE },
    { id: OTHER_MIGRATION, createdBy: BOB },
    { id: 'mig-3' },
  ];

  it('is "all" in local mode', async () => {
    const { accessibleMigrationIds } = await loadAccess(false);

    expect(accessibleMigrationIds(migrations, undefined, deps())).toBe('all');
  });

  it('is "all" for an operator with viewAll', async () => {
    const { accessibleMigrationIds } = await loadAccess(true);
    const operator = harness.systemRole('Migration Manager', [
      'platform:migration.viewAll',
    ]);
    harness.store.assignUserRole({ userId: ALICE, roleId: operator.id });

    expect(accessibleMigrationIds(migrations, user(ALICE), deps())).toBe('all');
  });

  it('is the caller’s own migrations plus those they hold a role in', async () => {
    const { accessibleMigrationIds } = await loadAccess(true);
    const reader = harness.migrationRole(
      'Reader',
      ['migration:details.view'],
      OTHER_MIGRATION,
    );
    harness.store.assignUserRole({ userId: ALICE, roleId: reader.id });

    expect(
      accessibleMigrationIds(migrations, user(ALICE), deps()),
    ).toStrictEqual(new Set([MIGRATION, OTHER_MIGRATION]));
  });

  it('excludes ownerless migrations from a plain user (O4)', async () => {
    const { accessibleMigrationIds } = await loadAccess(true);

    expect(
      accessibleMigrationIds(migrations, user(ALICE), deps()),
    ).toStrictEqual(new Set([MIGRATION]));
  });

  it('is empty for a deployed request with no identity (D1)', async () => {
    const { accessibleMigrationIds } = await loadAccess(true);

    expect(accessibleMigrationIds(migrations, undefined, deps())).toStrictEqual(
      new Set(),
    );
  });
});

describe('canViewAllMigrations', () => {
  it('is the operator fast path, and false for a plain member', async () => {
    const { canViewAllMigrations } = await loadAccess(true);
    const reader = harness.migrationRole('Reader', ['migration:details.view']);
    harness.store.assignUserRole({ userId: BOB, roleId: reader.id });

    expect(canViewAllMigrations(user(BOB), deps())).toBe(false);

    const operator = harness.systemRole('Ops', ['platform:migration.viewAll']);
    harness.store.assignUserRole({ userId: ALICE, roleId: operator.id });
    expect(canViewAllMigrations(user(ALICE), deps())).toBe(true);
  });

  it('is true in local mode and false with no identity in a deployment', async () => {
    const local = await loadAccess(false);
    expect(local.canViewAllMigrations(undefined, deps())).toBe(true);

    const deployed = await loadAccess(true);
    expect(deployed.canViewAllMigrations(undefined, deps())).toBe(false);
  });
});

describe('isAccessibleId', () => {
  it('waves through unrestricted callers and unknown ids', async () => {
    const { isAccessibleId } = await loadAccess(true);

    expect(isAccessibleId(MIGRATION, 'all')).toBe(true);
    expect(isAccessibleId(undefined, new Set())).toBe(true);
    // A row pointing at a migration that no longer exists cannot be attributed
    // to anyone, so it is not treated as somebody else's.
    expect(isAccessibleId('gone', new Set(), new Set([MIGRATION]))).toBe(true);
    expect(isAccessibleId(MIGRATION, new Set(), new Set([MIGRATION]))).toBe(
      false,
    );
  });
});
