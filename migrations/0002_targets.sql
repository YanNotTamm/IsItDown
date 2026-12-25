CREATE TABLE IF NOT EXISTS targets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  expected_status INTEGER,
  keyword TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO targets (id, name, url, expected_status, keyword, enabled, created_at, updated_at)
VALUES
  ('server-1', 'Server I', 'https://server1.example.com/health', NULL, NULL, 1, 1798214400000, 1798214400000),
  ('server-2', 'Server II', 'https://server2.example.com/health', NULL, NULL, 1, 1798214400001, 1798214400001);
