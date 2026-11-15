/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ALL_PERMISSIONS,
  GLOBAL_PERMISSION_KEYS,
  GLOBAL_PERMISSIONS,
  GROUP_ROLE_MAPPINGS,
  MIGRATION_PERMISSION_KEYS,
  MAT_ADMINS_GROUP,
  MIGRATION_ADMIN_TEMPLATE_KEY,
  MIGRATION_PERMISSIONS,
  MIGRATION_ROLE_TEMPLATES,
  PERMISSIONS,
  ROLE_TEMPLATES,
  SYSTEM_ADMIN_TEMPLATE_KEY,
  STARTER_ROLE_TEMPLATES,
  SYSTEM_ROLE_TEMPLATES,
  USERS_BASELINE_PERMISSIONS,
  USERS_TEMPLATE_KEY,
  editableRoleBaseline,
  isUniversalRole,
  expandGlobalPermissions,
  expandMigrationPermissions,
  findPermission,
  findRoleTemplate,
} from './catalogue.js';
import { isValidPermission, permissionKind } from './grammar.js';
import { matches } from './match.js';

describe('PERMISSIONS', () => {
  it('declares no key twice', () => {
    const keys = PERMISSIONS.map((permission) => permission.key);
    expect(keys).toHaveLength(new Set(keys).size);
  });

  it.each(PERMISSIONS)(
    '$key parses to the kind it declares and has a description',
    ({ key, kind, description }) => {
      expect(isValidPermission(key)).toBe(true);
      expect(permissionKind(key)).toBe(kind);
      expect(description.length).toBeGreaterThan(0);
    },
  );

  it('splits into the global and migration sets with nothing left over', () => {
    expect(GLOBAL_PERMISSIONS.length + MIGRATION_PERMISSIONS.length).toBe(
      PERMISSIONS.length,
    );
    expect(GLOBAL_PERMISSIONS.every((p) => p.key.startsWith('platform:'))).toBe(
      true,
    );
    expect(
      MIGRATION_PERMISSIONS.every((p) => p.key.startsWith('migration:')),
    ).toBe(true);
  });

  it('derives the key arrays from the same single declaration', () => {
    // Each key is written once, as a key of the catalogue objects; the arrays,
    // the literal types and PERMISSIONS all come off that one declaration, so
    // there is nothing that can fall out of step.
    expect([...GLOBAL_PERMISSION_KEYS]).toEqual(
      GLOBAL_PERMISSIONS.map((permission) => permission.key),
    );
    expect([...MIGRATION_PERMISSION_KEYS]).toEqual(
      MIGRATION_PERMISSIONS.map((permission) => permission.key),
    );
    expect(PERMISSIONS.map((permission) => permission.key)).toEqual([
      ...GLOBAL_PERMISSION_KEYS,
      ...MIGRATION_PERMISSION_KEYS,
    ]);
  });

  it('catalogues the two super-user wildcards', () => {
    expect(findPermission('platform:*')?.kind).toBe('global');
    expect(findPermission('migration:*')?.kind).toBe('migration');
  });

  it('has nothing to say about an engine task, which is discovered not declared', () => {
    expect(findPermission('mat-database:assessment')).toBeUndefined();
  });
});

describe('role templates', () => {
  it('uses a unique template key per role', () => {
    const keys = ROLE_TEMPLATES.map((template) => template.templateKey);
    expect(keys).toHaveLength(new Set(keys).size);
  });

  it("grants only catalogued permissions of the role's own scope (R4)", () => {
    for (const template of ROLE_TEMPLATES) {
      const expectedKind = template.scope === 'system' ? 'global' : 'migration';
      for (const key of template.permissions) {
        expect(
          findPermission(key),
          `${template.templateKey}: ${key}`,
        ).toBeDefined();
        expect(permissionKind(key), `${template.templateKey}: ${key}`).toBe(
          expectedKind,
        );
      }
    }
  });

  it('ships the system roles R8 requires, with Users as the floor', () => {
    // Users first, because it is what everyone holds before anything is granted.
    expect(SYSTEM_ROLE_TEMPLATES.map((template) => template.name)).toEqual([
      'Users',
      'System Admin',
      'Workflow Manager',
      'Migration Manager',
      'Report Manager',
    ]);
  });

  it('makes Users universal, editable, and able to create a migration', () => {
    const users = findRoleTemplate(USERS_TEMPLATE_KEY);

    expect(users?.universal).toBe(true);
    // An operator may add to it; the baseline below is a floor they cannot remove.
    expect(users?.permissionsEditable).toBe(true);
    expect([...USERS_BASELINE_PERMISSIONS]).toStrictEqual([
      'platform:migration.create',
      'platform:migration.start',
      'platform:workflow.choose',
      // Reads the console offers to everyone, both gated globally: the /dashboards
      // and /metrics pages, and a migration's own dashboards tab. Not in the floor,
      // they were unreachable for every ordinary user — and inside a migration no
      // role could have granted them, because a global permission is not something a
      // migration role can carry.
      'platform:dashboard.view',
      'platform:metric.view',
    ]);
  });

  it('gives Users nothing beyond creating a migration and the reads the console offers', () => {
    // The floor must stay a floor: no viewAll, no engine or role administration, and
    // nothing migration-scoped (those follow from ownership, R3).
    const granted = new Set(USERS_BASELINE_PERMISSIONS);
    for (const key of [
      'platform:migration.viewAll',
      'platform:migration.delete',
      'platform:migration.cancel',
      'platform:workflow.create',
      'platform:workflow.edit',
      'platform:workflow.view',
      'platform:engine.view',
      'platform:role.manage',
      'platform:role.assign',
      'platform:system.settings.view',
      // Viewing a dashboard is the floor; authoring one is Report Manager's.
      'platform:dashboard.create',
      'platform:dashboard.edit',
      'platform:dashboard.delete',
    ]) {
      expect(matches(granted, key), key).toBe(false);
    }
  });

  it('marks no other role universal or editable', () => {
    for (const template of SYSTEM_ROLE_TEMPLATES) {
      if (template.templateKey === USERS_TEMPLATE_KEY) continue;
      expect(template.universal, template.name).toBeUndefined();
      expect(template.permissionsEditable, template.name).toBeUndefined();
    }
  });

  it('ships Migration Admin as the only predefined migration role (R7)', () => {
    expect(MIGRATION_ROLE_TEMPLATES).toHaveLength(1);
    expect(MIGRATION_ROLE_TEMPLATES[0].templateKey).toBe(
      MIGRATION_ADMIN_TEMPLATE_KEY,
    );
  });

  it('makes System Admin hold every global permission (R4)', () => {
    const systemAdmin = findRoleTemplate(SYSTEM_ADMIN_TEMPLATE_KEY);
    const granted = new Set(systemAdmin!.permissions);
    for (const { key } of GLOBAL_PERMISSIONS) {
      expect(matches(granted, key), key).toBe(true);
    }
  });

  it('makes Migration Admin hold every migration permission and every engine task (R4, R5)', () => {
    const migrationAdmin = findRoleTemplate(MIGRATION_ADMIN_TEMPLATE_KEY);
    const granted = new Set(migrationAdmin!.permissions);
    for (const { key } of MIGRATION_PERMISSIONS) {
      expect(matches(granted, key), key).toBe(true);
    }
    expect(matches(granted, 'mat-database:assessment')).toBe(true);
  });

  it('keeps Workflow Manager to workflows', () => {
    const granted = new Set(findRoleTemplate('workflow-manager')!.permissions);
    expect(matches(granted, 'platform:workflow.create')).toBe(true);
    expect(matches(granted, 'platform:workflow.delete')).toBe(true);
    expect(matches(granted, 'platform:workflow.execute')).toBe(true);
    expect(matches(granted, 'platform:engine.start')).toBe(false);
    expect(matches(granted, 'platform:migration.create')).toBe(false);
    expect(matches(granted, 'platform:system.settings.edit')).toBe(false);
  });

  it('keeps Migration Manager to the migration lifecycle', () => {
    // The workflow read it used to restate now belongs to Users, which every
    // Migration Manager also holds — see the Users cases above.
    const granted = new Set(findRoleTemplate('migration-manager')!.permissions);
    for (const key of [
      'platform:migration.create',
      'platform:migration.delete',
      'platform:migration.start',
      'platform:migration.cancel',
      'platform:migration.viewAll',
    ]) {
      expect(matches(granted, key), key).toBe(true);
    }
    // Read only, though — authoring belongs to Workflow Manager.
    expect(matches(granted, 'platform:workflow.create')).toBe(false);
    expect(matches(granted, 'platform:workflow.edit')).toBe(false);
    expect(matches(granted, 'platform:workflow.delete')).toBe(false);
    expect(matches(granted, 'platform:engine.register')).toBe(false);
    // Seeing every migration is not the same as administering one.
    expect(matches(granted, 'migration:role.manage')).toBe(false);
  });

  it('gives Report Manager dashboards and aggregate metrics only (O7)', () => {
    const granted = new Set(findRoleTemplate('report-manager')!.permissions);
    expect(matches(granted, 'platform:dashboard.create')).toBe(true);
    expect(matches(granted, 'platform:dashboard.delete')).toBe(true);
    expect(matches(granted, 'platform:metric.view')).toBe(true);
    // Row-level resource reads stay migration-scoped.
    expect(matches(granted, 'migration:resource.view')).toBe(false);
    expect(matches(granted, 'platform:migration.viewAll')).toBe(false);
  });

  it('is unknown-template safe', () => {
    expect(findRoleTemplate('no-such-role')).toBeUndefined();
  });
});

describe('group role mappings', () => {
  it('maps the mat-admins Cognito group to System Admin (R8)', () => {
    expect(GROUP_ROLE_MAPPINGS).toEqual([
      { groupName: MAT_ADMINS_GROUP, templateKey: SYSTEM_ADMIN_TEMPLATE_KEY },
    ]);
    expect(MAT_ADMINS_GROUP).toBe('mat-admins');
  });

  it('maps only to roles that exist', () => {
    for (const mapping of GROUP_ROLE_MAPPINGS) {
      expect(findRoleTemplate(mapping.templateKey)?.scope).toBe('system');
    }
  });
});

describe('expandGlobalPermissions', () => {
  it('expands a wildcard into every concrete global key it covers', () => {
    const expanded = expandGlobalPermissions(new Set(['platform:*']));

    // Every catalogued global permission, and no wildcard: the UI tests
    // membership, and `platform:*` is a grant shorthand rather than something a
    // control is ever gated on.
    expect(expanded).toEqual(
      GLOBAL_PERMISSION_KEYS.filter((key) => !key.endsWith('*')),
    );
    expect(expanded.some((key) => key.endsWith('*'))).toBe(false);
  });

  it('expands a prefix wildcard to that prefix only', () => {
    const expanded = expandGlobalPermissions(new Set(['platform:dashboard.*']));

    expect(expanded).toContain('platform:dashboard.create');
    expect(expanded).toContain('platform:dashboard.edit');
    expect(expanded).not.toContain('platform:engine.view');
  });

  it('keeps concrete grants as they are, and drops nothing else in', () => {
    expect(expandGlobalPermissions(new Set(['platform:engine.view']))).toEqual([
      'platform:engine.view',
    ]);
  });

  it('leaves out migration-scoped keys, which are not global', () => {
    const expanded = expandGlobalPermissions(ALL_PERMISSIONS);

    expect(expanded.every((key) => key.startsWith('platform:'))).toBe(true);
    expect(expanded).not.toContain('migration:details.view');
  });

  it('answers empty for a caller who holds nothing', () => {
    expect(expandGlobalPermissions(new Set())).toEqual([]);
  });
});

describe('expandMigrationPermissions', () => {
  it('expands both scopes, since a global grant applies inside a migration too', () => {
    const expanded = expandMigrationPermissions(
      new Set(['platform:migration.viewAll', 'migration:role.*']),
    );

    expect(expanded).toContain('platform:migration.viewAll');
    expect(expanded).toContain('migration:role.manage');
    expect(expanded).toContain('migration:role.assign');
    expect(expanded).not.toContain('migration:details.edit');
    expect(expanded.some((key) => key.endsWith('*'))).toBe(false);
  });

  it('passes discovered engine-task grants through unchanged', () => {
    // There is no catalogue of engine tasks to expand against — the names come
    // from the engines — so a granted `<engine>:<task>` is reported as it is.
    const expanded = expandMigrationPermissions(
      new Set(['mat-database:discovery', 'mat-core:*']),
    );

    expect(expanded).toContain('mat-database:discovery');
    expect(expanded).toContain('mat-core:*');
  });

  it('reports no engine task for a caller who holds migration:* instead', () => {
    // Documented consequence: `migration:*` does grant every engine task (R4/R5),
    // but there is nothing to enumerate, so the UI must ask rather than infer.
    const expanded = expandMigrationPermissions(new Set(['migration:*']));

    expect(expanded).toContain('migration:details.view');
    expect(
      expanded.some((key) => key.includes(':') && key.startsWith('mat-')),
    ).toBe(false);
  });
});

describe('isUniversalRole / editableRoleBaseline', () => {
  const row = (templateKey: string | null, source = 'platform') => ({
    template_key: templateKey,
    source,
  });

  it('recognises the Users role from its template key', () => {
    expect(isUniversalRole(row(USERS_TEMPLATE_KEY))).toBe(true);
    expect(isUniversalRole(row(SYSTEM_ADMIN_TEMPLATE_KEY))).toBe(false);
    expect(isUniversalRole(row(null))).toBe(false);
    // A key this build does not know is not universal: a rename cannot widen anything.
    expect(isUniversalRole(row('something-else'))).toBe(false);
  });

  it('offers a baseline only for a role whose template says it is editable', () => {
    expect(editableRoleBaseline(row(USERS_TEMPLATE_KEY))).toStrictEqual(
      USERS_BASELINE_PERMISSIONS,
    );
    expect(
      editableRoleBaseline(row(SYSTEM_ADMIN_TEMPLATE_KEY)),
    ).toBeUndefined();
    expect(editableRoleBaseline(row('migration-manager'))).toBeUndefined();
  });

  it('offers none for a custom role: there is no template to take a floor from', () => {
    // A custom role is wholly the operator's, so "which permissions must it keep?" has
    // no answer here — it is edited through the ordinary role endpoints.
    expect(editableRoleBaseline(row(null, 'custom'))).toBeUndefined();
    expect(
      editableRoleBaseline(row(USERS_TEMPLATE_KEY, 'custom')),
    ).toBeUndefined();
  });
});

/**
 * The console shows the *purpose* of a predefined role or starter template in the UI
 * language, not the English stored here (its **name** stays English — `reconcileRole`
 * never overwrites a name, so translating it would disagree with the API and the audit
 * trail). The frontend decides whether a starter template's purpose is still the seeded
 * one by comparing it against its own `en` bundle, so that bundle has to carry these
 * strings verbatim. Reword a description below and this fails — update
 * `packages/frontend/src/i18n/locales/<locale>/common.json` in the same change, or
 * every locale silently falls back to English for that row.
 */
describe('the purposes the console localises', () => {
  const EN_COMMON = JSON.parse(
    readFileSync(
      join(__dirname, '../../../frontend/src/i18n/locales/en/common.json'),
      'utf-8',
    ),
  ) as {
    predefined: {
      rolePurpose: Record<string, string>;
      templatePurpose: Record<string, string>;
      templateRolePurpose: Record<string, string>;
    };
  };

  /** Display name → the slug the frontend bundles it under. */
  const TEMPLATE_SLUGS: Record<string, string> = {
    Standard: 'standard',
    'DB Migration Roles': 'db-migration-roles',
  };
  const TEMPLATE_ROLE_SLUGS: Record<string, string> = {
    'Migration Operator': 'migration-operator',
    Reviewer: 'reviewer',
    'Read only': 'read-only',
    'DB Specialist': 'db-specialist',
  };

  // Both scopes: the system roles on Admin → System → Roles, and Migration Admin in
  // every migration's Access tab.
  it.each(ROLE_TEMPLATES.map((t) => [t.templateKey, t.description]))(
    'predefined role %s has its description in the en bundle',
    (templateKey, description) => {
      expect(EN_COMMON.predefined.rolePurpose[templateKey]).toBe(description);
    },
  );

  it.each(STARTER_ROLE_TEMPLATES.map((t) => [t.name, t.description]))(
    'starter template "%s" has its description in the en bundle',
    (name, description) => {
      const slug = TEMPLATE_SLUGS[name];
      expect(slug, `no slug mapped for template "${name}"`).toBeDefined();
      expect(EN_COMMON.predefined.templatePurpose[slug]).toBe(description);
    },
  );

  it.each(
    STARTER_ROLE_TEMPLATES.flatMap((template) =>
      template.roles.map((role) => [role.name, role.description] as const),
    ),
  )(
    'starter role "%s" has its description in the en bundle',
    (name, description) => {
      const slug = TEMPLATE_ROLE_SLUGS[name];
      expect(slug, `no slug mapped for role "${name}"`).toBeDefined();
      expect(EN_COMMON.predefined.templateRolePurpose[slug]).toBe(description);
    },
  );
});
