/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import type {
  CustomPermissionKind,
  CustomPermissionRow,
  GroupRoleMappingRow,
  RoleRow,
  RoleScope,
  RoleSource,
  RoleWithPermissions,
  UserRoleRow,
  UserRow,
} from '../../schema/permissions.js';
import { isValidPermission, permissionKind } from '../../authz/grammar.js';
import { permissionGrants } from '../../authz/match.js';
import { getPermissionDatabase } from './db.js';

/**
 * The permission database's read/write API (R6): roles, what they grant, who
 * holds them, the user directory, and a migration's custom permissions.
 *
 * Deliberately *only* storage. It answers "what has been granted", never "is this
 * allowed" — the owner short-circuit, the System Admin elevation and the wildcard
 * decision all live in `authz/decide.ts` (Stage 3), so there is exactly one place
 * where an authorization decision is made.
 *
 * Method parameters are `camelCase` (the API's vocabulary) and returned rows are
 * `snake_case` (the database's), matching the resource registry: the procedure
 * layer bridges the two, so a client can never author a server-owned column.
 */

/**
 * A role name is unique within its scope, so the UI can offer names as the thing
 * a person recognises. Distinguished from other failures because Stage 5's
 * procedures turn it into `CONFLICT` rather than a 500.
 */
export class RoleNameConflictError extends Error {
  constructor(
    readonly roleName: string,
    readonly scope: RoleScope,
    readonly migrationId: string | null,
  ) {
    super(
      migrationId
        ? `A role named "${roleName}" already exists in migration ${migrationId}`
        : `A system role named "${roleName}" already exists`,
    );
    this.name = 'RoleNameConflictError';
  }
}

export interface CreateRoleInput {
  readonly name: string;
  readonly description?: string | null;
  readonly scope: RoleScope;
  /** Required for `migration` scope, forbidden for `system`. */
  readonly migrationId?: string | null;
  /** `platform` for the code-owned templates, `custom` for user-created roles. */
  readonly source: RoleSource;
  readonly templateKey?: string | null;
  readonly createdBy?: string | null;
  /** Granted as part of the same transaction, so a role is never half-created. */
  readonly permissions?: readonly string[];
  /** Provided only by tests and the seeder; defaults to a fresh uuid. */
  readonly id?: string;
}

export interface ListRolesFilter {
  readonly scope?: RoleScope;
  /** Only meaningful with `scope: 'migration'`; `null` matches system roles. */
  readonly migrationId?: string | null;
}

export interface EffectivePermissionsQuery {
  readonly userId: string;
  /** Cognito groups from the JWT, mapped to system roles via `group_role_mappings`. */
  readonly groups?: readonly string[];
  /** When given, the migration's roles are unioned in on top of the global ones. */
  readonly migrationId?: string;
}

interface RoleIdRow {
  id: string;
}

/** How often the permission cache checks `data_version` for other connections' commits. */
const DATA_VERSION_CHECK_MS = 5_000;

/**
 * The template key of the role every authenticated user holds.
 *
 * Duplicated from the catalogue rather than imported: `authz/catalogue.ts` imports the
 * schema types this file's rows use, and the store sits below authz in the dependency
 * order. A test asserts the two agree.
 */
const UNIVERSAL_TEMPLATE_KEY = 'users';

const nowIso = (): string => new Date().toISOString();

function isUniqueViolation(err: unknown, index: string): boolean {
  return (
    err instanceof Error &&
    'code' in err &&
    typeof (err as { code?: unknown }).code === 'string' &&
    (err as { code: string }).code.startsWith('SQLITE_CONSTRAINT') &&
    err.message.includes(index)
  );
}

export class PermissionStore {
  /** Only set when a caller injects one (tests). Production resolves per access. */
  private readonly injectedDb: Database.Database | undefined;

  constructor(db?: Database.Database) {
    this.injectedDb = db;
  }

  // Resolved on use, not in the constructor: the store is constructed at module
  // load, so resolving here would make an unopenable permission database stop
  // the backend booting. Throws PermissionStoreUnavailableError instead, at the
  // point of use.
  //
  // Not memoised, so that taking the write lease is picked up: a handle resolved
  // while this instance was still waiting for the lease is read-only, and
  // keeping it would make every write fail for the life of the process. See the
  // equivalent note in resource-registry-store.ts.
  private get db(): Database.Database {
    return this.injectedDb ?? getPermissionDatabase();
  }

  /** Cached permission sets, to save NFS round trips when /data is on EFS. */
  private permissionCache = new Map<string, Set<string>>();
  /** The database the cache was filled from, its `data_version`, and when that was last checked. */
  private permissionCacheSource?: {
    db: Database.Database;
    dataVersion: number;
    checkedAt: number;
  };

  private clearPermissionCache(): void {
    this.permissionCache.clear();
  }

  /** `data_version` only moves for other connections' commits, so our own writes clear the cache here. */
  private clearingPermissionCache<T>(write: () => T): T {
    try {
      return write();
    } finally {
      this.clearPermissionCache();
    }
  }

  /**
   * Drop the cache if another connection has committed since it was filled.
   * Reading `data_version` is itself a lock and a header read on NFS, so it is
   * checked at most every `DATA_VERSION_CHECK_MS`; a change made by the other
   * instance during a deploy is seen within that long.
   */
  private refreshPermissionCacheSource(db: Database.Database): void {
    const source = this.permissionCacheSource;
    const now = Date.now();
    const checkedRecently =
      source?.db === db && now - source.checkedAt < DATA_VERSION_CHECK_MS;
    if (checkedRecently) {
      return;
    }

    const dataVersion = db.pragma('data_version', { simple: true }) as number;
    const unchanged = source?.db === db && source.dataVersion === dataVersion;
    if (!unchanged) {
      this.permissionCache.clear();
    }
    this.permissionCacheSource = { db, dataVersion, checkedAt: now };
  }

  // ---------------------------------------------------------------- roles

  createRole(input: CreateRoleInput): RoleRow {
    const migrationId = normaliseScope(input.scope, input.migrationId);
    const permissions = input.permissions ?? [];
    assertPermissionsForScope(permissions, input.scope);

    const id = input.id ?? randomUUID();
    const at = nowIso();
    const row: RoleRow = {
      id,
      name: input.name,
      description: input.description ?? null,
      scope: input.scope,
      migration_id: migrationId,
      source: input.source,
      template_key: input.templateKey ?? null,
      created_by: input.createdBy ?? null,
      created_at: at,
      updated_at: at,
    };

    const insert = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO roles
             (id, name, description, scope, migration_id, source, template_key,
              created_by, created_at, updated_at)
           VALUES
             (@id, @name, @description, @scope, @migration_id, @source,
              @template_key, @created_by, @created_at, @updated_at)`,
        )
        .run(row);
      this.grantAll(id, permissions, input.createdBy ?? null, at);
    });

    try {
      this.clearingPermissionCache(insert);
    } catch (err) {
      if (isUniqueViolation(err, 'ux_roles_name')) {
        throw new RoleNameConflictError(input.name, input.scope, migrationId);
      }
      throw err;
    }

    return row;
  }

  /** Renames or re-describes a role. Returns false when the role is gone. */
  updateRole(
    id: string,
    changes: { name?: string; description?: string | null },
  ): boolean {
    const current = this.getRole(id);
    if (!current) return false;

    const name = changes.name ?? current.name;
    const description =
      changes.description === undefined
        ? current.description
        : changes.description;

    try {
      const result = this.clearingPermissionCache(() =>
        this.db
          .prepare(
            `UPDATE roles SET name = ?, description = ?, updated_at = ? WHERE id = ?`,
          )
          .run(name, description, nowIso(), id),
      );
      return result.changes > 0;
    } catch (err) {
      if (isUniqueViolation(err, 'ux_roles_name')) {
        throw new RoleNameConflictError(
          name,
          current.scope,
          current.migration_id,
        );
      }
      throw err;
    }
  }

  /**
   * Deletes a role. Its grants, assignments and group mappings go with it via
   * `ON DELETE CASCADE`, so no assignment can outlive the role it refers to.
   */
  deleteRole(id: string): boolean {
    return this.clearingPermissionCache(
      () =>
        this.db.prepare(`DELETE FROM roles WHERE id = ?`).run(id).changes > 0,
    );
  }

  getRole(id: string): RoleWithPermissions | undefined {
    const role = this.db.prepare(`SELECT * FROM roles WHERE id = ?`).get(id) as
      | RoleRow
      | undefined;
    return role
      ? { ...role, permissions: this.permissionsOfRole(role.id) }
      : undefined;
  }

  listRoles(filter: ListRolesFilter = {}): RoleWithPermissions[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.scope) {
      where.push('scope = ?');
      params.push(filter.scope);
    }
    if (filter.migrationId !== undefined) {
      if (filter.migrationId === null) {
        where.push('migration_id IS NULL');
      } else {
        where.push('migration_id = ?');
        params.push(filter.migrationId);
      }
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM roles
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY scope, IFNULL(migration_id, ''), name`,
      )
      .all(...params) as RoleRow[];

    return rows.map((role) => ({
      ...role,
      permissions: this.permissionsOfRole(role.id),
    }));
  }

  /**
   * The predefined role created from `templateKey` in this scope, if it exists.
   * This is the lookup the boot-time reconciliation (decision O1) and the
   * per-migration seeding (O3) both key on.
   */
  findRoleByTemplate(query: {
    scope: RoleScope;
    migrationId?: string | null;
    templateKey: string;
  }): RoleRow | undefined {
    const migrationId = normaliseScope(query.scope, query.migrationId);
    return this.db
      .prepare(
        `SELECT * FROM roles
         WHERE scope = ? AND IFNULL(migration_id, '') = IFNULL(?, '')
           AND template_key = ?`,
      )
      .get(query.scope, migrationId, query.templateKey) as RoleRow | undefined;
  }

  // ---------------------------------------------------- role permissions

  /**
   * Replaces a role's grants with exactly `permissions`. Returns whether anything
   * changed, so a caller re-applying the same set is a no-op rather than an error.
   */
  setRolePermissions(
    roleId: string,
    permissions: readonly string[],
    grantedBy?: string | null,
  ): boolean {
    const role = this.db
      .prepare(`SELECT scope FROM roles WHERE id = ?`)
      .get(roleId) as { scope: RoleScope } | undefined;
    if (!role) return false;
    assertPermissionsForScope(permissions, role.scope);

    const wanted = new Set(permissions);
    const at = nowIso();

    const apply = this.db.transaction(() => {
      const current = new Set(this.permissionsOfRole(roleId));

      let changed = false;
      for (const key of current) {
        if (wanted.has(key)) continue;
        this.db
          .prepare(
            `DELETE FROM role_permissions WHERE role_id = ? AND permission_key = ?`,
          )
          .run(roleId, key);
        changed = true;
      }
      const added = this.grantAll(
        roleId,
        [...wanted].filter((key) => !current.has(key)),
        grantedBy ?? null,
        at,
      );
      if (added > 0) changed = true;

      if (changed) {
        this.db
          .prepare(`UPDATE roles SET updated_at = ? WHERE id = ?`)
          .run(at, roleId);
      }
      return changed;
    });

    return this.clearingPermissionCache(apply);
  }

  permissionsOfRole(roleId: string): string[] {
    return (
      this.db
        .prepare(
          `SELECT permission_key FROM role_permissions
           WHERE role_id = ? ORDER BY permission_key`,
        )
        .all(roleId) as { permission_key: string }[]
    ).map((row) => row.permission_key);
  }

  // ------------------------------------------------------- role holders

  /**
   * Grants a user a role. `migration_id` is denormalised from the role so the
   * per-request lookup is one indexed read. Returns false when already assigned.
   */
  assignUserRole(input: {
    userId: string;
    roleId: string;
    assignedBy?: string | null;
  }): boolean {
    const role = this.db
      .prepare(`SELECT migration_id FROM roles WHERE id = ?`)
      .get(input.roleId) as { migration_id: string | null } | undefined;
    if (!role) return false;

    return this.clearingPermissionCache(
      () =>
        this.db
          .prepare(
            `INSERT OR IGNORE INTO user_roles
               (user_id, role_id, migration_id, assigned_by, assigned_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(
            input.userId,
            input.roleId,
            role.migration_id,
            input.assignedBy ?? null,
            nowIso(),
          ).changes > 0,
    );
  }

  revokeUserRole(input: { userId: string; roleId: string }): boolean {
    return this.clearingPermissionCache(
      () =>
        this.db
          .prepare(`DELETE FROM user_roles WHERE user_id = ? AND role_id = ?`)
          .run(input.userId, input.roleId).changes > 0,
    );
  }

  /** The roles one user holds, optionally narrowed to a scope. */
  listUserRoles(query: {
    userId: string;
    scope?: RoleScope;
    migrationId?: string | null;
  }): RoleWithPermissions[] {
    const where = ['ur.user_id = ?'];
    const params: unknown[] = [query.userId];
    if (query.scope) {
      where.push('r.scope = ?');
      params.push(query.scope);
    }
    if (query.migrationId !== undefined) {
      if (query.migrationId === null) {
        where.push('r.migration_id IS NULL');
      } else {
        where.push('r.migration_id = ?');
        params.push(query.migrationId);
      }
    }

    const rows = this.db
      .prepare(
        `SELECT r.* FROM user_roles ur
         JOIN roles r ON r.id = ur.role_id
         WHERE ${where.join(' AND ')}
         ORDER BY r.scope, IFNULL(r.migration_id, ''), r.name`,
      )
      .all(...params) as RoleRow[];

    return rows.map((role) => ({
      ...role,
      permissions: this.permissionsOfRole(role.id),
    }));
  }

  /** Every assignment in a migration (or for a user), for a members list. */
  listAssignments(
    query: { migrationId?: string | null; userId?: string } = {},
  ): UserRoleRow[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.migrationId !== undefined) {
      if (query.migrationId === null) {
        where.push('migration_id IS NULL');
      } else {
        where.push('migration_id = ?');
        params.push(query.migrationId);
      }
    }
    if (query.userId !== undefined) {
      where.push('user_id = ?');
      params.push(query.userId);
    }

    return this.db
      .prepare(
        `SELECT * FROM user_roles
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY user_id, role_id`,
      )
      .all(...params) as UserRoleRow[];
  }

  // ------------------------------------------------- group role mappings

  /** Maps a Cognito group to a system role (R8). Idempotent. */
  setGroupRoleMapping(input: { groupName: string; roleId: string }): boolean {
    return this.clearingPermissionCache(
      () =>
        this.db
          .prepare(
            `INSERT OR IGNORE INTO group_role_mappings (group_name, role_id)
             VALUES (?, ?)`,
          )
          .run(input.groupName, input.roleId).changes > 0,
    );
  }

  deleteGroupRoleMapping(input: {
    groupName: string;
    roleId: string;
  }): boolean {
    return this.clearingPermissionCache(
      () =>
        this.db
          .prepare(
            `DELETE FROM group_role_mappings WHERE group_name = ? AND role_id = ?`,
          )
          .run(input.groupName, input.roleId).changes > 0,
    );
  }

  listGroupRoleMappings(): GroupRoleMappingRow[] {
    return this.db
      .prepare(`SELECT * FROM group_role_mappings ORDER BY group_name, role_id`)
      .all() as GroupRoleMappingRow[];
  }

  // ------------------------------------------------------ user directory

  /**
   * Records a user in the directory. Called on every authenticated request, so it
   * only ever refreshes `last_seen_at` and fills blanks — a null email or sub
   * never overwrites a value already known (a Cognito listing may know more about
   * a user than their own token does).
   */
  upsertUser(input: {
    userId: string;
    email?: string | null;
    sub?: string | null;
    lastSeenAt?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO users (user_id, email, sub, last_seen_at)
         VALUES (@user_id, @email, @sub, @last_seen_at)
         ON CONFLICT(user_id) DO UPDATE SET
           email        = COALESCE(excluded.email, users.email),
           sub          = COALESCE(excluded.sub, users.sub),
           last_seen_at = excluded.last_seen_at`,
      )
      .run({
        user_id: input.userId,
        email: input.email ?? null,
        sub: input.sub ?? null,
        last_seen_at: input.lastSeenAt ?? nowIso(),
      });
  }

  listUsers(): UserRow[] {
    return this.db
      .prepare(`SELECT * FROM users ORDER BY user_id`)
      .all() as UserRow[];
  }

  getUser(userId: string): UserRow | undefined {
    return this.db
      .prepare(`SELECT * FROM users WHERE user_id = ?`)
      .get(userId) as UserRow | undefined;
  }

  // -------------------------------------------------- custom permissions

  /**
   * Declares a permission inside one migration (R4). Predefined keys are
   * code-owned and never rows, so this only ever holds a migration's own
   * additions — including `<engine>:<task>` keys (R5).
   */
  createCustomPermission(input: {
    key: string;
    migrationId: string;
    kind: CustomPermissionKind;
    description?: string | null;
    createdBy?: string | null;
  }): boolean {
    assertValidPermission(input.key);
    const actualKind = permissionKind(input.key);
    if (actualKind === 'global') {
      throw new Error(
        `Global permissions are code-owned and cannot be declared in a migration: ${input.key}`,
      );
    }
    if (actualKind !== input.kind) {
      throw new Error(
        `Permission "${input.key}" is a ${actualKind} permission, not ${input.kind}`,
      );
    }

    return (
      this.db
        .prepare(
          `INSERT OR IGNORE INTO custom_permissions
             (key, migration_id, kind, description, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.key,
          input.migrationId,
          input.kind,
          input.description ?? null,
          input.createdBy ?? null,
          nowIso(),
        ).changes > 0
    );
  }

  deleteCustomPermission(input: { key: string; migrationId: string }): boolean {
    return (
      this.db
        .prepare(
          `DELETE FROM custom_permissions WHERE migration_id = ? AND key = ?`,
        )
        .run(input.migrationId, input.key).changes > 0
    );
  }

  listCustomPermissions(migrationId: string): CustomPermissionRow[] {
    return this.db
      .prepare(
        `SELECT * FROM custom_permissions WHERE migration_id = ? ORDER BY key`,
      )
      .all(migrationId) as CustomPermissionRow[];
  }

  // ------------------------------------------------------------- queries

  /**
   * Every permission key granted to a user: their system roles (held directly or
   * conferred by a Cognito group) plus, when `migrationId` is given, their roles
   * in that migration. This is the raw union (R3) — it applies no ownership or
   * super-user rule, which is `decide.ts`'s job.
   */
  permissionsForUser(query: EffectivePermissionsQuery): Set<string> {
    const db = this.db;
    this.refreshPermissionCacheSource(db);

    const key = JSON.stringify(query);
    const cached = this.permissionCache.get(key);
    if (cached) {
      return new Set(cached);
    }

    const keys = this.readPermissionsForUser(db, query);
    this.permissionCache.set(key, keys);
    // A copy: callers add to the set they get back.
    return new Set(keys);
  }

  private readPermissionsForUser(
    db: Database.Database,
    query: EffectivePermissionsQuery,
  ): Set<string> {
    const groups = JSON.stringify([...(query.groups ?? [])]);

    const global = db
      .prepare(
        `SELECT DISTINCT rp.permission_key AS permission_key
         FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id
         WHERE r.scope = 'system'
           AND (
             r.id IN (SELECT role_id FROM user_roles WHERE user_id = ?)
             OR r.id IN (
               SELECT role_id FROM group_role_mappings
               WHERE group_name IN (SELECT value FROM json_each(?))
             )
             -- The Users role is held by everyone who can sign in, so it is unioned in
             -- by template key rather than through an assignment. A row per user would
             -- have to be created on first sight and repaired forever after; this way
             -- "every authenticated user has it" is true by construction, and an
             -- operator's additions to the role take effect for everyone at once.
             --
             -- "Everyone who can sign in" is the whole point, so it is conditional on
             -- there being a user id at all: an empty id is not a user with no roles,
             -- it is nobody, and nobody holds nothing. decide.ts already refuses to
             -- build a user principal without an id, and this is the second lock on
             -- the same door -- the floor under all users must not become a floor
             -- under unauthenticated callers (defect D1).
             OR (? = 1 AND r.template_key = ?)
           )`,
      )
      .all(
        query.userId,
        groups,
        query.userId ? 1 : 0,
        UNIVERSAL_TEMPLATE_KEY,
      ) as {
      permission_key: string;
    }[];

    const keys = new Set(global.map((row) => row.permission_key));
    if (!query.migrationId) return keys;

    const scoped = db
      .prepare(
        `SELECT DISTINCT rp.permission_key AS permission_key
         FROM user_roles ur
         JOIN roles r ON r.id = ur.role_id
         JOIN role_permissions rp ON rp.role_id = r.id
         WHERE ur.user_id = ? AND ur.migration_id = ? AND r.scope = 'migration'`,
      )
      .all(query.userId, query.migrationId) as { permission_key: string }[];

    for (const row of scoped) keys.add(row.permission_key);
    return keys;
  }

  /**
   * The migrations in which a user holds a role granting `permission` — the
   * membership half of read filtering (R10, §7.1).
   *
   * The wildcard match is applied in code rather than in SQL: a granted
   * `migration:*` has to satisfy a required `migration:details.view`, and that is
   * `permissionGrants`' rule, not something to restate in SQL where it could
   * drift from the matcher.
   */
  migrationIdsWithPermission(query: {
    userId: string;
    permission: string;
  }): Set<string> {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT ur.migration_id AS migration_id,
                rp.permission_key AS permission_key
         FROM user_roles ur
         JOIN roles r ON r.id = ur.role_id
         JOIN role_permissions rp ON rp.role_id = r.id
         WHERE ur.user_id = ? AND r.scope = 'migration'
           AND ur.migration_id IS NOT NULL`,
      )
      .all(query.userId) as {
      migration_id: string;
      permission_key: string;
    }[];

    const ids = new Set<string>();
    for (const row of rows) {
      if (ids.has(row.migration_id)) continue;
      if (permissionGrants(row.permission_key, query.permission)) {
        ids.add(row.migration_id);
      }
    }
    return ids;
  }

  /**
   * Removes everything a deleted migration owned: its roles (which cascades their
   * grants and assignments) and its custom permissions. Returns the number of
   * roles removed.
   */
  deleteMigrationScope(migrationId: string): number {
    const remove = this.db.transaction(() => {
      const roles = this.db
        .prepare(`SELECT id FROM roles WHERE migration_id = ?`)
        .all(migrationId) as RoleIdRow[];
      this.db
        .prepare(`DELETE FROM roles WHERE migration_id = ?`)
        .run(migrationId);
      this.db
        .prepare(`DELETE FROM custom_permissions WHERE migration_id = ?`)
        .run(migrationId);
      return roles.length;
    });
    return this.clearingPermissionCache(remove);
  }

  // ------------------------------------------------------------ internal

  private grantAll(
    roleId: string,
    permissions: readonly string[],
    grantedBy: string | null,
    at: string,
  ): number {
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO role_permissions
         (role_id, permission_key, granted_by, granted_at)
       VALUES (?, ?, ?, ?)`,
    );
    let added = 0;
    for (const key of permissions) {
      added += insert.run(roleId, key, grantedBy, at).changes;
    }
    return added;
  }
}

function normaliseScope(
  scope: RoleScope,
  migrationId: string | null | undefined,
): string | null {
  if (scope === 'system') {
    if (migrationId) {
      throw new Error('A system role cannot belong to a migration');
    }
    return null;
  }
  if (!migrationId) {
    throw new Error('A migration role requires a migrationId');
  }
  return migrationId;
}

function assertValidPermission(key: string): void {
  if (!isValidPermission(key)) {
    throw new Error(`Not a valid permission key: "${key}"`);
  }
}

/**
 * R4's two-level model, enforced where the data is written: global permissions
 * are assignable to system roles only, and migration-scoped and engine-task
 * permissions to migration roles only.
 */
function assertPermissionsForScope(
  permissions: readonly string[],
  scope: RoleScope,
): void {
  for (const key of permissions) {
    assertValidPermission(key);
    const kind = permissionKind(key);
    if (scope === 'system' && kind !== 'global') {
      throw new Error(
        `A system role cannot grant the ${kind} permission "${key}"`,
      );
    }
    if (scope === 'migration' && kind === 'global') {
      throw new Error(
        `A migration role cannot grant the global permission "${key}"`,
      );
    }
  }
}

let store: PermissionStore | undefined;

/**
 * The process-wide store. Constructed lazily but without opening the database —
 * that happens on first use, so an unopenable file surfaces at the call site.
 */
export function getPermissionStore(): PermissionStore {
  return (store ??= new PermissionStore());
}
