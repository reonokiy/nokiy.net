import type { Pool as PgPool } from 'pg'
import type { PhotoExif, PhotoItem } from '../../../shared/atproto'
import type { PgRow } from './pool'
import type { ContentRepository, ListPhotosQuery, UpsertPhotoInput } from './repository'
import { blobUrl, buildPhotoTargetKey, normalizePhotoSlug, normalizeTimeZone } from '../../../shared/atproto'
import { upsertThreadRow } from './comments.repo'
import { asOptionalString, normalizePagination, toIsoString, withTransaction } from './pool'

function mapPhotoItem(row: PgRow): PhotoItem {
  const imageCid = String(row.image_cid)
  const originalCid = row.original_cid ? String(row.original_cid) : undefined
  return {
    rkey: String(row.rkey),
    slug: asOptionalString(row.slug),
    cid: String(row.cid),
    imageCid,
    originalCid,
    url: blobUrl(originalCid ?? imageCid, 1200),
    originalUrl: blobUrl(originalCid ?? imageCid),
    mimeType: String(row.mime_type || 'image/webp'),
    width: row.width != null ? Number(row.width) : undefined,
    height: row.height != null ? Number(row.height) : undefined,
    placeholder: asOptionalString(row.placeholder),
    caption: asOptionalString(row.caption),
    lang: asOptionalString(row.lang),
    takenAt: row.taken_at ? toIsoString(row.taken_at) : undefined,
    createdAt: toIsoString(row.created_at),
    camera: asOptionalString(row.camera),
    lens: asOptionalString(row.lens),
    location: asOptionalString(row.location),
    exif: (row.exif && typeof row.exif === 'object' ? row.exif : {}) as PhotoExif,
    tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
    bskyPostUri: asOptionalString(row.bsky_post_uri),
    bskyPostCid: asOptionalString(row.bsky_post_cid),
    commentCount: row.comment_count != null ? Number(row.comment_count) : undefined,
  }
}

export function createPgPhotosRepo(pool: PgPool): Pick<
  ContentRepository,
  'listPhotos' | 'getPhotoByRkey' | 'getPhotoBySlug' | 'getPhotoBySlugOrRkey' | 'upsertPhoto' | 'deletePhotoByRkey' | 'deleteRemovedPhotos'
> {
  return {
    async listPhotos(query: ListPhotosQuery = {}) {
      const conditions: string[] = []
      const params: unknown[] = []

      if (query.tag) {
        params.push(query.tag)
        conditions.push(`p.tags @> ARRAY[$${params.length}]::text[]`)
      }
      if (query.camera) {
        params.push(query.camera)
        conditions.push(`p.camera = $${params.length}`)
      }
      if (query.q?.trim()) {
        params.push(`%${query.q.trim()}%`)
        conditions.push(`(p.caption ILIKE $${params.length} OR p.location ILIKE $${params.length} OR p.camera ILIKE $${params.length} OR p.slug ILIKE $${params.length} OR p.rkey ILIKE $${params.length})`)
      }
      if (query.date) {
        const tz = normalizeTimeZone(query.timeZone)
        params.push(tz, query.date)
        conditions.push(`(p.created_at AT TIME ZONE $${params.length - 1})::date = $${params.length}::date`)
      }

      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
      const orderBy = query.sort === 'created'
        ? 'ORDER BY p.created_at DESC, p.rkey DESC'
        : 'ORDER BY p.taken_at DESC NULLS LAST, p.created_at DESC'
      const { limit, offset } = normalizePagination(query.limit, query.offset)

      const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM photos p ${where}`, params)
      const total = Number(countRes.rows[0]?.total ?? 0)

      const itemsRes = await pool.query(
        `SELECT p.*, COALESCE(t.reply_count, 0) AS comment_count
         FROM photos p
         LEFT JOIN threads t ON t.target_key = ('photo:' || p.rkey)
         ${where}
         ${orderBy}
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset],
      )

      const [tagsRes, camerasRes] = await Promise.all([
        pool.query(
          `SELECT tag AS name, COUNT(*)::int AS count
           FROM photos, unnest(tags) AS tag
           GROUP BY tag
           ORDER BY count DESC, name ASC`,
        ),
        pool.query(
          `SELECT camera AS name, COUNT(*)::int AS count
           FROM photos
           WHERE camera IS NOT NULL AND camera <> ''
           GROUP BY camera
           ORDER BY count DESC, name ASC`,
        ),
      ])

      return {
        items: itemsRes.rows.map(mapPhotoItem),
        facets: {
          tags: tagsRes.rows.map(r => ({ name: String(r.name), count: Number(r.count) })),
          cameras: camerasRes.rows.map(r => ({ name: String(r.name), count: Number(r.count) })),
        },
        total,
      }
    },

    async getPhotoByRkey(rkey: string) {
      const res = await pool.query(
        `SELECT p.*, COALESCE(t.reply_count, 0) AS comment_count
         FROM photos p
         LEFT JOIN threads t ON t.target_key = ('photo:' || p.rkey)
         WHERE p.rkey = $1
         LIMIT 1`,
        [rkey],
      )
      return res.rows[0] ? mapPhotoItem(res.rows[0]) : null
    },

    async getPhotoBySlug(rawSlug: string) {
      const slug = normalizePhotoSlug(rawSlug)
      if (!slug)
        return null
      const res = await pool.query(
        `SELECT p.*, COALESCE(t.reply_count, 0) AS comment_count
         FROM photos p
         LEFT JOIN threads t ON t.target_key = ('photo:' || p.rkey)
         WHERE p.slug = $1
         LIMIT 1`,
        [slug],
      )
      return res.rows[0] ? mapPhotoItem(res.rows[0]) : null
    },

    async getPhotoBySlugOrRkey(identifier: string) {
      const normalized = normalizePhotoSlug(identifier)
      const res = await pool.query(
        `SELECT p.*, COALESCE(t.reply_count, 0) AS comment_count
         FROM photos p
         LEFT JOIN threads t ON t.target_key = ('photo:' || p.rkey)
         WHERE (p.slug = $1 AND $1 <> '') OR p.rkey = $2
         ORDER BY CASE WHEN p.slug = $1 THEN 0 ELSE 1 END
         LIMIT 1`,
        [normalized, identifier],
      )
      return res.rows[0] ? mapPhotoItem(res.rows[0]) : null
    },

    async upsertPhoto(input: UpsertPhotoInput) {
      await withTransaction(pool, async (client) => {
        await client.query(
          `INSERT INTO photos (
             rkey, slug, cid, image_cid, original_cid, mime_type, width, height, placeholder,
             caption, lang, taken_at, created_at, camera, lens, location, exif, tags,
             bsky_post_uri, bsky_post_cid, raw_json
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9,
             $10, $11, $12, $13, $14, $15, $16, $17::jsonb, $18,
             $19, $20, $21::jsonb
           )
           ON CONFLICT (rkey) DO UPDATE SET
             slug = EXCLUDED.slug,
             cid = EXCLUDED.cid,
             image_cid = EXCLUDED.image_cid,
             original_cid = EXCLUDED.original_cid,
             mime_type = EXCLUDED.mime_type,
             width = EXCLUDED.width,
             height = EXCLUDED.height,
             placeholder = EXCLUDED.placeholder,
             caption = EXCLUDED.caption,
             lang = EXCLUDED.lang,
             taken_at = EXCLUDED.taken_at,
             created_at = EXCLUDED.created_at,
             camera = EXCLUDED.camera,
             lens = EXCLUDED.lens,
             location = EXCLUDED.location,
             exif = EXCLUDED.exif,
             tags = EXCLUDED.tags,
             bsky_post_uri = EXCLUDED.bsky_post_uri,
             bsky_post_cid = EXCLUDED.bsky_post_cid,
             raw_json = EXCLUDED.raw_json`,
          [
            input.rkey,
            input.slug ?? null,
            input.cid,
            input.imageCid,
            input.originalCid ?? null,
            input.mimeType,
            input.width ?? null,
            input.height ?? null,
            input.placeholder ?? null,
            input.caption ?? null,
            input.lang ?? null,
            input.takenAt ?? null,
            input.createdAt,
            input.camera ?? null,
            input.lens ?? null,
            input.location ?? null,
            JSON.stringify(input.exif ?? {}),
            input.tags,
            input.bskyPostUri ?? null,
            input.bskyPostCid ?? null,
            JSON.stringify(input.rawJson ?? {}),
          ],
        )
        await upsertThreadRow(client, buildPhotoTargetKey(input.rkey), input.bskyPostUri, input.bskyPostCid)
      })
    },

    async deletePhotoByRkey(rkey: string) {
      return withTransaction(pool, async (client) => {
        const res = await client.query('DELETE FROM photos WHERE rkey = $1', [rkey])
        const deleted = (res.rowCount ?? 0) > 0
        if (deleted)
          await client.query('DELETE FROM threads WHERE target_key = $1', [buildPhotoTargetKey(rkey)])
        return deleted
      })
    },

    async deleteRemovedPhotos(activeRkeys: string[]) {
      if (activeRkeys.length === 0) {
        const res = await pool.query('DELETE FROM photos')
        return res.rowCount ?? 0
      }
      const res = await pool.query(
        'DELETE FROM photos WHERE NOT (rkey = ANY($1::text[]))',
        [activeRkeys],
      )
      return res.rowCount ?? 0
    },
  }
}
