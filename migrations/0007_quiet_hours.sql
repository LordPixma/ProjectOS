-- Notifications kept back during someone's quiet hours, sent together when those end.
CREATE TABLE held_notifications (
  notification_id TEXT PRIMARY KEY REFERENCES notifications(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_held_user ON held_notifications(user_id);

-- The last local day each person's daily digest was dealt with, so it goes out once.
CREATE TABLE digests (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL
);
