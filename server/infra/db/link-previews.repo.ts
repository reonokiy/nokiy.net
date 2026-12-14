import type { Pool as PgPool } from 'pg'
import type {
  ContentRepository,
  LinkPreviewCacheEntry,
  LinkPreviewStatus,
  LinkPreviewThumb,
  UpsertLinkPreviewInput,
} from './repository'
import { Buffer } from 'node:buffer'
import { asOptionalString, toIsoString } from './pool'

function parseLinkPreviewStatus(raw: unknown): LinkPreviewStatus {
  if (raw === 'ok' || raw === 'empty' || raw === 'failed')
    return raw
  return 'failed'
}

export function createPgLinkPreviewsRepo(pool: PgPool): Pick<
  ContentRepository,
  'getLinkPreview' | 'upsertLinkPreview' | 'getLinkPreviewThumbByHash'
> {
  return {
    async getLinkPreview(url: string): Promise<LinkPreviewCacheEntry | null> {
      const res = await pool.query(
        `SELECT url, title, description, thumb_hash, status, fetched_at
         FROM link_previews
         WHERE url = $1
         LIMIT 1`,
        [url],
      )
      const row = res.rows[0]
      if (!row)
        return null
      return {
        url: String(row.url),
        title: asOptionalString(row.title),
        description: asOptionalString(row.description),
        thumbHash: asOptionalString(row.thumb_hash),
        status: parseLinkPreviewStatus(row.status),
        fetchedAt: toIsoString(row.fetched_at),
      }
    },

    async upsertLinkPreview(input: UpsertLinkPreviewInput): Promise<void> {
      const thumbBuf = input.thumbBytes ? Buffer.from(input.thumbBytes) : null
      await pool.query(
        `INSERT INTO link_previews (
           url, title, description, thumb_hash, thumb_mime, thumb_bytes, status, fetched_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8
         )
         ON CONFLICT (url) DO UPDATE SET
           title = EXCLUDED.title,
           description = EXCLUDED.description,
           thumb_hash = EXCLUDED.thumb_hash,
           thumb_mime = EXCLUDED.thumb_mime,
           thumb_bytes = EXCLUDED.thumb_bytes,
           status = EXCLUDED.status,
           fetched_at = EXCLUDED.fetched_at`,
        [
          input.url,
          input.title ?? null,
          input.description ?? null,
          input.thumbHash ?? null,
          input.thumbMime ?? null,
          thumbBuf,
          input.status,
          input.fetchedAt ?? new Date().toISOString(),
        ],
      )
    },

    async getLinkPreviewThumbByHash(hash: string): Promise<LinkPreviewThumb | null> {
      const res = await pool.query(
        `SELECT thumb_hash, thumb_mime, thumb_bytes
         FROM link_previews
         WHERE thumb_hash = $1 AND thumb_bytes IS NOT NULL
         LIMIT 1`,
        [hash],
      )
      const row = res.rows[0]
      if (!row || !row.thumb_bytes)
        return null
      const bytes = row.thumb_bytes instanceof Uint8Array
        ? new Uint8Array(row.thumb_bytes.buffer, row.thumb_bytes.byteOffset, row.thumb_bytes.byteLength)
        : new Uint8Array(Buffer.from(row.thumb_bytes))
      return {
        hash: String(row.thumb_hash),
        bytes,
        contentType: asOptionalString(row.thumb_mime) || 'image/webp',
      }
    },
  }
}
