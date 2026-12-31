-- Who worked on what and when. The total in a time tracking cell is the sum of its entries.
CREATE TABLE time_entries (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  column_id TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  started_at INTEGER NOT NULL,
  seconds INTEGER, -- null while the timer runs
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_time_item ON time_entries(item_id, column_id);
CREATE INDEX idx_time_started ON time_entries(started_at);
CREATE INDEX idx_time_running ON time_entries(user_id) WHERE seconds IS NULL;

-- Time tracked before entries existed: nobody recorded who did it.
INSERT INTO time_entries (id, item_id, column_id, user_id, started_at, seconds, note, created_at)
SELECT 'te_' || lower(hex(randomblob(8))), i.id, c.id, NULL, i.updated_at, CAST(json_extract(i.vals, '$."' || c.id || '".total') AS INTEGER), NULL, i.updated_at
  FROM items i JOIN columns c ON c.board_id = i.board_id AND c.type = 'time_tracking'
 WHERE json_extract(i.vals, '$."' || c.id || '".total') > 0;
UPDATE items SET vals = json_remove(vals, '$."' || (SELECT c.id FROM columns c WHERE c.board_id = items.board_id AND c.type = 'time_tracking' AND json_extract(items.vals, '$."' || c.id || '".running') = 1 LIMIT 1) || '".running')
 WHERE EXISTS (SELECT 1 FROM columns c WHERE c.board_id = items.board_id AND c.type = 'time_tracking' AND json_extract(items.vals, '$."' || c.id || '".running') = 1);
