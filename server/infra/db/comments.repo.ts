import type { Pool as PgPool } from 'pg'
import type { CommentItem, RichTextFacet } from '../../../shared/atproto'
import type { PgRow, Queryable } from './pool'
import type { ContentRepository, UpsertCommentInput } from './repository'
import { bskyPostWebUrl, buildCommentTree } from '../../../shared/atproto'
import { asOptionalString, toIsoString, withTransaction } from './pool'

function mapCommentItem(row: PgRow): CommentItem {
  return {
    uri: String(row.uri),
    cid: String(row.cid),
    targetKey: String(row.target_key),
    parentUri: asOptionalString(row.parent_uri),
    source: row.source === 'anonymous' ? 'anonymous' : 'bsky',
    authorDid: asOptionalString(row.author_did),
    authorHandle: asOptionalString(row.author_handle),
    authorName: String(row.author_name),
    authorUrl: asOptionalString(row.author_url),
    authorAvatar: asOptionalString(row.author_avatar),
    text: String(row.text),
    facets: Array.isArray(row.facets) ? row.facets as RichTextFacet[] : undefined,
    likeCount: Number(row.like_count || 0),
    createdAt: toIsoString(row.created_at),
  }
}

export async function upsertThreadRow(
  client: Queryable,
  targetKey: string,
  bskyPostUri?: string | null,
  bskyPostCid?: string | null,
): Promise<void> {
  if (bskyPostUri) {
    await client.query(
      `UPDATE threads
       SET bsky_post_uri = NULL, bsky_post_cid = NULL
       WHERE bsky_post_uri = $1 AND target_key <> $2`,
      [bskyPostUri, targetKey],
    )
  }
  await client.query(
    `INSERT INTO threads (target_key, bsky_post_uri, bsky_post_cid)
     VALUES ($1, $2, $3)
     ON CONFLICT (target_key) DO UPDATE SET
       bsky_post_uri = COALESCE(EXCLUDED.bsky_post_uri, threads.bsky_post_uri),
       bsky_post_cid = COALESCE(EXCLUDED.bsky_post_cid, threads.bsky_post_cid)`,
    [targetKey, bskyPostUri ?? null, bskyPostCid ?? null],
  )
}

async function upsertCommentRow(client: Queryable, item: UpsertCommentInput, targetKey = item.targetKey): Promise<void> {
  await client.query(
    `INSERT INTO comments (
       uri, cid, target_key, parent_uri, source, author_did, author_handle,
       author_name, author_url, author_avatar, text, facets, like_count, created_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7,
       $8, $9, $10, $11, $12::jsonb, $13, $14
     )
     ON CONFLICT (uri) DO UPDATE SET
       cid = EXCLUDED.cid,
       parent_uri = EXCLUDED.parent_uri,
       author_did = COALESCE(EXCLUDED.author_did, comments.author_did),
       author_handle = COALESCE(EXCLUDED.author_handle, comments.author_handle),
       author_name = EXCLUDED.author_name,
       author_url = EXCLUDED.author_url,
       author_avatar = EXCLUDED.author_avatar,
       text = EXCLUDED.text,
       facets = EXCLUDED.facets,
       like_count = EXCLUDED.like_count,
       created_at = EXCLUDED.created_at`,
    [
      item.uri,
      item.cid,
      targetKey,
      item.parentUri ?? null,
      item.source,
      item.authorDid ?? null,
      item.authorHandle ?? null,
      item.authorName,
      item.authorUrl ?? null,
      item.authorAvatar ?? null,
      item.text,
      item.facets ? JSON.stringify(item.facets) : null,
      item.likeCount,
      item.createdAt,
    ],
  )
}

async function recountThread(client: Queryable, targetKey: string): Promise<void> {
  await client.query(
    `UPDATE threads
     SET reply_count = (SELECT COUNT(*)::int FROM comments WHERE target_key = $1)
     WHERE target_key = $1`,
    [targetKey],
  )
}

export function createPgCommentsRepo(pool: PgPool): Pick<
  ContentRepository,
  'ensureThread' | 'getThread' | 'listActiveThreadKeys' | 'replaceSourceComments' | 'upsertComment'
> {
  return {
    async ensureThread(targetKey, bskyPostUri, bskyPostCid) {
      await withTransaction(pool, async (client) => {
        await upsertThreadRow(client, targetKey, bskyPostUri, bskyPostCid)
      })
    },

    async getThread(targetKey, bskyHandle) {
      const [threadRes, commentsRes] = await Promise.all([
        pool.query('SELECT * FROM threads WHERE target_key = $1 LIMIT 1', [targetKey]),
        pool.query(
          `SELECT * FROM comments
           WHERE target_key = $1
           ORDER BY created_at ASC`,
          [targetKey],
        ),
      ])

      const thread = threadRes.rows[0]
      const flat = commentsRes.rows.map(mapCommentItem)
      const bskyPostUri = thread?.bsky_post_uri ? String(thread.bsky_post_uri) : undefined
      return {
        targetKey,
        bskyPostUri,
        bskyPostCid: thread?.bsky_post_cid ? String(thread.bsky_post_cid) : undefined,
        bskyWebUrl: bskyPostWebUrl(bskyPostUri, bskyHandle),
        replyCount: flat.length,
        likeCount: Number(thread?.like_count || 0),
        comments: buildCommentTree(flat),
      }
    },

    async listActiveThreadKeys(limit = 100) {
      const res = await pool.query(
        'SELECT target_key FROM threads ORDER BY reply_count DESC, target_key ASC LIMIT $1',
        [limit],
      )
      return res.rows.map(r => String(r.target_key))
    },

    async replaceSourceComments(targetKey, source, comments, counts) {
      await withTransaction(pool, async (client) => {
        await client.query(
          'INSERT INTO threads (target_key) VALUES ($1) ON CONFLICT (target_key) DO NOTHING',
          [targetKey],
        )

        const activeUris = comments.map(c => c.uri)
        if (activeUris.length === 0) {
          await client.query(
            'DELETE FROM comments WHERE target_key = $1 AND source = $2',
            [targetKey, source],
          )
        }
        else {
          await client.query(
            'DELETE FROM comments WHERE target_key = $1 AND source = $2 AND NOT (uri = ANY($3::text[]))',
            [targetKey, source, activeUris],
          )
        }

        for (const item of comments)
          await upsertCommentRow(client, item, targetKey)

        if (counts?.likeCount != null) {
          await client.query(
            'UPDATE threads SET like_count = $2 WHERE target_key = $1',
            [targetKey, counts.likeCount],
          )
        }
        await recountThread(client, targetKey)
      })
    },

    async upsertComment(input) {
      await withTransaction(pool, async (client) => {
        await client.query(
          'INSERT INTO threads (target_key) VALUES ($1) ON CONFLICT (target_key) DO NOTHING',
          [input.targetKey],
        )
        await upsertCommentRow(client, input)
        await recountThread(client, input.targetKey)
      })
    },
  }
}
