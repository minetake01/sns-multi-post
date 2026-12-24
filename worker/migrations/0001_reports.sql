CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- Only the hour: an exact time could be matched with the public post it belongs to.
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:00:00Z', 'now')),
  version TEXT NOT NULL,
  browser TEXT NOT NULL,
  browser_version INTEGER NOT NULL,
  source TEXT NOT NULL,
  target TEXT,
  code TEXT NOT NULL,
  status INTEGER,
  reason TEXT,
  error TEXT NOT NULL,
  frames TEXT NOT NULL
);
