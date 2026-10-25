import { useOutline } from '../../../utils/outline/context'
import { verifyWebhook } from '../../../utils/outline/core'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const client = await useOutline(event)
  if (!client.config.webhookSecret)
    throw createError({ statusCode: 503, statusMessage: 'Outline webhook is not configured' })
  const body = await readRawBody(event) || ''
  if (body.length > 2_000_000)
    throw createError({ statusCode: 413, statusMessage: 'Webhook is too large' })
  if (!await verifyWebhook(body, getRequestHeader(event, 'outline-signature') || '', client.config.webhookSecret))
    throw createError({ statusCode: 401, statusMessage: 'Invalid Outline webhook signature' })
  let payload: { event?: string }
  try {
    payload = JSON.parse(body)
  }
  catch {
    throw createError({ statusCode: 400, statusMessage: 'Invalid webhook JSON' })
  }
  // Invalidation is durable and fast; no content is published from webhook payloads.
  // Duplicate deliveries are harmless: every reader reloads the current API state.
  if (/^(?:documents|collections|memberships|groupMemberships|userMemberships)\./.test(payload.event || ''))
    await client.invalidate()
  return { ok: true }
})
