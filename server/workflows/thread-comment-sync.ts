import type { ServerConfig } from '../infra/config'
import type { ContentRepository } from '../infra/db/repository'
import type { PdsReader } from '../infra/pds/client'
import type { OptimisticBskyReplyInput } from './client'
import * as restate from '@restatedev/restate-sdk'
import {
  buildOptimisticBskyComment,
  normalizeOptimisticBskyReply,
  syncThreadCommentsOnce,
} from '../projections/comments.projector'

export function createThreadCommentSyncObject(deps: {
  config: ServerConfig
  repo: ContentRepository
  pdsReader: PdsReader
  http: typeof fetch
}) {
  return restate.object({
    name: 'ThreadCommentSync',
    handlers: {
      refreshIfStale: async (ctx: restate.ObjectContext, input?: { cooldownSeconds?: number }) => {
        const targetKey = ctx.key
        const cooldownMs = Math.max(5, input?.cooldownSeconds ?? deps.config.commentCooldownSeconds) * 1000
        const now = await ctx.date.now()
        const lastSyncedAt = await ctx.get<number>('lastSyncedAt') ?? 0

        if (now - lastSyncedAt < cooldownMs)
          return { skipped: true, lastSyncedAt }

        const result = await ctx.run('sync-thread-comments', () =>
          syncThreadCommentsOnce({
            config: deps.config,
            pdsReader: deps.pdsReader,
            repo: deps.repo,
            targetKey,
            http: deps.http,
          }))
        ctx.set('lastSyncedAt', now)
        return { skipped: false, ...result }
      },

      forceSync: async (
        ctx: restate.ObjectContext,
        input?: { delaySeconds?: number, optimisticReply?: OptimisticBskyReplyInput },
      ) => {
        const targetKey = ctx.key
        const reply = normalizeOptimisticBskyReply(input?.optimisticReply)
        if (reply) {
          const createdAt = new Date(await ctx.date.now()).toISOString()
          await ctx.run('optimistic-upsert-bsky-reply', () =>
            deps.repo.upsertComment(buildOptimisticBskyComment(targetKey, reply, createdAt)))
        }

        if (input?.delaySeconds && input.delaySeconds > 0)
          await ctx.sleep({ seconds: Math.min(input.delaySeconds, 30) })

        const now = await ctx.date.now()
        const result = await ctx.run('force-sync-thread-comments', () =>
          syncThreadCommentsOnce({
            config: deps.config,
            pdsReader: deps.pdsReader,
            repo: deps.repo,
            targetKey,
            http: deps.http,
          }))
        ctx.set('lastSyncedAt', now)
        return { forced: true, ...result }
      },
    },
  })
}
