-- Sessions created before a password change (or reset) stop working.
ALTER TABLE users ADD COLUMN password_changed_at INTEGER;
