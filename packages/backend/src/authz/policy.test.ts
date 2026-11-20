/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { appRouter } from '../router.js';
import { NOT_YET_ENFORCED, POLICY, type PolicyEntry } from './policy.js';
import { PERMISSIONS, findPermission } from './catalogue.js';
import { permissionKind } from './grammar.js';

const procedurePaths = Object.keys(
  (appRouter as unknown as { _def: { procedures: Record<string, unknown> } })
    ._def.procedures,
);

const entries = Object.entries(POLICY) as [string, PolicyEntry][];

/**
 * Acceptance criterion 6: every endpoint is covered by the centralised check, and
 * a new endpoint cannot be added without a declaration.
 *
 * These are the tests that make the guarantee real: they compare the table with
 * `appRouter._def.procedures` in both directions, so adding a procedure without a
 * policy entry — or leaving an entry behind for one that was removed — fails CI
 * with the offending paths named.
 */
describe('policy completeness (R9)', () => {
  it('declares a policy for every procedure', () => {
    const undeclared = procedurePaths.filter((path) => !(path in POLICY));
    expect(undeclared).toStrictEqual([]);
  });

  it('declares no policy for a procedure that does not exist', () => {
    const stale = Object.keys(POLICY).filter(
      (path) => !procedurePaths.includes(path),
    );
    expect(stale).toStrictEqual([]);
  });

  it('covers the whole surface, not a subset of it', () => {
    // The count is asserted so that a router refactor which drops procedures is
    // visible here rather than silently shrinking the audited surface.
    expect(procedurePaths).toHaveLength(102);
    expect(Object.keys(POLICY)).toHaveLength(procedurePaths.length);
  });
});

describe('policy entries are internally consistent', () => {
  it.each(entries)(
    '%s names a catalogued permission of the right kind',
    (path, entry) => {
      if (entry.kind === 'public' || entry.kind === 'callback') {
        // These carry no permission, and must say why in a sentence a reviewer can
        // judge — an unexplained `public` is how an endpoint quietly loses its guard.
        expect(entry.why.length, path).toBeGreaterThan(20);
        return;
      }

      if (entry.kind === 'engineTask' && entry.permission === undefined) return;

      const permission = entry.permission!;
      expect(
        findPermission(permission),
        `${path}: ${permission}`,
      ).toBeDefined();

      const kind = permissionKind(permission);
      if (entry.kind === 'global') {
        // R4: only global permissions gate global actions.
        expect(kind, `${path}: ${permission}`).toBe('global');
      }
      if (entry.kind === 'migration') {
        expect(kind, `${path}: ${permission}`).toBe('migration');
      }
    },
  );

  it('gives every migration-scoped entry a way to find its migration', () => {
    for (const [path, entry] of entries) {
      if (entry.kind !== 'migration') continue;
      expect(entry.migration, path).toBeDefined();
      if (entry.migration.from !== 'instanceItem') {
        expect(entry.migration.field.length, path).toBeGreaterThan(0);
      }
    }
  });

  it('keeps the public set small and deliberate', () => {
    const publicPaths = entries
      .filter(([, entry]) => entry.kind === 'public')
      .map(([path]) => path)
      .sort();

    // Locked down deliberately: adding to this list is the one change that can
    // silently remove a guard, so it has to be a visible diff in this test.
    expect(publicPaths).toStrictEqual([
      'echo',
      'echoSubscription',
      // The shell's pilet feed: bootstrap, not engine administration (§9.1).
      'engines.listPilets',
      'healthcheck',
      // The caller's own effective permissions, like users.getCurrentUser: it
      // reveals nothing they do not already hold.
      'permissions.getEffective',
      // Whether role data is readable at all — the one status a refused caller
      // still has to be able to read (§7.4).
      'permissions.getStoreStatus',
      'resources.getRegistryStatus',
      // The policy's shape (which key gates which path), so the UI can gate a control
      // on the permission its own call needs. Says nothing about who holds what.
      'system.actionPermissions',
      'system.version',
      'users.getCurrentUser',
      'users.logOut',
    ]);
  });

  it('declares exactly the two engine callbacks as callbacks', () => {
    const callbacks = entries
      .filter(([, entry]) => entry.kind === 'callback')
      .map(([path]) => path)
      .sort();

    expect(callbacks).toStrictEqual([
      'migrations.asyncTaskCallback',
      'migrations.userTaskCallback',
    ]);
  });

  it('routes every engine mutation through its own engine permission', () => {
    const enginePaths = procedurePaths.filter(
      (path) =>
        path.startsWith('engines.') &&
        // The pilet feed is the shell's bootstrap, declared public on purpose.
        path !== 'engines.listPilets',
    );
    for (const path of enginePaths) {
      const entry = POLICY[path as keyof typeof POLICY];
      expect(entry.kind, path).toBe('global');
      expect(
        (entry as { permission: string }).permission.startsWith(
          'platform:engine.',
        ),
        path,
      ).toBe(true);
    }
  });

  it('routes every workflow procedure through a workflow permission', () => {
    for (const path of procedurePaths.filter((p) =>
      p.startsWith('workflows.'),
    )) {
      const entry = POLICY[path as keyof typeof POLICY];
      expect(entry.kind, path).toBe('global');
      expect(
        (entry as { permission: string }).permission.startsWith(
          'platform:workflow.',
        ),
        path,
      ).toBe(true);
    }
  });
});

describe('catalogued permissions are all accounted for', () => {
  const used = new Set<string>(
    entries.flatMap(([, entry]) =>
      'permission' in entry && entry.permission ? [entry.permission] : [],
    ),
  );

  it('has no orphan permission: every key either gates an endpoint or says why not', () => {
    // A permission that gates nothing and is not declared as pending is either
    // dead or a forgotten endpoint — this is the test that keeps the two lists
    // honest as the stages land.
    const orphans = PERMISSIONS.filter(({ key }) => {
      if (used.has(key)) return false;
      if (key in NOT_YET_ENFORCED) return false;
      // Wildcards are grants, not requirements: nothing ever *requires* them.
      return !key.endsWith('*');
    }).map(({ key }) => key);

    expect(orphans).toStrictEqual([]);
  });

  it('lists nothing as pending that is already enforced', () => {
    const contradictions = Object.keys(NOT_YET_ENFORCED).filter((key) =>
      used.has(key),
    );
    expect(contradictions).toStrictEqual([]);
  });

  it('gives every pending permission a reason', () => {
    for (const [key, reason] of Object.entries(NOT_YET_ENFORCED)) {
      expect(findPermission(key), key).toBeDefined();
      expect(reason.length, key).toBeGreaterThan(20);
    }
  });
});

/**
 * `unknownId: 'unattributable'` lets a request naming a migration that does not
 * exist through to the procedure, which must then refuse it on its own. That is
 * only true where the handler's first act is `requireAccessibleMigration`, so the
 * opt-in is a claim about the procedure — and claims rot.
 *
 * Pinning both sides here makes adding or removing one a deliberate edit with the
 * audit in front of the author, rather than something that rides along in a diff.
 * `authz.test.ts` covers the behaviour the split produces.
 */
describe('unknown migration ids are only passed on where the procedure refuses them', () => {
  const inputScoped = entries.filter(
    (pair): pair is [string, Extract<PolicyEntry, { kind: 'migration' }>] =>
      pair[1].kind === 'migration' && pair[1].migration.from === 'input',
  );

  const withUnknownId = (value: 'deny' | 'unattributable' | undefined) =>
    inputScoped
      .filter(
        ([, entry]) =>
          entry.migration.from === 'input' &&
          entry.migration.unknownId === value,
      )
      .map(([path]) => path)
      .sort();

  it('passes them on for the procedures that guard themselves', () => {
    // Verified individually: each of these calls `requireAccessibleMigration`
    // (services/migration-guard.ts) as its handler's first statement, which throws
    // NOT_FOUND for a migration that does not exist before doing anything else.
    expect(withUnknownId('unattributable')).toStrictEqual([
      'migrations.clearDraftWavePlan',
      'migrations.draftWavePlan',
      'migrations.getMigration',
      'migrations.getWorkflow',
      'migrations.planWaves',
      'migrations.startWave',
      'migrations.update',
      'permissions.assignMigrationRole',
      'permissions.createMigrationPermission',
      'permissions.createMigrationRole',
      'permissions.deleteMigrationPermission',
      'permissions.deleteMigrationRole',
      'permissions.listMigrationMembers',
      'permissions.listMigrationRoles',
      'permissions.listPermissionChoices',
      'permissions.listUsers',
      'permissions.revokeMigrationRole',
      'permissions.setMigrationRolePermissions',
      'permissions.updateMigrationRole',
    ]);
  });

  it('keeps denying them everywhere else', () => {
    // These guard with `assertMigrationAccessIfKnown`, which returns *silently* for
    // a migration that does not exist. `notes.create` is the sharp one: passed on,
    // any signed-in caller could persist a note against an id that names nothing.
    expect(withUnknownId(undefined)).toStrictEqual([
      'notes.create',
      'notes.delete',
      'notes.list',
      'notes.update',
      'tasks.subscribe',
    ]);
  });

  it('says nothing rather than spelling out the default', () => {
    // 'deny' is what absence already means; writing it would create two ways to
    // say the same thing and a reason to wonder whether they differ.
    expect(withUnknownId('deny')).toStrictEqual([]);
  });
});
