import { createHash } from 'node:crypto'
import { getRuntimeContext } from '../../../infra/runtime'
import { verifyWebhook } from '../../../ingest/outline/core'

const RELEVANT_OUTLINE_EVENT = /^(?:documents|collections|memberships|groupMemberships|userMemberships)\./

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { config, restateClient } = await getRuntimeContext()

  if (!config.outlineWebhookSecret)
    throw createError({ statusCode: 503, statusMessage: 'Outline webhook is not configured' })

  const rawBody = await readRawBody(event) || ''
  if (rawBody.length > 2_000_000)
    throw createError({ statusCode: 413, statusMessage: 'Webhook is too large' })

  const signature = getRequestHeader(event, 'outline-signature') || ''
  if (!await verifyWebhook(rawBody, signature, config.outlineWebhookSecret))
    throw createError({ statusCode: 401, statusMessage: 'Invalid Outline webhook signature' })

  let payload: { id?: string, event?: string }
  try {
    payload = JSON.parse(rawBody)
  }
  catch {
    throw createError({ statusCode: 400, statusMessage: 'Invalid webhook JSON' })
  }

  let triggered = false
  if (RELEVANT_OUTLINE_EVENT.test(payload.event || '')) {
    if (!restateClient)
      throw createError({ statusCode: 503, statusMessage: 'Restate ingress is not configured' })
    const collectionKey = config.outlineCollection || 'default'
    const idempotencyKey = payload.id
      ? `outline-wh-${payload.id}`
      : `outline-wh-${createHash('sha256').update(`${signature}:${rawBody}`).digest('hex').slice(0, 24)}`

    try {
      await restateClient.triggerOutlineSync(collectionKey, { idempotencyKey })
      triggered = true
    }
    catch {
      throw createError({ statusCode: 502, statusMessage: 'Failed to enqueue Outline sync workflow' })
    }
  }

  return { ok: true, triggered }
})
