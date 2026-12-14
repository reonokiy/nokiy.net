-- Cached OpenGraph link previews resolved during note projection (never stored in PDS)
CREATE TABLE IF NOT EXISTS link_previews (
  url          TEXT PRIMARY KEY,
  title        TEXT,
  description  TEXT,
  thumb_hash   TEXT,
  thumb_mime   TEXT,
  thumb_bytes  BYTEA,
  status       TEXT NOT NULL DEFAULT 'ok',
  fetched_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_link_previews_thumb_hash
  ON link_previews (thumb_hash)
  WHERE thumb_hash IS NOT NULL;
