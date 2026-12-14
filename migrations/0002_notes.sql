-- Notes table for daily stream / short-form updates (PDS collection net.nokiy.note)
-- Query cache layer rebuilt cleanly from PDS via Restate PdsRepoSync.

CREATE TABLE IF NOT EXISTS notes (
  rkey          TEXT PRIMARY KEY,
  cid           TEXT NOT NULL,
  content_md    TEXT NOT NULL,
  rendered_html TEXT NOT NULL,
  excerpt       TEXT NOT NULL DEFAULT '',
  lang          TEXT NOT NULL DEFAULT 'zh',
  tags          TEXT[] NOT NULL DEFAULT '{}',
  media         JSONB NOT NULL DEFAULT '[]'::jsonb,
  link_card     JSONB,
  reply_to      TEXT,
  source        TEXT NOT NULL DEFAULT 'pds',
  source_ref    JSONB,
  bsky_post_uri TEXT,
  bsky_post_cid TEXT,
  hidden        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL,
  search_tsv    TSVECTOR GENERATED ALWAYS AS (
    to_tsvector(
      'simple',
      coalesce(content_md, '') || ' ' || coalesce(excerpt, '')
    )
  ) STORED
);

CREATE INDEX IF NOT EXISTS idx_notes_created
  ON notes (created_at DESC)
  WHERE NOT hidden;

CREATE INDEX IF NOT EXISTS idx_notes_tags
  ON notes USING GIN (tags);

CREATE INDEX IF NOT EXISTS idx_notes_search
  ON notes USING GIN (search_tsv);
