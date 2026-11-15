/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it, vi } from 'vitest';
import { resolveMigrationScope, resolveTaskScope } from './scope.js';

const MIG = 'mig-1';

const resolvers = {
  migrationExists: vi.fn(async (migrationId: string) => migrationId === MIG),
  migrationIdForExecution: vi.fn(async (instanceId: string) =>
    instanceId === 'exec-1' ? MIG : undefined,
  ),
  migrationIdForTaskToken: vi.fn(async (token: string) =>
    token === 'token-1' ? MIG : undefined,
  ),
  taskForItem: vi.fn(async (instanceId: string, itemId: string) =>
    instanceId === 'exec-1' && itemId === 'item-1'
      ? { taskName: 'mat-database:discovery', migrationId: MIG }
      : instanceId === 'exec-orphan' && itemId === 'item-1'
        ? { taskName: 'mat-database:discovery' }
        : undefined,
  ),
};

describe('locator: input', () => {
  it('takes the migration id straight from the named field', async () => {
    expect(
      await resolveMigrationScope(
        { from: 'input', field: 'migrationId' },
        { migrationId: MIG },
        resolvers,
      ),
    ).toStrictEqual({ kind: 'resolved', migrationId: MIG });
  });

  it('is malformed when the field is missing, empty or not a string', async () => {
    const locator = { from: 'input', field: 'migrationId' } as const;

    for (const input of [
      {},
      { migrationId: '' },
      { migrationId: 42 },
      { migrationId: null },
      { migrationId: { nested: MIG } },
      null,
      'a string',
      undefined,
    ]) {
      const result = await resolveMigrationScope(locator, input, resolvers);
      expect(result.kind, JSON.stringify(input)).toBe('malformed');
    }
  });

  it('says which field was wrong, so the caller can fix it', async () => {
    const result = await resolveMigrationScope(
      { from: 'input', field: 'migrationId' },
      {},
      resolvers,
    );
    expect(result.kind === 'malformed' && result.detail).toContain(
      'input.migrationId',
    );
  });

  it('ignores the rest of the input', async () => {
    expect(
      await resolveMigrationScope(
        { from: 'input', field: 'migrationId' },
        { migrationId: MIG, name: 'anything', nested: { junk: true } },
        resolvers,
      ),
    ).toStrictEqual({ kind: 'resolved', migrationId: MIG });
  });

  it('takes an unknown id at face value by default', async () => {
    // The conservative reading, for procedures that do not reject a missing
    // migration themselves: an id naming nothing resolves to nothing the caller
    // has permissions in, so the request is denied rather than passed on.
    resolvers.migrationExists.mockClear();
    expect(
      await resolveMigrationScope(
        { from: 'input', field: 'migrationId' },
        { migrationId: 'no-such-migration' },
        resolvers,
      ),
    ).toStrictEqual({ kind: 'resolved', migrationId: 'no-such-migration' });
    expect(resolvers.migrationExists).not.toHaveBeenCalled();
  });

  it('is unattributable when no migration owns it and the entry says so', async () => {
    // `create` off a URL, a typed id, a fuzzed API call: there is no migration
    // whose permissions could be consulted, so this is the procedure's own
    // not-found rather than a permission denial logged against the caller.
    expect(
      await resolveMigrationScope(
        {
          from: 'input',
          field: 'migrationId',
          unknownId: 'unattributable',
        },
        { migrationId: 'create' },
        resolvers,
      ),
    ).toStrictEqual({ kind: 'unattributable' });
  });

  it('still resolves an id that does name a migration', async () => {
    expect(
      await resolveMigrationScope(
        {
          from: 'input',
          field: 'migrationId',
          unknownId: 'unattributable',
        },
        { migrationId: MIG },
        resolvers,
      ),
    ).toStrictEqual({ kind: 'resolved', migrationId: MIG });
  });

  it('is malformed before it ever asks whether the migration exists', async () => {
    resolvers.migrationExists.mockClear();
    expect(
      (
        await resolveMigrationScope(
          {
            from: 'input',
            field: 'migrationId',
            unknownId: 'unattributable',
          },
          {},
          resolvers,
        )
      ).kind,
    ).toBe('malformed');
    expect(resolvers.migrationExists).not.toHaveBeenCalled();
  });
});

describe('locator: executionId', () => {
  it('resolves the migration that owns the execution', async () => {
    expect(
      await resolveMigrationScope(
        { from: 'executionId', field: 'instanceId' },
        { instanceId: 'exec-1' },
        resolvers,
      ),
    ).toStrictEqual({ kind: 'resolved', migrationId: MIG });
  });

  it('is unattributable when no migration owns it', async () => {
    // An execution whose migration was deleted, or one that never had one: there
    // are no migration permissions to consult, so the procedure decides.
    expect(
      await resolveMigrationScope(
        { from: 'executionId', field: 'instanceId' },
        { instanceId: 'orphan' },
        resolvers,
      ),
    ).toStrictEqual({ kind: 'unattributable' });
  });

  it('is malformed without an instance id', async () => {
    expect(
      (
        await resolveMigrationScope(
          { from: 'executionId', field: 'instanceId' },
          {},
          resolvers,
        )
      ).kind,
    ).toBe('malformed');
  });
});

describe('locator: taskToken', () => {
  it('resolves the migration the task belongs to', async () => {
    expect(
      await resolveMigrationScope(
        { from: 'taskToken', field: 'token' },
        { token: 'token-1' },
        resolvers,
      ),
    ).toStrictEqual({ kind: 'resolved', migrationId: MIG });
  });

  it('is unattributable for a token that does not exist', async () => {
    expect(
      await resolveMigrationScope(
        { from: 'taskToken', field: 'token' },
        { token: 'nope' },
        resolvers,
      ),
    ).toStrictEqual({ kind: 'unattributable' });
  });
});

describe('locator: instanceItem', () => {
  it('resolves the migration of the work item', async () => {
    expect(
      await resolveMigrationScope(
        { from: 'instanceItem' },
        { instanceId: 'exec-1', itemId: 'item-1' },
        resolvers,
      ),
    ).toStrictEqual({ kind: 'resolved', migrationId: MIG });
  });

  it('is unattributable when the item has no task behind it', async () => {
    expect(
      await resolveMigrationScope(
        { from: 'instanceItem' },
        { instanceId: 'exec-1', itemId: 'no-such-item' },
        resolvers,
      ),
    ).toStrictEqual({ kind: 'unattributable' });
  });
});

describe('resolveTaskScope (R5)', () => {
  it('names the engine task and its migration from one lookup', async () => {
    expect(
      await resolveTaskScope(
        { from: 'instanceItem' },
        { instanceId: 'exec-1', itemId: 'item-1' },
        resolvers,
      ),
    ).toStrictEqual({
      kind: 'resolved',
      // The task store's fully-qualified name *is* the permission string, so
      // there is nothing to reassemble and nothing that can disagree.
      taskName: 'mat-database:discovery',
      migrationId: MIG,
    });
  });

  it('resolves a task whose migration is unknown', async () => {
    expect(
      await resolveTaskScope(
        { from: 'instanceItem' },
        { instanceId: 'exec-orphan', itemId: 'item-1' },
        resolvers,
      ),
    ).toStrictEqual({
      kind: 'resolved',
      taskName: 'mat-database:discovery',
      // No `migrationId` key at all: the item resolved to a task that belongs to
      // no migration, rather than to a migration that is undefined.
    });
  });

  it('is unattributable when no task backs the item', async () => {
    expect(
      await resolveTaskScope(
        { from: 'instanceItem' },
        { instanceId: 'exec-1', itemId: 'gone' },
        resolvers,
      ),
    ).toStrictEqual({ kind: 'unattributable' });
  });

  it('is malformed without both ids', async () => {
    for (const input of [
      {},
      { instanceId: 'exec-1' },
      { itemId: 'item-1' },
      { instanceId: 'exec-1', itemId: 42 },
    ]) {
      const result = await resolveTaskScope(
        { from: 'instanceItem' },
        input,
        resolvers,
      );
      expect(result.kind, JSON.stringify(input)).toBe('malformed');
    }
  });

  it('takes an already-qualified task name straight from the input', async () => {
    expect(
      await resolveTaskScope(
        { from: 'taskName', field: 'name' },
        { name: 'mat-database:assessment' },
        resolvers,
      ),
    ).toStrictEqual({
      kind: 'resolved',
      // A catalogue read names no migration: it asks about the task, not about
      // work inside one.
      taskName: 'mat-database:assessment',
    });
  });

  it('is malformed when the name is missing', async () => {
    expect(
      (
        await resolveTaskScope(
          { from: 'taskName', field: 'name' },
          {},
          resolvers,
        )
      ).kind,
    ).toBe('malformed');
  });
});
