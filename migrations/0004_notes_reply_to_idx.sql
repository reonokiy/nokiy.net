CREATE INDEX IF NOT EXISTS idx_notes_reply_to
  ON notes (reply_to, created_at ASC)
  WHERE reply_to IS NOT NULL;
