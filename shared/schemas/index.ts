import type { VersionedRecordCodec } from './primitives'
import { COMMENT_COLLECTION, commentRecordCodec } from './comment'
import { NOTE_COLLECTION, noteRecordCodec } from './note'
import { PHOTO_COLLECTION, photoRecordCodec } from './photo'
import { POST_COLLECTION, postRecordCodec } from './post'

export * from './comment'
export * from './note'
export * from './photo'
export * from './post'
export * from './primitives'

const PDS_RECORD_CODECS: Readonly<Record<string, VersionedRecordCodec<any, any>>> = {
  [POST_COLLECTION]: postRecordCodec,
  [PHOTO_COLLECTION]: photoRecordCodec,
  [NOTE_COLLECTION]: noteRecordCodec,
  [COMMENT_COLLECTION]: commentRecordCodec,
}

/**
 * Validate a PDS record against the registered current-version Zod schema before write.
 * Collections outside the `net.nokiy.*` registry (such as `app.bsky.feed.post`) pass through untouched.
 */
export function validatePdsRecordForWrite(
  collection: string,
  record: Record<string, unknown>,
): Record<string, unknown> {
  const codec = PDS_RECORD_CODECS[collection]
  if (!codec)
    return record
  return codec.parseCurrent(record) as Record<string, unknown>
}
