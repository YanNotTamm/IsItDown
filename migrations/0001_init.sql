CREATE TABLE IF NOT EXISTS target_state (
  target_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  fail INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL DEFAULT 0,
  since INTEGER,
  last_checked INTEGER NOT NULL,
  last_error TEXT,
  latency_ms INTEGER
);

CREATE TABLE IF NOT EXISTS checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_checks_target_ts ON checks (target_id, ts);

CREATE TABLE IF NOT EXISTS hourly (
  target_id TEXT NOT NULL,
  hour INTEGER NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  up INTEGER NOT NULL DEFAULT 0,
  latency_sum INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (target_id, hour)
);

CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  error TEXT
);

CREATE INDEX IF NOT EXISTS idx_incidents_target_open ON incidents (target_id, ended_at);
CREATE INDEX IF NOT EXISTS idx_incidents_started ON incidents (started_at DESC);

CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
