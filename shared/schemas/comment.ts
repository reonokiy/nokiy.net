import { z } from 'zod'
import {
  atUriSchema,
  CURRENT_PDS_SCHEMA_VERSION,
  defineVersionedRecordCodec,
  didSchema,
  isoDatetimeSchema,
  rkeySchema,
  safeHttpUrlSchema,
  strongRefSchema,
} from './primitives'

export const COMMENT_COLLECTION = 'net.nokiy.comment' as const

export const commentSubjectSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('post'),
    key: z.string().trim().min(1).max(200),
  }),
  z.object({
    kind: z.literal('photo'),
    key: rkeySchema,
  }),
  z.object({
    kind: z.literal('note'),
    key: rkeySchema,
  }),
])

export const commentAuthorSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('anonymous'),
    name: z.string().trim().min(1).max(64),
    url: safeHttpUrlSchema.optional(),
    avatarHash: z.string().regex(/^[a-f0-9]{64}$/i, { message: 'Invalid SHA-256 avatar hash' }).optional(),
  }),
  z.object({
    kind: z.literal('bsky'),
    did: didSchema,
    handle: z.string().trim().min(1).max(253),
    name: z.string().trim().min(1).max(64),
    url: safeHttpUrlSchema.optional(),
    bskyRef: strongRefSchema.optional(),
  }),
])

export const commentRecordV2Schema = z.object({
  $type: z.literal(COMMENT_COLLECTION),
  schemaVersion: z.literal(CURRENT_PDS_SCHEMA_VERSION),
  subject: commentSubjectSchema,
  replyTo: atUriSchema.optional(),
  author: commentAuthorSchema,
  text: z.string().trim().min(1).max(2000),
  createdAt: isoDatetimeSchema,
})

export type CommentSubjectRecord = z.infer<typeof commentSubjectSchema>
export type CommentAuthorRecord = z.infer<typeof commentAuthorSchema>
export type CommentRecordV2 = z.infer<typeof commentRecordV2Schema>
export type CommentRecord = CommentRecordV2

export const commentRecordCodec = defineVersionedRecordCodec({
  collection: COMMENT_COLLECTION,
  currentVersion: CURRENT_PDS_SCHEMA_VERSION,
  currentSchema: commentRecordV2Schema,
})

export function formatCommentTargetKey(subject: CommentSubjectRecord): string {
  return `${subject.kind}:${subject.key}`
}

export function parseCommentSubjectFromTargetKey(targetKey: string): CommentSubjectRecord | null {
  const trimmed = targetKey.trim()
  const colonIdx = trimmed.indexOf(':')
  if (colonIdx <= 0)
    return null
  const kind = trimmed.slice(0, colonIdx)
  const key = trimmed.slice(colonIdx + 1)
  const parsed = commentSubjectSchema.safeParse({ kind, key })
  return parsed.success ? parsed.data : null
}
