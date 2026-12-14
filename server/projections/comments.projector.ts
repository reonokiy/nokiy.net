import type { CommentItem, CommentRecord } from '../../shared/atproto'
import type { ServerConfig } from '../infra/config'
import type { ContentRepository, UpsertCommentInput } from '../infra/db/repository'
import type { PdsListedRecord, PdsReader } from '../infra/pds/client'
import type { OptimisticBskyReplyInput } from '../workflows/client'
import {
  bskyProfileUrl,
  COMMENT_COLLECTION,
  commentRecordCodec,
  extractTextFacets,
  formatCommentTargetKey,
  gravatarAvatarUrl,
  isValidAtUri,
  isValidDid,
} from '../../shared/atproto'
import { fetchBskyPostThread } from '../infra/pds/bsky-appview'
import { sanitizeExternalUrl } from '../infra/security'

export const MAX_COMMENT_TEXT_LENGTH = 2000
export const MAX_BSKY_OPTIMISTIC_TEXT_LENGTH = 1000
export const MAX_AUTHOR_NAME_LENGTH = 64

export function normalizeOptimisticBskyReply(
  input: Partial<OptimisticBskyReplyInput> | null | undefined,
): OptimisticBskyReplyInput | undefined {
  if (!input)
    return undefined

  const replyUri = typeof input.replyUri === 'string' ? input.replyUri.trim() : ''
  const replyCid = typeof input.replyCid === 'string' ? input.replyCid.trim() : ''
  const authorDid = typeof input.authorDid === 'string' ? input.authorDid.trim() : ''
  const text = typeof input.text === 'string' ? input.text.trim() : ''

  if (
    !replyUri
    || !replyCid
    || replyCid.length > 128
    || !authorDid
    || !text
    || !isValidAtUri(replyUri)
    || !replyUri.startsWith(`at://${authorDid}/app.bsky.feed.post/`)
  ) {
    return undefined
  }

  const parentUri = typeof input.parentUri === 'string' && isValidAtUri(input.parentUri.trim())
    ? input.parentUri.trim()
    : undefined
  const authorHandle = typeof input.authorHandle === 'string' && input.authorHandle.trim()
    ? input.authorHandle.trim().slice(0, 253)
    : undefined
  const authorName = typeof input.authorName === 'string' && input.authorName.trim()
    ? input.authorName.trim().slice(0, 128)
    : undefined
  const authorAvatar = sanitizeExternalUrl(input.authorAvatar)

  return {
    replyUri,
    replyCid,
    parentUri,
    authorDid,
    authorHandle,
    authorName,
    authorAvatar,
    text: text.slice(0, MAX_BSKY_OPTIMISTIC_TEXT_LENGTH),
  }
}

export function buildOptimisticBskyComment(
  targetKey: string,
  reply: OptimisticBskyReplyInput,
  createdAt: string,
): UpsertCommentInput {
  const safeText = reply.text.slice(0, MAX_BSKY_OPTIMISTIC_TEXT_LENGTH)
  return {
    uri: reply.replyUri,
    cid: reply.replyCid,
    targetKey,
    parentUri: reply.parentUri ?? null,
    source: 'bsky',
    authorDid: reply.authorDid,
    authorHandle: reply.authorHandle ?? null,
    authorName: reply.authorName || reply.authorHandle || reply.authorDid,
    authorUrl: reply.authorHandle ? bskyProfileUrl(reply.authorHandle) : null,
    authorAvatar: sanitizeExternalUrl(reply.authorAvatar) ?? null,
    text: safeText,
    facets: extractTextFacets(safeText),
    likeCount: 0,
    createdAt,
  }
}

export function buildAnonymousComment(params: {
  uri: string
  cid: string
  targetKey: string
  parentUri?: string
  authorDid?: string
  authorHandle?: string
  authorName: string
  authorUrl?: string
  avatarHash?: string
  text: string
  createdAt: string
}): { item: CommentItem, upsert: UpsertCommentInput } {
  const safeAuthorDid = params.authorDid && isValidDid(params.authorDid.trim())
    ? params.authorDid.trim()
    : undefined
  const safeAuthorHandle = params.authorHandle?.trim()
    ? params.authorHandle.trim().slice(0, 253)
    : undefined
  const isVerifiedBsky = Boolean(safeAuthorDid && safeAuthorHandle)
  const safeAuthorName = (params.authorName.trim() || (isVerifiedBsky ? safeAuthorHandle : 'Anonymous') || 'Anonymous').slice(0, MAX_AUTHOR_NAME_LENGTH)
  const safeAuthorUrl = sanitizeExternalUrl(params.authorUrl)
    ?? (isVerifiedBsky && safeAuthorHandle ? bskyProfileUrl(safeAuthorHandle) : undefined)
  const safeParentUri = params.parentUri && isValidAtUri(params.parentUri) ? params.parentUri : undefined
  const avatar = params.avatarHash ? gravatarAvatarUrl(params.avatarHash) : undefined
  const facets = extractTextFacets(params.text)
  const source = isVerifiedBsky ? 'bsky' : 'anonymous'

  const item: CommentItem = {
    uri: params.uri,
    cid: params.cid,
    targetKey: params.targetKey,
    parentUri: safeParentUri,
    source,
    authorDid: safeAuthorDid,
    authorHandle: safeAuthorHandle,
    authorName: safeAuthorName,
    authorUrl: safeAuthorUrl,
    authorAvatar: avatar,
    text: params.text,
    facets,
    likeCount: 0,
    createdAt: params.createdAt,
  }

  const upsert: UpsertCommentInput = {
    uri: item.uri,
    cid: item.cid,
    targetKey: item.targetKey,
    parentUri: safeParentUri ?? null,
    source,
    authorDid: safeAuthorDid ?? null,
    authorHandle: safeAuthorHandle ?? null,
    authorName: item.authorName,
    authorUrl: safeAuthorUrl ?? null,
    authorAvatar: avatar ?? null,
    text: item.text,
    facets,
    likeCount: 0,
    createdAt: item.createdAt,
  }

  return { item, upsert }
}

export function mapGuestbookRecordToComment(record: PdsListedRecord<unknown>): {
  upsert: UpsertCommentInput
  linkedBskyUri?: string
} | null {
  const parsed = commentRecordCodec.safeParse(record.value)
  if (!parsed.success)
    return null

  const value: CommentRecord = parsed.data
  const targetKey = formatCommentTargetKey(value.subject)

  if (value.author.kind === 'bsky') {
    const authorUrl = sanitizeExternalUrl(value.author.url) ?? bskyProfileUrl(value.author.handle)
    return {
      upsert: {
        uri: record.uri,
        cid: record.cid,
        targetKey,
        parentUri: value.replyTo ?? null,
        source: 'bsky',
        authorDid: value.author.did,
        authorHandle: value.author.handle,
        authorName: value.author.name,
        authorUrl,
        authorAvatar: null,
        text: value.text,
        facets: extractTextFacets(value.text),
        likeCount: 0,
        createdAt: value.createdAt,
      },
      linkedBskyUri: value.author.bskyRef?.uri,
    }
  }

  return {
    upsert: {
      uri: record.uri,
      cid: record.cid,
      targetKey,
      parentUri: value.replyTo ?? null,
      source: 'anonymous',
      authorDid: null,
      authorHandle: null,
      authorName: value.author.name,
      authorUrl: sanitizeExternalUrl(value.author.url) ?? null,
      authorAvatar: value.author.avatarHash ? gravatarAvatarUrl(value.author.avatarHash) : null,
      text: value.text,
      facets: extractTextFacets(value.text),
      likeCount: 0,
      createdAt: value.createdAt,
    },
  }
}

export async function syncThreadCommentsOnce(deps: {
  config: ServerConfig
  pdsReader: PdsReader
  repo: ContentRepository
  targetKey: string
  http?: typeof fetch
}): Promise<{ bskyCount: number, anonymousCount: number }> {
  const thread = await deps.repo.getThread(deps.targetKey, deps.config.bskyHandle)
  let appViewLikeCount: number | undefined
  const appViewComments: Awaited<ReturnType<typeof fetchBskyPostThread>>['comments'] = []

  if (thread.bskyPostUri) {
    const bsky = await fetchBskyPostThread({
      appViewUrl: deps.config.bskyAppViewUrl,
      postUri: thread.bskyPostUri,
      targetKey: deps.targetKey,
      http: deps.http,
    })
    appViewLikeCount = bsky.likeCount
    appViewComments.push(...bsky.comments)
  }

  const guestAnonymous: typeof appViewComments = []
  const guestBsky: typeof appViewComments = []
  const linkedBskyUris = new Set<string>()

  if (deps.config.guestbookDid) {
    const guestRecords = await deps.pdsReader.listAllRecords<unknown>(
      deps.config.guestbookDid,
      COMMENT_COLLECTION,
    )
    for (const raw of guestRecords) {
      const mapped = mapGuestbookRecordToComment(raw)
      if (!mapped || mapped.upsert.targetKey !== deps.targetKey)
        continue
      if (mapped.linkedBskyUri)
        linkedBskyUris.add(mapped.linkedBskyUri)
      if (mapped.upsert.source === 'bsky')
        guestBsky.push(mapped.upsert)
      else
        guestAnonymous.push(mapped.upsert)
    }

    await deps.repo.replaceSourceComments(deps.targetKey, 'anonymous', guestAnonymous)
  }

  const mergedBsky = [
    ...guestBsky,
    ...appViewComments.filter(item => !linkedBskyUris.has(item.uri)),
  ]
  if (thread.bskyPostUri || deps.config.guestbookDid) {
    await deps.repo.replaceSourceComments(deps.targetKey, 'bsky', mergedBsky, {
      ...(appViewLikeCount !== undefined ? { likeCount: appViewLikeCount } : {}),
    })
  }

  return { bskyCount: mergedBsky.length, anonymousCount: guestAnonymous.length }
}
