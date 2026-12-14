ALTER TABLE photos ADD COLUMN IF NOT EXISTS slug TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_photos_slug_unique
  ON photos (slug)
  WHERE slug IS NOT NULL;
