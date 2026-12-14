import type { Pool as PgPool } from 'pg'
import type {
  CachedLinkCard,
  NoteAttachmentRecord,
  NoteDetail,
  NoteForwardRecord,
  NoteItem,
  NoteMediaItem,
  NoteOriginRecord,
  NoteReplyPreview,
} from '../../../shared/atproto'
import type { PgRow } from './pool'
import type { ContentRepository, ListNotesQuery, UpsertNoteInput } from './repository'
import { blobUrl, buildNoteTargetKey, linkPreviewThumbUrl } from '../../../shared/atproto'
import { sanitizeExternalUrl } from '../security'
import { upsertThreadRow } from './comments.repo'
import { asOptionalString, normalizePagination, toIsoString, withTransaction } from './pool'

export interface NoteProjectedMetadata {
  origin?: NoteOriginRecord
  forward?: NoteForwardRecord
  replyExcerpt?: string
}

export function mapNoteAttachmentsToItems(records: NoteAttachmentRecord[]): NoteMediaItem[] {
  const items: NoteMediaItem[] = []
  for (const entry of records) {
    const cid = entry.blob?.ref?.$link
    if (!cid)
      continue
    if (entry.kind === 'image') {
      const originalCid = entry.original?.ref?.$link
      items.push({
        kind: 'image',
        cid,
        url: blobUrl(originalCid ?? cid, 1200),
        originalUrl: originalCid ? blobUrl(originalCid) : blobUrl(cid),
        mimeType: entry.blob.mimeType || 'image/webp',
        ...(entry.alt ? { alt: entry.alt } : {}),
        ...(entry.dimensions ? { width: entry.dimensions.width, height: entry.dimensions.height } : {}),
        ...(entry.placeholder ? { placeholder: entry.placeholder } : {}),
      })
    }
    else if (entry.kind === 'video') {
      const thumbCid = entry.thumb?.ref?.$link
      items.push({
        kind: 'video',
        cid,
        url: blobUrl(cid),
        originalUrl: blobUrl(cid),
        ...(thumbCid ? { thumbUrl: blobUrl(thumbCid, 800) } : {}),
        mimeType: entry.blob.mimeType || 'video/mp4',
        ...(entry.alt ? { alt: entry.alt } : {}),
        ...(entry.dimensions ? { width: entry.dimensions.width, height: entry.dimensions.height } : {}),
        ...(entry.durationSec !== undefined ? { durationSec: entry.durationSec } : {}),
        ...(entry.fileName ? { fileName: entry.fileName } : {}),
      })
    }
    else if (entry.kind === 'audio') {
      items.push({
        kind: 'audio',
        cid,
        url: blobUrl(cid),
        originalUrl: blobUrl(cid),
        mimeType: entry.blob.mimeType || 'audio/mpeg',
        ...(entry.durationSec !== undefined ? { durationSec: entry.durationSec } : {}),
        ...(entry.fileName ? { fileName: entry.fileName } : {}),
      })
    }
    else {
      items.push({
        kind: 'file',
        cid,
        url: blobUrl(cid),
        originalUrl: blobUrl(cid),
        mimeType: entry.blob.mimeType || 'application/octet-stream',
        ...(entry.fileName ? { fileName: entry.fileName } : {}),
      })
    }
  }
  return items
}

export function mapLinkCardRecord(card?: CachedLinkCard | null): NoteItem['linkCard'] | undefined {
  if (!card?.url)
    return undefined
  const safeUrl = sanitizeExternalUrl(card.url)
  if (!safeUrl)
    return undefined
  const thumbHash = typeof card.thumbHash === 'string' && /^[a-f0-9]{64}$/.test(card.thumbHash)
    ? card.thumbHash
    : undefined
  return {
    url: safeUrl,
    ...(card.title ? { title: card.title } : {}),
    ...(card.description ? { description: card.description } : {}),
    ...(thumbHash ? { thumbUrl: linkPreviewThumbUrl(thumbHash) } : {}),
  }
}

export function extractPublicNoteMetadataFields(meta?: NoteProjectedMetadata | null): {
  externalUrl?: string
  forwarded?: boolean
  forwardedFrom?: string
  forwardedFromUrl?: string
  replyToExcerpt?: string
} {
  if (!meta)
    return {}
  const externalUrl = meta.origin?.kind === 'telegram' ? sanitizeExternalUrl(meta.origin.url) : undefined
  const forwardedFrom = typeof meta.forward?.fromName === 'string' && meta.forward.fromName.trim()
    ? meta.forward.fromName.trim().slice(0, 128)
    : undefined
  const forwardedFromUrl = sanitizeExternalUrl(meta.forward?.fromUrl)
  const forwarded = Boolean(meta.forward)
  const replyToExcerpt = typeof meta.replyExcerpt === 'string' && meta.replyExcerpt.trim()
    ? meta.replyExcerpt.trim().slice(0, 140)
    : undefined
  return {
    ...(externalUrl ? { externalUrl } : {}),
    ...(forwarded ? { forwarded: true } : {}),
    ...(forwardedFrom ? { forwardedFrom } : {}),
    ...(forwardedFromUrl ? { forwardedFromUrl } : {}),
    ...(replyToExcerpt ? { replyToExcerpt } : {}),
  }
}

export function buildNoteReplyPreview(
  replyTo: string | undefined,
  parentExcerpt?: string | null,
  parentMedia?: NoteAttachmentRecord[] | null,
  fallbackExcerpt?: string,
): NoteReplyPreview | undefined {
  if (!replyTo)
    return undefined
  const mediaList = Array.isArray(parentMedia) ? parentMedia : []
  const firstVisual = mediaList.find(m => m.kind === 'image' || (m.kind === 'video' && m.thumb?.ref?.$link))
  const thumbCid = firstVisual?.kind === 'image'
    ? firstVisual.blob?.ref?.$link
    : firstVisual?.kind === 'video'
      ? firstVisual.thumb?.ref?.$link
      : undefined
  const excerpt = (typeof parentExcerpt === 'string' && parentExcerpt.trim())
    || (typeof fallbackExcerpt === 'string' && fallbackExcerpt.trim())
    || ''
  return {
    rkey: replyTo,
    path: `/notes/${encodeURIComponent(replyTo)}`,
    excerpt,
    ...(thumbCid ? { thumbUrl: blobUrl(thumbCid, 400) } : {}),
    ...(mediaList.length > 0 ? { hasMedia: true } : {}),
  }
}

/** Order descendant replies in depth-first chronological thread order starting from `rootRkey`. */
export function sortNoteRepliesThreadOrder(rootRkey: string, replies: NoteItem[]): NoteItem[] {
  if (replies.length <= 1)
    return replies

  const byParent = new Map<string, NoteItem[]>()
  for (const item of replies) {
    const parent = item.replyTo || rootRkey
    const bucket = byParent.get(parent) ?? []
    bucket.push(item)
    byParent.set(parent, bucket)
  }
  for (const bucket of byParent.values())
    bucket.sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt) || a.rkey.localeCompare(b.rkey))

  const ordered: NoteItem[] = []
  const visited = new Set<string>([rootRkey])
  const visit = (parentRkey: string) => {
    const children = byParent.get(parentRkey)
    if (!children)
      return
    for (const child of children) {
      if (visited.has(child.rkey))
        continue
      visited.add(child.rkey)
      ordered.push(child)
      visit(child.rkey)
    }
  }
  visit(rootRkey)

  for (const item of replies) {
    if (!visited.has(item.rkey))
      ordered.push(item)
  }
  return ordered
}

function mapNoteRow(row: PgRow): NoteItem {
  const rkey = String(row.rkey)
  const mediaRecords = Array.isArray(row.media) ? row.media as NoteAttachmentRecord[] : []
  const linkCard = row.link_card && typeof row.link_card === 'object'
    ? mapLinkCardRecord(row.link_card as CachedLinkCard)
    : undefined
  const projectedMeta = row.source_ref && typeof row.source_ref === 'object'
    ? row.source_ref as NoteProjectedMetadata
    : undefined
  const { externalUrl, forwarded, forwardedFrom, forwardedFromUrl, replyToExcerpt } = extractPublicNoteMetadataFields(projectedMeta)
  const replyTo = asOptionalString(row.reply_to)
  const parentMedia = Array.isArray(row.reply_to_media) ? row.reply_to_media as NoteAttachmentRecord[] : null
  const replyToNote = buildNoteReplyPreview(
    replyTo,
    asOptionalString(row.reply_to_excerpt),
    parentMedia,
    replyToExcerpt,
  )

  return {
    rkey,
    cid: String(row.cid),
    path: `/notes/${encodeURIComponent(rkey)}`,
    contentMd: String(row.content_md),
    renderedHtml: String(row.rendered_html),
    excerpt: String(row.excerpt || ''),
    lang: String(row.lang || 'zh'),
    tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
    media: mapNoteAttachmentsToItems(mediaRecords),
    ...(linkCard ? { linkCard } : {}),
    replyTo,
    ...(replyToNote ? { replyToNote } : {}),
    ...(externalUrl ? { externalUrl } : {}),
    ...(forwarded ? { forwarded: true } : {}),
    ...(forwardedFrom ? { forwardedFrom } : {}),
    ...(forwardedFromUrl ? { forwardedFromUrl } : {}),
    bskyPostUri: asOptionalString(row.bsky_post_uri),
    bskyPostCid: asOptionalString(row.bsky_post_cid),
    hidden: Boolean(row.hidden),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
    commentCount: row.comment_count != null ? Number(row.comment_count) : undefined,
  }
}

export function createPgNotesRepo(pool: PgPool): Pick<
  ContentRepository,
  'listNotes' | 'getNoteByRkey' | 'getNoteCidMap' | 'upsertNote' | 'deleteRemovedNotes'
> {
  return {
    async listNotes(query: ListNotesQuery = {}) {
      const conditions: string[] = []
      const params: unknown[] = []

      if (!query.includeHidden)
        conditions.push('NOT n.hidden')
      if (query.tag) {
        params.push(query.tag)
        conditions.push(`n.tags @> ARRAY[$${params.length}]::text[]`)
      }
      if (query.q?.trim()) {
        params.push(query.q.trim())
        conditions.push(`n.search_tsv @@ plainto_tsquery('simple', $${params.length})`)
      }

      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
      const { limit, offset } = normalizePagination(query.limit, query.offset, { defaultLimit: 50, maxLimit: 200 })

      const countRes = await pool.query(`SELECT COUNT(*)::int AS total FROM notes n ${where}`, params)
      const total = Number(countRes.rows[0]?.total ?? 0)

      const itemsRes = await pool.query(
        `SELECT n.*, COALESCE(t.reply_count, 0) AS comment_count,
                parent.excerpt AS reply_to_excerpt,
                parent.media AS reply_to_media
         FROM notes n
         LEFT JOIN threads t ON t.target_key = ('note:' || n.rkey)
         LEFT JOIN notes parent ON parent.rkey = n.reply_to AND NOT parent.hidden
         ${where}
         ORDER BY n.created_at DESC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset],
      )

      const tagsWhere = query.includeHidden ? '' : 'WHERE NOT hidden'
      const tagsRes = await pool.query(
        `SELECT tag AS name, COUNT(*)::int AS count
         FROM notes, unnest(tags) AS tag
         ${tagsWhere}
         GROUP BY tag
         ORDER BY count DESC, name ASC`,
      )

      return {
        items: itemsRes.rows.map(mapNoteRow),
        facets: {
          tags: tagsRes.rows.map(r => ({ name: String(r.name), count: Number(r.count) })),
        },
        total,
      }
    },

    async getNoteByRkey(rkey: string): Promise<NoteDetail | null> {
      const res = await pool.query(
        `SELECT n.*, COALESCE(t.reply_count, 0) AS comment_count,
                parent.excerpt AS reply_to_excerpt,
                parent.media AS reply_to_media
         FROM notes n
         LEFT JOIN threads t ON t.target_key = ('note:' || n.rkey)
         LEFT JOIN notes parent ON parent.rkey = n.reply_to AND NOT parent.hidden
         WHERE n.rkey = $1 AND NOT n.hidden
         LIMIT 1`,
        [rkey],
      )
      if (!res.rows[0])
        return null

      const note = mapNoteRow(res.rows[0])

      const [ancestorsRes, repliesRes] = await Promise.all([
        note.replyTo
          ? pool.query(
              `WITH RECURSIVE ancestors AS (
                 SELECT n.*, 1 AS depth, ARRAY[$2::text, n.rkey]::text[] AS path
                 FROM notes n
                 WHERE n.rkey = $1 AND NOT n.hidden AND n.rkey <> $2
                 UNION ALL
                 SELECT p.*, a.depth + 1, a.path || p.rkey
                 FROM notes p
                 JOIN ancestors a ON p.rkey = a.reply_to
                 WHERE NOT p.hidden
                   AND a.depth < 20
                   AND NOT (p.rkey = ANY(a.path))
               )
               SELECT a.*, COALESCE(t.reply_count, 0) AS comment_count,
                      parent.excerpt AS reply_to_excerpt,
                      parent.media AS reply_to_media
               FROM ancestors a
               LEFT JOIN threads t ON t.target_key = ('note:' || a.rkey)
               LEFT JOIN notes parent ON parent.rkey = a.reply_to AND NOT parent.hidden
               ORDER BY a.depth DESC`,
              [note.replyTo, note.rkey],
            )
          : Promise.resolve({ rows: [] as PgRow[] }),
        pool.query(
          `WITH RECURSIVE descendants AS (
             SELECT n.*, 1 AS depth, ARRAY[$1::text, n.rkey]::text[] AS path
             FROM notes n
             WHERE n.reply_to = $1 AND NOT n.hidden AND n.rkey <> $1
             UNION ALL
             SELECT c.*, d.depth + 1, d.path || c.rkey
             FROM notes c
             JOIN descendants d ON c.reply_to = d.rkey
             WHERE NOT c.hidden
               AND d.depth < 20
               AND NOT (c.rkey = ANY(d.path))
           )
           SELECT d.*, COALESCE(t.reply_count, 0) AS comment_count,
                  parent.excerpt AS reply_to_excerpt,
                  parent.media AS reply_to_media
           FROM descendants d
           LEFT JOIN threads t ON t.target_key = ('note:' || d.rkey)
           LEFT JOIN notes parent ON parent.rkey = d.reply_to AND NOT parent.hidden
           ORDER BY d.created_at ASC, d.rkey ASC
           LIMIT 50`,
          [note.rkey],
        ),
      ])

      return {
        ...note,
        ancestors: ancestorsRes.rows.map(mapNoteRow),
        replies: sortNoteRepliesThreadOrder(note.rkey, repliesRes.rows.map(mapNoteRow)),
      }
    },

    async getNoteCidMap() {
      const res = await pool.query('SELECT rkey, cid FROM notes')
      const map = new Map<string, string>()
      for (const row of res.rows)
        map.set(String(row.rkey), String(row.cid))
      return map
    },

    async upsertNote(input: UpsertNoteInput) {
      await withTransaction(pool, async (client) => {
        const projectedMeta: NoteProjectedMetadata = {
          origin: input.origin,
          ...(input.forward ? { forward: input.forward } : {}),
          ...(input.reply?.excerpt ? { replyExcerpt: input.reply.excerpt } : {}),
        }
        await client.query(
          `INSERT INTO notes (
             rkey, cid, content_md, rendered_html, excerpt, lang, tags,
             media, link_card, reply_to, source, source_ref,
             bsky_post_uri, bsky_post_cid, hidden, created_at, updated_at
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7,
             $8::jsonb, $9::jsonb, $10, $11, $12::jsonb,
             $13, $14, $15, $16, $17
           )
           ON CONFLICT (rkey) DO UPDATE SET
             cid = EXCLUDED.cid,
             content_md = EXCLUDED.content_md,
             rendered_html = EXCLUDED.rendered_html,
             excerpt = EXCLUDED.excerpt,
             lang = EXCLUDED.lang,
             tags = EXCLUDED.tags,
             media = EXCLUDED.media,
             link_card = EXCLUDED.link_card,
             reply_to = EXCLUDED.reply_to,
             source = EXCLUDED.source,
             source_ref = EXCLUDED.source_ref,
             bsky_post_uri = EXCLUDED.bsky_post_uri,
             bsky_post_cid = EXCLUDED.bsky_post_cid,
             hidden = EXCLUDED.hidden,
             created_at = EXCLUDED.created_at,
             updated_at = EXCLUDED.updated_at`,
          [
            input.rkey,
            input.cid,
            input.contentMd,
            input.renderedHtml,
            input.excerpt,
            input.lang,
            input.tags,
            JSON.stringify(input.attachments ?? []),
            input.linkCard ? JSON.stringify(input.linkCard) : null,
            input.reply?.toRkey ?? null,
            input.origin.kind,
            JSON.stringify(projectedMeta),
            input.bskyPostUri ?? null,
            input.bskyPostCid ?? null,
            input.hidden,
            input.createdAt,
            input.updatedAt,
          ],
        )
        await upsertThreadRow(client, buildNoteTargetKey(input.rkey), input.bskyPostUri, input.bskyPostCid)
      })
    },

    async deleteRemovedNotes(activeRkeys: string[]) {
      if (activeRkeys.length === 0) {
        const res = await pool.query('DELETE FROM notes')
        return res.rowCount ?? 0
      }
      const res = await pool.query(
        'DELETE FROM notes WHERE NOT (rkey = ANY($1::text[]))',
        [activeRkeys],
      )
      return res.rowCount ?? 0
    },
  }
}
