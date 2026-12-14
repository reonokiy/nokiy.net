import { createHash } from 'node:crypto'
import { isValidTargetKey } from '../../../shared/atproto'
import { getRuntimeContext } from '../../infra/runtime'
import { extractClientIp } from '../../infra/security'
import {
  buildOptimisticBskyComment,
  normalizeOptimisticBskyReply,
} from '../../projections/comments.projector'

export default defineEventHandler(async (event) => {
  const { repo, restateClient, refreshLimiter } = await getRuntimeContext()
  const ip = extractClientIp(event.headers)
  const rate = refreshLimiter.check(ip)
  if (!rate.allowed) {
    setResponseHeader(event, 'Retry-After', rate.retryAfterSeconds)
    throw createError({ statusCode: 429, statusMessage: 'Too many requests' })
  }

  const body = await readBody<{
    targetKey?: string
    replyUri?: string
    replyCid?: string
    parentUri?: string
    authorDid?: string
    authorHandle?: string
    authorName?: string
    authorAvatar?: string
    text?: string
  }>(event).catch(() => null)

  if (!body?.targetKey || !isValidTargetKey(body.targetKey))
    throw createError({ statusCode: 400, statusMessage: 'Invalid targetKey' })

  const optimisticReply = normalizeOptimisticBskyReply(body)

  if (restateClient) {
    // Production path: web pods use SELECT-only nokiy_net_app role; delegate all writes to Restate.
    const idempotencyKey = optimisticReply?.replyUri
      ? `refresh-${createHash('sha256').update(optimisticReply.replyUri).digest('hex').slice(0, 24)}`
      : undefined
    void restateClient
      .forceSyncComments(body.targetKey, { delaySeconds: 3, idempotencyKey, optimisticReply })
      .catch(() => {})
  }
  else if (optimisticReply) {
    await repo.upsertComment(
      buildOptimisticBskyComment(body.targetKey, optimisticReply, new Date().toISOString()),
    )
  }

  return { ok: true }
})
