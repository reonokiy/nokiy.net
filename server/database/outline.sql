CREATE TABLE IF NOT EXISTS outline_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires INTEGER NOT NULL DEFAULT 0
);

DELETE FROM outline_state WHERE expires > 0 AND expires <= unixepoch() * 1000;
