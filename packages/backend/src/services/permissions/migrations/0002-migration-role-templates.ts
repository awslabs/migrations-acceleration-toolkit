/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Migration role templates: the sets of roles a new migration is seeded with.
 *
 * Deliberately **not** rows in the `roles` spine. A template role is not held by
 * anyone and must never reach permission resolution, so giving `roles.scope` a
 * third value would put rows that grant nothing on the path every authorization
 * check walks. Separate tables keep that path exactly as it was.
 *
 * `is_default` is a flag rather than a pointer in a settings table because the
 * partial unique index below is then the whole rule: at most one default, enforced
 * by SQLite rather than by whoever remembers to clear the previous one.
 */
export default `
CREATE TABLE IF NOT EXISTS migration_role_templates (
  id          TEXT PRIMARY KEY,   -- uuid
  name        TEXT NOT NULL,
  description TEXT,
  is_default  INTEGER NOT NULL DEFAULT 0,   -- 0 | 1
  created_by  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- The name is what the create-migration dropdown shows, so it has to be unique.
CREATE UNIQUE INDEX IF NOT EXISTS ux_migration_role_templates_name
  ON migration_role_templates (name);

-- At most one default. Partial, so the many non-default rows do not collide.
CREATE UNIQUE INDEX IF NOT EXISTS ux_migration_role_templates_default
  ON migration_role_templates (is_default) WHERE is_default = 1;

CREATE TABLE IF NOT EXISTS migration_role_template_roles (
  id          TEXT PRIMARY KEY,   -- uuid
  template_id TEXT NOT NULL REFERENCES migration_role_templates(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_migration_role_template_roles_name
  ON migration_role_template_roles (template_id, name);

CREATE TABLE IF NOT EXISTS migration_role_template_permissions (
  role_id        TEXT NOT NULL
    REFERENCES migration_role_template_roles(id) ON DELETE CASCADE,
  permission_key TEXT NOT NULL,

  PRIMARY KEY (role_id, permission_key)
);
`;
