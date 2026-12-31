-- Boards a guest invitation opens, as JSON: [{"id": "b_…", "role": "viewer" | "editor"}]
ALTER TABLE invites ADD COLUMN boards TEXT;
