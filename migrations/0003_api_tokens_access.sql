-- Public API: tokens can be read-only and can expire
ALTER TABLE api_tokens ADD COLUMN access TEXT NOT NULL DEFAULT 'full';
ALTER TABLE api_tokens ADD COLUMN expires_at INTEGER;
