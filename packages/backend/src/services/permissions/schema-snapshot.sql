CREATE TABLE custom_permissions (
  key          TEXT NOT NULL,
  migration_id TEXT NOT NULL,
  kind         TEXT NOT NULL,      -- 'migration' | 'engineTask'
  description  TEXT,
  created_by   TEXT,
  created_at   TEXT NOT NULL,

  PRIMARY KEY (migration_id, key)
);

CREATE TABLE group_role_mappings (
  group_name TEXT NOT NULL,
  role_id    TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,

  PRIMARY KEY (group_name, role_id)
);

CREATE TABLE migration_role_template_permissions (
  role_id        TEXT NOT NULL
    REFERENCES migration_role_template_roles(id) ON DELETE CASCADE,
  permission_key TEXT NOT NULL,

  PRIMARY KEY (role_id, permission_key)
);

CREATE TABLE migration_role_template_roles (
  id          TEXT PRIMARY KEY,   -- uuid
  template_id TEXT NOT NULL REFERENCES migration_role_templates(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE migration_role_templates (
  id          TEXT PRIMARY KEY,   -- uuid
  name        TEXT NOT NULL,
  description TEXT,
  is_default  INTEGER NOT NULL DEFAULT 0,   -- 0 | 1
  created_by  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE role_permissions (
  role_id        TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_key TEXT NOT NULL,
  granted_by     TEXT,
  granted_at     TEXT NOT NULL,

  PRIMARY KEY (role_id, permission_key)
);

CREATE TABLE roles (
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

CREATE TABLE user_roles (
  user_id      TEXT NOT NULL,
  role_id      TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  migration_id TEXT,               -- denormalised from roles, for the scoping index
  assigned_by  TEXT,
  assigned_at  TEXT NOT NULL,

  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE users (
  user_id      TEXT PRIMARY KEY,   -- Cognito `username` claim; matches Migration.createdBy
  email        TEXT,
  sub          TEXT,               -- immutable Cognito subject, for a future re-key
  last_seen_at TEXT NOT NULL
);

CREATE INDEX ix_group_role_mappings_role
  ON group_role_mappings (role_id);

CREATE INDEX ix_roles_migration ON roles (migration_id);

CREATE INDEX ix_user_roles_role  ON user_roles (role_id);

CREATE INDEX ix_user_roles_scope ON user_roles (user_id, migration_id);

CREATE UNIQUE INDEX ux_migration_role_template_roles_name
  ON migration_role_template_roles (template_id, name);

CREATE UNIQUE INDEX ux_migration_role_templates_default
  ON migration_role_templates (is_default) WHERE is_default = 1;

CREATE UNIQUE INDEX ux_migration_role_templates_name
  ON migration_role_templates (name);

CREATE UNIQUE INDEX ux_roles_name
  ON roles (scope, IFNULL(migration_id, ''), name);

CREATE UNIQUE INDEX ux_roles_template
  ON roles (scope, IFNULL(migration_id, ''), template_key)
  WHERE template_key IS NOT NULL;
