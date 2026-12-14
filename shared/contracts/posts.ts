import { normalizeSlug } from './atproto'

export {
  OUTLINE_POST_RKEY_PREFIX,
  POST_COLLECTION,
  type PostAttachmentRecord,
  type PostMediaRecord,
  type PostMetaRecord,
  type PostOriginRecord,
  type PostPlaceRecord,
  type PostRecord,
  type PostRecordV2,
} from '../schemas/post'

export interface TocItem {
  id: string
  text: string
  depth: number
}

export interface PostSummary {
  rkey: string
  slug: string
  path: string
  title: string
  subtitle?: string
  description?: string
  lang: string
  type: string
  duration?: string
  art?: string
  place?: string
  placeLink?: string
  tags: string[]
  ogImageUrl?: string
  bskyPostUri?: string
  hidden: boolean
  source?: 'pds' | 'outline'
  outlineId?: string
  publishedAt: string
  updatedAt: string
  commentCount?: number
}

export interface PostDetail extends PostSummary {
  cid: string
  contentMd: string
  renderedHtml: string
  toc?: TocItem[]
  bskyPostCid?: string
}

export function buildPostTargetKey(slug: string): string {
  return `post:${normalizeSlug(slug)}`
}
