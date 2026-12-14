import type { Pool as PgPool, PoolConfig } from 'pg'
import type {
  CachedLinkCard,
  CommentItem,
  NoteAttachmentRecord,
  NoteDetail,
  NoteFacets,
  NoteForwardRecord,
  NoteItem,
  NoteOriginRecord,
  NoteReplyRecord,
  PhotoExif,
  PhotoFacets,
  PhotoItem,
  PostDetail,
  PostSummary,
  RichTextFacet,
  ThreadPayload,
  TocItem,
} from '../../../shared/atproto'
import { Pool } from 'pg'
import { createPgCommentsRepo } from './comments.repo'
import { createPgLinkPreviewsRepo } from './link-previews.repo'
import { createPgNotesRepo } from './notes.repo'
import { createPgPhotosRepo } from './photos.repo'
import { createPgPostsRepo } from './posts.repo'

export { normalizePagination } from './pool'

export interface UpsertPostInput {
  rkey: string
  slug: string
  cid: string
  title: string
  subtitle?: string | null
  description?: string | null
  lang: string
  type: string
  duration?: string | null
  art?: string | null
  place?: string | null
  placeLink?: string | null
  tags: string[]
  ogImageCid?: string | null
  contentMd: string
  renderedHtml: string
  toc?: TocItem[]
  source?: 'pds' | 'outline'
  outlineId?: string | null
  bskyPostUri?: string | null
  bskyPostCid?: string | null
  hidden: boolean
  publishedAt: string
  updatedAt: string
}

export interface UpsertPhotoInput {
  rkey: string
  slug?: string | null
  cid: string
  imageCid: string
  originalCid?: string | null
  mimeType: string
  width?: number | null
  height?: number | null
  placeholder?: string | null
  caption?: string | null
  lang?: string | null
  takenAt?: string | null
  createdAt: string
  camera?: string | null
  lens?: string | null
  location?: string | null
  exif: PhotoExif
  tags: string[]
  bskyPostUri?: string | null
  bskyPostCid?: string | null
  rawJson: Record<string, unknown>
}

export type LinkPreviewStatus = 'ok' | 'empty' | 'failed'

export interface LinkPreviewCacheEntry {
  url: string
  title?: string
  description?: string
  thumbHash?: string
  status: LinkPreviewStatus
  fetchedAt: string
}

export interface LinkPreviewThumb {
  hash: string
  bytes: Uint8Array
  contentType: string
}

export interface UpsertLinkPreviewInput {
  url: string
  title?: string | null
  description?: string | null
  thumbHash?: string | null
  thumbMime?: string | null
  thumbBytes?: Uint8Array | null
  status: LinkPreviewStatus
  fetchedAt?: string
}

export interface UpsertNoteInput {
  rkey: string
  cid: string
  contentMd: string
  renderedHtml: string
  excerpt: string
  lang: string
  tags: string[]
  attachments: NoteAttachmentRecord[]
  linkCard?: CachedLinkCard | null
  reply?: NoteReplyRecord | null
  forward?: NoteForwardRecord | null
  origin: NoteOriginRecord
  bskyPostUri?: string | null
  bskyPostCid?: string | null
  hidden: boolean
  createdAt: string
  updatedAt: string
}

export interface UpsertCommentInput {
  uri: string
  cid: string
  targetKey: string
  parentUri?: string | null
  source: 'bsky' | 'anonymous'
  authorDid?: string | null
  authorHandle?: string | null
  authorName: string
  authorUrl?: string | null
  authorAvatar?: string | null
  text: string
  facets?: RichTextFacet[] | null
  likeCount: number
  createdAt: string
}

export interface ListPostsQuery {
  type?: string
  lang?: string
  tag?: string
  q?: string
  includeHidden?: boolean
}

export interface ListPhotosQuery {
  tag?: string
  camera?: string
  q?: string
  date?: string
  timeZone?: string
  sort?: 'taken' | 'created'
  limit?: number
  offset?: number
}

export interface ListNotesQuery {
  tag?: string
  q?: string
  limit?: number
  offset?: number
  includeHidden?: boolean
}

export interface ContentRepository {
  ping: () => Promise<boolean>
  listPosts: (query?: ListPostsQuery) => Promise<PostSummary[]>
  getPostBySlug: (slug: string) => Promise<PostDetail | null>
  getPostCidMap: () => Promise<Map<string, string>>
  upsertPost: (input: UpsertPostInput) => Promise<void>
  deleteRemovedPosts: (activeRkeys: string[]) => Promise<number>
  listPhotos: (query?: ListPhotosQuery) => Promise<{ items: PhotoItem[], facets: PhotoFacets, total: number }>
  getPhotoByRkey: (rkey: string) => Promise<PhotoItem | null>
  getPhotoBySlug: (slug: string) => Promise<PhotoItem | null>
  getPhotoBySlugOrRkey: (identifier: string) => Promise<PhotoItem | null>
  upsertPhoto: (input: UpsertPhotoInput) => Promise<void>
  deletePhotoByRkey: (rkey: string) => Promise<boolean>
  deleteRemovedPhotos: (activeRkeys: string[]) => Promise<number>
  listNotes: (query?: ListNotesQuery) => Promise<{ items: NoteItem[], facets: NoteFacets, total: number }>
  getNoteByRkey: (rkey: string) => Promise<NoteDetail | null>
  getNoteCidMap: () => Promise<Map<string, string>>
  upsertNote: (input: UpsertNoteInput) => Promise<void>
  deleteRemovedNotes: (activeRkeys: string[]) => Promise<number>
  getLinkPreview: (url: string) => Promise<LinkPreviewCacheEntry | null>
  upsertLinkPreview: (input: UpsertLinkPreviewInput) => Promise<void>
  getLinkPreviewThumbByHash: (hash: string) => Promise<LinkPreviewThumb | null>
  ensureThread: (targetKey: string, bskyPostUri?: string | null, bskyPostCid?: string | null) => Promise<void>
  getThread: (targetKey: string, bskyHandle?: string) => Promise<ThreadPayload>
  listActiveThreadKeys: (limit?: number) => Promise<string[]>
  replaceSourceComments: (
    targetKey: string,
    source: 'bsky' | 'anonymous',
    comments: UpsertCommentInput[],
    counts?: { likeCount?: number },
  ) => Promise<void>
  upsertComment: (input: UpsertCommentInput) => Promise<void>
  close: () => Promise<void>
}

export function createPgRepository(connectionStringOrPool: string | PgPool, poolOptions?: PoolConfig): ContentRepository {
  const pool = typeof connectionStringOrPool === 'string'
    ? new Pool({
        connectionString: connectionStringOrPool,
        max: 10,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 5_000,
        ...poolOptions,
      })
    : connectionStringOrPool

  const ownsPool = typeof connectionStringOrPool === 'string'

  return {
    async ping() {
      const res = await pool.query('SELECT 1 AS ok')
      return res.rowCount === 1
    },
    ...createPgPostsRepo(pool),
    ...createPgPhotosRepo(pool),
    ...createPgNotesRepo(pool),
    ...createPgLinkPreviewsRepo(pool),
    ...createPgCommentsRepo(pool),
    async close() {
      if (ownsPool)
        await pool.end()
    },
  }
}

export type { CommentItem }
