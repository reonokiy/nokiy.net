import type { ServerConfig } from '../infra/config'
import type { PdsReader, PdsWriter } from '../infra/pds/client'
import type { TelegramBotClient } from '../ingest/telegram/client'
import type { TelegramMessage, TelegramUpdate } from '../ingest/telegram/types'
import type { PdsRepoSyncObject } from './pds-repo-sync'
import * as restate from '@restatedev/restate-sdk'
import { isAllowedTelegramChat } from '../ingest/telegram/channel'
import { syncTelegramMessagesToPds } from '../ingest/telegram/sync-to-pds'

export function createTelegramWorkflowObjects(deps: {
  config: ServerConfig
  pdsReader: PdsReader
  getMainWriter: () => PdsWriter
  getTelegramClient: () => TelegramBotClient | undefined
  pdsRepoSync: PdsRepoSyncObject
}) {
  const telegramAlbumBuffer: restate.VirtualObjectDefinition<string, {
    collect: (ctx: restate.ObjectContext, input: { message: TelegramMessage, channelUsername?: string }) => Promise<Record<string, unknown>>
    flush: (ctx: restate.ObjectContext, input: { generation: number }) => Promise<Record<string, unknown>>
  }> = restate.object({
    name: 'TelegramAlbumBuffer',
    handlers: {
      collect: async (ctx: restate.ObjectContext, input: { message: TelegramMessage, channelUsername?: string }) => {
        const existing = (await ctx.get<TelegramMessage[]>('messages')) ?? []
        const byId = new Map<number, TelegramMessage>()
        for (const msg of existing)
          byId.set(msg.message_id, msg)
        byId.set(input.message.message_id, input.message)

        const updated = [...byId.values()].sort((a, b) => a.message_id - b.message_id)
        ctx.set('messages', updated)
        if (input.channelUsername)
          ctx.set('channelUsername', input.channelUsername)

        const nextGen = (await ctx.get<number>('generation') ?? 0) + 1
        ctx.set('generation', nextGen)

        ctx.objectSendClient(telegramAlbumBuffer, ctx.key).flush(
          { generation: nextGen },
          restate.rpc.sendOpts({ delay: { seconds: deps.config.telegramAlbumDebounceSeconds } }),
        )

        return { buffered: updated.length, generation: nextGen }
      },

      flush: async (ctx: restate.ObjectContext, input: { generation: number }) => {
        const activeGen = await ctx.get<number>('generation')
        if (activeGen !== input.generation)
          return { skipped: true, reason: 'superseded' }

        const messages = (await ctx.get<TelegramMessage[]>('messages')) ?? []
        const channelUsername = await ctx.get<string>('channelUsername')
        ctx.clear('messages')
        ctx.clear('channelUsername')

        if (messages.length === 0)
          return { flushed: 0, written: false }

        const result = await ctx.run('sync-telegram-album', () =>
          syncTelegramMessagesToPds({
            messages,
            isEdit: false,
            channelUsername: channelUsername ?? deps.config.telegramChannelUsername,
            siteOrigin: deps.config.siteOrigin,
            mainDid: deps.config.mainDid,
            pdsReader: deps.pdsReader,
            pdsWriter: deps.getMainWriter(),
            telegramClient: deps.getTelegramClient(),
            crosspostBsky: deps.config.telegramCrosspostBsky,
          }))

        if (result.written)
          ctx.objectSendClient(deps.pdsRepoSync, deps.config.mainDid).sync({ force: false })

        return { flushed: messages.length, ...result }
      },
    },
  })

  const telegramIngest = restate.object({
    name: 'TelegramIngest',
    handlers: {
      handleUpdate: async (ctx: restate.ObjectContext, update: TelegramUpdate) => {
        const isEdit = Boolean(update.edited_channel_post && !update.channel_post)
        const msg = update.channel_post ?? update.edited_channel_post
        if (!msg)
          return { ignored: true, reason: 'no_channel_post' }

        if (!isAllowedTelegramChat(msg.chat, deps.config))
          return { ignored: true, reason: 'channel_mismatch' }

        if (!isEdit && msg.media_group_id) {
          const groupKey = `${msg.chat.id}:${msg.media_group_id}`
          ctx.objectSendClient(telegramAlbumBuffer, groupKey).collect({
            message: msg,
            channelUsername: msg.chat.username,
          })
          return { buffered: true, mediaGroupId: msg.media_group_id }
        }

        const result = await ctx.run('sync-telegram-note', () =>
          syncTelegramMessagesToPds({
            messages: [msg],
            isEdit,
            channelUsername: msg.chat.username ?? deps.config.telegramChannelUsername,
            siteOrigin: deps.config.siteOrigin,
            mainDid: deps.config.mainDid,
            pdsReader: deps.pdsReader,
            pdsWriter: deps.getMainWriter(),
            telegramClient: deps.getTelegramClient(),
            crosspostBsky: deps.config.telegramCrosspostBsky,
          }))

        if (result.written)
          ctx.objectSendClient(deps.pdsRepoSync, deps.config.mainDid).sync({ force: false })

        return { ...result }
      },
    },
  })

  return {
    telegramIngest,
    telegramAlbumBuffer,
  }
}
