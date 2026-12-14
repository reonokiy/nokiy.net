import type { ServerConfig } from '../infra/config'
import type { ContentRepository } from '../infra/db/repository'
import type { PdsReader } from '../infra/pds/client'
import * as restate from '@restatedev/restate-sdk'
import { syncNotesFromPds } from '../projections/notes.projector'
import { syncPhotosFromPds } from '../projections/photos.projector'
import { syncPostsFromPds } from '../projections/posts.projector'
import { createPollingHandlers } from './polling'

export function createPdsRepoSyncObject(deps: {
  config: ServerConfig
  repo: ContentRepository
  pdsReader: PdsReader
}) {
  async function syncAllCollections(ctx: restate.ObjectContext, did: string, prefix: string, force = false) {
    const postsResult = await ctx.run(`${prefix}-posts`, () =>
      syncPostsFromPds({ pdsReader: deps.pdsReader, repo: deps.repo, did, force }))
    const photosResult = await ctx.run(`${prefix}-photos`, () =>
      syncPhotosFromPds({ pdsReader: deps.pdsReader, repo: deps.repo, did }))
    const notesResult = await ctx.run(`${prefix}-notes`, () =>
      syncNotesFromPds({ pdsReader: deps.pdsReader, repo: deps.repo, did, force }))
    return { posts: postsResult, photos: photosResult, notes: notesResult }
  }

  const pdsRepoSync: restate.VirtualObjectDefinition<string, {
    sync: (ctx: restate.ObjectContext, input?: { force?: boolean }) => Promise<Record<string, unknown>>
    startPolling: (ctx: restate.ObjectContext, input?: { intervalMinutes?: number }) => Promise<Record<string, unknown>>
    stopPolling: (ctx: restate.ObjectContext) => Promise<Record<string, unknown>>
    poll: (ctx: restate.ObjectContext, input: { generation: number, intervalMinutes: number }) => Promise<Record<string, unknown>>
  }> = restate.object({
    name: 'PdsRepoSync',
    handlers: {
      sync: async (ctx: restate.ObjectContext, input?: { force?: boolean }) => {
        const did = ctx.key
        const lastRev = await ctx.get<string>('lastRev')
        const commit = await ctx.run('get-latest-commit', () => deps.pdsReader.getLatestCommit(did))

        if (!input?.force && lastRev && commit.rev === lastRev)
          return { skipped: true, rev: commit.rev }

        const collections = await syncAllCollections(ctx, did, 'sync', Boolean(input?.force))
        ctx.set('lastRev', commit.rev)
        return {
          skipped: false,
          rev: commit.rev,
          ...collections,
        }
      },

      ...createPollingHandlers({
        getSelf: () => pdsRepoSync,
        defaultIntervalMinutes: deps.config.pollIntervalMinutes,
        onPoll: async (ctx) => {
          const did = ctx.key
          const lastRev = await ctx.get<string>('lastRev')
          const commit = await ctx.run('poll-latest-commit', () => deps.pdsReader.getLatestCommit(did))
          const changed = commit.rev !== lastRev
          if (changed) {
            await syncAllCollections(ctx, did, 'poll-sync')
            ctx.set('lastRev', commit.rev)
          }
          return { rev: commit.rev, changed }
        },
      }),
    },
  })

  return pdsRepoSync
}

export type PdsRepoSyncObject = ReturnType<typeof createPdsRepoSyncObject>
