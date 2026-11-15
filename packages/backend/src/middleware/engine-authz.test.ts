/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALICE,
  BOB,
  MIGRATION,
  type TestPermissionStore,
  createTestStore,
} from '../services/permissions/test-support.js';

/**
 * The gateway decision for browser → engine traffic.
 *
 * `IS_AWS_DEPLOYMENT` is read at module load, so the module under test is imported fresh
 * per case with the environment stubbed — the pattern the other authz suites use.
 *
 * What these pin down is the hole this endpoint exists to close: a member of a migration
 * who may *see* a task could previously complete it, because the engine authorizes nothing
 * and its callback is authenticated by the task token alone.
 */

// Each case re-imports the module to re-read `IS_AWS_DEPLOYMENT`, and that module graph
// reaches the orchestrator (bpmn-server). A cold import on a loaded machine can exceed
// the 5s default, which showed up as a flaky first case rather than a real failure.
vi.setConfig({ testTimeout: 30_000 });

const DISCOVERY = 'mat-database:discovery';
const REVIEW = 'mat-database:reviewInventory';
const TASK_TOKEN = '11111111-2222-3333-4444-555555555555';

let harness: TestPermissionStore;

beforeEach(() => {
  harness = createTestStore();
});

afterEach(() => {
  harness.close();
  vi.unstubAllEnvs();
});

/** The module, loaded with the deployment flag set as the case requires. */
async function load(deployed = true) {
  vi.resetModules();
  vi.stubEnv('AWS_DEPLOYMENT', deployed ? '1' : '');
  vi.stubEnv('MAT_SERVICE_TOKEN', 'test-service-token');
  const { decideEngineRequest } = await import('./engine-authz.js');
  // Permission resolution is pointed at the in-memory store this test owns, the same way
  // the rest of the authz suites inject it: per call, not globally.
  return (opts: Parameters<typeof decideEngineRequest>[0]) =>
    decideEngineRequest({
      ...opts,
      deps: { ...opts.deps, authz: { store: harness.store } },
    });
}

/** ALB-shaped identity headers, as Traefik forwards them. */
function headersFor(username?: string): Record<string, unknown> {
  if (!username) return {};
  const b64 = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64');
  return {
    'x-amzn-oidc-accesstoken': `h.${b64({ username, 'cognito:groups': [] })}.s`,
    'x-amzn-oidc-data': `h.${b64({ email: username })}.s`,
  };
}

/** A task store holding one task, in `MIGRATION`, for the given task definition. */
function taskStoreWith(taskDefinitionName: string, migrationId = MIGRATION) {
  return {
    get: async (token: string) =>
      token === TASK_TOKEN
        ? ({
            token,
            name: 'Discover inventory',
            type: 'user' as const,
            instanceId: 'inst-1',
            migrationId,
            itemId: 'item-1',
            taskDefinitionName,
            engineName: 'mat-database',
            status: 'started' as const,
            startedAt: new Date(0).toISOString(),
          } as never)
        : null,
  };
}

const taskUri = (tail = '/trpc/discovery.submit') =>
  `/registered-engines/mat-abc123/mat-task/${TASK_TOKEN}${tail}`;

describe('a task-scoped engine request', () => {
  it('is allowed for a member who holds that task', async () => {
    const decide = await load();
    const role = harness.migrationRole('Operator', [
      DISCOVERY,
      'migration:details.view',
    ]);
    harness.store.assignUserRole({
      userId: ALICE,
      roleId: role.id,
      migrationId: MIGRATION,
    });

    const decision = await decide({
      uri: taskUri(),
      method: 'POST',
      headers: headersFor(ALICE),
      deps: {
        taskStore: taskStoreWith(DISCOVERY),
        migrationOwner: async () => undefined,
      },
    });

    expect(decision.allow).toBe(true);
  });

  it('is refused for a member who may see the migration but not run that task', async () => {
    // The exact case reported: a reviewer holding four `mat-database:review*` permissions
    // completed a discovery task, because nothing on the engine path checked.
    const decide = await load();
    const role = harness.migrationRole('Reviewer', [
      REVIEW,
      'migration:details.view',
      'migration:note.view',
    ]);
    harness.store.assignUserRole({
      userId: BOB,
      roleId: role.id,
      migrationId: MIGRATION,
    });

    const decision = await decide({
      uri: taskUri(),
      method: 'POST',
      headers: headersFor(BOB),
      deps: {
        taskStore: taskStoreWith(DISCOVERY),
        migrationOwner: async () => undefined,
      },
    });

    expect(decision.allow).toBe(false);
    expect(decision.reason).toContain(DISCOVERY);
    expect(decision.reason).toContain(BOB);
  });

  it('is allowed for the migration owner, who holds every task in it (R3)', async () => {
    const decide = await load();

    const decision = await decide({
      uri: taskUri(),
      method: 'POST',
      headers: headersFor(ALICE),
      deps: {
        taskStore: taskStoreWith(DISCOVERY),
        migrationOwner: async () => ALICE,
      },
    });

    expect(decision.allow).toBe(true);
  });

  it('is refused for a request with no identity at all', async () => {
    const decide = await load();

    const decision = await decide({
      uri: taskUri(),
      method: 'POST',
      headers: {},
      deps: {
        taskStore: taskStoreWith(DISCOVERY),
        migrationOwner: async () => undefined,
      },
    });

    expect(decision.allow).toBe(false);
    expect(decision.reason).toContain('no identity');
  });

  it('is refused when the token names no task', async () => {
    // A guessed or stale token must not be a way past the gateway.
    const decide = await load();

    const decision = await decide({
      uri: '/registered-engines/mat-abc123/mat-task/not-a-real-token/trpc/x',
      method: 'POST',
      headers: headersFor(ALICE),
      deps: {
        taskStore: taskStoreWith(DISCOVERY),
        migrationOwner: async () => undefined,
      },
    });

    expect(decision.allow).toBe(false);
    expect(decision.reason).toContain('unknown task token');
  });

  it('checks the task the token names, not the one the caller happens to hold', async () => {
    const decide = await load();
    const role = harness.migrationRole('Reviewer', [REVIEW]);
    harness.store.assignUserRole({
      userId: BOB,
      roleId: role.id,
      migrationId: MIGRATION,
    });

    // Same caller, same permission — allowed for the review task, refused for discovery.
    const allowed = await decide({
      uri: taskUri(),
      method: 'POST',
      headers: headersFor(BOB),
      deps: {
        taskStore: taskStoreWith(REVIEW),
        migrationOwner: async () => undefined,
      },
    });
    const refused = await decide({
      uri: taskUri(),
      method: 'POST',
      headers: headersFor(BOB),
      deps: {
        taskStore: taskStoreWith(DISCOVERY),
        migrationOwner: async () => undefined,
      },
    });

    expect(allowed.allow).toBe(true);
    expect(refused.allow).toBe(false);
  });
});

describe('an engine request with no task token', () => {
  it('allows the bootstrap surface every signed-in user needs (§9.1)', async () => {
    const decide = await load();

    for (const path of [
      '/registered-engines/mat-abc123/.mat/pilet.js',
      '/registered-engines/mat-abc123/.mat/pilet.json',
      '/registered-engines/mat-abc123/.mat/metadata',
    ]) {
      const decision = await decide({
        uri: path,
        method: 'GET',
        headers: headersFor(BOB),
      });
      expect(decision.allow, path).toBe(true);
    }
  });

  it('refuses a write, because a write always belongs to some task', async () => {
    // This is what closes the bypass: the un-scoped route cannot be used to reach the
    // engine's mutations, so scoping is not merely a convention the console follows.
    const decide = await load();
    const role = harness.migrationRole('Operator', [DISCOVERY]);
    harness.store.assignUserRole({
      userId: ALICE,
      roleId: role.id,
      migrationId: MIGRATION,
    });

    const decision = await decide({
      uri: '/registered-engines/mat-abc123/trpc/discovery.submit',
      method: 'POST',
      headers: headersFor(ALICE),
    });

    expect(decision.allow).toBe(false);
    expect(decision.reason).toContain('carries no task token');
  });

  it('allows an engine administrator to read, and refuses everyone else', async () => {
    const decide = await load();
    const admin = harness.systemRole('Ops', ['platform:engine.view']);
    harness.store.assignUserRole({ userId: ALICE, roleId: admin.id });

    const allowed = await decide({
      uri: '/registered-engines/mat-abc123/trpc/engine.status',
      method: 'GET',
      headers: headersFor(ALICE),
    });
    const refused = await decide({
      uri: '/registered-engines/mat-abc123/trpc/engine.status',
      method: 'GET',
      headers: headersFor(BOB),
    });

    expect(allowed.allow).toBe(true);
    expect(refused.allow).toBe(false);
    expect(refused.reason).toContain('platform:engine.view');
  });
});

describe('the platform calling an engine on a user’s behalf (R11)', () => {
  it('is allowed by its service token, with no user and no task token', async () => {
    // Task dispatch, task discovery and health checks all travel the same Traefik route the
    // browser does, carrying no ALB identity. Refusing them took every engine on the dev
    // instance offline — readiness failed and every workflow failed instantly — so this is
    // the regression that must not come back.
    const decide = await load();

    const decision = await decide({
      uri: '/registered-engines/mat-abc123/trpc/assessment.init',
      method: 'POST',
      headers: { 'x-mat-service-token': 'test-service-token' },
    });

    expect(decision.allow).toBe(true);
  });

  it('is not fooled by the wrong token', async () => {
    const decide = await load();

    const decision = await decide({
      uri: '/registered-engines/mat-abc123/trpc/assessment.init',
      method: 'POST',
      headers: { 'x-mat-service-token': 'not-the-service-token' },
    });

    expect(decision.allow).toBe(false);
  });
});

describe('a task that belongs to no migration', () => {
  /**
   * The gateway used to allow these through on the grounds that there is nothing to
   * check. The token-issuance path made the same assumption and that is what review of
   * !417 flagged — so both now ask one question (`canRunUnattributedTask`): may this
   * caller run this task *somewhere*? The caller holds the token either way, but a
   * capability issued narrowly should not then be honoured broadly.
   */
  const unattributed = () => taskStoreWith(DISCOVERY, undefined as never);

  it('is refused for a caller who may not run that task anywhere', async () => {
    const decide = await load();
    const role = harness.migrationRole('Reviewer', [REVIEW]);
    harness.store.assignUserRole({
      userId: BOB,
      roleId: role.id,
      migrationId: MIGRATION,
    });

    const decision = await decide({
      uri: taskUri(),
      method: 'POST',
      headers: headersFor(BOB),
      deps: {
        taskStore: unattributed(),
        migrationOwner: async () => undefined,
      },
    });

    expect(decision.allow).toBe(false);
    expect(decision.reason).toContain(DISCOVERY);
  });

  it('is allowed for a caller who runs that task in a migration of theirs', async () => {
    const decide = await load();
    const role = harness.migrationRole('Operator', [DISCOVERY]);
    harness.store.assignUserRole({
      userId: ALICE,
      roleId: role.id,
      migrationId: MIGRATION,
    });

    const decision = await decide({
      uri: taskUri(),
      method: 'POST',
      headers: headersFor(ALICE),
      deps: {
        taskStore: unattributed(),
        migrationOwner: async () => undefined,
      },
    });

    expect(decision.allow).toBe(true);
  });

  it('is still allowed for the platform’s own service-token call', async () => {
    // Task dispatch travels this route and was authorized where the user made it; the
    // service token is recognised before any task is read, so this must not regress.
    const decide = await load();

    const decision = await decide({
      uri: taskUri(),
      method: 'POST',
      headers: { 'x-mat-service-token': 'test-service-token' },
      deps: {
        taskStore: unattributed(),
        migrationOwner: async () => undefined,
      },
    });

    expect(decision.allow).toBe(true);
  });
});

describe('local mode', () => {
  it('allows everything, exactly as the API-side checks do (R2)', async () => {
    // The gateway is in the path locally too; if it decided anything, local development
    // would be the one place MAT enforced permissions.
    const decide = await load(false);

    const decision = await decide({
      uri: '/registered-engines/mat-abc123/trpc/discovery.submit',
      method: 'POST',
      headers: {},
    });

    expect(decision.allow).toBe(true);
  });
});
