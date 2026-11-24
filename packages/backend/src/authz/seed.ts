/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  GROUP_ROLE_MAPPINGS,
  MIGRATION_ADMIN_TEMPLATE_KEY,
  MIGRATION_ROLE_TEMPLATES,
  type RoleTemplate,
  STARTER_ROLE_TEMPLATES,
  type StarterEngineTaskSelector,
  SYSTEM_ROLE_TEMPLATES,
  findRoleTemplate,
} from './catalogue.js';
import {
  type RoleTemplateStore,
  getRoleTemplateStore,
} from '../services/permissions/role-template-store.js';
import {
  PermissionStore,
  getPermissionStore,
} from '../services/permissions/permission-store.js';
import type { RoleRow } from '../schema/permissions.js';

/**
 * Recorded as the actor on rows the reconciliation writes, so `created_by` /
 * `granted_by` never point at whoever happened to trigger the boot.
 */
const PLATFORM_ACTOR = 'platform';

/**
 * Reconcile the code-owned predefined roles into the database (R8, decision O1).
 *
 * Rows rather than code-only lookups, because `user_roles` needs a real foreign
 * key to point at — and because they are reconciled from the templates on **every
 * boot**, shipping a new predefined role or adding a permission to an existing one
 * is a code change that upgrades every installation in place, with no data
 * migration to write.
 *
 * Shaped like `services/core-engine.ts`'s `ensureCoreEngineRegistered`: read the
 * current state, move it toward the desired state, and keep the whole body inside
 * a `try/catch` that only logs — a permission database that cannot be seeded must
 * not stop the backend booting. In deployed mode the effect of an unseeded
 * database is that nobody has any role, which the authz plugin turns into denial
 * (fail closed, §7.4); the `mat-admins` group mapping is the recovery path.
 */
export function ensureSystemRoles(store?: PermissionStore): void {
  try {
    const resolved = store ?? getPermissionStore();

    for (const template of SYSTEM_ROLE_TEMPLATES) {
      reconcileRole(resolved, template);
    }

    for (const mapping of GROUP_ROLE_MAPPINGS) {
      const template = findRoleTemplate(mapping.templateKey);
      if (!template) {
        console.error(
          `[Authz] Group mapping references unknown role template ${mapping.templateKey}`,
        );
        continue;
      }
      const role = resolved.findRoleByTemplate({
        scope: template.scope,
        templateKey: template.templateKey,
      });
      if (!role) continue;
      if (
        resolved.setGroupRoleMapping({
          groupName: mapping.groupName,
          roleId: role.id,
        })
      ) {
        console.log(
          `[Authz] Mapped Cognito group ${mapping.groupName} to role "${role.name}"`,
        );
      }
    }
  } catch (err) {
    console.error('[Authz] Failed to reconcile predefined system roles:', err);
  }
}

/**
 * Populate a migration's predefined roles and give its owner the Migration Admin
 * role (R3, R7).
 *
 * The roles are **copied** from the templates per migration (decision O3), so a
 * Migration Admin editing this migration's roles never affects another's. It is
 * idempotent, which is what lets it double as the repair path
 * (`ensureMigrationRoles`) for migrations created before this stage or where the
 * original seeding failed.
 *
 * Failure only logs: a migration must not fail to be created because its roles
 * could not be written. The owner keeps full permissions regardless — ownership
 * short-circuits in `decide.ts` and does not depend on the role assignment
 * existing (R3).
 */
export function seedMigrationRoles(
  migrationId: string,
  ownerUserId?: string,
  store?: PermissionStore,
  options?: SeedMigrationRolesOptions,
): void {
  try {
    const resolved = store ?? getPermissionStore();

    for (const template of MIGRATION_ROLE_TEMPLATES) {
      const existing = resolved.findRoleByTemplate({
        scope: 'migration',
        migrationId,
        templateKey: template.templateKey,
      });
      const role =
        existing ??
        resolved.createRole({
          name: template.name,
          description: template.description,
          scope: 'migration',
          migrationId,
          source: 'platform',
          templateKey: template.templateKey,
          permissions: template.permissions,
          createdBy: PLATFORM_ACTOR,
        });

      if (existing) {
        // Code-owned permission set: what the template says now wins.
        resolved.setRolePermissions(
          role.id,
          template.permissions,
          PLATFORM_ACTOR,
        );
      }

      if (
        ownerUserId &&
        template.templateKey === MIGRATION_ADMIN_TEMPLATE_KEY
      ) {
        if (
          resolved.assignUserRole({
            userId: ownerUserId,
            roleId: role.id,
            assignedBy: PLATFORM_ACTOR,
          })
        ) {
          console.log(
            `[Authz] Assigned ${template.name} in migration ${migrationId} to its owner`,
          );
        }
      }
    }

    if (options?.applyRoleTemplate) {
      copyRoleTemplate(resolved, migrationId, options);
    }
  } catch (err) {
    console.error(
      `[Authz] Failed to seed roles for migration ${migrationId}:`,
      err,
    );
  }
}

/**
 * The repair path: make sure a migration has its predefined roles and that its
 * owner holds Migration Admin.
 *
 * The same operation as the seeding minus the role template — see
 * `applyRoleTemplate`. Named for the intent at the call site.
 */
export function ensureMigrationRoles(
  migrationId: string,
  ownerUserId?: string,
  store?: PermissionStore,
): void {
  seedMigrationRoles(migrationId, ownerUserId, store);
}

/**
 * Create or update one predefined role from its template.
 *
 * A role is identified by its `template_key`, not its name, so an operator
 * renaming a predefined role does not cause the next boot to create a duplicate.
 * Custom roles have no template key and are never touched here.
 */
function reconcileRole(
  store: PermissionStore,
  template: RoleTemplate,
): RoleRow {
  const existing = store.findRoleByTemplate({
    scope: template.scope,
    templateKey: template.templateKey,
  });

  if (!existing) {
    const created = store.createRole({
      name: template.name,
      description: template.description,
      scope: template.scope,
      source: 'platform',
      templateKey: template.templateKey,
      permissions: template.permissions,
      // Attributed to the platform rather than to a user, so an audit of who
      // granted what never points at whoever happened to trigger the boot.
      createdBy: PLATFORM_ACTOR,
    });
    console.log(`[Authz] Created predefined role "${template.name}"`);
    return created;
  }

  if (template.permissionsEditable) {
    // An editable role's template keys are a **floor**, not the whole set: an operator
    // may add to it, and replacing the set on every boot would silently undo that. So
    // the baseline is unioned in — which also repairs a baseline key removed directly
    // in the database.
    const current = new Set(store.permissionsOfRole(existing.id));
    const missing = template.permissions.filter((key) => !current.has(key));
    if (missing.length > 0) {
      store.setRolePermissions(
        existing.id,
        [...current, ...missing],
        PLATFORM_ACTOR,
      );
      console.log(
        `[Authz] Restored baseline permission(s) on role "${existing.name}": ` +
          missing.join(', '),
      );
    }
  } else if (
    // The permission set is code-owned: whatever the template says now wins, so a
    // permission added to a template in a release reaches existing installations.
    store.setRolePermissions(existing.id, template.permissions, PLATFORM_ACTOR)
  ) {
    console.log(`[Authz] Updated permissions of role "${existing.name}"`);
  }

  // The description is code-owned too, but the *name* is not overwritten: it is
  // the unique key operators see, and it may have been localised or adjusted.
  if (existing.description !== template.description) {
    store.updateRole(existing.id, { description: template.description });
  }

  return existing;
}

/** How a migration is seeded beyond its code-owned roles. */
export interface SeedMigrationRolesOptions {
  /**
   * Copy a migration role template's roles as well. Set at **creation** only.
   *
   * The repair path (`ensureMigrationRoles`) runs on every read of a migration's
   * roles, so if it copied a template too, opening the Access tab of a migration
   * created last year would silently add today's default roles to it. A template is
   * a starting point for a *new* migration, not a rule applied retroactively.
   */
  readonly applyRoleTemplate?: boolean;
  /**
   * Which template to copy. Absent means the default one; absent *and* no default
   * means only the code-owned roles, which is what every migration created before
   * this feature has.
   */
  readonly roleTemplateId?: string | null;
  /** Injectable for tests. */
  readonly templateStore?: RoleTemplateStore;
}

/**
 * Copy a migration role template's roles into a new migration.
 *
 * The roles are written as `custom`, because that is what they are from the
 * migration's point of view: a Migration Admin can rename, re-permission or delete
 * any of them, and nothing reconciles them back. The template is a starting point,
 * not a live link (decision O3, extended) — editing the template later, or deleting
 * it, leaves existing migrations exactly as they are.
 *
 * Idempotent along with the rest of the seeding: a role whose name is already taken
 * in this migration is skipped rather than replaced, so the repair path
 * (`ensureMigrationRoles`) cannot overwrite an operator's edits, and a template role
 * that collides with the code-owned Migration Admin cannot displace it.
 */
function copyRoleTemplate(
  store: PermissionStore,
  migrationId: string,
  options?: SeedMigrationRolesOptions,
): void {
  const templates = options?.templateStore ?? getRoleTemplateStore();

  const template = options?.roleTemplateId
    ? templates.getTemplateWithRoles(options.roleTemplateId)
    : (() => {
        const fallback = templates.defaultTemplate();
        return fallback
          ? templates.getTemplateWithRoles(fallback.id)
          : undefined;
      })();

  if (!template) {
    if (options?.roleTemplateId) {
      console.warn(
        `[Authz] Migration role template ${options.roleTemplateId} not found; ` +
          `migration ${migrationId} was seeded with its predefined roles only`,
      );
    }
    return;
  }

  const taken = new Set(
    store
      .listRoles({ scope: 'migration', migrationId })
      .map((role) => role.name.toLowerCase()),
  );

  let created = 0;
  for (const role of template.roles) {
    if (taken.has(role.name.toLowerCase())) continue;
    try {
      store.createRole({
        name: role.name,
        description: role.description,
        scope: 'migration',
        migrationId,
        source: 'custom',
        permissions: role.permissions,
        createdBy: PLATFORM_ACTOR,
      });
      taken.add(role.name.toLowerCase());
      created += 1;
    } catch (err) {
      // One unusable role — a permission the catalogue no longer has, say — must
      // not cost the others.
      console.warn(
        `[Authz] Could not create role "${role.name}" from template ` +
          `"${template.name}" in migration ${migrationId}:`,
        err,
      );
    }
  }

  if (created > 0) {
    console.log(
      `[Authz] Seeded migration ${migrationId} with ${created} role(s) from ` +
        `template "${template.name}"`,
    );
  }
}

/**
 * Create the starter migration role templates, once, on an installation that has none.
 *
 * Only when there are **no** templates at all: an operator who deleted every template
 * meant to, and one who edited a starter does not want it restored on the next boot.
 * That is why this is not shaped like `ensureSystemRoles`, which deliberately does
 * overwrite.
 *
 * The engine-task selectors in the catalogue are resolved here against the tasks the
 * platform has actually discovered (R5). That creates a timing question, because at
 * boot the engines are usually not up yet:
 *
 * - **At boot** (`deferWhileNoTasksKnown`), an empty task store most likely means "not
 *   discovered yet", so seeding waits rather than creating a database template with no
 *   database tasks in it.
 * - **On a read** of the templates — the admin page or the create-migration form — an
 *   empty task store most likely means "this deployment has no engines", so the
 *   templates are created with their catalogued permissions and nothing invented.
 *
 * Either way it runs at most once per installation, and whichever call gets there first
 * is the one that does it.
 */
export async function ensureStarterRoleTemplates(options?: {
  readonly templateStore?: RoleTemplateStore;
  /** Injectable for tests; defaults to the discovered task definitions. */
  readonly listTaskDefinitions?: () => Promise<
    readonly {
      readonly name: string;
      readonly engineName: string;
      readonly taskName: string;
    }[]
  >;
  /** Wait rather than seed while no task has been discovered yet — see above. */
  readonly deferWhileNoTasksKnown?: boolean;
  /**
   * Checked *after* the await and before the first write.
   *
   * This function suspends on task discovery, which can take as long as the
   * engines take to come up, and nothing cancels it. Without this it could
   * still be writing after the instance had released the write lease — the
   * overlap the lease exists to remove — and the write is not covered by the
   * `holdsWriteLease()` guard that the synchronous seeding gets.
   */
  readonly shouldProceed?: () => boolean;
}): Promise<void> {
  try {
    const templates = options?.templateStore ?? getRoleTemplateStore();
    if (templates.countTemplates() > 0) return;

    const discovered = await (options?.listTaskDefinitions?.() ?? []);

    if (discovered.length === 0 && options?.deferWhileNoTasksKnown) {
      console.log(
        '[Authz] No engine tasks discovered yet; deferring the starter migration ' +
          'role templates until they are, so the engine roles are not created empty',
      );
      return;
    }

    if (options?.shouldProceed && !options.shouldProceed()) {
      console.log(
        '[Authz] No longer the writer (or shutting down); not seeding the ' +
          'starter migration role templates',
      );
      return;
    }

    for (const [index, starter] of STARTER_ROLE_TEMPLATES.entries()) {
      const template = templates.createTemplate({
        name: starter.name,
        description: starter.description,
        // The first is the default: the create-migration form has to preselect one.
        isDefault: index === 0,
        createdBy: PLATFORM_ACTOR,
      });

      for (const role of starter.roles) {
        const engineTasks = selectEngineTasks(discovered, role.engineTasks);
        templates.createRole({
          templateId: template.id,
          name: role.name,
          description: role.description,
          permissions: [...role.permissions, ...engineTasks],
        });
        if (role.engineTasks && engineTasks.length === 0) {
          console.warn(
            `[Authz] Starter role "${role.name}" in "${starter.name}" was created ` +
              `without engine tasks: none discovered for ${role.engineTasks.engineName}`,
          );
        }
      }

      console.log(
        `[Authz] Created the starter migration role template "${template.name}" ` +
          `with ${starter.roles.length} role(s)`,
      );
    }
  } catch (err) {
    console.error(
      '[Authz] Failed to create the starter migration role templates:',
      err,
    );
  }
}

/**
 * The discovered tasks a starter role's selector asks for, as permission strings.
 *
 * Matching is on the task's **own** name rather than the qualified one, so
 * `startingWith: 'review'` means what it reads as and is not thrown off by the engine
 * prefix.
 */
function selectEngineTasks(
  discovered: readonly {
    readonly name: string;
    readonly engineName: string;
    readonly taskName: string;
  }[],
  selector?: StarterEngineTaskSelector,
): string[] {
  if (!selector) return [];

  const lower = (value: string) => value.toLowerCase();
  return discovered
    .filter((task) => task.engineName === selector.engineName)
    .filter((task) => {
      const name = lower(task.taskName);
      if (
        selector.startingWith &&
        !name.startsWith(lower(selector.startingWith))
      ) {
        return false;
      }
      if (
        selector.notStartingWith &&
        name.startsWith(lower(selector.notStartingWith))
      ) {
        return false;
      }
      return true;
    })
    .map((task) => task.name)
    .sort();
}
