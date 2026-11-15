CREATE TABLE resource_events (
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

CREATE TABLE resources (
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

CREATE INDEX ix_evt_exec_time ON resource_events (execution_id, occurred_at);

CREATE INDEX ix_evt_resource ON resource_events (resource_id, engine_name, execution_id);

CREATE INDEX ix_res_exec ON resources (execution_id);
