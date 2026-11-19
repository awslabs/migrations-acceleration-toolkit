/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from ':mat/common';
import type { RunnableTask } from './engine-tasks.js';
import {
  ALICE,
  BOB,
  MIGRATION,
  type TestPermissionStore,
  createTestStore,
} from '../services/permissions/test-support.js';

/**
 * Withholding task tokens from an **execution's items** — the second place the platform
 * hands the capability out.
 *
 * `tasks.list` learned to withhold first, and that was not enough: an execution item
 * carries its task token in `$metadata`, the task board reads it as a fallback when the
 * polled list lags, and a reviewer's card stayed clickable because of it. These cases pin
 * the rule to both paths at once by exercising the shared function.
 *
 * `IS_AWS_DEPLOYMENT` is read at module load and a workstation deployment is an
 * administrator with every permission (R2), so the module is imported fresh with the
 * deployment flag set — the pattern the other authz suites use.
 */

const DISCOVERY = 'mat-database:discovery';
const REVIEW = 'mat-database:reviewInventory';
const DISCOVERY_TOKEN = 'token-discovery';
const REVIEW_TOKEN = 'token-review';

let harness: TestPermissionStore;

beforeEach(() => {
  harness = createTestStore();
});

afterEach(() => {
  harness.close();
  vi.unstubAllEnvs();
});

/** The function under test, loaded as it behaves on a deployment. */
async function loadRedact() {
  vi.resetModules();
  vi.stubEnv('AWS_DEPLOYMENT', '1');
  const module = await import('./engine-tasks.js');
  return module.redactUnrunnableTaskTokens;
}

/** The whole module, for the cases that are about a single decision. */
async function loadModule(deployed = true) {
  vi.resetModules();
  vi.stubEnv('AWS_DEPLOYMENT', deployed ? '1' : '');
  return import('./engine-tasks.js');
}

const user = (username: string): User => ({ username }) as User;

/** An execution as the API shapes it: two user tasks plus a gateway carrying no token. */
const execution = () => ({
  instanceId: 'inst-1',
  items: [
    { id: 'i1', taskToken: DISCOVERY_TOKEN },
    { id: 'i2', taskToken: REVIEW_TOKEN },
    { id: 'i3' } as { id: string; taskToken?: string },
  ],
});

type TaskLookup = (token: string) => Promise<RunnableTask | null | undefined>;

/** The two tasks those tokens name, both in `MIGRATION`. */
const tasks: Record<
  string,
  { migrationId: string; taskDefinitionName: string }
> = {
  [DISCOVERY_TOKEN]: {
    migrationId: MIGRATION,
    taskDefinitionName: DISCOVERY,
  },
  [REVIEW_TOKEN]: { migrationId: MIGRATION, taskDefinitionName: REVIEW },
};

const deps = (overrides?: { task?: TaskLookup }) => ({
  task: overrides?.task ?? (async (token: string) => tasks[token] ?? null),
  migrationOwner: async () => undefined,
  authz: { store: harness.store },
});

function tokensOf(instance: { items: { taskToken?: string }[] }) {
  return instance.items.map((item) => item.taskToken);
}

describe('redactUnrunnableTaskTokens', () => {
  it('keeps the token for the task the caller holds and drops the rest', async () => {
    const role = harness.migrationRole('Reviewer', [
      REVIEW,
      'migration:details.view',
    ]);
    harness.store.assignUserRole({
      userId: BOB,
      roleId: role.id,
    });

    const redactUnrunnableTaskTokens = await loadRedact();
    const result = await redactUnrunnableTaskTokens(
      execution(),
      user(BOB),
      deps(),
    );

    expect(tokensOf(result)).toEqual([undefined, REVIEW_TOKEN, undefined]);
  });

  it('drops every token for a member who may only view the migration', async () => {
    // The reported case: viewing a migration is not working its tasks, and this is the
    // read whose token kept the reviewer's card clickable.
    const role = harness.migrationRole('Reader', ['migration:details.view']);
    harness.store.assignUserRole({
      userId: BOB,
      roleId: role.id,
    });

    const redactUnrunnableTaskTokens = await loadRedact();
    const result = await redactUnrunnableTaskTokens(
      execution(),
      user(BOB),
      deps(),
    );

    expect(tokensOf(result)).toEqual([undefined, undefined, undefined]);
  });

  it('keeps both for the migration owner, who holds every task in it (R3)', async () => {
    const redactUnrunnableTaskTokens = await loadRedact();
    const result = await redactUnrunnableTaskTokens(execution(), user(ALICE), {
      ...deps(),
      migrationOwner: async () => ALICE,
    });

    expect(tokensOf(result)).toEqual([
      DISCOVERY_TOKEN,
      REVIEW_TOKEN,
      undefined,
    ]);
  });

  it('drops a token whose task can no longer be resolved', async () => {
    // Fail closed: an unresolvable token authorizes nothing at the gateway either, so
    // there is no reason to pass it to a browser.
    const role = harness.migrationRole('Operator', [DISCOVERY]);
    harness.store.assignUserRole({
      userId: ALICE,
      roleId: role.id,
    });

    const redactUnrunnableTaskTokens = await loadRedact();
    const result = await redactUnrunnableTaskTokens(
      execution(),
      user(ALICE),
      deps({ task: async () => null }),
    );

    expect(tokensOf(result)).toEqual([undefined, undefined, undefined]);
  });

  it('reads each migration’s owner once, however many tasks it has', async () => {
    let reads = 0;
    const redactUnrunnableTaskTokens = await loadRedact();
    await redactUnrunnableTaskTokens(execution(), user(ALICE), {
      ...deps(),
      migrationOwner: async () => {
        reads += 1;
        return ALICE;
      },
    });

    expect(reads).toBe(1);
  });

  it('rememberingMigrationOwner reads each migration once across many tasks', async () => {
    const { rememberingMigrationOwner } = await import('./engine-tasks.js');
    const reads: string[] = [];
    const ownerOf = rememberingMigrationOwner(async (migrationId) => {
      reads.push(migrationId);
      return ALICE;
    });

    await Promise.all([
      ownerOf('mig-1'),
      ownerOf('mig-1'),
      ownerOf('mig-2'),
      ownerOf('mig-1'),
    ]);

    expect(reads).toEqual(['mig-1', 'mig-2']);
  });

  it('leaves an execution with no task tokens untouched', async () => {
    const instance = {
      instanceId: 'inst-2',
      items: [{ id: 'i1' }] as { id: string; taskToken?: string }[],
    };

    const redactUnrunnableTaskTokens = await loadRedact();
    const result = await redactUnrunnableTaskTokens(
      instance,
      user(BOB),
      deps(),
    );

    expect(result).toBe(instance);
  });
});

describe('canRunUnattributedTask — a task that belongs to no migration', () => {
  /**
   * `migrationId` comes from the workflow's `$input.migrationId`, so a workflow started
   * outside a migration leaves tasks nobody can be attributed to. The read filters call
   * those visible to everyone; this decides whether the **token** goes with them, and the
   * token is a bearer capability. Allowing it unconditionally — which is what it did
   * until review of !417 — handed every authenticated caller a token for every such task.
   */
  const UNATTRIBUTED_TOKEN = 'token-unattributed';
  const unattributed = {
    instanceId: 'inst-3',
    items: [{ id: 'i1', taskToken: UNATTRIBUTED_TOKEN }],
  };
  const resolvesUnattributed = async () => ({
    taskDefinitionName: DISCOVERY,
  });

  it('refuses a user who may not run the task anywhere', async () => {
    const { canRunUnattributedTask } = await loadModule();

    expect(
      canRunUnattributedTask(user(BOB), DISCOVERY, { store: harness.store }),
    ).toBe(false);
  });

  it('refuses a caller with no identity at all', async () => {
    const { canRunUnattributedTask } = await loadModule();

    expect(
      canRunUnattributedTask(undefined, DISCOVERY, { store: harness.store }),
    ).toBe(false);
  });

  it('allows a user who may run that task in some migration of theirs', async () => {
    // The same rule the task-catalogue read uses: no migration is named, so the question
    // becomes "anywhere?". A role in one migration answers it.
    const role = harness.migrationRole('Operator', [DISCOVERY]);
    harness.store.assignUserRole({
      userId: ALICE,
      roleId: role.id,
    });
    const { canRunUnattributedTask } = await loadModule();

    expect(
      canRunUnattributedTask(user(ALICE), DISCOVERY, { store: harness.store }),
    ).toBe(true);
    // ...and not a different task, even unattributed.
    expect(
      canRunUnattributedTask(user(ALICE), REVIEW, { store: harness.store }),
    ).toBe(false);
  });

  it('allows local mode, which bypasses every check (R2)', async () => {
    const { canRunUnattributedTask } = await loadModule(false);

    expect(
      canRunUnattributedTask(undefined, DISCOVERY, { store: harness.store }),
    ).toBe(true);
  });

  it('withholds the token from the execution items of such a task', async () => {
    const redactUnrunnableTaskTokens = await loadRedact();

    const refused = await redactUnrunnableTaskTokens(unattributed, user(BOB), {
      ...deps({ task: resolvesUnattributed }),
    });
    expect(tokensOf(refused)).toEqual([undefined]);

    // And keeps it for someone who holds the task somewhere.
    const role = harness.migrationRole('Operator', [DISCOVERY]);
    harness.store.assignUserRole({
      userId: ALICE,
      roleId: role.id,
    });
    const allowed = await redactUnrunnableTaskTokens(
      unattributed,
      user(ALICE),
      {
        ...deps({ task: resolvesUnattributed }),
      },
    );
    expect(tokensOf(allowed)).toEqual([UNATTRIBUTED_TOKEN]);
  });
});
