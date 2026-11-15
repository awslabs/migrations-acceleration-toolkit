/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAT_ADMINS_GROUP,
  SYSTEM_ADMIN_TEMPLATE_KEY,
  SYSTEM_ROLE_TEMPLATES,
} from './catalogue.js';
import {
  ensureMigrationRoles,
  ensureStarterRoleTemplates,
  ensureSystemRoles,
  seedMigrationRoles,
} from './seed.js';
import {
  DATABASE_STARTER_ROLE_TEMPLATE,
  STARTER_ROLE_TEMPLATE,
  USERS_BASELINE_PERMISSIONS,
  USERS_TEMPLATE_KEY,
} from './catalogue.js';
import {
  ALICE,
  BOB,
  MIGRATION,
  OTHER_MIGRATION,
  type TestPermissionStore,
  createTestStore,
} from '../services/permissions/test-support.js';

let harness: TestPermissionStore;

beforeEach(() => {
  harness = createTestStore();
});

afterEach(() => {
  harness.close();
  vi.restoreAllMocks();
});

const roleNames = () =>
  harness.store
    .listRoles({ scope: 'system' })
    .map((role) => role.name)
    .sort();

describe('ensureSystemRoles', () => {
  it('creates every predefined system role with its permissions (R8)', () => {
    ensureSystemRoles(harness.store);

    expect(roleNames()).toStrictEqual(
      SYSTEM_ROLE_TEMPLATES.map((template) => template.name).sort(),
    );

    const admin = harness.store.findRoleByTemplate({
      scope: 'system',
      templateKey: SYSTEM_ADMIN_TEMPLATE_KEY,
    });
    expect(admin).toMatchObject({
      source: 'platform',
      migration_id: null,
      // Attributed to the platform, never to whoever triggered the boot.
      created_by: 'platform',
    });
    expect(harness.store.getRole(admin!.id)?.permissions).toStrictEqual([
      'platform:*',
    ]);
    expect(
      harness.db
        .prepare(
          `SELECT DISTINCT granted_by FROM role_permissions WHERE role_id = ?`,
        )
        .all(admin!.id),
    ).toStrictEqual([{ granted_by: 'platform' }]);
  });

  it('maps mat-admins to System Admin, so the deployment admin works on first login', () => {
    ensureSystemRoles(harness.store);

    const admin = harness.store.findRoleByTemplate({
      scope: 'system',
      templateKey: SYSTEM_ADMIN_TEMPLATE_KEY,
    });
    expect(harness.store.listGroupRoleMappings()).toStrictEqual([
      { group_name: MAT_ADMINS_GROUP, role_id: admin!.id },
    ]);
  });

  // Called on every boot, so this is the property that matters most.
  it('is idempotent across boots', () => {
    ensureSystemRoles(harness.store);
    const before = harness.store.listRoles({ scope: 'system' });

    ensureSystemRoles(harness.store);
    ensureSystemRoles(harness.store);

    const after = harness.store.listRoles({ scope: 'system' });
    expect(after).toHaveLength(before.length);
    expect(after.map((role) => role.id).sort()).toStrictEqual(
      before.map((role) => role.id).sort(),
    );
    expect(harness.store.listGroupRoleMappings()).toHaveLength(1);
  });

  it('adds a permission that a later release put in the template', () => {
    ensureSystemRoles(harness.store);
    const workflowManager = harness.store.findRoleByTemplate({
      scope: 'system',
      templateKey: 'workflow-manager',
    })!;
    // Simulate the shipped role having drifted from the template: a permission
    // was removed from the row and one this build does not ship was added.
    harness.store.setRolePermissions(workflowManager.id, [
      'platform:engine.view',
    ]);

    ensureSystemRoles(harness.store);

    expect(
      harness.store.getRole(workflowManager.id)?.permissions,
    ).toStrictEqual(['platform:workflow.*']);
  });

  it('keeps the same role row when an operator has renamed it', () => {
    ensureSystemRoles(harness.store);
    const ops = harness.store.findRoleByTemplate({
      scope: 'system',
      templateKey: 'workflow-manager',
    })!;
    harness.store.updateRole(ops.id, { name: 'Pipeline Manager' });

    ensureSystemRoles(harness.store);

    // Identity is the template key, not the name: reconciling must not create a
    // second role, and must not rename the operator's choice back.
    const roles = harness.store.listRoles({ scope: 'system' });
    expect(
      roles.filter((role) => role.template_key === 'workflow-manager'),
    ).toHaveLength(1);
    expect(harness.store.getRole(ops.id)?.name).toBe('Pipeline Manager');
  });

  it('leaves custom roles and user assignments alone', () => {
    const custom = harness.systemRole('Auditor', ['platform:metric.view']);
    harness.store.assignUserRole({ userId: ALICE, roleId: custom.id });
    const migrationRole = harness.migrationRole('Reader', [
      'migration:details.view',
    ]);

    ensureSystemRoles(harness.store);

    expect(harness.store.getRole(custom.id)?.permissions).toStrictEqual([
      'platform:metric.view',
    ]);
    expect(harness.store.listUserRoles({ userId: ALICE })).toHaveLength(1);
    expect(
      harness.store.listRoles({ scope: 'migration', migrationId: MIGRATION }),
    ).toHaveLength(1);
    expect(migrationRole.template_key).toBeNull();
  });

  it('logs and continues when the store is unusable, so boot is never blocked', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    harness.close(); // Every query against a closed database throws.

    expect(() => ensureSystemRoles(harness.store)).not.toThrow();
    expect(error).toHaveBeenCalled();

    harness = createTestStore(); // afterEach closes this one.
  });
});

describe('the Users role (the floor every authenticated user holds)', () => {
  const usersRole = () =>
    harness.store.findRoleByTemplate({
      scope: 'system',
      templateKey: USERS_TEMPLATE_KEY,
    });

  it('is created with its baseline, like the other predefined roles', () => {
    ensureSystemRoles(harness.store);

    const role = usersRole();
    expect(role?.name).toBe('Users');
    expect(harness.store.permissionsOfRole(role!.id).sort()).toStrictEqual(
      [...USERS_BASELINE_PERMISSIONS].sort(),
    );
  });

  it('keeps what an operator added across a boot', () => {
    // Every other predefined role has its set *replaced* from code on each boot. This
    // one is a floor, so reconciliation unions instead — otherwise an operator's
    // addition would quietly disappear on the next deployment.
    ensureSystemRoles(harness.store);
    const role = usersRole();
    harness.store.setRolePermissions(role!.id, [
      ...USERS_BASELINE_PERMISSIONS,
      'platform:engine.view',
    ]);

    ensureSystemRoles(harness.store);

    expect(harness.store.permissionsOfRole(role!.id)).toContain(
      'platform:engine.view',
    );
  });

  it('restores a baseline permission removed behind its back', () => {
    ensureSystemRoles(harness.store);
    const role = usersRole();
    harness.store.setRolePermissions(role!.id, ['platform:engine.view']);

    ensureSystemRoles(harness.store);

    const granted = harness.store.permissionsOfRole(role!.id);
    for (const key of USERS_BASELINE_PERMISSIONS) {
      expect(granted, key).toContain(key);
    }
    // And still keeps the addition.
    expect(granted).toContain('platform:engine.view');
  });

  it('needs no assignment: nobody is recorded as holding it', () => {
    ensureSystemRoles(harness.store);

    expect(
      harness.store
        .listAssignments({ migrationId: null })
        .filter((assignment) => assignment.role_id === usersRole()?.id),
    ).toEqual([]);
  });

  it('agrees with the template key the store unions in', () => {
    // `permission-store.ts` cannot import the catalogue (it sits below authz), so it
    // repeats the key. This is the test that keeps the two honest.
    ensureSystemRoles(harness.store);
    const role = usersRole();

    expect(role?.template_key).toBe('users');
  });
});

describe('seedMigrationRoles (R3, R7, O3)', () => {
  const migrationRoles = (migrationId = MIGRATION) =>
    harness.store.listRoles({ scope: 'migration', migrationId });

  it('creates Migration Admin and gives it to the owner', () => {
    seedMigrationRoles(MIGRATION, ALICE, harness.store);

    const roles = migrationRoles();
    expect(roles.map((role) => role.name)).toStrictEqual(['Migration Admin']);
    expect(roles[0]).toMatchObject({
      scope: 'migration',
      migration_id: MIGRATION,
      source: 'platform',
      template_key: 'migration-admin',
      created_by: 'platform',
    });
    expect(roles[0].permissions).toStrictEqual(['migration:*']);

    expect(
      harness.store
        .listUserRoles({ userId: ALICE, migrationId: MIGRATION })
        .map((role) => role.name),
    ).toStrictEqual(['Migration Admin']);
  });

  it('copies the role per migration, so editing one does not affect another (O3)', () => {
    seedMigrationRoles(MIGRATION, ALICE, harness.store);
    seedMigrationRoles(OTHER_MIGRATION, BOB, harness.store);

    const here = migrationRoles()[0];
    const there = migrationRoles(OTHER_MIGRATION)[0];
    expect(here.id).not.toBe(there.id);

    // Each migration's owner holds only their own migration's role.
    expect(harness.store.listUserRoles({ userId: ALICE })).toHaveLength(1);
    expect(
      harness.store.listUserRoles({
        userId: ALICE,
        migrationId: OTHER_MIGRATION,
      }),
    ).toStrictEqual([]);
  });

  it('is idempotent, which is what makes it usable as the repair path', () => {
    seedMigrationRoles(MIGRATION, ALICE, harness.store);
    const first = migrationRoles()[0];

    seedMigrationRoles(MIGRATION, ALICE, harness.store);
    seedMigrationRoles(MIGRATION, ALICE, harness.store);

    expect(migrationRoles()).toHaveLength(1);
    expect(migrationRoles()[0].id).toBe(first.id);
    expect(harness.count('user_roles')).toBe(1);
  });

  it('repairs a migration seeded before it had an owner', () => {
    // The Stage 5 repair path: roles exist but the owner was never assigned.
    seedMigrationRoles(MIGRATION, undefined, harness.store);
    expect(harness.count('user_roles')).toBe(0);

    seedMigrationRoles(MIGRATION, ALICE, harness.store);

    expect(
      harness.store.listUserRoles({ userId: ALICE, migrationId: MIGRATION }),
    ).toHaveLength(1);
  });

  it('re-applies the code-owned permission set to an existing role', () => {
    seedMigrationRoles(MIGRATION, ALICE, harness.store);
    const role = migrationRoles()[0];
    harness.store.setRolePermissions(role.id, ['migration:details.view']);

    seedMigrationRoles(MIGRATION, ALICE, harness.store);

    expect(harness.store.getRole(role.id)?.permissions).toStrictEqual([
      'migration:*',
    ]);
  });

  it('leaves a migration with no owner unassigned rather than inventing one (O4)', () => {
    seedMigrationRoles(MIGRATION, undefined, harness.store);

    expect(migrationRoles()).toHaveLength(1);
    expect(harness.count('user_roles')).toBe(0);
  });

  it('never throws, so a migration is still created when seeding fails', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    harness.close();

    expect(() =>
      seedMigrationRoles(MIGRATION, ALICE, harness.store),
    ).not.toThrow();
    expect(error).toHaveBeenCalled();

    harness = createTestStore(); // afterEach closes this one.
  });

  it('leaves custom roles in the migration alone', () => {
    const custom = harness.migrationRole('Reader', ['migration:details.view']);
    harness.store.assignUserRole({ userId: BOB, roleId: custom.id });

    seedMigrationRoles(MIGRATION, ALICE, harness.store);

    expect(harness.store.getRole(custom.id)?.permissions).toStrictEqual([
      'migration:details.view',
    ]);
    expect(harness.store.listUserRoles({ userId: BOB })).toHaveLength(1);
    expect(migrationRoles()).toHaveLength(2);
  });
});

describe('seeding a migration from a role template', () => {
  const migrationRoles = (migrationId = MIGRATION) =>
    harness.store.listRoles({ scope: 'migration', migrationId });
  const names = (migrationId = MIGRATION) =>
    migrationRoles(migrationId)
      .map((role) => role.name)
      .sort();

  /** A template with two roles, the second of which has no permissions. */
  function template(name = 'Standard', isDefault = false) {
    const created = harness.templates.createTemplate({ name, isDefault });
    harness.templates.createRole({
      templateId: created.id,
      name: 'Reviewer',
      description: 'Reads and comments',
      permissions: ['migration:details.view', 'migration:note.view'],
    });
    harness.templates.createRole({
      templateId: created.id,
      name: 'Bystander',
    });
    return created;
  }

  it('copies the named template’s roles alongside the code-owned ones', () => {
    const chosen = template();

    seedMigrationRoles(MIGRATION, ALICE, harness.store, {
      applyRoleTemplate: true,
      roleTemplateId: chosen.id,
      templateStore: harness.templates,
    });

    expect(names()).toStrictEqual(['Bystander', 'Migration Admin', 'Reviewer']);
    const reviewer = migrationRoles().find((role) => role.name === 'Reviewer');
    expect(reviewer).toMatchObject({
      // `custom`, because from the migration's point of view that is what it is:
      // a Migration Admin may rename, re-permission or delete it, and nothing
      // reconciles it back.
      source: 'custom',
      template_key: null,
      description: 'Reads and comments',
    });
    expect(reviewer?.permissions).toStrictEqual([
      'migration:details.view',
      'migration:note.view',
    ]);
  });

  it('uses the default template when the creator named none', () => {
    template('Lean');
    const def = template('Standard', true);
    harness.templates.createRole({
      templateId: def.id,
      name: 'Only in the default',
    });

    seedMigrationRoles(MIGRATION, ALICE, harness.store, {
      applyRoleTemplate: true,
      templateStore: harness.templates,
    });

    expect(names()).toContain('Only in the default');
  });

  it('seeds the code-owned roles only when there is no template at all', () => {
    // Which is exactly what every migration created before this feature has.
    seedMigrationRoles(MIGRATION, ALICE, harness.store, {
      applyRoleTemplate: true,
      templateStore: harness.templates,
    });

    expect(names()).toStrictEqual(['Migration Admin']);
  });

  it('still creates the migration’s own roles when the named template is gone', () => {
    seedMigrationRoles(MIGRATION, ALICE, harness.store, {
      applyRoleTemplate: true,
      roleTemplateId: 'deleted-since-the-form-loaded',
      templateStore: harness.templates,
    });

    expect(names()).toStrictEqual(['Migration Admin']);
  });

  it('never lets a template role displace the code-owned Migration Admin', () => {
    // A curator is free to name a template role "Migration Admin"; the owner's
    // role (R3, R7) is not theirs to redefine.
    const chosen = harness.templates.createTemplate({ name: 'Cheeky' });
    harness.templates.createRole({
      templateId: chosen.id,
      name: 'Migration Admin',
      permissions: ['migration:details.view'],
    });

    seedMigrationRoles(MIGRATION, ALICE, harness.store, {
      applyRoleTemplate: true,
      roleTemplateId: chosen.id,
      templateStore: harness.templates,
    });

    const admin = migrationRoles().find(
      (role) => role.name === 'Migration Admin',
    );
    expect(migrationRoles()).toHaveLength(1);
    expect(admin).toMatchObject({ source: 'platform' });
    expect(admin?.permissions).toStrictEqual(['migration:*']);
  });

  it('is idempotent: the repair path does not duplicate or overwrite', () => {
    const chosen = template();
    seedMigrationRoles(MIGRATION, ALICE, harness.store, {
      applyRoleTemplate: true,
      roleTemplateId: chosen.id,
      templateStore: harness.templates,
    });
    const reviewer = migrationRoles().find((role) => role.name === 'Reviewer');
    harness.store.setRolePermissions(reviewer!.id, ['migration:note.write']);

    seedMigrationRoles(MIGRATION, ALICE, harness.store, {
      applyRoleTemplate: true,
      roleTemplateId: chosen.id,
      templateStore: harness.templates,
    });

    expect(names()).toStrictEqual(['Bystander', 'Migration Admin', 'Reviewer']);
    // The operator's edit survives: a template is a starting point, not a live link.
    expect(
      migrationRoles().find((role) => role.name === 'Reviewer')?.permissions,
    ).toStrictEqual(['migration:note.write']);
  });

  it('leaves migrations alone when the template changes afterwards (O3)', () => {
    const chosen = template();
    seedMigrationRoles(MIGRATION, ALICE, harness.store, {
      applyRoleTemplate: true,
      roleTemplateId: chosen.id,
      templateStore: harness.templates,
    });

    const templateReviewer = harness.templates
      .listRoles(chosen.id)
      .find((role) => role.name === 'Reviewer');
    harness.templates.setRolePermissions(templateReviewer!.id, ['migration:*']);
    harness.templates.deleteTemplate(chosen.id);

    expect(
      migrationRoles().find((role) => role.name === 'Reviewer')?.permissions,
    ).toStrictEqual(['migration:details.view', 'migration:note.view']);
  });

  it('does not pour the default template into an existing migration on repair', () => {
    // `ensureMigrationRoles` runs on every read of a migration's roles. If it applied
    // the template, opening the Access tab of a migration created last year would
    // quietly add today's default roles to it.
    template('Standard', true);
    seedMigrationRoles(MIGRATION, ALICE, harness.store, {
      templateStore: harness.templates,
    });

    ensureMigrationRoles(MIGRATION, ALICE, harness.store);

    expect(names()).toStrictEqual(['Migration Admin']);
  });

  it('gives two migrations independent copies', () => {
    const chosen = template();
    for (const [migrationId, owner] of [
      [MIGRATION, ALICE],
      [OTHER_MIGRATION, BOB],
    ] as const) {
      seedMigrationRoles(migrationId, owner, harness.store, {
        applyRoleTemplate: true,
        roleTemplateId: chosen.id,
        templateStore: harness.templates,
      });
    }

    const here = migrationRoles().find((role) => role.name === 'Reviewer');
    const there = migrationRoles(OTHER_MIGRATION).find(
      (role) => role.name === 'Reviewer',
    );
    expect(here?.id).not.toBe(there?.id);
  });
});

/** The database engine's discovered tasks, as the task manager reports them. */
const DB_TASKS = [
  {
    name: 'mat-database:discovery',
    engineName: 'mat-database',
    taskName: 'discovery',
  },
  {
    name: 'mat-database:assessment',
    engineName: 'mat-database',
    taskName: 'assessment',
  },
  {
    name: 'mat-database:reviewInventory',
    engineName: 'mat-database',
    taskName: 'reviewInventory',
  },
  {
    name: 'mat-database:reviewAssessment',
    engineName: 'mat-database',
    taskName: 'reviewAssessment',
  },
  // Another engine's task, which neither database role should pick up.
  { name: 'mat-core:add', engineName: 'mat-core', taskName: 'add' },
];

describe('ensureStarterRoleTemplates', () => {
  const seed = (
    tasks: typeof DB_TASKS = DB_TASKS,
    options: { deferWhileNoTasksKnown?: boolean } = {},
  ) =>
    ensureStarterRoleTemplates({
      templateStore: harness.templates,
      listTaskDefinitions: async () => tasks,
      ...options,
    });

  const templateNamed = (name: string) =>
    harness.templates
      .listTemplates()
      .find((template) => template.name === name);

  const roleNamed = (templateName: string, roleName: string) =>
    templateNamed(templateName)?.roles.find((role) => role.name === roleName);

  it('creates both starter templates, with the first as the default', async () => {
    await seed();

    const templates = harness.templates.listTemplates();
    expect(templates.map((template) => template.name)).toStrictEqual([
      STARTER_ROLE_TEMPLATE.name,
      DATABASE_STARTER_ROLE_TEMPLATE.name,
    ]);
    expect(templates[0]).toMatchObject({
      is_default: 1,
      created_by: 'platform',
    });
    expect(templates[1].is_default).toBe(0);
  });

  it('leaves the Standard template engine-agnostic', async () => {
    await seed();

    expect(
      templateNamed(STARTER_ROLE_TEMPLATE.name)?.roles.map((role) => role.name),
    ).toStrictEqual(
      [...STARTER_ROLE_TEMPLATE.roles].map((role) => role.name).sort(),
    );
    const permissions = (
      templateNamed(STARTER_ROLE_TEMPLATE.name)?.roles ?? []
    ).flatMap((role) => role.permissions);
    expect(permissions.every((key) => key.startsWith('migration:'))).toBe(true);
  });

  it('gives the DB Specialist every database task except the review steps', async () => {
    // The person doing the work runs the migration; the point of a review step is that
    // somebody else looks at it.
    await seed();

    const specialist = roleNamed(
      DATABASE_STARTER_ROLE_TEMPLATE.name,
      'DB Specialist',
    );
    expect(specialist).toBeDefined();
    expect(specialist?.permissions).toContain('mat-database:discovery');
    expect(specialist?.permissions).toContain('mat-database:assessment');
    expect(specialist?.permissions).not.toContain(
      'mat-database:reviewInventory',
    );
    expect(specialist?.permissions).not.toContain(
      'mat-database:reviewAssessment',
    );
    // Another engine's tasks are not its business.
    expect(specialist?.permissions).not.toContain('mat-core:add');
    // And it keeps everything Migration Operator had.
    for (const key of STARTER_ROLE_TEMPLATE.roles.find(
      (role) => role.name === 'Migration Operator',
    )!.permissions) {
      expect(specialist?.permissions, key).toContain(key);
    }
  });

  it('gives the Reviewer exactly the review steps', async () => {
    await seed();

    const reviewer = roleNamed(DATABASE_STARTER_ROLE_TEMPLATE.name, 'Reviewer');
    expect(
      reviewer?.permissions.filter((key) => key.startsWith('mat-database:')),
    ).toStrictEqual([
      'mat-database:reviewAssessment',
      'mat-database:reviewInventory',
    ]);
    // Still a reviewer in the ordinary sense, too.
    expect(reviewer?.permissions).toContain('migration:note.write');
  });

  it('drops Read only from the database template', async () => {
    await seed();

    expect(
      templateNamed(DATABASE_STARTER_ROLE_TEMPLATE.name)?.roles.map(
        (role) => role.name,
      ),
    ).toStrictEqual(['DB Specialist', 'Reviewer']);
  });

  it('creates the database roles without engine tasks when none are discovered', async () => {
    // A deployment with no database engine gets the roles, with nothing invented.
    await seed([]);

    const specialist = roleNamed(
      DATABASE_STARTER_ROLE_TEMPLATE.name,
      'DB Specialist',
    );
    expect(specialist).toBeDefined();
    expect(
      specialist?.permissions.some((key) => key.startsWith('mat-database:')),
    ).toBe(false);
  });

  it('waits at boot while no task has been discovered yet', async () => {
    // At boot an empty task store means "the engines are not up", not "there are none",
    // and a database template with no database tasks in it would be worse than none.
    await seed([], { deferWhileNoTasksKnown: true });
    expect(harness.templates.countTemplates()).toBe(0);

    // The read that happens once they are discovered does the seeding.
    await seed(DB_TASKS, { deferWhileNoTasksKnown: true });
    expect(harness.templates.countTemplates()).toBe(2);
  });

  it('does nothing once any template exists', async () => {
    // Not reconciled like the predefined roles: from the moment they exist they are the
    // operator's to curate, and restoring them on every boot would undo their work.
    harness.templates.createTemplate({ name: 'Mine', isDefault: true });

    await seed();

    expect(harness.templates.listTemplates().map((t) => t.name)).toStrictEqual([
      'Mine',
    ]);
  });

  it('seeds a migration with the starter roles end to end', async () => {
    await seed();

    seedMigrationRoles(MIGRATION, ALICE, harness.store, {
      applyRoleTemplate: true,
      templateStore: harness.templates,
    });

    expect(
      harness.store
        .listRoles({ scope: 'migration', migrationId: MIGRATION })
        .map((role) => role.name)
        .sort(),
    ).toStrictEqual(
      [
        'Migration Admin',
        ...STARTER_ROLE_TEMPLATE.roles.map((role) => role.name),
      ].sort(),
    );
  });

  it('seeds a migration from the database template when it is chosen', async () => {
    await seed();
    const dbTemplate = templateNamed(DATABASE_STARTER_ROLE_TEMPLATE.name);

    seedMigrationRoles(MIGRATION, ALICE, harness.store, {
      applyRoleTemplate: true,
      roleTemplateId: dbTemplate?.id,
      templateStore: harness.templates,
    });

    const roles = harness.store.listRoles({
      scope: 'migration',
      migrationId: MIGRATION,
    });
    expect(roles.map((role) => role.name).sort()).toStrictEqual([
      'DB Specialist',
      'Migration Admin',
      'Reviewer',
    ]);
    expect(
      roles.find((role) => role.name === 'DB Specialist')?.permissions,
    ).toContain('mat-database:discovery');
  });
});
