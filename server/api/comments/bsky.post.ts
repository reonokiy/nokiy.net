import type { StrongRef } from '../../../shared/atproto'
import { randomUUID } from 'node:crypto'
import {
  bskyProfileUrl,
  isValidAtUri,
  isValidCid,
  isValidTargetKey,
} from '../../../shared/atproto'
import { readBskySessionCookie } from '../../infra/auth/bsky-oauth'
import { getRuntimeContext } from '../../infra/runtime'
import { buildAnonymousComment } from '../../projections/comments.projector'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { config, repo, restateClient, authSecret, bskyCommentLimiter } = await getRuntimeContext()
  if (!authSecret)
    throw createError({ statusCode: 503, message: 'Bluesky sign-in is currently unavailable' })

  const viewer = readBskySessionCookie(event, authSecret)
  if (!viewer)
    throw createError({ statusCode: 401, message: 'Please sign in with Bluesky first' })

  const rate = bskyCommentLimiter.check(viewer.did)
  if (!rate.allowed) {
    setResponseHeader(event, 'Retry-After', rate.retryAfterSeconds)
    throw createError({ statusCode: 429, message: 'Too many comments, please try again later' })
  }

  const body = await readBody<{
    targetKey?: string
    parentUri?: string
    text?: string
    bskyRef?: StrongRef
    idempotencyKey?: string
  }>(event).catch(() => null)

  if (!body?.targetKey || !isValidTargetKey(body.targetKey))
    throw createError({ statusCode: 400, message: 'Invalid targetKey' })

  const text = body.text?.trim()
  if (!text || text.length < 1 || text.length > 2000)
    throw createError({ statusCode: 400, message: 'Comment must be between 1 and 2000 characters' })

  const parentUri = body.parentUri && isValidAtUri(body.parentUri) ? body.parentUri : undefined

  let bskyRef: StrongRef | undefined
  if (body.bskyRef !== undefined) {
    const refUri = body.bskyRef?.uri?.trim()
    const refCid = body.bskyRef?.cid?.trim()
    if (
      !refUri
      || !refCid
      || !isValidAtUri(refUri)
      || !refUri.startsWith(`at://${viewer.did}/`)
      || !isValidCid(refCid)
    ) {
      throw createError({ statusCode: 400, message: 'Invalid Bluesky reference' })
    }
    bskyRef = { uri: refUri, cid: refCid }
  }

  const authorName = (viewer.displayName || viewer.handle).slice(0, 64)
  const authorUrl = bskyProfileUrl(viewer.handle)
  const rawIdempotencyKey = body.idempotencyKey?.trim()
  const idempotencyKey = rawIdempotencyKey
    ? `bsky-${viewer.did}-${rawIdempotencyKey.slice(0, 128)}`
    : `bsky-${randomUUID()}`

  if (restateClient) {
    try {
      const created = await restateClient.submitAnonymousComment({
        targetKey: body.targetKey,
        parentUri,
        authorName,
        authorUrl,
        authorDid: viewer.did,
        authorHandle: viewer.handle,
        bskyRef,
        text,
      }, idempotencyKey)
      setResponseStatus(event, 201)
      return created
    }
    catch {
      throw createError({ statusCode: 502, message: 'Comment service is temporarily unavailable, please try again later' })
    }
  }

  // Local dev / test fallback when Restate is not attached
  const now = new Date().toISOString()
  const syntheticRkey = randomUUID().replaceAll('-', '').slice(0, 16)
  const { item: comment, upsert } = buildAnonymousComment({
    uri: `at://${config.guestbookDid || 'did:example:guestbook'}/net.nokiy.comment/${syntheticRkey}`,
    cid: `bafydev${syntheticRkey}`,
    targetKey: body.targetKey,
    parentUri,
    authorName,
    authorUrl,
    authorDid: viewer.did,
    authorHandle: viewer.handle,
    text,
    createdAt: now,
  })
  await repo.upsertComment(upsert)
  setResponseStatus(event, 201)
  return comment
})
