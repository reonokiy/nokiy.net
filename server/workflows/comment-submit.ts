import type { CommentItem } from '../../shared/atproto'
import type { ContentRepository } from '../infra/db/repository'
import type { PdsWriter } from '../infra/pds/client'
import type { AnonymousCommentSubmitInput } from './client'
import * as restate from '@restatedev/restate-sdk'
import { ZodError } from 'zod'
import {
  bskyProfileUrl,
  COMMENT_COLLECTION,
  commentRecordCodec,
  CURRENT_PDS_SCHEMA_VERSION,
  isValidAtUri,
  isValidDid,
  parseCommentSubjectFromTargetKey,
} from '../../shared/atproto'
import { sanitizeExternalUrl } from '../infra/security'
import { buildAnonymousComment } from '../projections/comments.projector'

export function createCommentSubmitService(deps: {
  repo: ContentRepository
  getGuestbookWriter: () => PdsWriter
}) {
  return restate.service({
    name: 'AnonymousComment',
    handlers: {
      submit: async (ctx: restate.Context, input: AnonymousCommentSubmitInput): Promise<CommentItem> => {
        const subject = input?.targetKey ? parseCommentSubjectFromTargetKey(input.targetKey) : null
        if (!subject)
          throw new restate.TerminalError('Invalid comment targetKey', { errorCode: 400 })

        const text = input.text?.trim()
        if (!text || text.length > 2000)
          throw new restate.TerminalError('Invalid comment text length', { errorCode: 400 })

        const authorDid = input.authorDid && isValidDid(input.authorDid.trim())
          ? input.authorDid.trim()
          : undefined
        const authorHandle = input.authorHandle?.trim()
          ? input.authorHandle.trim().slice(0, 253)
          : undefined
        const isVerifiedBsky = Boolean(authorDid && authorHandle)
        const authorName = (input.authorName?.trim() || (isVerifiedBsky ? authorHandle : 'Anonymous') || 'Anonymous').slice(0, 64)
        const authorUrl = sanitizeExternalUrl(input.authorUrl)
          ?? (isVerifiedBsky && authorHandle ? bskyProfileUrl(authorHandle) : undefined)
        const bskyRef = input.bskyRef?.uri && input.bskyRef?.cid && isValidAtUri(input.bskyRef.uri)
          ? { uri: input.bskyRef.uri, cid: input.bskyRef.cid.slice(0, 128) }
          : undefined
        const avatarHash = input.avatarHash && /^[a-f0-9]{64}$/i.test(input.avatarHash)
          ? input.avatarHash.toLowerCase()
          : undefined
        const parentUri = input.parentUri && isValidAtUri(input.parentUri)
          ? input.parentUri
          : undefined

        const createdAt = new Date(await ctx.date.now()).toISOString()
        const author = isVerifiedBsky && authorDid && authorHandle
          ? {
              kind: 'bsky' as const,
              did: authorDid,
              handle: authorHandle,
              name: authorName,
              ...(authorUrl ? { url: authorUrl } : {}),
              ...(bskyRef ? { bskyRef } : {}),
            }
          : {
              kind: 'anonymous' as const,
              name: authorName,
              ...(authorUrl ? { url: authorUrl } : {}),
              ...(avatarHash ? { avatarHash } : {}),
            }

        let record
        try {
          record = commentRecordCodec.parseCurrent({
            $type: COMMENT_COLLECTION,
            schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
            subject,
            ...(parentUri ? { replyTo: parentUri } : {}),
            author,
            text,
            createdAt,
          })
        }
        catch (err) {
          if (err instanceof ZodError)
            throw new restate.TerminalError(err.issues.map(i => i.message).join('; '), { errorCode: 400 })
          throw err
        }

        const created = await ctx.run('write-guestbook-pds', async () => {
          const writer = deps.getGuestbookWriter()
          return writer.createRecord(COMMENT_COLLECTION, record as unknown as Record<string, unknown>)
        })

        const { item: commentItem, upsert } = buildAnonymousComment({
          uri: created.uri,
          cid: created.cid,
          targetKey: input.targetKey,
          parentUri,
          authorDid: isVerifiedBsky ? authorDid : undefined,
          authorHandle: isVerifiedBsky ? authorHandle : undefined,
          authorName,
          authorUrl,
          avatarHash,
          text,
          createdAt,
        })

        await ctx.run('upsert-pg-comment', () =>
          deps.repo.upsertComment(upsert))

        return commentItem
      },
    },
  })
}
