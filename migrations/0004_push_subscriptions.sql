-- Push notifications: one row per browser or installed app that turned them on
CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE, -- secret address at the device's push service
  p256dh TEXT NOT NULL,          -- device public key, base64url
  auth TEXT NOT NULL,            -- device auth secret, base64url
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_push_user ON push_subscriptions(user_id);
