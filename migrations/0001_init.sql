-- Initial PostgreSQL schema for nokiy.net (PDS query cache layer)
-- Authoritative data lives in AT Protocol PDS (pds.nokiy.net + commenters' PDSes).
-- Every table below can be rebuilt cleanly from PDS via Restate PdsRepoSync & ThreadCommentSync.

CREATE TABLE IF NOT EXISTS posts (
  rkey          TEXT PRIMARY KEY,
  slug          TEXT NOT NULL UNIQUE,
  cid           TEXT NOT NULL,
  title         TEXT NOT NULL,
  subtitle      TEXT,
  description   TEXT,
  lang          TEXT NOT NULL DEFAULT 'zh',
  type          TEXT NOT NULL DEFAULT 'blog',
  duration      TEXT,
  art           TEXT,
  place         TEXT,
  place_link    TEXT,
  tags          TEXT[] NOT NULL DEFAULT '{}',
  og_image_cid  TEXT,
  content_md    TEXT NOT NULL,
  rendered_html TEXT NOT NULL,
  toc           JSONB NOT NULL DEFAULT '[]'::jsonb,
  source        TEXT NOT NULL DEFAULT 'pds',
  outline_id    TEXT UNIQUE,
  bsky_post_uri TEXT,
  bsky_post_cid TEXT,
  hidden        BOOLEAN NOT NULL DEFAULT FALSE,
  published_at  TIMESTAMPTZ NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL,
  search_tsv    TSVECTOR GENERATED ALWAYS AS (
    to_tsvector(
      'simple',
      coalesce(title, '') || ' ' || coalesce(description, '') || ' ' || coalesce(content_md, '')
    )
  ) STORED
);

CREATE INDEX IF NOT EXISTS idx_posts_published
  ON posts (published_at DESC)
  WHERE NOT hidden;

CREATE INDEX IF NOT EXISTS idx_posts_tags
  ON posts USING GIN (tags);

CREATE INDEX IF NOT EXISTS idx_posts_search
  ON posts USING GIN (search_tsv);

CREATE TABLE IF NOT EXISTS photos (
  rkey          TEXT PRIMARY KEY,
  cid           TEXT NOT NULL,
  image_cid     TEXT NOT NULL,
  original_cid  TEXT,
  mime_type     TEXT NOT NULL DEFAULT 'image/webp',
  width         INTEGER,
  height        INTEGER,
  placeholder   TEXT,
  caption       TEXT,
  lang          TEXT,
  taken_at      TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL,
  camera        TEXT,
  lens          TEXT,
  location      TEXT,
  exif          JSONB NOT NULL DEFAULT '{}'::jsonb,
  tags          TEXT[] NOT NULL DEFAULT '{}',
  bsky_post_uri TEXT,
  bsky_post_cid TEXT,
  raw_json      JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_photos_taken
  ON photos (taken_at DESC NULLS LAST, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_photos_camera
  ON photos (camera)
  WHERE camera IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_photos_tags
  ON photos USING GIN (tags);

CREATE TABLE IF NOT EXISTS threads (
  target_key    TEXT PRIMARY KEY,
  bsky_post_uri TEXT UNIQUE,
  bsky_post_cid TEXT,
  reply_count   INTEGER NOT NULL DEFAULT 0,
  like_count    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS comments (
  uri           TEXT PRIMARY KEY,
  cid           TEXT NOT NULL,
  target_key    TEXT NOT NULL REFERENCES threads(target_key) ON DELETE CASCADE,
  parent_uri    TEXT,
  source        TEXT NOT NULL CHECK (source IN ('bsky', 'anonymous')),
  author_did    TEXT,
  author_handle TEXT,
  author_name   TEXT NOT NULL,
  author_url    TEXT,
  author_avatar TEXT,
  text          TEXT NOT NULL,
  facets        JSONB,
  like_count    INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comments_target
  ON comments (target_key, created_at ASC);
