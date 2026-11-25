/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { getPermissionDatabase } from './db.js';

/**
 * Migration role templates: the sets of roles a new migration is seeded with.
 *
 * A template is a *recipe*, not a grant. Nothing here is held by a user and none of
 * it takes part in an authorization decision — `seedMigrationRoles` copies a
 * template's roles into a migration as ordinary migration roles, and from that
 * moment the copy is the migration's own (decision O3, extended). Editing a
 * template later, or deleting it, therefore cannot change what anyone may do in a
 * migration that already exists.
 *
 * Kept out of the `roles` spine for that reason: rows that grant nothing have no
 * business on the path every permission check walks. The cost is the CRUD below;
 * the benefit is that `permissionsForUser` is untouched by this feature.
 *
 * Shaped like `PermissionStore`: parameters in the API's `camelCase`, rows in the
 * database's `snake_case`, and the database resolved on first use so an unopenable
 * file fails at the point of use rather than at module load.
 */

/** A template name is what the create-migration dropdown shows, so it is unique. */
export class TemplateNameConflictError extends Error {
  constructor(readonly templateName: string) {
    super(`A migration role template named "${templateName}" already exists`);
    this.name = 'TemplateNameConflictError';
  }
}

/** A role name is unique within its template, for the same reason. */
export class TemplateRoleNameConflictError extends Error {
  constructor(
    readonly roleName: string,
    readonly templateId: string,
  ) {
    super(
      `A role named "${roleName}" already exists in this migration role template`,
    );
    this.name = 'TemplateRoleNameConflictError';
  }
}

/**
 * Refusing to delete the default *while other templates exist*: the create-migration
 * form preselects it, so removing it without naming a successor would leave that form
 * with a list and no selection.
 *
 * Deleting the **last** template is allowed, and is how an operator clears the space —
 * the starter templates are then seeded again on the next read, since an installation
 * with no templates is exactly the case they exist for. Refusing that too would leave no
 * way back from a set of templates an operator no longer wants.
 */
export class DefaultTemplateDeletionError extends Error {
  constructor(readonly templateName: string) {
    super(
      `"${templateName}" is the default migration role template. Make another ` +
        `template the default before deleting it.`,
    );
    this.name = 'DefaultTemplateDeletionError';
  }
}

export interface TemplateRow {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly is_default: number;
  readonly created_by: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface TemplateRoleRow {
  readonly id: string;
  readonly template_id: string;
  readonly name: string;
  readonly description: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface TemplateRoleWithPermissions extends TemplateRoleRow {
  readonly permissions: string[];
}

export interface TemplateWithRoles extends TemplateRow {
  readonly roles: TemplateRoleWithPermissions[];
}

const nowIso = (): string => new Date().toISOString();

/**
 * Which unique constraint a write tripped.
 *
 * SQLite names the *columns* for an index over plain columns ("UNIQUE constraint
 * failed: migration_role_templates.name") and the *index* only for one over an
 * expression — which is why the roles store matches on index names and this one
 * matches on the qualified column.
 */
function isUniqueViolation(err: unknown, constraint: string): boolean {
  return (
    err instanceof Error &&
    'code' in err &&
    typeof (err as { code?: unknown }).code === 'string' &&
    (err as { code: string }).code.startsWith('SQLITE_CONSTRAINT') &&
    err.message.includes(constraint)
  );
}

export class RoleTemplateStore {
  /** Only set when a caller injects one (tests). Production resolves per access. */
  private readonly injectedDb: Database.Database | undefined;

  constructor(db?: Database.Database) {
    this.injectedDb = db;
  }

  // Not memoised: see the note in resource-registry-store.ts. A handle captured
  // while this instance was waiting for the write lease is read-only, and would
  // stay read-only for the life of the process.
  private get db(): Database.Database {
    return this.injectedDb ?? getPermissionDatabase();
  }

  // ------------------------------------------------------------- templates

  createTemplate(input: {
    name: string;
    description?: string | null;
    /** Only the first template may claim it implicitly; otherwise ask explicitly. */
    isDefault?: boolean;
    createdBy?: string | null;
    id?: string;
  }): TemplateRow {
    const id = input.id ?? randomUUID();
    const at = nowIso();
    const row: TemplateRow = {
      id,
      name: input.name,
      description: input.description ?? null,
      is_default: input.isDefault ? 1 : 0,
      created_by: input.createdBy ?? null,
      created_at: at,
      updated_at: at,
    };

    const insert = this.db.transaction(() => {
      if (row.is_default === 1) this.clearDefault();
      this.db
        .prepare(
          `INSERT INTO migration_role_templates
             (id, name, description, is_default, created_by, created_at, updated_at)
           VALUES
             (@id, @name, @description, @is_default, @created_by, @created_at,
              @updated_at)`,
        )
        .run(row);
    });

    try {
      insert();
    } catch (err) {
      if (isUniqueViolation(err, 'migration_role_templates.name')) {
        throw new TemplateNameConflictError(input.name);
      }
      throw err;
    }
    return row;
  }

  /** Renames or re-describes a template. False when it is gone. */
  updateTemplate(
    id: string,
    changes: { name?: string; description?: string | null },
  ): boolean {
    const current = this.getTemplate(id);
    if (!current) return false;

    const next = {
      id,
      name: changes.name ?? current.name,
      description:
        changes.description === undefined
          ? current.description
          : changes.description,
      updated_at: nowIso(),
    };

    try {
      this.db
        .prepare(
          `UPDATE migration_role_templates
              SET name = @name, description = @description, updated_at = @updated_at
            WHERE id = @id`,
        )
        .run(next);
    } catch (err) {
      if (isUniqueViolation(err, 'migration_role_templates.name')) {
        throw new TemplateNameConflictError(next.name);
      }
      throw err;
    }
    return true;
  }

  /**
   * Makes one template the default, clearing whichever held it. Both halves in one
   * transaction, because the partial unique index would reject the second write on
   * its own.
   */
  setDefaultTemplate(id: string): boolean {
    const template = this.getTemplate(id);
    if (!template) return false;
    if (template.is_default === 1) return false;

    this.db.transaction(() => {
      this.clearDefault();
      this.db
        .prepare(
          `UPDATE migration_role_templates
              SET is_default = 1, updated_at = @at WHERE id = @id`,
        )
        .run({ id, at: nowIso() });
    })();
    return true;
  }

  /** Roles and their permissions go with it, by cascade. */
  deleteTemplate(id: string): boolean {
    const template = this.getTemplate(id);
    if (!template) return false;
    // The default may not be deleted out from under the create-migration form while
    // there are others to choose between; the last one may, which is the reset path.
    if (template.is_default === 1 && this.countTemplates() > 1) {
      throw new DefaultTemplateDeletionError(template.name);
    }
    return (
      this.db
        .prepare(`DELETE FROM migration_role_templates WHERE id = ?`)
        .run(id).changes > 0
    );
  }

  /**
   * A template and all its roles, name-ordered.
   *
   * Deep-copied wholesale by `duplicateTemplate`, and read as-is by the editor, so
   * one query shape serves both.
   */
  getTemplate(id: string): TemplateRow | undefined {
    return this.db
      .prepare(`SELECT * FROM migration_role_templates WHERE id = ?`)
      .get(id) as TemplateRow | undefined;
  }

  getTemplateWithRoles(id: string): TemplateWithRoles | undefined {
    const template = this.getTemplate(id);
    if (!template) return undefined;
    return { ...template, roles: this.listRoles(id) };
  }

  /** Every template with its roles, default first and then by name. */
  listTemplates(): TemplateWithRoles[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM migration_role_templates
          ORDER BY is_default DESC, name COLLATE NOCASE ASC`,
      )
      .all() as TemplateRow[];
    return rows.map((row) => ({ ...row, roles: this.listRoles(row.id) }));
  }

  /** The default template, if one is set. */
  defaultTemplate(): TemplateRow | undefined {
    return this.db
      .prepare(`SELECT * FROM migration_role_templates WHERE is_default = 1`)
      .get() as TemplateRow | undefined;
  }

  countTemplates(): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS n FROM migration_role_templates`)
      .get() as { n: number };
    return row.n;
  }

  /**
   * Copies a template, its roles and their permissions under a new name.
   *
   * Never inherits the default flag: duplicating is how a curator drafts a
   * variation, and a draft silently becoming the default for every new migration
   * would be a surprise.
   */
  duplicateTemplate(input: {
    id: string;
    name: string;
    createdBy?: string | null;
  }): TemplateWithRoles | undefined {
    const source = this.getTemplateWithRoles(input.id);
    if (!source) return undefined;

    const copy = this.db.transaction(() => {
      const created = this.createTemplate({
        name: input.name,
        description: source.description,
        createdBy: input.createdBy,
      });
      for (const role of source.roles) {
        this.createRole({
          templateId: created.id,
          name: role.name,
          description: role.description,
          permissions: role.permissions,
        });
      }
      return created;
    });

    const created = copy();
    return this.getTemplateWithRoles(created.id);
  }

  // ----------------------------------------------------------------- roles

  createRole(input: {
    templateId: string;
    name: string;
    description?: string | null;
    permissions?: readonly string[];
    id?: string;
  }): TemplateRoleWithPermissions {
    const id = input.id ?? randomUUID();
    const at = nowIso();
    const row: TemplateRoleRow = {
      id,
      template_id: input.templateId,
      name: input.name,
      description: input.description ?? null,
      created_at: at,
      updated_at: at,
    };
    const permissions = [...(input.permissions ?? [])];

    const insert = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO migration_role_template_roles
             (id, template_id, name, description, created_at, updated_at)
           VALUES
             (@id, @template_id, @name, @description, @created_at, @updated_at)`,
        )
        .run(row);
      this.grantAll(id, permissions);
      this.touchTemplate(input.templateId);
    });

    try {
      insert();
    } catch (err) {
      if (isUniqueViolation(err, 'migration_role_template_roles.name')) {
        throw new TemplateRoleNameConflictError(input.name, input.templateId);
      }
      throw err;
    }
    return { ...row, permissions };
  }

  updateRole(
    id: string,
    changes: { name?: string; description?: string | null },
  ): boolean {
    const current = this.getRole(id);
    if (!current) return false;

    const next = {
      id,
      name: changes.name ?? current.name,
      description:
        changes.description === undefined
          ? current.description
          : changes.description,
      updated_at: nowIso(),
    };

    try {
      this.db
        .prepare(
          `UPDATE migration_role_template_roles
              SET name = @name, description = @description, updated_at = @updated_at
            WHERE id = @id`,
        )
        .run(next);
    } catch (err) {
      if (isUniqueViolation(err, 'migration_role_template_roles.name')) {
        throw new TemplateRoleNameConflictError(next.name, current.template_id);
      }
      throw err;
    }
    this.touchTemplate(current.template_id);
    return true;
  }

  /** Replaces a role's permission set. False when nothing changed. */
  setRolePermissions(roleId: string, permissions: readonly string[]): boolean {
    const role = this.getRole(roleId);
    if (!role) return false;

    const desired = [...new Set(permissions)].sort();
    const current = this.permissionsOfRole(roleId);
    if (
      current.length === desired.length &&
      current.every((key, index) => key === desired[index])
    ) {
      return false;
    }

    this.db.transaction(() => {
      this.db
        .prepare(
          `DELETE FROM migration_role_template_permissions WHERE role_id = ?`,
        )
        .run(roleId);
      this.grantAll(roleId, desired);
      this.touchTemplate(role.template_id);
    })();
    return true;
  }

  deleteRole(id: string): boolean {
    const role = this.getRole(id);
    if (!role) return false;
    const deleted =
      this.db
        .prepare(`DELETE FROM migration_role_template_roles WHERE id = ?`)
        .run(id).changes > 0;
    if (deleted) this.touchTemplate(role.template_id);
    return deleted;
  }

  getRole(id: string): TemplateRoleRow | undefined {
    return this.db
      .prepare(`SELECT * FROM migration_role_template_roles WHERE id = ?`)
      .get(id) as TemplateRoleRow | undefined;
  }

  listRoles(templateId: string): TemplateRoleWithPermissions[] {
    const roles = this.db
      .prepare(
        `SELECT * FROM migration_role_template_roles
          WHERE template_id = ? ORDER BY name COLLATE NOCASE ASC`,
      )
      .all(templateId) as TemplateRoleRow[];
    return roles.map((role) => ({
      ...role,
      permissions: this.permissionsOfRole(role.id),
    }));
  }

  permissionsOfRole(roleId: string): string[] {
    return (
      this.db
        .prepare(
          `SELECT permission_key FROM migration_role_template_permissions
            WHERE role_id = ? ORDER BY permission_key ASC`,
        )
        .all(roleId) as { permission_key: string }[]
    ).map((row) => row.permission_key);
  }

  // --------------------------------------------------------------- private

  private grantAll(roleId: string, permissions: readonly string[]): void {
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO migration_role_template_permissions
         (role_id, permission_key) VALUES (?, ?)`,
    );
    for (const key of new Set(permissions)) insert.run(roleId, key);
  }

  private clearDefault(): void {
    this.db
      .prepare(
        `UPDATE migration_role_templates
            SET is_default = 0, updated_at = @at WHERE is_default = 1`,
      )
      .run({ at: nowIso() });
  }

  /** A template's `updated_at` covers its roles too: they are what it *is*. */
  private touchTemplate(templateId: string): void {
    this.db
      .prepare(
        `UPDATE migration_role_templates SET updated_at = @at WHERE id = @id`,
      )
      .run({ id: templateId, at: nowIso() });
  }
}

let singleton: RoleTemplateStore | undefined;

/** The process-wide store, constructed lazily for the same reason as the roles one. */
export function getRoleTemplateStore(): RoleTemplateStore {
  return (singleton ??= new RoleTemplateStore());
}
