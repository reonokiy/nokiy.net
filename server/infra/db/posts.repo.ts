import type { Pool as PgPool } from 'pg'
import type { PostSummary, TocItem } from '../../../shared/atproto'
import type { PgRow } from './pool'
import type { ContentRepository, ListPostsQuery, UpsertPostInput } from './repository'
import { blobUrl, buildPostTargetKey, normalizeSlug } from '../../../shared/atproto'
import { upsertThreadRow } from './comments.repo'
import { asOptionalString, toIsoString, withTransaction } from './pool'

function mapPostSummary(row: PgRow): PostSummary {
  const slug = String(row.slug)
  return {
    rkey: String(row.rkey),
    slug,
    path: `/posts/${slug}`,
    title: String(row.title),
    subtitle: asOptionalString(row.subtitle),
    description: asOptionalString(row.description),
    lang: String(row.lang || 'zh'),
    type: String(row.type || 'blog'),
    duration: asOptionalString(row.duration),
    art: asOptionalString(row.art),
    place: asOptionalString(row.place),
    placeLink: asOptionalString(row.place_link),
    tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
    ogImageUrl: row.og_image_cid ? blobUrl(String(row.og_image_cid)) : undefined,
    bskyPostUri: asOptionalString(row.bsky_post_uri),
    hidden: Boolean(row.hidden),
    source: row.source === 'outline' ? 'outline' : 'pds',
    outlineId: asOptionalString(row.outline_id),
    publishedAt: toIsoString(row.published_at),
    updatedAt: toIsoString(row.updated_at),
    commentCount: row.comment_count != null ? Number(row.comment_count) : undefined,
  }
}

export function createPgPostsRepo(pool: PgPool): Pick<
  ContentRepository,
  'listPosts' | 'getPostBySlug' | 'getPostCidMap' | 'upsertPost' | 'deleteRemovedPosts'
> {
  return {
    async listPosts(query: ListPostsQuery = {}) {
      const conditions: string[] = []
      const params: unknown[] = []

      if (!query.includeHidden)
        conditions.push('NOT p.hidden')
      if (query.type) {
        params.push(query.type)
        conditions.push(`$${params.length} = ANY(string_to_array(p.type, '+'))`)
      }
      if (query.lang) {
        params.push(query.lang)
        conditions.push(`p.lang = $${params.length}`)
      }
      if (query.tag) {
        params.push(query.tag)
        conditions.push(`p.tags @> ARRAY[$${params.length}]::text[]`)
      }
      if (query.q?.trim()) {
        params.push(query.q.trim())
        conditions.push(`p.search_tsv @@ plainto_tsquery('simple', $${params.length})`)
      }

      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
      const res = await pool.query(
        `SELECT p.rkey, p.slug, p.title, p.subtitle, p.description, p.lang, p.type,
                p.duration, p.art, p.place, p.place_link, p.tags, p.og_image_cid,
                p.source, p.outline_id,
                p.bsky_post_uri, p.hidden, p.published_at, p.updated_at,
                COALESCE(t.reply_count, 0) AS comment_count
         FROM posts p
         LEFT JOIN threads t ON t.target_key = ('post:' || p.slug)
         ${where}
         ORDER BY p.published_at DESC`,
        params,
      )
      return res.rows.map(mapPostSummary)
    },

    async getPostBySlug(rawSlug: string) {
      const slug = normalizeSlug(rawSlug)
      const res = await pool.query(
        `SELECT p.*, COALESCE(t.reply_count, 0) AS comment_count
         FROM posts p
         LEFT JOIN threads t ON t.target_key = ('post:' || p.slug)
         WHERE p.slug = $1
         LIMIT 1`,
        [slug],
      )
      const row = res.rows[0]
      if (!row)
        return null
      return {
        ...mapPostSummary(row),
        cid: String(row.cid),
        contentMd: String(row.content_md),
        renderedHtml: String(row.rendered_html),
        toc: Array.isArray(row.toc) ? row.toc as TocItem[] : [],
        bskyPostCid: row.bsky_post_cid ?? undefined,
      }
    },

    async getPostCidMap() {
      const res = await pool.query('SELECT rkey, cid FROM posts')
      const map = new Map<string, string>()
      for (const row of res.rows)
        map.set(String(row.rkey), String(row.cid))
      return map
    },

    async upsertPost(input: UpsertPostInput) {
      const slug = normalizeSlug(input.slug)
      await withTransaction(pool, async (client) => {
        await client.query(
          'DELETE FROM posts WHERE (slug = $1 OR ($3::text IS NOT NULL AND outline_id = $3)) AND rkey <> $2',
          [slug, input.rkey, input.outlineId ?? null],
        )
        await client.query(
          `INSERT INTO posts (
             rkey, slug, cid, title, subtitle, description, lang, type, duration, art,
             place, place_link, tags, og_image_cid, content_md, rendered_html, toc, source, outline_id,
             bsky_post_uri, bsky_post_cid, hidden, published_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             $11, $12, $13, $14, $15, $16, $17::jsonb, $18, $19,
             $20, $21, $22, $23, $24
           )
           ON CONFLICT (rkey) DO UPDATE SET
             slug = EXCLUDED.slug,
             cid = EXCLUDED.cid,
             title = EXCLUDED.title,
             subtitle = EXCLUDED.subtitle,
             description = EXCLUDED.description,
             lang = EXCLUDED.lang,
             type = EXCLUDED.type,
             duration = EXCLUDED.duration,
             art = EXCLUDED.art,
             place = EXCLUDED.place,
             place_link = EXCLUDED.place_link,
             tags = EXCLUDED.tags,
             og_image_cid = EXCLUDED.og_image_cid,
             content_md = EXCLUDED.content_md,
             rendered_html = EXCLUDED.rendered_html,
             toc = EXCLUDED.toc,
             source = EXCLUDED.source,
             outline_id = EXCLUDED.outline_id,
             bsky_post_uri = EXCLUDED.bsky_post_uri,
             bsky_post_cid = EXCLUDED.bsky_post_cid,
             hidden = EXCLUDED.hidden,
             published_at = EXCLUDED.published_at,
             updated_at = EXCLUDED.updated_at`,
          [
            input.rkey,
            slug,
            input.cid,
            input.title,
            input.subtitle ?? null,
            input.description ?? null,
            input.lang,
            input.type,
            input.duration ?? null,
            input.art ?? null,
            input.place ?? null,
            input.placeLink ?? null,
            input.tags,
            input.ogImageCid ?? null,
            input.contentMd,
            input.renderedHtml,
            JSON.stringify(input.toc ?? []),
            input.source ?? 'pds',
            input.outlineId ?? null,
            input.bskyPostUri ?? null,
            input.bskyPostCid ?? null,
            input.hidden,
            input.publishedAt,
            input.updatedAt,
          ],
        )
        await upsertThreadRow(client, buildPostTargetKey(slug), input.bskyPostUri, input.bskyPostCid)
      })
    },

    async deleteRemovedPosts(activeRkeys: string[]) {
      if (activeRkeys.length === 0) {
        const res = await pool.query('DELETE FROM posts')
        return res.rowCount ?? 0
      }
      const res = await pool.query(
        'DELETE FROM posts WHERE NOT (rkey = ANY($1::text[]))',
        [activeRkeys],
      )
      return res.rowCount ?? 0
    },
  }
}
