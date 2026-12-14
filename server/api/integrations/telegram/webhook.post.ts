import type { TelegramUpdate } from '../../../ingest/telegram/types'
import { createHash } from 'node:crypto'
import { getRuntimeContext } from '../../../infra/runtime'
import { verifySecretToken } from '../../../infra/security'
import { isAllowedTelegramChat } from '../../../ingest/telegram/channel'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { config, restateClient } = await getRuntimeContext()

  if (!config.telegramWebhookSecret)
    throw createError({ statusCode: 503, message: 'Telegram webhook is not configured' })

  const secretHeader = getRequestHeader(event, 'x-telegram-bot-api-secret-token')
  if (!verifySecretToken(secretHeader, config.telegramWebhookSecret))
    throw createError({ statusCode: 401, message: 'Invalid Telegram webhook secret' })

  const rawBody = await readRawBody(event) || ''
  if (rawBody.length > 2_000_000)
    throw createError({ statusCode: 413, message: 'Webhook is too large' })

  let update: TelegramUpdate
  try {
    update = JSON.parse(rawBody) as TelegramUpdate
  }
  catch {
    throw createError({ statusCode: 400, message: 'Invalid webhook JSON' })
  }

  const msg = update?.channel_post ?? update?.edited_channel_post
  if (!msg || !msg.chat?.id)
    return { ok: true, ignored: true }

  if (!isAllowedTelegramChat(msg.chat, config))
    return { ok: true, ignored: true }

  if (!restateClient)
    throw createError({ statusCode: 503, message: 'Restate ingress is not configured' })

  const idempotencyKey = typeof update.update_id === 'number'
    ? `tg-upd-${update.update_id}`
    : `tg-upd-${createHash('sha256').update(rawBody).digest('hex').slice(0, 24)}`

  try {
    await restateClient.ingestTelegramUpdate(String(msg.chat.id), update, idempotencyKey)
  }
  catch {
    throw createError({ statusCode: 502, message: 'Failed to enqueue Telegram ingest workflow' })
  }

  return { ok: true, queued: true }
})
