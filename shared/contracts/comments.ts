import type { RichTextFacet } from './atproto'

export {
  COMMENT_COLLECTION,
  type CommentAuthorRecord,
  type CommentRecord,
  type CommentRecordV2,
  type CommentSubjectRecord,
  formatCommentTargetKey,
  parseCommentSubjectFromTargetKey,
} from '../schemas/comment'

export interface BskyViewerSession {
  did: string
  handle: string
  displayName?: string
}

export interface CommentItem {
  uri: string
  cid: string
  targetKey: string
  parentUri?: string
  source: 'bsky' | 'anonymous'
  authorDid?: string
  authorHandle?: string
  authorName: string
  authorUrl?: string
  authorAvatar?: string
  text: string
  facets?: RichTextFacet[]
  likeCount: number
  createdAt: string
  replies?: CommentItem[]
}

export interface ThreadPayload {
  targetKey: string
  bskyPostUri?: string
  bskyPostCid?: string
  bskyWebUrl?: string
  replyCount: number
  likeCount: number
  comments: CommentItem[]
}

export function buildCommentTree(flat: CommentItem[]): CommentItem[] {
  const byUri = new Map<string, CommentItem>()
  for (const item of flat)
    byUri.set(item.uri, { ...item, replies: [] })

  const roots: CommentItem[] = []
  for (const item of byUri.values()) {
    const parent = item.parentUri ? byUri.get(item.parentUri) : undefined
    if (parent && parent.uri !== item.uri)
      parent.replies!.push(item)
    else
      roots.push(item)
  }

  return roots
}
