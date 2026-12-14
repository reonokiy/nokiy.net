import { randomUUID } from 'node:crypto'
import { isValidAtUri, isValidTargetKey } from '../../../shared/atproto'
import { getRuntimeContext } from '../../infra/runtime'
import {
  extractClientIp,
  hashEmailForAvatar,
  sanitizeExternalUrl,
} from '../../infra/security'
import { buildAnonymousComment } from '../../projections/comments.projector'

export default defineEventHandler(async (event) => {
  const { config, repo, restateClient, altcha, anonymousLimiter } = await getRuntimeContext()
  const ip = extractClientIp(event.headers)
  const rate = anonymousLimiter.check(ip)
  if (!rate.allowed) {
    setResponseHeader(event, 'Retry-After', rate.retryAfterSeconds)
    throw createError({ statusCode: 429, message: 'Too many comments, please try again later' })
  }

  const body = await readBody<{
    targetKey?: string
    parentUri?: string
    authorName?: string
    authorUrl?: string
    email?: string
    text?: string
    altcha?: string
    idempotencyKey?: string
  }>(event).catch(() => null)

  if (!body?.targetKey || !isValidTargetKey(body.targetKey))
    throw createError({ statusCode: 400, statusMessage: 'Invalid targetKey' })

  const text = body.text?.trim()
  if (!text || text.length < 1 || text.length > 2000)
    throw createError({ statusCode: 400, message: 'Comment must be between 1 and 2000 characters' })

  const authorName = (body.authorName?.trim() || 'Anonymous').slice(0, 64)
  const authorUrl = sanitizeExternalUrl(body.authorUrl)
  const avatarHash = hashEmailForAvatar(body.email)
  const parentUri = body.parentUri && isValidAtUri(body.parentUri) ? body.parentUri : undefined

  let verifiedChallengeNonce: string | undefined
  if (altcha) {
    if (!body.altcha)
      throw createError({ statusCode: 400, message: 'Verification payload is required' })
    const check = await altcha.verifyPayload(body.altcha)
    if (!check.verified)
      throw createError({ statusCode: 403, message: check.error || 'Verification failed, please try again' })
    verifiedChallengeNonce = check.challengeNonce
  }
  else if (!config.allowUnverifiedAnonymousInDev) {
    throw createError({ statusCode: 503, message: 'Anonymous comments are currently disabled' })
  }

  // Bind Restate idempotency key to the verified ALTCHA nonce for cross-replica replay protection.
  const idempotencyKey = verifiedChallengeNonce
    ? `altcha-${verifiedChallengeNonce}`
    : (body.idempotencyKey?.trim() || randomUUID())

  if (restateClient) {
    try {
      const created = await restateClient.submitAnonymousComment({
        targetKey: body.targetKey,
        parentUri,
        authorName,
        authorUrl,
        avatarHash,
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
    avatarHash,
    text,
    createdAt: now,
  })
  await repo.upsertComment(upsert)
  setResponseStatus(event, 201)
  return comment
})
