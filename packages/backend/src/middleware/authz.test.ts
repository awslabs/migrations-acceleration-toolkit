/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TRPCError } from '@trpc/server';
import { MIGRATION_DETAILS_VIEW } from '../authz/catalogue.js';
import {
  ALICE,
  BOB,
  MIGRATION,
  OTHER_MIGRATION,
  type TestPermissionStore,
  createTestStore,
} from '../services/permissions/test-support.js';

/**
 * `IS_AWS_DEPLOYMENT` is captured at module load, so the modules under test are
 * imported fresh per test with the environment stubbed — the pattern
 * `services/engine-data-dir.test.ts` established.
 *
 * The router under test mirrors **real procedure paths**, so the assertions run
 * against the real `POLICY` table rather than a fixture of it: if an entry there
 * is wrong, these tests fail.
 */
async function loadHarness(env: { deployed: boolean }) {
  vi.resetModules();
  vi.stubEnv('AWS_DEPLOYMENT', env.deployed ? '1' : '');
  vi.stubEnv('MAT_SERVICE_TOKEN', 'test-service-token');

  const { initTRPC } = await import('@trpc/server');
  const { createAuthzPlugin } = await import('./authz.js');
  return { initTRPC, createAuthzPlugin };
}

interface CallerOptions {
  deployed: boolean;
  mode?: 'off' | 'audit' | 'enforce';
  /** Cognito username; omit for a request with no identity. */
  user?: string;
  groups?: string[];
  store: TestPermissionStore;
  /** Who owns every migration in this test, if anyone (R3). */
  owner?: string;
  /** The migration an execution id resolves to, if any. */
  executionMigrationId?: string;
  /** The engine task a work item resolves to, if any. */
  itemTask?: { taskName: string; migrationId?: string };
  /**
   * Whether the migration the request names exists. Defaults to `true`: these
   * tests are about what a caller's roles allow in a migration that is there, so
   * the existence lookup must not be what decides them. Set `false` to exercise an
   * id that names no migration.
   */
  migrationExists?: boolean;
}

/**
 * The fake router's caller. Every leaf is a stub that takes whatever input the
 * test sends, or none, and resolves to `'ok'`, so the type says that rather
 * than borrowing the real procedures' signatures.
 */
type StubCaller = {
  [path: string]: StubCaller;
} & ((input?: unknown) => Promise<unknown>);

/**
 * A router whose paths are real policy paths, each resolving to `'ok'`, driven
 * through a caller so the plugin runs exactly as it does in production.
 */
async function makeCaller(options: CallerOptions): Promise<StubCaller> {
  const { initTRPC, createAuthzPlugin } = await loadHarness({
    deployed: options.deployed,
  });

  const t = initTRPC.context<Record<string, unknown>>().create();
  const procedure = t.procedure.concat(
    createAuthzPlugin({
      mode: options.mode ?? 'enforce',
      deps: {
        store: options.store.store,
        migrationOwner: async () => options.owner,
      },
      scope: {
        migrationExists: async () => options.migrationExists ?? true,
        migrationIdForExecution: async () => options.executionMigrationId,
        migrationIdForTaskToken: async () => options.executionMigrationId,
        taskForItem: async () => options.itemTask,
      },
    }) as never,
  );
  const ok = procedure.query(() => 'ok');
  const okMutation = procedure.mutation(() => 'ok');

  const router = t.router({
    healthcheck: ok,
    system: t.router({ version: ok }),
    dockerImages: t.router({ list: ok }),
    users: t.router({ getCurrentUser: ok, logOut: okMutation }),
    engines: t.router({
      listEngines: ok,
      startEngine: okMutation,
      stopEngine: okMutation,
      registerEngine: okMutation,
      deleteEngine: okMutation,
      updateEngineConfig: okMutation,
    }),
    workflows: t.router({
      list: ok,
      get: ok,
      listVersions: ok,
      export: ok,
      create: okMutation,
      update: okMutation,
      clone: okMutation,
      delete: okMutation,
      deleteVersion: okMutation,
    }),
    resources: t.router({
      listDashboards: ok,
      saveDashboard: okMutation,
      deleteDashboard: okMutation,
      getRegistryStatus: ok,
      listDimensions: ok,
    }),
    kiroCredentials: t.router({ getStatus: ok, update: okMutation }),
    migrations: t.router({
      create: okMutation,
      getWorkflow: ok,
      delete: okMutation,
      getMigration: ok,
      update: okMutation,
      startWave: okMutation,
      listMigrations: ok,
      asyncTaskCallback: okMutation,
      invoke: okMutation,
      get: ok,
      subscribeState: ok,
    }),
    notes: t.router({ list: ok, create: okMutation }),
    tasks: t.router({ get: ok, subscribe: ok, list: ok }),
    taskDefinitions: t.router({ list: ok, get: ok }),
    permissions: t.router({
      getEffective: ok,
      listMigrationRoles: ok,
      createMigrationRole: okMutation,
      assignMigrationRole: okMutation,
      listUsers: ok,
      listSystemRoles: ok,
      listSystemRoleMembers: ok,
      listSystemUsers: ok,
      assignSystemRole: okMutation,
      revokeSystemRole: okMutation,
    }),
  });

  const ctx: Record<string, unknown> = {
    request: { headers: {} },
    authenticatedUser: options.user
      ? {
          username: options.user,
          email: `${options.user}@example.com`,
          userClaims: { 'cognito:groups': options.groups ?? [] },
          isAdmin: false,
        }
      : undefined,
  };

  return t.createCallerFactory(router)(ctx) as unknown as StubCaller;
}

/** Whether any console.warn call contained `text`. */
function warnedWith(
  warn: { mock: { calls: unknown[][] } },
  text: string,
): boolean {
  return warn.mock.calls.some((call) => String(call[0]).includes(text));
}

async function codeOf(
  run: () => Promise<unknown>,
): Promise<string | 'ALLOWED'> {
  try {
    await run();
    return 'ALLOWED';
  } catch (err) {
    return (err as TRPCError).code;
  }
}

// Each test re-imports the plugin with a stubbed environment, and that module
// graph reaches the orchestrator package (the migration-scope locators resolve
// task tokens through its task store). The first import pays for loading it, which
// can exceed vitest's 5s default on a loaded machine, so the budget is raised for
// this file rather than left to flake.
vi.setConfig({ testTimeout: 30_000 });

let harness: TestPermissionStore;

beforeEach(() => {
  harness = createTestStore();
});

afterEach(() => {
  harness.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('local mode (R2)', () => {
  it('allows every procedure, with no identity on the request', async () => {
    const caller = await makeCaller({ deployed: false, store: harness });

    expect(await caller.engines.startEngine()).toBe('ok');
    expect(await caller.kiroCredentials.update()).toBe('ok');
    expect(await caller.resources.saveDashboard()).toBe('ok');
    expect(await caller.workflows.delete()).toBe('ok');
    expect(await caller.migrations.create()).toBe('ok');
  });
});

describe('deployed mode — no identity (closes D1)', () => {
  it('refuses a privileged procedure', async () => {
    const caller = await makeCaller({ deployed: true, store: harness });

    expect(await codeOf(() => caller.engines.startEngine())).toBe(
      'UNAUTHORIZED',
    );
    expect(await codeOf(() => caller.workflows.list())).toBe('UNAUTHORIZED');
  });

  it('still allows the public procedures', async () => {
    const caller = await makeCaller({ deployed: true, store: harness });

    expect(await caller.healthcheck()).toBe('ok');
    expect(await caller.system.version()).toBe('ok');
    expect(await caller.users.getCurrentUser()).toBe('ok');
    expect(await caller.resources.getRegistryStatus()).toBe('ok');
  });

  it('still allows an engine callback, which the task token authenticates', async () => {
    const caller = await makeCaller({ deployed: true, store: harness });

    expect(await caller.migrations.asyncTaskCallback()).toBe('ok');
  });
});

describe('deployed mode — a user with no roles (acceptance criterion 1)', () => {
  it('can call no privileged procedure', async () => {
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      store: harness,
    });

    for (const call of [
      () => caller.engines.listEngines(),
      () => caller.engines.startEngine(),
      () => caller.workflows.list(),
      () => caller.workflows.create(),
      () => caller.resources.listDashboards(),
      () => caller.kiroCredentials.update(),
      () => caller.migrations.create(),
      () => caller.migrations.delete(),
    ]) {
      expect(await codeOf(call)).toBe('FORBIDDEN');
    }
  });

  it('is still allowed the public procedures', async () => {
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      store: harness,
    });

    expect(await caller.users.getCurrentUser()).toBe('ok');
    expect(await caller.healthcheck()).toBe('ok');
  });
});

describe('deployed mode — Workflow Manager', () => {
  const grantWorkflowManager = () => {
    const role = harness.systemRole('Workflow Manager', [
      'platform:workflow.*',
    ]);
    harness.store.assignUserRole({ userId: ALICE, roleId: role.id });
  };

  it('can call every workflows procedure', async () => {
    grantWorkflowManager();
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      store: harness,
    });

    expect(await caller.workflows.list()).toBe('ok');
    expect(await caller.workflows.get()).toBe('ok');
    expect(await caller.workflows.listVersions()).toBe('ok');
    expect(await caller.workflows.export()).toBe('ok');
    expect(await caller.workflows.create()).toBe('ok');
    expect(await caller.workflows.update()).toBe('ok');
    expect(await caller.workflows.clone()).toBe('ok');
    expect(await caller.workflows.delete()).toBe('ok');
    expect(await caller.workflows.deleteVersion()).toBe('ok');
  });

  it('is denied everything outside workflows', async () => {
    grantWorkflowManager();
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      store: harness,
    });

    expect(await codeOf(() => caller.engines.startEngine())).toBe('FORBIDDEN');
    expect(await codeOf(() => caller.kiroCredentials.update())).toBe(
      'FORBIDDEN',
    );
    expect(await codeOf(() => caller.resources.saveDashboard())).toBe(
      'FORBIDDEN',
    );
    expect(await codeOf(() => caller.migrations.create())).toBe('FORBIDDEN');
  });

  it("does not leak another user's role", async () => {
    grantWorkflowManager();
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      store: harness,
    });

    expect(await codeOf(() => caller.workflows.create())).toBe('FORBIDDEN');
  });
});

describe('deployed mode — System Admin (acceptance criterion 4)', () => {
  it('can call everything, held directly', async () => {
    const admin = harness.systemRole('System Admin', ['platform:*']);
    harness.store.assignUserRole({ userId: ALICE, roleId: admin.id });
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      store: harness,
    });

    expect(await caller.engines.startEngine()).toBe('ok');
    expect(await caller.engines.deleteEngine()).toBe('ok');
    expect(await caller.kiroCredentials.update()).toBe('ok');
    expect(await caller.resources.deleteDashboard()).toBe('ok');
    expect(await caller.workflows.delete()).toBe('ok');
    expect(await caller.migrations.delete()).toBe('ok');
    expect(await caller.dockerImages.list()).toBe('ok');
  });

  it('can call everything when the role comes from the mat-admins group (R8)', async () => {
    const admin = harness.systemRole('System Admin', ['platform:*']);
    harness.store.setGroupRoleMapping({
      groupName: 'mat-admins',
      roleId: admin.id,
    });
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      groups: ['mat-admins'],
      store: harness,
    });

    expect(await caller.engines.startEngine()).toBe('ok');
    expect(await caller.kiroCredentials.update()).toBe('ok');
  });
});

describe('deployed mode — the other predefined roles', () => {
  it('lets Migration Manager manage migrations but not engines or workflows', async () => {
    const role = harness.systemRole('Migration Manager', [
      'platform:migration.create',
      'platform:migration.delete',
      'platform:migration.start',
      'platform:migration.cancel',
      'platform:migration.viewAll',
    ]);
    harness.store.assignUserRole({ userId: ALICE, roleId: role.id });
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      store: harness,
    });

    expect(await caller.migrations.create()).toBe('ok');
    expect(await caller.migrations.delete()).toBe('ok');
    expect(await codeOf(() => caller.workflows.create())).toBe('FORBIDDEN');
    expect(await codeOf(() => caller.engines.registerEngine())).toBe(
      'FORBIDDEN',
    );
  });

  it('lets Report Manager manage dashboards and read metrics only (O7)', async () => {
    const role = harness.systemRole('Report Manager', [
      'platform:dashboard.*',
      'platform:metric.view',
    ]);
    harness.store.assignUserRole({ userId: ALICE, roleId: role.id });
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      store: harness,
    });

    expect(await caller.resources.listDashboards()).toBe('ok');
    expect(await caller.resources.saveDashboard()).toBe('ok');
    expect(await caller.resources.deleteDashboard()).toBe('ok');
    expect(await caller.resources.listDimensions()).toBe('ok');
    expect(await codeOf(() => caller.engines.listEngines())).toBe('FORBIDDEN');
    expect(await codeOf(() => caller.migrations.create())).toBe('FORBIDDEN');
  });
});

describe('migration scope (R3, R4, R10)', () => {
  const MIG = 'mig-1';
  const OTHER = 'mig-2';
  const input = (migrationId = MIG) => ({ migrationId });

  it('lets the owner through with no role at all (R3)', async () => {
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      owner: ALICE,
      store: harness,
    });

    // Ownership is not revocable by deleting a role assignment, so it is checked
    // before any role lookup.
    expect(await caller.migrations.getMigration(input())).toBe('ok');
    expect(await caller.migrations.update(input())).toBe('ok');
    expect(await caller.migrations.startWave(input())).toBe('ok');
    expect(await caller.notes.create(input())).toBe('ok');
    expect(await caller.permissions.listMigrationRoles(input())).toBe('ok');
    expect(await caller.permissions.assignMigrationRole(input())).toBe('ok');
  });

  it('denies a user with no role in the migration, as NOT_FOUND', async () => {
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      owner: ALICE,
      store: harness,
    });

    // NOT_FOUND rather than FORBIDDEN: confirming the migration exists would
    // itself leak to someone who may not see it.
    expect(await codeOf(() => caller.migrations.getMigration(input()))).toBe(
      'NOT_FOUND',
    );
    expect(await codeOf(() => caller.notes.list(input()))).toBe('NOT_FOUND');
  });

  it('grants exactly what the migration role grants', async () => {
    const reader = harness.migrationRole(
      'Reader',
      ['migration:details.view', 'migration:note.view'],
      MIG,
    );
    harness.store.assignUserRole({ userId: BOB, roleId: reader.id });
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      owner: ALICE,
      store: harness,
    });

    expect(await caller.migrations.getMigration(input())).toBe('ok');
    expect(await caller.notes.list(input())).toBe('ok');
    // …and nothing beyond it.
    expect(await codeOf(() => caller.migrations.update(input()))).toBe(
      'NOT_FOUND',
    );
    expect(await codeOf(() => caller.notes.create(input()))).toBe('NOT_FOUND');
    expect(
      await codeOf(() => caller.permissions.listMigrationRoles(input())),
    ).toBe('NOT_FOUND');
  });

  it('does not carry a role from one migration into another', async () => {
    const reader = harness.migrationRole(
      'Reader',
      ['migration:details.view'],
      MIG,
    );
    harness.store.assignUserRole({ userId: BOB, roleId: reader.id });
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      owner: ALICE,
      store: harness,
    });

    expect(await caller.migrations.getMigration(input(MIG))).toBe('ok');
    expect(
      await codeOf(() => caller.migrations.getMigration(input(OTHER))),
    ).toBe('NOT_FOUND');
  });

  it('gives Migration Admin every action in its own migration (R4)', async () => {
    const admin = harness.migrationRole(
      'Migration Admin',
      ['migration:*'],
      MIG,
    );
    harness.store.assignUserRole({ userId: BOB, roleId: admin.id });
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      owner: ALICE,
      store: harness,
    });

    expect(await caller.migrations.update(input())).toBe('ok');
    expect(await caller.permissions.createMigrationRole(input())).toBe('ok');
    expect(await caller.permissions.listUsers(input())).toBe('ok');
    expect(await codeOf(() => caller.migrations.update(input(OTHER)))).toBe(
      'NOT_FOUND',
    );
  });

  it('makes platform:* a super user inside every migration (R4)', async () => {
    const sysadmin = harness.systemRole('System Admin', ['platform:*']);
    harness.store.assignUserRole({ userId: BOB, roleId: sysadmin.id });
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      owner: ALICE,
      store: harness,
    });

    expect(await caller.migrations.getMigration(input())).toBe('ok');
    expect(await caller.migrations.update(input())).toBe('ok');
    expect(await caller.permissions.createMigrationRole(input())).toBe('ok');
  });

  /**
   * An id that names no migration is not a permission problem, and saying it is
   * makes the denial log unreadable: 156 of 160 `[Authz] denied` lines on the
   * deployed instance over a week were the breadcrumb matcher asking for a
   * migration called `create` — the literal URL segment of `/migrations/create`.
   */
  describe('an id that names no migration', () => {
    it('is passed on to the procedure, and logged as nothing', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const caller = await makeCaller({
        deployed: true,
        user: BOB,
        owner: ALICE,
        store: harness,
        migrationExists: false,
      });

      // Reaches the procedure, whose own `requireAccessibleMigration` reports the
      // migration as missing — which is what it did before there was an authz
      // plugin at all.
      expect(await caller.migrations.getMigration(input('create'))).toBe('ok');
      expect(await caller.migrations.update(input('create'))).toBe('ok');
      expect(await caller.permissions.listMigrationRoles(input('create'))).toBe(
        'ok',
      );

      // The point of the change: nothing to read, because nothing was decided.
      expect(warn).not.toHaveBeenCalled();
    });

    it('is still refused where the procedure would not refuse it itself', async () => {
      const caller = await makeCaller({
        deployed: true,
        user: BOB,
        owner: ALICE,
        store: harness,
        migrationExists: false,
      });

      // `notes.*` and `tasks.subscribe` guard with `assertMigrationAccessIfKnown`,
      // which returns silently for a migration that does not exist. Passed on,
      // `notes.create` would persist a note against an id naming nothing — so these
      // keep denying, and the policy table says so entry by entry.
      expect(await codeOf(() => caller.notes.create(input('create')))).toBe(
        'NOT_FOUND',
      );
      expect(await codeOf(() => caller.notes.list(input('create')))).toBe(
        'NOT_FOUND',
      );
      expect(await codeOf(() => caller.tasks.subscribe(input('create')))).toBe(
        'NOT_FOUND',
      );
    });

    it('does not become a way past a real migration the caller cannot see', async () => {
      const caller = await makeCaller({
        deployed: true,
        user: BOB,
        owner: ALICE,
        store: harness,
        migrationExists: true,
      });

      expect(await codeOf(() => caller.migrations.getMigration(input()))).toBe(
        'NOT_FOUND',
      );
      expect(await codeOf(() => caller.migrations.update(input()))).toBe(
        'NOT_FOUND',
      );
    });
  });

  it('reaches an ownerless migration only through platform:migration.viewAll (D3, O4)', async () => {
    const nobody = await makeCaller({
      deployed: true,
      user: BOB,
      store: harness, // no owner at all
    });
    expect(await codeOf(() => nobody.migrations.getMigration(input()))).toBe(
      'NOT_FOUND',
    );

    const operator = harness.systemRole('Migration Manager', [
      'platform:migration.viewAll',
    ]);
    harness.store.assignUserRole({ userId: ALICE, roleId: operator.id });
    const viewer = await makeCaller({
      deployed: true,
      user: ALICE,
      store: harness,
    });
    expect(await viewer.migrations.getMigration(input())).toBe('ok');
  });

  it('resolves the migration from an execution id', async () => {
    const reader = harness.migrationRole(
      'Reader',
      ['migration:details.view'],
      MIG,
    );
    harness.store.assignUserRole({ userId: BOB, roleId: reader.id });
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      owner: ALICE,
      executionMigrationId: MIG,
      store: harness,
    });

    expect(await caller.migrations.get({ instanceId: 'exec-1' })).toBe('ok');
    expect(await caller.tasks.get({ token: 'token-1' })).toBe('ok');
  });

  it('denies an execution that belongs to a migration the caller cannot see', async () => {
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      owner: ALICE,
      executionMigrationId: MIG,
      store: harness,
    });

    expect(
      await codeOf(() => caller.migrations.get({ instanceId: 'exec-1' })),
    ).toBe('NOT_FOUND');
  });

  it('lets an unattributable id through to the procedure', async () => {
    // No migration owns this execution — there are no migration permissions to
    // consult, and the procedure reports its own resource as missing.
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      owner: ALICE,
      store: harness, // executionMigrationId undefined
    });

    expect(await caller.migrations.get({ instanceId: 'orphan' })).toBe('ok');
    expect(await caller.tasks.get({ token: 'gone' })).toBe('ok');
  });

  it('refuses a request whose input does not carry the migration it needs', async () => {
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      owner: ALICE,
      store: harness,
    });

    // The check cannot be made, so the request is refused rather than waved
    // through to a procedure that would have failed validation anyway.
    expect(await codeOf(() => caller.migrations.getMigration({}))).toBe(
      'BAD_REQUEST',
    );
    expect(
      await codeOf(() => caller.migrations.getMigration({ migrationId: 42 })),
    ).toBe('BAD_REQUEST');
  });

  it('allows everything migration-scoped in local mode (R2)', async () => {
    const caller = await makeCaller({ deployed: false, store: harness });

    expect(await caller.migrations.getMigration(input())).toBe('ok');
    expect(await caller.migrations.update(input())).toBe('ok');
    expect(await caller.permissions.createMigrationRole(input())).toBe('ok');
  });

  it('still requires an identity in a deployment', async () => {
    const caller = await makeCaller({ deployed: true, store: harness });

    expect(await codeOf(() => caller.migrations.getMigration(input()))).toBe(
      'UNAUTHORIZED',
    );
  });

  it('leaves filtered and engineTask entries to their own stages', async () => {
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      owner: ALICE,
      store: harness,
    });

    // Stage 6 scopes the lists; Stage 7 the engine tasks. Both are
    // authenticated-only here, with the procedures' own guards behind them.
    expect(await caller.migrations.listMigrations()).toBe('ok');
    expect(await caller.tasks.list({})).toBe('ok');
    expect(
      await caller.migrations.invoke({ instanceId: 'x', itemId: 'y' }),
    ).toBe('ok');
  });
});

describe('MAT_AUTHZ_MODE', () => {
  it('audit allows the call and logs what it would have denied (O6)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      mode: 'audit',
      store: harness,
    });

    expect(await caller.engines.startEngine()).toBe('ok');

    expect(warn).toHaveBeenCalledTimes(1);
    const line = warn.mock.calls[0][0] as string;
    expect(line).toContain('[Authz][audit] would deny engines.startEngine');
    expect(line).toContain('platform:engine.start');
    expect(line).toContain(ALICE);
    expect(warnedWith(warn, 'would deny')).toBe(true);
  });

  it('audit logs nothing for a call that would have been allowed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const admin = harness.systemRole('System Admin', ['platform:*']);
    harness.store.assignUserRole({ userId: ALICE, roleId: admin.id });
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      mode: 'audit',
      store: harness,
    });

    expect(await caller.engines.startEngine()).toBe('ok');

    expect(warn).not.toHaveBeenCalled();
  });

  it('audit does not deny an unauthenticated deployed request either', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const caller = await makeCaller({
      deployed: true,
      mode: 'audit',
      store: harness,
    });

    expect(await caller.engines.startEngine()).toBe('ok');
    expect(warnedWith(warn, 'no authenticated identity')).toBe(true);
  });

  it('enforce logs the denial as well as raising it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      mode: 'enforce',
      store: harness,
    });

    expect(await codeOf(() => caller.engines.startEngine())).toBe('FORBIDDEN');

    // Otherwise the only trace of a refusal is the client's error code, and an
    // operator asked "why can't this user do X" has nothing to read.
    expect(warnedWith(warn, '[Authz] denied engines.startEngine')).toBe(true);
    expect(warnedWith(warn, 'platform:engine.start')).toBe(true);
  });

  it('off skips the check entirely — the lock-out escape hatch', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      mode: 'off',
      store: harness,
    });

    expect(await caller.engines.startEngine()).toBe('ok');
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('fail closed', () => {
  it('denies with PRECONDITION_FAILED when the permission store is unavailable', async () => {
    const { initTRPC, createAuthzPlugin } = await loadHarness({
      deployed: true,
    });
    const { PermissionStoreUnavailableError } =
      await import('../services/permissions/db.js');
    const unavailable = {
      upsertUser: () => {},
      permissionsForUser: () => {
        throw new PermissionStoreUnavailableError(
          'open_failed',
          'Could not open /data/mat/permissions.db',
        );
      },
    };

    const t = initTRPC.context<Record<string, unknown>>().create();
    const router = t.router({
      engines: t.router({
        listEngines: t.procedure
          .concat(
            createAuthzPlugin({
              mode: 'enforce',
              deps: { store: unavailable as never },
            }) as never,
          )
          .query(() => 'ok'),
      }),
    });
    const caller = t.createCallerFactory(router)({
      request: { headers: {} },
      authenticatedUser: { username: ALICE, userClaims: {} },
    }) as unknown as StubCaller;

    // Degrading to "no permissions found" would be indistinguishable from a user
    // who has been granted nothing, so the operator-fixable condition is reported
    // as itself instead (§7.4).
    expect(await codeOf(() => caller.engines.listEngines())).toBe(
      'PRECONDITION_FAILED',
    );
  });

  it('denies — rather than allows — when permissions cannot be determined at all', async () => {
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      store: harness,
    });
    harness.close(); // Every query against a closed database throws.

    expect(await codeOf(() => caller.engines.listEngines())).not.toBe(
      'ALLOWED',
    );

    harness = createTestStore(); // afterEach closes this one.
  });

  it('does not let an unexpected failure break an audit-mode request', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      mode: 'audit',
      store: harness,
    });
    harness.close();

    // Audit mode observes; it must never turn a working request into a failure.
    expect(await caller.engines.listEngines()).toBe('ok');
    expect(warnedWith(warn, 'permissions could not be determined')).toBe(true);

    harness = createTestStore(); // afterEach closes this one.
  });

  it('denies a path that has no policy entry at all', async () => {
    const { initTRPC, createAuthzPlugin } = await loadHarness({
      deployed: true,
    });
    const t = initTRPC.context<Record<string, unknown>>().create();
    const router = t.router({
      // A procedure the policy table has never heard of. Unreachable through the
      // real router (the completeness test forbids it), but the plugin must not
      // treat "unknown" as "allowed".
      undeclaredProcedure: t.procedure
        .concat(
          createAuthzPlugin({
            mode: 'enforce',
            deps: { store: harness.store },
          }) as never,
        )
        .query(() => 'ok'),
    });
    const caller = t.createCallerFactory(router)({
      request: { headers: {} },
    }) as unknown as StubCaller;

    expect(await codeOf(() => caller.undeclaredProcedure())).toBe('FORBIDDEN');
  });
});

describe('service principals (§8)', () => {
  it('lets the MCP server read what its allowlist covers, and nothing more', async () => {
    const { initTRPC, createAuthzPlugin } = await loadHarness({
      deployed: true,
    });
    const t = initTRPC.context<Record<string, unknown>>().create();
    const procedure = t.procedure.concat(
      createAuthzPlugin({
        mode: 'enforce',
        deps: {
          store: harness.store,
          migrationOwner: async () => undefined,
        },
      }) as never,
    );
    const router = t.router({
      engines: t.router({ listEngines: procedure.query(() => 'ok') }),
      workflows: t.router({ list: procedure.query(() => 'ok') }),
      kiroCredentials: t.router({
        update: procedure.mutation(() => 'ok'),
      }),
    });
    const caller = t.createCallerFactory(router)({
      request: {
        headers: {
          'x-mat-service-token': 'test-service-token',
          'x-mat-service-name': 'mcp-server',
        },
      },
    }) as unknown as StubCaller;

    expect(await caller.engines.listEngines()).toBe('ok');
    expect(await caller.workflows.list()).toBe('ok');
    expect(await codeOf(() => caller.kiroCredentials.update())).toBe(
      'FORBIDDEN',
    );
  });
});

describe('engine task permissions (R5, acceptance criterion 3)', () => {
  const MIG = 'mig-1';
  const item = { instanceId: 'exec-1', itemId: 'item-1' };
  const DISCOVERY = 'mat-database:discovery';
  const ASSESSMENT = 'mat-database:assessment';

  const grant = (permissions: string[], migrationId = MIG) => {
    const role = harness.migrationRole('Operator', permissions, migrationId);
    harness.store.assignUserRole({ userId: BOB, roleId: role.id });
  };

  const invoker = (taskName: string, migrationId: string | undefined = MIG) =>
    makeCaller({
      deployed: true,
      user: BOB,
      owner: ALICE,
      store: harness,
      itemTask: { taskName, migrationId },
    });

  it('allows exactly the task granted, and denies the others', async () => {
    grant([MIGRATION_DETAILS_VIEW, DISCOVERY]);

    expect(await (await invoker(DISCOVERY)).migrations.invoke(item)).toBe('ok');
    expect(
      await codeOf(async () =>
        (await invoker(ASSESSMENT)).migrations.invoke(item),
      ),
    ).toBe('FORBIDDEN');
  });

  it('names the permission the caller lacks', async () => {
    grant([MIGRATION_DETAILS_VIEW, DISCOVERY]);
    const caller = await invoker(ASSESSMENT);

    try {
      await caller.migrations.invoke(item);
      throw new Error('expected a denial');
    } catch (err) {
      expect((err as TRPCError).message).toContain(ASSESSMENT);
    }
  });

  it('lets <engine>:* grant every task of that engine', async () => {
    grant([MIGRATION_DETAILS_VIEW, 'mat-database:*']);

    expect(await (await invoker(DISCOVERY)).migrations.invoke(item)).toBe('ok');
    expect(await (await invoker(ASSESSMENT)).migrations.invoke(item)).toBe(
      'ok',
    );
  });

  it('does not let a wildcard leak across engines', async () => {
    grant([MIGRATION_DETAILS_VIEW, 'mat-database:*']);

    expect(
      await codeOf(async () =>
        (await invoker('mat-core:add')).migrations.invoke(item),
      ),
    ).toBe('FORBIDDEN');
  });

  it('gives Migration Admin every task in its own migration (R4/R5)', async () => {
    grant(['migration:*']);

    expect(await (await invoker(ASSESSMENT)).migrations.invoke(item)).toBe(
      'ok',
    );
  });

  it('gives the owner every task without any role (R3)', async () => {
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      owner: ALICE,
      store: harness,
      itemTask: { taskName: ASSESSMENT, migrationId: MIG },
    });

    expect(await caller.migrations.invoke(item)).toBe('ok');
  });

  it('does not carry a task permission into another migration', async () => {
    grant([MIGRATION_DETAILS_VIEW, DISCOVERY], MIG);
    const elsewhere = await makeCaller({
      deployed: true,
      user: BOB,
      owner: ALICE,
      store: harness,
      itemTask: { taskName: DISCOVERY, migrationId: 'mig-2' },
    });

    // The task is the same; the migration is not. NOT_FOUND rather than
    // FORBIDDEN, because the caller cannot see that migration at all.
    expect(await codeOf(() => elsewhere.migrations.invoke(item))).toBe(
      'NOT_FOUND',
    );
  });

  it('says NOT_FOUND when the caller cannot even see the migration', async () => {
    // No role at all: revealing that the work item exists would confirm the
    // migration exists.
    const caller = await invoker(DISCOVERY);

    expect(await codeOf(() => caller.migrations.invoke(item))).toBe(
      'NOT_FOUND',
    );
  });

  it('lets an unattributable work item through to the procedure', async () => {
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      owner: ALICE,
      store: harness, // itemTask undefined: no task behind the item
    });

    expect(await caller.migrations.invoke(item)).toBe('ok');
  });

  it('refuses a request that does not name the work item', async () => {
    const caller = await invoker(DISCOVERY);

    expect(await codeOf(() => caller.migrations.invoke({}))).toBe(
      'BAD_REQUEST',
    );
  });

  it('allows everything in local mode (R2)', async () => {
    const caller = await makeCaller({
      deployed: false,
      store: harness,
      itemTask: { taskName: ASSESSMENT, migrationId: MIG },
    });

    expect(await caller.migrations.invoke(item)).toBe('ok');
  });
});

describe('the task catalogue (R5)', () => {
  const DISCOVERY = 'mat-database:discovery';

  it('is readable by an engine operator through the coarse permission', async () => {
    const ops = harness.systemRole('Ops', ['platform:engine.view']);
    harness.store.assignUserRole({ userId: BOB, roleId: ops.id });
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      store: harness,
    });

    expect(await caller.taskDefinitions.get({ name: DISCOVERY })).toBe('ok');
  });

  it('is readable by someone who may run that task in some migration', async () => {
    // A catalogue read names no migration, so the question is "anywhere".
    const role = harness.migrationRole('Operator', [DISCOVERY], 'mig-1');
    harness.store.assignUserRole({ userId: BOB, roleId: role.id });
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      store: harness,
    });

    expect(await caller.taskDefinitions.get({ name: DISCOVERY })).toBe('ok');
  });

  it('is not readable by someone who may run nothing', async () => {
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      store: harness,
    });

    expect(
      await codeOf(() => caller.taskDefinitions.get({ name: DISCOVERY })),
    ).toBe('FORBIDDEN');
  });

  it('lists for anyone authenticated, because the rows themselves are filtered', async () => {
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      store: harness,
    });

    expect(await caller.taskDefinitions.list({})).toBe('ok');
  });
});

describe('deployed mode — system roles (R8)', () => {
  it('lets System Admin read the roles and change who holds them', async () => {
    const admin = harness.systemRole('System Admin', ['platform:*']);
    harness.store.assignUserRole({ userId: ALICE, roleId: admin.id });
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      store: harness,
    });

    expect(await caller.permissions.listSystemRoles()).toBe('ok');
    expect(await caller.permissions.listSystemRoleMembers()).toBe('ok');
    expect(await caller.permissions.listSystemUsers()).toBe('ok');
    expect(await caller.permissions.assignSystemRole()).toBe('ok');
    expect(await caller.permissions.revokeSystemRole()).toBe('ok');
  });

  it('separates reading the roles from changing who holds them', async () => {
    // The same split the migration-scoped endpoints use: `.manage` is the role
    // definitions, `.assign` is the grants. A role holding only one gets only
    // one, which is what makes the two permissions worth having.
    const assigner = harness.systemRole('Assigner', ['platform:role.assign']);
    harness.store.assignUserRole({ userId: ALICE, roleId: assigner.id });
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      store: harness,
    });

    expect(await caller.permissions.listSystemRoleMembers()).toBe('ok');
    expect(await caller.permissions.assignSystemRole()).toBe('ok');
    expect(await codeOf(() => caller.permissions.listSystemRoles())).toBe(
      'FORBIDDEN',
    );
  });

  it('denies a user with no platform role', async () => {
    // Acceptance criterion 1: hiding the tab is cosmetic, so the endpoints behind
    // it refuse on their own.
    const reader = harness.migrationRole('Reader', [MIGRATION_DETAILS_VIEW]);
    harness.store.assignUserRole({ userId: BOB, roleId: reader.id });
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      store: harness,
    });

    expect(await codeOf(() => caller.permissions.listSystemRoles())).toBe(
      'FORBIDDEN',
    );
    expect(await codeOf(() => caller.permissions.listSystemRoleMembers())).toBe(
      'FORBIDDEN',
    );
    expect(await codeOf(() => caller.permissions.assignSystemRole())).toBe(
      'FORBIDDEN',
    );
    expect(await codeOf(() => caller.permissions.revokeSystemRole())).toBe(
      'FORBIDDEN',
    );
    expect(await codeOf(() => caller.permissions.listSystemUsers())).toBe(
      'FORBIDDEN',
    );
  });
});

describe('deployed mode — the workflow a migration runs', () => {
  it('is readable by a member who holds no global workflow permission', async () => {
    // The point of the migration-scoped read: the task board and phase diagram are
    // drawn from this XML, and the people who open those pages are members, not
    // workflow authors. Before it existed, enforcing left the page loading forever.
    const reader = harness.migrationRole('Reader', [MIGRATION_DETAILS_VIEW]);
    harness.store.assignUserRole({
      userId: ALICE,
      roleId: reader.id,
    });
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      store: harness,
    });

    expect(
      await caller.migrations.getWorkflow({ migrationId: MIGRATION }),
    ).toBe('ok');
    // And the authoring read stays gated, so this is a narrowing rather than a hole.
    expect(await codeOf(() => caller.workflows.get())).toBe('FORBIDDEN');
  });

  it('is NOT_FOUND for a migration the caller cannot see', async () => {
    const reader = harness.migrationRole('Reader', [MIGRATION_DETAILS_VIEW]);
    harness.store.assignUserRole({
      userId: ALICE,
      roleId: reader.id,
    });
    const caller = await makeCaller({
      deployed: true,
      user: ALICE,
      store: harness,
    });

    // NOT_FOUND rather than FORBIDDEN: naming the permission would confirm that a
    // migration with that id exists, which is the leak rule the other scoped
    // endpoints follow.
    expect(
      await codeOf(() =>
        caller.migrations.getWorkflow({ migrationId: OTHER_MIGRATION }),
      ),
    ).toBe('NOT_FOUND');
  });

  it('is refused for a user with no role at all', async () => {
    const caller = await makeCaller({
      deployed: true,
      user: BOB,
      store: harness,
    });

    // Also NOT_FOUND, for the same reason: to this caller the migration may as well
    // not exist, and the workflow it runs is not theirs to learn about either.
    expect(
      await codeOf(() =>
        caller.migrations.getWorkflow({ migrationId: MIGRATION }),
      ),
    ).toBe('NOT_FOUND');
  });
});
