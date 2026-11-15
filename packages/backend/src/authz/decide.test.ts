/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TRPCError } from '@trpc/server';
import { ensureSystemRoles } from './seed.js';
import { USERS_BASELINE_PERMISSIONS, USERS_TEMPLATE_KEY } from './catalogue.js';
import { matches } from './match.js';
import {
  ALICE,
  BOB,
  MIGRATION,
  OTHER_MIGRATION,
  type TestPermissionStore,
  createTestStore,
} from '../services/permissions/test-support.js';

/**
 * `IS_AWS_DEPLOYMENT` and the service token are captured at module load, so the
 * module under test is imported fresh per test with the environment stubbed —
 * the pattern `services/engine-data-dir.test.ts` established.
 */
async function loadDecide(
  env: {
    deployed?: boolean;
    serviceToken?: string;
  } = {},
) {
  vi.resetModules();
  vi.stubEnv('AWS_DEPLOYMENT', env.deployed ? '1' : '');
  vi.stubEnv('MAT_SERVICE_TOKEN', env.serviceToken ?? 'test-service-token');
  return import('./decide.js');
}

const OIDC_HEADERS = {
  'x-amzn-oidc-accesstoken': 'header.payload.footer',
  'x-amzn-oidc-data': 'header.payload.footer',
};

const userCtx = (username = ALICE, groups: string[] = []) => ({
  request: { headers: { ...OIDC_HEADERS } },
  authenticatedUser: {
    username,
    email: `${username}@example.com`,
    userClaims: { sub: `sub-${username}`, 'cognito:groups': groups },
  },
});

function captureError(run: () => void): TRPCError | undefined {
  try {
    run();
    return undefined;
  } catch (err) {
    return err as TRPCError;
  }
}

let harness: TestPermissionStore;

beforeEach(() => {
  harness = createTestStore();
});

afterEach(() => {
  harness.close();
  vi.unstubAllEnvs();
});

describe('resolvePrincipal — local mode (R2)', () => {
  it('is local when AWS_DEPLOYMENT is unset, even with OIDC headers present', async () => {
    const { resolvePrincipal } = await loadDecide({ deployed: false });

    // Local mode is decided by the environment, never by what a request carries:
    // otherwise a local install could be talked into a user identity by headers.
    expect(resolvePrincipal(userCtx())).toStrictEqual({ mode: 'local' });
  });

  it('is local for a request with nothing on it at all', async () => {
    const { resolvePrincipal } = await loadDecide({ deployed: false });

    expect(resolvePrincipal({})).toStrictEqual({ mode: 'local' });
  });
});

describe('resolvePrincipal — deployed mode', () => {
  it('resolves an authenticated user, with sub and groups', async () => {
    const { resolvePrincipal } = await loadDecide({ deployed: true });

    expect(resolvePrincipal(userCtx(ALICE, ['mat-admins']))).toStrictEqual({
      mode: 'user',
      userId: ALICE,
      email: 'alice@example.com',
      sub: 'sub-alice',
      groups: ['mat-admins'],
    });
  });

  it('parses the bracketed string form of cognito:groups', async () => {
    const { resolvePrincipal } = await loadDecide({ deployed: true });

    const principal = resolvePrincipal({
      authenticatedUser: {
        username: ALICE,
        userClaims: { 'cognito:groups': '[mat-admins mat-readers]' },
      },
    });

    expect(principal).toMatchObject({ groups: ['mat-admins', 'mat-readers'] });
  });

  // The D1 regression test: today this case is silently treated as the local
  // user and allowed everything.
  it('is UNAUTHORIZED when the request carries no identity', async () => {
    const { resolvePrincipal } = await loadDecide({ deployed: true });

    const error = captureError(() =>
      resolvePrincipal({ request: { headers: {} } }),
    );

    expect(error?.code).toBe('UNAUTHORIZED');
  });

  it('resolves a valid service token to the component it names', async () => {
    const { resolvePrincipal } = await loadDecide({
      deployed: true,
      serviceToken: 'shared-secret',
    });

    expect(
      resolvePrincipal({
        request: {
          headers: {
            'x-mat-service-token': 'shared-secret',
            'x-mat-service-name': 'mcp-server',
          },
        },
      }),
    ).toStrictEqual({ mode: 'service', serviceId: 'mcp-server' });
  });

  it('rejects an invalid service token rather than falling through to no identity', async () => {
    const { resolvePrincipal } = await loadDecide({
      deployed: true,
      serviceToken: 'shared-secret',
    });

    const error = captureError(() =>
      resolvePrincipal({
        request: { headers: { 'x-mat-service-token': 'guessed' } },
      }),
    );

    expect(error?.code).toBe('UNAUTHORIZED');
  });

  it('treats an unknown component name as the empty service, not a wider one', async () => {
    const { resolvePrincipal } = await loadDecide({
      deployed: true,
      serviceToken: 'shared-secret',
    });

    expect(
      resolvePrincipal({
        request: {
          headers: {
            'x-mat-service-token': 'shared-secret',
            'x-mat-service-name': 'something-new',
          },
        },
      }),
    ).toStrictEqual({ mode: 'service', serviceId: 'unknown-service' });
  });

  it('prefers the service token over any user claims on the same request', async () => {
    const { resolvePrincipal } = await loadDecide({
      deployed: true,
      serviceToken: 'shared-secret',
    });

    expect(
      resolvePrincipal({
        ...userCtx(),
        request: {
          headers: {
            ...OIDC_HEADERS,
            'x-mat-service-token': 'shared-secret',
            'x-mat-service-name': 'chat-agent',
          },
        },
      }),
    ).toStrictEqual({ mode: 'service', serviceId: 'chat-agent' });
  });
});

describe('effectivePermissions', () => {
  const noOwner = async () => undefined;

  it('gives local mode the super-user wildcards (R2)', async () => {
    const { effectivePermissions } = await loadDecide({ deployed: false });

    expect(
      await effectivePermissions({ mode: 'local' }, MIGRATION, {
        store: harness.store,
        migrationOwner: noOwner,
      }),
    ).toStrictEqual(new Set(['platform:*', 'migration:*']));
  });

  it('gives a service its fixed set and nothing else', async () => {
    const { effectivePermissions } = await loadDecide({ deployed: true });

    const mcp = await effectivePermissions(
      { mode: 'service', serviceId: 'mcp-server' },
      MIGRATION,
      { store: harness.store, migrationOwner: noOwner },
    );
    expect(mcp.has('migration:note.write')).toBe(true);
    expect(mcp.has('platform:engine.start')).toBe(false);

    const unknown = await effectivePermissions(
      { mode: 'service', serviceId: 'unknown-service' },
      MIGRATION,
      { store: harness.store, migrationOwner: noOwner },
    );
    expect(unknown.size).toBe(0);
  });

  it('is empty for a user with no roles', async () => {
    const { effectivePermissions } = await loadDecide({ deployed: true });

    expect(
      await effectivePermissions(
        { mode: 'user', userId: ALICE, groups: [] },
        MIGRATION,
        { store: harness.store, migrationOwner: noOwner },
      ),
    ).toStrictEqual(new Set());
  });

  it('gives every authenticated user the Users role, with no assignment', async () => {
    // Requirement 1: an authenticated user *always* holds it. There is no `user_roles`
    // row and none is wanted — the resolver unions it in by template key, so this is
    // true for a user nobody has ever heard of.
    ensureSystemRoles(harness.store);
    const { effectivePermissions } = await loadDecide({ deployed: true });

    const granted = await effectivePermissions(
      { mode: 'user', userId: 'never-seen-before', groups: [] },
      MIGRATION,
      { store: harness.store, migrationOwner: noOwner },
    );

    expect([...granted].sort()).toStrictEqual(
      [...USERS_BASELINE_PERMISSIONS].sort(),
    );
    expect(
      harness.store.listUserRoles({ userId: 'never-seen-before' }),
    ).toEqual([]);
  });

  it('lets that floor create a migration and read workflows, and no more', async () => {
    ensureSystemRoles(harness.store);
    const { effectivePermissions } = await loadDecide({ deployed: true });

    const granted = await effectivePermissions(
      { mode: 'user', userId: BOB, groups: [] },
      MIGRATION,
      { store: harness.store, migrationOwner: noOwner },
    );

    expect(matches(granted, 'platform:migration.create')).toBe(true);
    expect(matches(granted, 'platform:migration.start')).toBe(true);
    expect(matches(granted, 'platform:workflow.choose')).toBe(true);
    // Not the administration surfaces, and not a way into anyone else's migration.
    expect(matches(granted, 'platform:migration.viewAll')).toBe(false);
    expect(matches(granted, 'platform:workflow.view')).toBe(false);
    expect(matches(granted, 'migration:details.view')).toBe(false);
  });

  it('passes an operator’s addition to the Users role on to everyone', async () => {
    // Requirement 4: the role is a floor an operator may build on, and because
    // membership is universal the addition reaches every user at once.
    ensureSystemRoles(harness.store);
    const users = harness.store.findRoleByTemplate({
      scope: 'system',
      templateKey: USERS_TEMPLATE_KEY,
    });
    harness.store.setRolePermissions(users!.id, [
      ...USERS_BASELINE_PERMISSIONS,
      'platform:engine.view',
    ]);
    const { effectivePermissions } = await loadDecide({ deployed: true });

    const granted = await effectivePermissions(
      { mode: 'user', userId: ALICE, groups: [] },
      MIGRATION,
      { store: harness.store, migrationOwner: noOwner },
    );

    expect(matches(granted, 'platform:engine.view')).toBe(true);
  });

  it('does not give the Users floor to a service principal', async () => {
    // A service holds exactly its declared set (§8): it is not a person who signed in,
    // and widening it silently would undo the narrowing that set exists for.
    ensureSystemRoles(harness.store);
    const { effectivePermissions } = await loadDecide({ deployed: true });

    const granted = await effectivePermissions(
      { mode: 'service', serviceId: 'unknown-service' },
      MIGRATION,
      { store: harness.store, migrationOwner: noOwner },
    );

    expect(granted.size).toBe(0);
  });

  it('unions the grants of every role held (R3)', async () => {
    const { effectivePermissions } = await loadDecide({ deployed: true });
    const ops = harness.systemRole('Ops', ['platform:engine.view']);
    const reader = harness.migrationRole('Reader', ['migration:details.view']);
    const noter = harness.migrationRole('Noter', ['migration:note.write']);
    for (const role of [ops, reader, noter]) {
      harness.store.assignUserRole({ userId: ALICE, roleId: role.id });
    }

    expect(
      await effectivePermissions(
        { mode: 'user', userId: ALICE, groups: [] },
        MIGRATION,
        { store: harness.store, migrationOwner: noOwner },
      ),
    ).toStrictEqual(
      new Set([
        'platform:engine.view',
        'migration:details.view',
        'migration:note.write',
      ]),
    );
  });

  it('leaves another migration’s roles out', async () => {
    const { effectivePermissions } = await loadDecide({ deployed: true });
    const there = harness.migrationRole(
      'Reader',
      ['migration:details.view'],
      OTHER_MIGRATION,
    );
    harness.store.assignUserRole({ userId: ALICE, roleId: there.id });

    expect(
      await effectivePermissions(
        { mode: 'user', userId: ALICE, groups: [] },
        MIGRATION,
        { store: harness.store, migrationOwner: noOwner },
      ),
    ).toStrictEqual(new Set());
  });

  it('gives the owner migration:* even with no role at all (R3)', async () => {
    const { effectivePermissions } = await loadDecide({ deployed: true });

    const permissions = await effectivePermissions(
      { mode: 'user', userId: ALICE, groups: [] },
      MIGRATION,
      { store: harness.store, migrationOwner: async () => ALICE },
    );

    expect(permissions.has('migration:*')).toBe(true);
  });

  it('does not give ownership of one migration to the owner of another', async () => {
    const { effectivePermissions } = await loadDecide({ deployed: true });

    const permissions = await effectivePermissions(
      { mode: 'user', userId: BOB, groups: [] },
      MIGRATION,
      { store: harness.store, migrationOwner: async () => ALICE },
    );

    expect(permissions.has('migration:*')).toBe(false);
  });

  it('treats an ownerless migration as owned by nobody (D3, decision O4)', async () => {
    const { effectivePermissions } = await loadDecide({ deployed: true });

    // Absent createdBy used to mean "allow". It now grants nothing; only
    // platform:migration.viewAll holders reach such a migration.
    const permissions = await effectivePermissions(
      { mode: 'user', userId: ALICE, groups: [] },
      MIGRATION,
      { store: harness.store, migrationOwner: noOwner },
    );

    expect(permissions).toStrictEqual(new Set());
  });

  it('makes platform:* imply migration:* (R4)', async () => {
    const { effectivePermissions } = await loadDecide({ deployed: true });
    const admin = harness.systemRole('System Admin', ['platform:*']);
    harness.store.assignUserRole({ userId: ALICE, roleId: admin.id });

    const permissions = await effectivePermissions(
      { mode: 'user', userId: ALICE, groups: [] },
      MIGRATION,
      { store: harness.store, migrationOwner: noOwner },
    );

    expect(permissions.has('platform:*')).toBe(true);
    expect(permissions.has('migration:*')).toBe(true);
  });

  it('confers a system role through a Cognito group (R8)', async () => {
    const { effectivePermissions } = await loadDecide({ deployed: true });
    const admin = harness.systemRole('System Admin', ['platform:*']);
    harness.store.setGroupRoleMapping({
      groupName: 'mat-admins',
      roleId: admin.id,
    });

    const permissions = await effectivePermissions(
      { mode: 'user', userId: ALICE, groups: ['mat-admins'] },
      undefined,
      { store: harness.store, migrationOwner: noOwner },
    );

    expect(permissions.has('platform:*')).toBe(true);
  });

  it('returns only global permissions when no migration is named', async () => {
    const { effectivePermissions } = await loadDecide({ deployed: true });
    const ops = harness.systemRole('Ops', ['platform:engine.view']);
    const reader = harness.migrationRole('Reader', ['migration:details.view']);
    harness.store.assignUserRole({ userId: ALICE, roleId: ops.id });
    harness.store.assignUserRole({ userId: ALICE, roleId: reader.id });

    expect(
      await effectivePermissions(
        { mode: 'user', userId: ALICE, groups: [] },
        undefined,
        { store: harness.store, migrationOwner: noOwner },
      ),
    ).toStrictEqual(new Set(['platform:engine.view']));
  });
});

describe('principalFromUser — a deployed caller with no identity', () => {
  /**
   * The guard helpers (`migration-access.ts`, `visibility.ts`, the resource and
   * task-definition reads) take a `User | undefined` rather than a request, so they
   * cannot throw `UNAUTHORIZED` the way `resolvePrincipal` does — they have to be
   * handed a principal that holds nothing.
   *
   * This was the D1 hole the Users role briefly re-opened: the anonymous principal
   * used to be `{ mode: 'user', userId: '' }`, and the Users role is held by every
   * *user* whatever their id, so "nobody" quietly acquired the floor. Caught in
   * review of !417; these cases are here so it cannot come back silently.
   */
  const noOwner = async () => undefined;

  it('is its own mode, not a user with an empty id', async () => {
    const { principalFromUser } = await loadDecide({ deployed: true });

    expect(principalFromUser(undefined)).toStrictEqual({ mode: 'anonymous' });
    expect(principalFromUser({ username: '' })).toStrictEqual({
      mode: 'anonymous',
    });
  });

  it('holds nothing globally, even with the Users role seeded', async () => {
    ensureSystemRoles(harness.store);
    const { globalPermissions, principalFromUser } = await loadDecide({
      deployed: true,
    });

    const granted = globalPermissions(principalFromUser(undefined), {
      store: harness.store,
    });

    expect(granted).toStrictEqual(new Set());
    // Named explicitly: this is the one that would let nobody create a migration.
    expect(matches(granted, 'platform:migration.create')).toBe(false);
    expect(matches(granted, 'platform:workflow.choose')).toBe(false);
  });

  it('holds nothing inside a migration either, owner or not', async () => {
    ensureSystemRoles(harness.store);
    const { effectivePermissions, principalFromUser } = await loadDecide({
      deployed: true,
    });
    const anonymous = principalFromUser(undefined);

    expect(
      await effectivePermissions(anonymous, MIGRATION, {
        store: harness.store,
        migrationOwner: noOwner,
      }),
    ).toStrictEqual(new Set());

    // Ownership is a grant (R3) keyed on the creator's id; an empty id must not
    // match a migration created by an empty id either.
    expect(
      await effectivePermissions(anonymous, MIGRATION, {
        store: harness.store,
        migrationOwner: async () => '',
      }),
    ).toStrictEqual(new Set());
  });

  it('still becomes a real user principal when there is a username', async () => {
    const { principalFromUser } = await loadDecide({ deployed: true });

    expect(principalFromUser({ username: ALICE })).toMatchObject({
      mode: 'user',
      userId: ALICE,
    });
  });
});

describe('effectivePermissionsForRequest', () => {
  it('computes once per request per migration scope (the D6 guard)', async () => {
    const { effectivePermissionsForRequest } = await loadDecide({
      deployed: true,
    });
    const ctx = userCtx();
    const principal = { mode: 'user' as const, userId: ALICE, groups: [] };
    const migrationOwner = vi.fn(async () => undefined);
    const overrides = { store: harness.store, migrationOwner };

    await effectivePermissionsForRequest(ctx, principal, MIGRATION, overrides);
    await effectivePermissionsForRequest(ctx, principal, MIGRATION, overrides);

    expect(migrationOwner).toHaveBeenCalledTimes(1);

    // A second migration in the same request is a different scope, so it is
    // resolved on its own rather than reusing the first answer.
    await effectivePermissionsForRequest(
      ctx,
      principal,
      OTHER_MIGRATION,
      overrides,
    );
    expect(migrationOwner).toHaveBeenCalledTimes(2);
  });

  it('does not share a memo between requests', async () => {
    const { effectivePermissionsForRequest } = await loadDecide({
      deployed: true,
    });
    const principal = { mode: 'user' as const, userId: ALICE, groups: [] };
    const migrationOwner = vi.fn(async () => undefined);
    const overrides = { store: harness.store, migrationOwner };

    await effectivePermissionsForRequest(
      userCtx(),
      principal,
      MIGRATION,
      overrides,
    );
    await effectivePermissionsForRequest(
      userCtx(),
      principal,
      MIGRATION,
      overrides,
    );

    expect(migrationOwner).toHaveBeenCalledTimes(2);
  });
});

describe('rememberUser', () => {
  it('records an authenticated user in the directory', async () => {
    const { rememberUser } = await loadDecide({ deployed: true });

    rememberUser(
      {
        mode: 'user',
        userId: ALICE,
        email: 'alice@example.com',
        sub: 'sub-alice',
        groups: [],
      },
      { store: harness.store },
    );

    expect(harness.store.getUser(ALICE)).toMatchObject({
      user_id: ALICE,
      email: 'alice@example.com',
      sub: 'sub-alice',
    });
  });

  it('records nothing for local or service principals', async () => {
    const { rememberUser } = await loadDecide({ deployed: true });

    rememberUser({ mode: 'local' }, { store: harness.store });
    rememberUser(
      { mode: 'service', serviceId: 'mcp-server' },
      { store: harness.store },
    );

    expect(harness.store.listUsers()).toStrictEqual([]);
  });

  it('never throws when the directory write fails', async () => {
    const { rememberUser } = await loadDecide({ deployed: true });
    harness.close(); // Writing to a closed database throws.

    expect(() =>
      rememberUser(
        { mode: 'user', userId: ALICE, groups: [] },
        { store: harness.store },
      ),
    ).not.toThrow();

    harness = createTestStore(); // afterEach closes this one.
  });
});

describe('systemRoleNames', () => {
  it('lists roles held directly and via a group, de-duplicated and sorted', async () => {
    const { systemRoleNames } = await loadDecide({ deployed: true });
    const admin = harness.systemRole('System Admin', ['platform:*']);
    const ops = harness.systemRole('Ops', ['platform:engine.view']);
    harness.store.assignUserRole({ userId: ALICE, roleId: ops.id });
    harness.store.assignUserRole({ userId: ALICE, roleId: admin.id });
    harness.store.setGroupRoleMapping({
      groupName: 'mat-admins',
      roleId: admin.id,
    });

    expect(
      systemRoleNames(
        { mode: 'user', userId: ALICE, groups: ['mat-admins'] },
        { store: harness.store },
      ),
    ).toStrictEqual(['Ops', 'System Admin']);
  });

  it('excludes migration roles, which are not system roles', async () => {
    const { systemRoleNames } = await loadDecide({ deployed: true });
    const reader = harness.migrationRole('Reader', ['migration:details.view']);
    harness.store.assignUserRole({ userId: ALICE, roleId: reader.id });

    expect(
      systemRoleNames(
        { mode: 'user', userId: ALICE, groups: [] },
        { store: harness.store },
      ),
    ).toStrictEqual([]);
  });

  it('is empty for local and service principals', async () => {
    const { systemRoleNames } = await loadDecide({ deployed: true });

    expect(
      systemRoleNames({ mode: 'local' }, { store: harness.store }),
    ).toStrictEqual([]);
    expect(
      systemRoleNames(
        { mode: 'service', serviceId: 'mcp-server' },
        { store: harness.store },
      ),
    ).toStrictEqual([]);
  });
});
