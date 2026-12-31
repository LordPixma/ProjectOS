-- A private calendar address per person, for any calendar app that can subscribe to one.
CREATE TABLE calendar_feeds (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

-- Google and Outlook accounts that due dates are copied to. Tokens are encrypted.
CREATE TABLE calendar_connections (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  email TEXT NOT NULL,
  refresh_token TEXT NOT NULL,
  calendar_id TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  synced_at INTEGER,
  locked_until INTEGER NOT NULL DEFAULT 0,
  dirty INTEGER NOT NULL DEFAULT 1,
  UNIQUE (user_id, provider)
);

-- What each connected calendar holds, so only changes are sent. key is item:column.
CREATE TABLE calendar_events (
  connection_id TEXT NOT NULL REFERENCES calendar_connections(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  event_id TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (connection_id, key)
);
