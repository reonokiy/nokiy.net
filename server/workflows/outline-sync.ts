import type { ServerConfig } from '../infra/config'
import type { PdsReader, PdsWriter } from '../infra/pds/client'
import type { PdsRepoSyncObject } from './pds-repo-sync'
import * as restate from '@restatedev/restate-sdk'
import { syncOutlineCollectionToPds } from '../ingest/outline/sync-to-pds'
import { createPollingHandlers } from './polling'

export function createOutlineSyncObject(deps: {
  config: ServerConfig
  pdsReader: PdsReader
  getMainWriter: () => PdsWriter
  pdsRepoSync: PdsRepoSyncObject
  http: typeof fetch
}) {
  const outlineToPdsSync: restate.VirtualObjectDefinition<string, {
    syncCollection: (ctx: restate.ObjectContext, input?: { force?: boolean }) => Promise<Record<string, unknown>>
    startPolling: (ctx: restate.ObjectContext, input?: { intervalMinutes?: number }) => Promise<Record<string, unknown>>
    stopPolling: (ctx: restate.ObjectContext) => Promise<Record<string, unknown>>
    poll: (ctx: restate.ObjectContext, input: { generation: number, intervalMinutes: number }) => Promise<Record<string, unknown>>
  }> = restate.object({
    name: 'OutlineToPdsSync',
    handlers: {
      syncCollection: async (ctx: restate.ObjectContext, input?: { force?: boolean }) => {
        const collection = ctx.key === 'default'
          ? (deps.config.outlineCollection || '')
          : ctx.key
        if (!deps.config.outlineApiUrl || !deps.config.outlineApiKey || !collection)
          throw new restate.TerminalError('Outline sync is not configured', { errorCode: 503 })

        const result = await ctx.run('sync-outline-to-pds', () =>
          syncOutlineCollectionToPds({
            outlineApiUrl: deps.config.outlineApiUrl!,
            outlinePublicUrl: deps.config.outlinePublicUrl,
            outlineCollection: collection,
            outlineApiKey: deps.config.outlineApiKey!,
            mainDid: deps.config.mainDid,
            pdsReader: deps.pdsReader,
            pdsWriter: deps.getMainWriter(),
            http: deps.http,
            force: Boolean(input?.force),
          }))

        if (result.written > 0 || result.deleted > 0 || input?.force) {
          ctx.objectSendClient(deps.pdsRepoSync, deps.config.mainDid).sync({ force: false })
        }

        ctx.set('lastSyncedAt', await ctx.date.now())
        return { ...result }
      },

      ...createPollingHandlers({
        getSelf: () => outlineToPdsSync,
        defaultIntervalMinutes: deps.config.outlinePollIntervalMinutes,
        onPoll: async (ctx) => {
          const collection = ctx.key === 'default'
            ? (deps.config.outlineCollection || '')
            : ctx.key

          if (deps.config.outlineApiUrl && deps.config.outlineApiKey && collection) {
            const result = await ctx.run('poll-outline-to-pds', () =>
              syncOutlineCollectionToPds({
                outlineApiUrl: deps.config.outlineApiUrl!,
                outlinePublicUrl: deps.config.outlinePublicUrl,
                outlineCollection: collection,
                outlineApiKey: deps.config.outlineApiKey!,
                mainDid: deps.config.mainDid,
                pdsReader: deps.pdsReader,
                pdsWriter: deps.getMainWriter(),
                http: deps.http,
                force: false,
              }))
            if (result.written > 0 || result.deleted > 0)
              ctx.objectSendClient(deps.pdsRepoSync, deps.config.mainDid).sync({ force: false })
          }

          return { intervalMinutes: deps.config.outlinePollIntervalMinutes }
        },
      }),
    },
  })

  return outlineToPdsSync
}
