/**
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Baseline schema. Must stay idempotent: a database created before versioning
 * existed also reports `user_version = 0`, so running this against it has to be a
 * no-op that simply stamps it as v1.
 *
 * resource_events is the append-only source of truth; resources is the
 * current-state projection derived from it.
 */
export default `
CREATE TABLE IF NOT EXISTS resource_events (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  type         TEXT NOT NULL,
  source       TEXT NOT NULL,
  resource_id  TEXT NOT NULL,
  engine_name  TEXT NOT NULL,
  execution_id TEXT NOT NULL,
  occurred_at  TEXT NOT NULL,
  payload      TEXT NOT NULL,
  changed      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS resources (
  resource_id  TEXT NOT NULL,
  execution_id TEXT NOT NULL,
  engine_name  TEXT NOT NULL,
  name         TEXT NOT NULL,
  description  TEXT,
  resource_type TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'discovered',
  wave_id      TEXT,
  engine_tags  TEXT,
  user_tags    TEXT,
  deleted_at   TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  last_seq     INTEGER NOT NULL,

  PRIMARY KEY (resource_id, engine_name, execution_id)
);

-- resources: every current-state query scopes by execution_id first
CREATE INDEX IF NOT EXISTS ix_res_exec ON resources (execution_id);

-- resource_events: occupancy CTE joins on execution_id and orders by occurred_at;
-- transitions filter execution_id and bucket by occurred_at
CREATE INDEX IF NOT EXISTS ix_evt_exec_time ON resource_events (execution_id, occurred_at);

-- resource_events: projection lookup of a resource's row by identity
CREATE INDEX IF NOT EXISTS ix_evt_resource ON resource_events (resource_id, engine_name, execution_id);
`;
