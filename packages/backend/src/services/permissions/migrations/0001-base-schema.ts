/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Baseline schema for the permission database (R6). Must stay idempotent, as the
 * registry's baseline is: `CREATE ... IF NOT EXISTS` throughout, so running it
 * against a database that predates versioning is a no-op that stamps it v1.
 *
 * `roles` is the spine: `role_permissions` (what a role grants),
 * `user_roles` (who holds it) and `group_role_mappings` (which Cognito group
 * confers it) all cascade from it, so deleting a role can never leave a dangling
 * grant. Predefined permission keys are code-owned and are deliberately NOT rows
 * — only a migration's own custom permissions are.
 */
export default `
-- The user directory. Cached from cognito-idp:ListUsers and refreshed on every
-- authenticated request, so role assignment can offer users who have never
-- logged in as well as a real "last seen" for those who have.
CREATE TABLE IF NOT EXISTS users (
  user_id      TEXT PRIMARY KEY,   -- Cognito \`username\` claim; matches Migration.createdBy
  email        TEXT,
  sub          TEXT,               -- immutable Cognito subject, for a future re-key
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS roles (
  id           TEXT PRIMARY KEY,   -- uuid
  name         TEXT NOT NULL,
  description  TEXT,
  scope        TEXT NOT NULL,      -- 'system' | 'migration'
  migration_id TEXT,               -- NULL iff scope = 'system'
  source       TEXT NOT NULL,      -- 'platform' (predefined, code-owned) | 'custom'
  template_key TEXT,               -- e.g. 'system-admin'; NULL for custom roles
  created_by   TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

-- One role name per scope. IFNULL keeps system roles in the same unique space,
-- since SQLite treats every NULL as distinct in a unique index.
CREATE UNIQUE INDEX IF NOT EXISTS ux_roles_name
  ON roles (scope, IFNULL(migration_id, ''), name);

-- The predefined roles are reconciled by template key on every boot, and a
-- migration's roles are copied per migration (decision O3), so this is the
-- lookup that reconciliation and seeding both use.
CREATE UNIQUE INDEX IF NOT EXISTS ux_roles_template
  ON roles (scope, IFNULL(migration_id, ''), template_key)
  WHERE template_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_roles_migration ON roles (migration_id);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id        TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_key TEXT NOT NULL,
  granted_by     TEXT,
  granted_at     TEXT NOT NULL,

  PRIMARY KEY (role_id, permission_key)
);

CREATE TABLE IF NOT EXISTS user_roles (
  user_id      TEXT NOT NULL,
  role_id      TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  migration_id TEXT,               -- denormalised from roles, for the scoping index
  assigned_by  TEXT,
  assigned_at  TEXT NOT NULL,

  PRIMARY KEY (user_id, role_id)
);

-- The hot path: every request resolves one user's roles, either the system ones
-- (migration_id IS NULL) or those in the migration it targets.
CREATE INDEX IF NOT EXISTS ix_user_roles_scope ON user_roles (user_id, migration_id);
CREATE INDEX IF NOT EXISTS ix_user_roles_role  ON user_roles (role_id);

-- Custom permissions declared inside one migration (R4). Predefined keys are
-- code-owned and are not rows here.
CREATE TABLE IF NOT EXISTS custom_permissions (
  key          TEXT NOT NULL,
  migration_id TEXT NOT NULL,
  kind         TEXT NOT NULL,      -- 'migration' | 'engineTask'
  description  TEXT,
  created_by   TEXT,
  created_at   TEXT NOT NULL,

  PRIMARY KEY (migration_id, key)
);

-- Cognito group -> system role, so the deployment's admin user is a System Admin
-- on first login with no manual assignment step (R8), and adding a user to
-- mat-admins is the lock-out escape hatch.
CREATE TABLE IF NOT EXISTS group_role_mappings (
  group_name TEXT NOT NULL,
  role_id    TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,

  PRIMARY KEY (group_name, role_id)
);

CREATE INDEX IF NOT EXISTS ix_group_role_mappings_role
  ON group_role_mappings (role_id);
`;
