/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RoleNameConflictError } from './permission-store.js';
import {
  ALICE,
  BOB,
  MIGRATION,
  OTHER_MIGRATION,
  type TestPermissionStore,
  createTestStore,
} from './test-support.js';

let harness: TestPermissionStore;

beforeEach(() => {
  harness = createTestStore();
});

afterEach(() => {
  harness.close();
});

describe('roles', () => {
  it('creates a role with its grants in one transaction', () => {
    const role = harness.migrationRole('Reader', ['migration:details.view']);

    expect(role).toMatchObject({
      name: 'Reader',
      scope: 'migration',
      migration_id: MIGRATION,
      source: 'custom',
      template_key: null,
    });
    expect(harness.store.getRole(role.id)?.permissions).toStrictEqual([
      'migration:details.view',
    ]);
  });

  it('rejects a duplicate name in the same scope', () => {
    harness.migrationRole('Reader', ['migration:details.view']);

    expect(() =>
      harness.migrationRole('Reader', ['migration:note.view']),
    ).toThrow(RoleNameConflictError);
  });

  it('allows the same name in a different migration, and as a system role', () => {
    harness.migrationRole('Reader', ['migration:details.view']);

    expect(() =>
      harness.migrationRole(
        'Reader',
        ['migration:details.view'],
        OTHER_MIGRATION,
      ),
    ).not.toThrow();
    expect(() =>
      harness.systemRole('Reader', ['platform:engine.view']),
    ).not.toThrow();
  });

  it('rejects a name already taken by another system role', () => {
    harness.systemRole('Ops', ['platform:engine.view']);
    expect(() => harness.systemRole('Ops', ['platform:metric.view'])).toThrow(
      RoleNameConflictError,
    );
  });

  it('refuses a migration role with no migration, and a system role with one', () => {
    expect(() =>
      harness.store.createRole({
        name: 'Nowhere',
        scope: 'migration',
        source: 'custom',
      }),
    ).toThrow(/requires a migrationId/);

    expect(() =>
      harness.store.createRole({
        name: 'Everywhere',
        scope: 'system',
        migrationId: MIGRATION,
        source: 'platform',
      }),
    ).toThrow(/cannot belong to a migration/);
  });

  it('enforces R4: a system role grants only global permissions', () => {
    expect(() =>
      harness.systemRole('Mixed', ['migration:details.view']),
    ).toThrow(/cannot grant the migration permission/);
    expect(() =>
      harness.systemRole('Tasks', ['mat-database:assessment']),
    ).toThrow(/cannot grant the engineTask permission/);
  });

  it('enforces R4: a migration role grants no global permission, but may grant engine tasks', () => {
    expect(() =>
      harness.migrationRole('Escalation', ['platform:engine.start']),
    ).toThrow(/cannot grant the global permission/);

    const role = harness.migrationRole('Assessor', ['mat-database:assessment']);
    expect(harness.store.getRole(role.id)?.permissions).toStrictEqual([
      'mat-database:assessment',
    ]);
  });

  it('rejects a permission string that is not a permission', () => {
    expect(() => harness.migrationRole('Broken', ['nonsense'])).toThrow(
      /Not a valid permission key/,
    );
  });

  it('renames a role and reports a missing one as false', () => {
    const role = harness.migrationRole('Reader', ['migration:details.view']);

    expect(harness.store.updateRole(role.id, { name: 'Viewer' })).toBe(true);
    expect(harness.store.getRole(role.id)?.name).toBe('Viewer');
    expect(harness.store.updateRole('no-such-role', { name: 'X' })).toBe(false);
  });

  it('rejects a rename onto an existing name', () => {
    harness.migrationRole('Reader', ['migration:details.view']);
    const other = harness.migrationRole('Writer', ['migration:note.write']);

    expect(() =>
      harness.store.updateRole(other.id, { name: 'Reader' }),
    ).toThrow(RoleNameConflictError);
  });

  it('lists roles by scope and migration', () => {
    harness.systemRole('Ops', ['platform:engine.view']);
    harness.migrationRole('Reader', ['migration:details.view']);
    harness.migrationRole('Other', ['migration:details.view'], OTHER_MIGRATION);

    expect(
      harness.store.listRoles({ scope: 'system' }).map((role) => role.name),
    ).toStrictEqual(['Ops']);
    expect(
      harness.store
        .listRoles({ scope: 'migration', migrationId: MIGRATION })
        .map((role) => role.name),
    ).toStrictEqual(['Reader']);
    expect(harness.store.listRoles()).toHaveLength(3);
  });

  it('finds a predefined role by its template key within its scope', () => {
    const system = harness.store.createRole({
      name: 'System Admin',
      scope: 'system',
      source: 'platform',
      templateKey: 'system-admin',
      permissions: ['platform:*'],
    });
    const scoped = harness.store.createRole({
      name: 'Migration Admin',
      scope: 'migration',
      migrationId: MIGRATION,
      source: 'platform',
      templateKey: 'migration-admin',
      permissions: ['migration:*'],
    });

    expect(
      harness.store.findRoleByTemplate({
        scope: 'system',
        templateKey: 'system-admin',
      })?.id,
    ).toBe(system.id);
    expect(
      harness.store.findRoleByTemplate({
        scope: 'migration',
        migrationId: MIGRATION,
        templateKey: 'migration-admin',
      })?.id,
    ).toBe(scoped.id);
    // The same template in another migration is a different role (decision O3).
    expect(
      harness.store.findRoleByTemplate({
        scope: 'migration',
        migrationId: OTHER_MIGRATION,
        templateKey: 'migration-admin',
      }),
    ).toBeUndefined();
  });

  it('cascades grants, assignments and group mappings when a role is deleted', () => {
    const role = harness.systemRole('Ops', ['platform:engine.view']);
    harness.store.assignUserRole({ userId: ALICE, roleId: role.id });
    harness.store.setGroupRoleMapping({
      groupName: 'mat-admins',
      roleId: role.id,
    });

    expect(harness.store.deleteRole(role.id)).toBe(true);

    expect(harness.count('roles')).toBe(0);
    expect(harness.count('role_permissions')).toBe(0);
    expect(harness.count('user_roles')).toBe(0);
    expect(harness.count('group_role_mappings')).toBe(0);
    expect(harness.store.deleteRole(role.id)).toBe(false);
  });
});

describe('setRolePermissions', () => {
  it('replaces the set and reports whether anything changed', () => {
    const role = harness.migrationRole('Reader', ['migration:details.view']);

    expect(
      harness.store.setRolePermissions(role.id, [
        'migration:details.view',
        'migration:note.view',
      ]),
    ).toBe(true);
    expect(harness.store.getRole(role.id)?.permissions).toStrictEqual([
      'migration:details.view',
      'migration:note.view',
    ]);

    // Re-applying the same set is a no-op, not an error.
    expect(
      harness.store.setRolePermissions(role.id, [
        'migration:note.view',
        'migration:details.view',
      ]),
    ).toBe(false);
  });

  it('removes the keys left out', () => {
    const role = harness.migrationRole('Reader', [
      'migration:details.view',
      'migration:note.view',
    ]);

    harness.store.setRolePermissions(role.id, ['migration:note.view']);

    expect(harness.store.getRole(role.id)?.permissions).toStrictEqual([
      'migration:note.view',
    ]);
  });

  it('clears every grant when given an empty set', () => {
    const role = harness.migrationRole('Reader', ['migration:details.view']);

    expect(harness.store.setRolePermissions(role.id, [])).toBe(true);

    expect(harness.store.getRole(role.id)?.permissions).toStrictEqual([]);
  });

  it('still enforces the scope rule, and leaves the role untouched when it fails', () => {
    const role = harness.migrationRole('Reader', ['migration:details.view']);

    expect(() =>
      harness.store.setRolePermissions(role.id, ['platform:engine.start']),
    ).toThrow(/cannot grant the global permission/);
    expect(harness.store.getRole(role.id)?.permissions).toStrictEqual([
      'migration:details.view',
    ]);
  });

  it('is false for a role that does not exist', () => {
    expect(harness.store.setRolePermissions('no-such-role', [])).toBe(false);
  });
});

describe('role assignment', () => {
  it('assigns a role once and denormalises its migration', () => {
    const role = harness.migrationRole('Reader', ['migration:details.view']);

    expect(
      harness.store.assignUserRole({
        userId: ALICE,
        roleId: role.id,
        assignedBy: BOB,
      }),
    ).toBe(true);
    // A repeat assignment is a no-op rather than an error.
    expect(
      harness.store.assignUserRole({ userId: ALICE, roleId: role.id }),
    ).toBe(false);

    expect(harness.store.listAssignments({ migrationId: MIGRATION })).toEqual([
      {
        user_id: ALICE,
        role_id: role.id,
        migration_id: MIGRATION,
        assigned_by: BOB,
        assigned_at: expect.any(String),
      },
    ]);
  });

  it('will not assign a role that does not exist', () => {
    expect(
      harness.store.assignUserRole({ userId: ALICE, roleId: 'no-such-role' }),
    ).toBe(false);
    expect(harness.count('user_roles')).toBe(0);
  });

  it('revokes an assignment, and reports a missing one as false', () => {
    const role = harness.migrationRole('Reader', ['migration:details.view']);
    harness.store.assignUserRole({ userId: ALICE, roleId: role.id });

    expect(
      harness.store.revokeUserRole({ userId: ALICE, roleId: role.id }),
    ).toBe(true);
    expect(
      harness.store.revokeUserRole({ userId: ALICE, roleId: role.id }),
    ).toBe(false);
  });

  it('lists a user’s roles, narrowed by scope', () => {
    const system = harness.systemRole('Ops', ['platform:engine.view']);
    const scoped = harness.migrationRole('Reader', ['migration:details.view']);
    harness.store.assignUserRole({ userId: ALICE, roleId: system.id });
    harness.store.assignUserRole({ userId: ALICE, roleId: scoped.id });

    expect(harness.store.listUserRoles({ userId: ALICE })).toHaveLength(2);
    expect(
      harness.store
        .listUserRoles({ userId: ALICE, scope: 'system' })
        .map((role) => role.name),
    ).toStrictEqual(['Ops']);
    expect(
      harness.store
        .listUserRoles({ userId: ALICE, migrationId: MIGRATION })
        .map((role) => role.name),
    ).toStrictEqual(['Reader']);
    expect(harness.store.listUserRoles({ userId: BOB })).toStrictEqual([]);
  });
});

describe('permissionsForUser', () => {
  it('is empty for a user with no roles — the R10/AC1 baseline', () => {
    expect(
      harness.store.permissionsForUser({ userId: ALICE, groups: [] }),
    ).toStrictEqual(new Set());
  });

  it('unions the grants of every role held (R3)', () => {
    const viewer = harness.migrationRole('Viewer', ['migration:details.view']);
    const noter = harness.migrationRole('Noter', [
      'migration:note.view',
      'migration:note.write',
    ]);
    harness.store.assignUserRole({ userId: ALICE, roleId: viewer.id });
    harness.store.assignUserRole({ userId: ALICE, roleId: noter.id });

    expect(
      harness.store.permissionsForUser({
        userId: ALICE,
        migrationId: MIGRATION,
      }),
    ).toStrictEqual(
      new Set([
        'migration:details.view',
        'migration:note.view',
        'migration:note.write',
      ]),
    );
  });

  it('unions system and migration grants, and leaves other migrations out', () => {
    const ops = harness.systemRole('Ops', ['platform:engine.view']);
    const here = harness.migrationRole('Reader', ['migration:details.view']);
    const there = harness.migrationRole(
      'Reader',
      ['migration:note.view'],
      OTHER_MIGRATION,
    );
    for (const role of [ops, here, there]) {
      harness.store.assignUserRole({ userId: ALICE, roleId: role.id });
    }

    expect(
      harness.store.permissionsForUser({
        userId: ALICE,
        migrationId: MIGRATION,
      }),
    ).toStrictEqual(
      new Set(['platform:engine.view', 'migration:details.view']),
    );
    // With no migration asked about, only the global half is returned.
    expect(harness.store.permissionsForUser({ userId: ALICE })).toStrictEqual(
      new Set(['platform:engine.view']),
    );
  });

  it('confers a system role through a Cognito group mapping (R8)', () => {
    const admin = harness.systemRole('System Admin', ['platform:*']);
    harness.store.setGroupRoleMapping({
      groupName: 'mat-admins',
      roleId: admin.id,
    });

    // No user_roles row at all — the group alone confers it.
    expect(
      harness.store.permissionsForUser({
        userId: ALICE,
        groups: ['mat-admins'],
      }),
    ).toStrictEqual(new Set(['platform:*']));
    expect(
      harness.store.permissionsForUser({ userId: ALICE, groups: ['other'] }),
    ).toStrictEqual(new Set());
    expect(harness.store.permissionsForUser({ userId: ALICE })).toStrictEqual(
      new Set(),
    );
  });

  it('confers no migration-scoped grant through a group', () => {
    // The invariant `canRunTaskSomewhere` relies on (raised in review of !417, which
    // asked whether that user-keyed lookup silently drops group grants): a Cognito group
    // confers **system** roles only. Even with a group mapped straight at a migration
    // role, the group clause is restricted to `scope = 'system'`, so nothing
    // migration-scoped travels that way — and engine-task permissions can only be held
    // by migration roles (asserted above), so there is no group path to an engine task.
    const role = harness.migrationRole('Operator', ['mat-database:discovery']);
    harness.store.setGroupRoleMapping({
      groupName: 'mat-operators',
      roleId: role.id,
    });

    expect(
      harness.store.permissionsForUser({
        userId: ALICE,
        groups: ['mat-operators'],
        migrationId: MIGRATION,
      }),
    ).toStrictEqual(new Set());
    expect(
      harness.store.migrationIdsWithPermission({
        userId: ALICE,
        permission: 'mat-database:discovery',
      }).size,
    ).toBe(0);
  });

  it('unions the universal role for any user id — but not for none', () => {
    // The Users role is held by template key rather than by assignment, so the only
    // thing standing between "every user" and "everyone, signed in or not" is the
    // user id being non-empty. A blank id is not a user with no roles; it is nobody.
    // (Review of !417 found the first version of this query unioning it regardless.)
    harness.store.createRole({
      name: 'Users',
      scope: 'system',
      source: 'platform',
      templateKey: 'users',
      permissions: ['platform:migration.create'],
    });

    // Somebody with no assignment at all still holds it.
    expect(
      harness.store.permissionsForUser({ userId: 'never-seen-before' }),
    ).toStrictEqual(new Set(['platform:migration.create']));

    // Nobody holds nothing.
    expect(harness.store.permissionsForUser({ userId: '' })).toStrictEqual(
      new Set(),
    );
    expect(
      harness.store.permissionsForUser({ userId: '', groups: [] }),
    ).toStrictEqual(new Set());
    expect(
      harness.store.permissionsForUser({ userId: '', migrationId: MIGRATION }),
    ).toStrictEqual(new Set());
  });

  it('does not let another user’s assignment leak', () => {
    const role = harness.migrationRole('Reader', ['migration:details.view']);
    harness.store.assignUserRole({ userId: BOB, roleId: role.id });

    expect(
      harness.store.permissionsForUser({
        userId: ALICE,
        migrationId: MIGRATION,
      }),
    ).toStrictEqual(new Set());
  });
});

describe('migrationIdsWithPermission', () => {
  it('returns the migrations where a role grants the permission', () => {
    const here = harness.migrationRole('Reader', ['migration:details.view']);
    const there = harness.migrationRole(
      'Noter',
      ['migration:note.view'],
      OTHER_MIGRATION,
    );
    harness.store.assignUserRole({ userId: ALICE, roleId: here.id });
    harness.store.assignUserRole({ userId: ALICE, roleId: there.id });

    expect(
      harness.store.migrationIdsWithPermission({
        userId: ALICE,
        permission: 'migration:details.view',
      }),
    ).toStrictEqual(new Set([MIGRATION]));
  });

  it('matches through a wildcard grant, using the matcher not SQL', () => {
    const admin = harness.migrationRole('Migration Admin', ['migration:*']);
    harness.store.assignUserRole({ userId: ALICE, roleId: admin.id });

    expect(
      harness.store.migrationIdsWithPermission({
        userId: ALICE,
        permission: 'migration:details.view',
      }),
    ).toStrictEqual(new Set([MIGRATION]));
    // `migration:*` reaches engine tasks too (R4/R5).
    expect(
      harness.store.migrationIdsWithPermission({
        userId: ALICE,
        permission: 'mat-database:assessment',
      }),
    ).toStrictEqual(new Set([MIGRATION]));
  });

  it('ignores system roles — a global grant is not migration membership', () => {
    const ops = harness.systemRole('Ops', ['platform:*']);
    harness.store.assignUserRole({ userId: ALICE, roleId: ops.id });

    expect(
      harness.store.migrationIdsWithPermission({
        userId: ALICE,
        permission: 'migration:details.view',
      }),
    ).toStrictEqual(new Set());
  });
});

describe('user directory', () => {
  it('records a user and refreshes last_seen_at without losing known fields', () => {
    harness.store.upsertUser({
      userId: ALICE,
      email: 'alice@example.com',
      sub: 'sub-1',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
    });
    // A later request whose token carries no email must not erase it.
    harness.store.upsertUser({
      userId: ALICE,
      lastSeenAt: '2026-02-01T00:00:00.000Z',
    });

    expect(harness.store.getUser(ALICE)).toStrictEqual({
      user_id: ALICE,
      email: 'alice@example.com',
      sub: 'sub-1',
      last_seen_at: '2026-02-01T00:00:00.000Z',
    });
  });

  it('lists users in id order', () => {
    harness.store.upsertUser({ userId: BOB });
    harness.store.upsertUser({ userId: ALICE });

    expect(harness.store.listUsers().map((user) => user.user_id)).toStrictEqual(
      [ALICE, BOB],
    );
  });
});

describe('custom permissions', () => {
  it('declares a migration-scoped permission once', () => {
    expect(
      harness.store.createCustomPermission({
        key: 'migration:details.view',
        migrationId: MIGRATION,
        kind: 'migration',
        description: 'Read this migration',
      }),
    ).toBe(true);
    // A repeat declaration is a no-op.
    expect(
      harness.store.createCustomPermission({
        key: 'migration:details.view',
        migrationId: MIGRATION,
        kind: 'migration',
      }),
    ).toBe(false);

    expect(harness.store.listCustomPermissions(MIGRATION)).toHaveLength(1);
  });

  it('declares an engine task permission (R5)', () => {
    expect(
      harness.store.createCustomPermission({
        key: 'mat-database:assessment',
        migrationId: MIGRATION,
        kind: 'engineTask',
      }),
    ).toBe(true);
  });

  it('refuses a key whose kind does not match, and any global key', () => {
    expect(() =>
      harness.store.createCustomPermission({
        key: 'mat-database:assessment',
        migrationId: MIGRATION,
        kind: 'migration',
      }),
    ).toThrow(/is a engineTask permission, not migration/);

    expect(() =>
      harness.store.createCustomPermission({
        key: 'platform:engine.start',
        migrationId: MIGRATION,
        // Deliberately mis-declared: the guard must reject the key either way.
        kind: 'migration',
      }),
    ).toThrow();
  });

  it('scopes declarations to their own migration', () => {
    harness.store.createCustomPermission({
      key: 'mat-database:assessment',
      migrationId: MIGRATION,
      kind: 'engineTask',
    });

    expect(harness.store.listCustomPermissions(OTHER_MIGRATION)).toStrictEqual(
      [],
    );
  });

  it('deletes a declaration, and reports a missing one as false', () => {
    harness.store.createCustomPermission({
      key: 'mat-database:assessment',
      migrationId: MIGRATION,
      kind: 'engineTask',
    });

    expect(
      harness.store.deleteCustomPermission({
        key: 'mat-database:assessment',
        migrationId: MIGRATION,
      }),
    ).toBe(true);
    expect(
      harness.store.deleteCustomPermission({
        key: 'mat-database:assessment',
        migrationId: MIGRATION,
      }),
    ).toBe(false);
  });
});

describe('deleteMigrationScope', () => {
  it('removes the migration’s roles, grants, assignments and custom permissions', () => {
    const reader = harness.migrationRole('Reader', ['migration:details.view']);
    const admin = harness.migrationRole('Migration Admin', ['migration:*']);
    harness.store.assignUserRole({ userId: ALICE, roleId: admin.id });
    harness.store.assignUserRole({ userId: BOB, roleId: reader.id });
    harness.store.createCustomPermission({
      key: 'mat-database:assessment',
      migrationId: MIGRATION,
      kind: 'engineTask',
    });

    expect(harness.store.deleteMigrationScope(MIGRATION)).toBe(2);

    expect(harness.count('roles')).toBe(0);
    expect(harness.count('role_permissions')).toBe(0);
    expect(harness.count('user_roles')).toBe(0);
    expect(harness.count('custom_permissions')).toBe(0);
  });

  it('leaves other migrations and the system scope alone', () => {
    const ops = harness.systemRole('Ops', ['platform:engine.view']);
    harness.store.assignUserRole({ userId: ALICE, roleId: ops.id });
    harness.migrationRole('Reader', ['migration:details.view']);
    const other = harness.migrationRole(
      'Reader',
      ['migration:details.view'],
      OTHER_MIGRATION,
    );
    harness.store.assignUserRole({ userId: ALICE, roleId: other.id });
    harness.store.createCustomPermission({
      key: 'mat-database:assessment',
      migrationId: OTHER_MIGRATION,
      kind: 'engineTask',
    });

    harness.store.deleteMigrationScope(MIGRATION);

    expect(
      harness.store.listRoles().map((role) => [role.scope, role.migration_id]),
    ).toStrictEqual([
      ['migration', OTHER_MIGRATION],
      ['system', null],
    ]);
    expect(harness.count('user_roles')).toBe(2);
    expect(harness.store.listCustomPermissions(OTHER_MIGRATION)).toHaveLength(
      1,
    );
  });

  it('is zero for a migration that owns nothing', () => {
    expect(harness.store.deleteMigrationScope('never-existed')).toBe(0);
  });
});
