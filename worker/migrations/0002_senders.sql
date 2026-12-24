-- Who has already reported in an hour. Has no row order, which could be matched with that of the reports.
CREATE TABLE senders (
  id TEXT PRIMARY KEY,
  hour TEXT NOT NULL
) WITHOUT ROWID;
