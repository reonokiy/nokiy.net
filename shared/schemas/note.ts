import { z } from 'zod'
import {
  blobRefSchema,
  CURRENT_PDS_SCHEMA_VERSION,
  defineVersionedRecordCodec,
  dimensionsSchema,
  isoDatetimeSchema,
  placeholderDataUrlSchema,
  rkeySchema,
  safeHttpUrlSchema,
  strongRefSchema,
  syndicationSchema,
  tagListSchema,
} from './primitives'

export const NOTE_COLLECTION = 'net.nokiy.note' as const
export const TELEGRAM_NOTE_RKEY_PREFIX = 'tg-'

export const noteImageAttachmentSchema = z.object({
  kind: z.literal('image'),
  blob: blobRefSchema,
  original: blobRefSchema.optional(),
  dimensions: dimensionsSchema.optional(),
  alt: z.string().trim().min(1).max(1000).optional(),
  placeholder: placeholderDataUrlSchema.optional(),
  fileUniqueId: z.string().trim().min(1).max(128).optional(),
})

export const noteVideoAttachmentSchema = z.object({
  kind: z.literal('video'),
  blob: blobRefSchema,
  thumb: blobRefSchema.optional(),
  dimensions: dimensionsSchema.optional(),
  durationSec: z.number().nonnegative().optional(),
  alt: z.string().trim().min(1).max(1000).optional(),
  fileName: z.string().trim().min(1).max(255).optional(),
  fileUniqueId: z.string().trim().min(1).max(128).optional(),
})

export const noteAudioAttachmentSchema = z.object({
  kind: z.literal('audio'),
  blob: blobRefSchema,
  durationSec: z.number().nonnegative().optional(),
  fileName: z.string().trim().min(1).max(255).optional(),
  fileUniqueId: z.string().trim().min(1).max(128).optional(),
})

export const noteFileAttachmentSchema = z.object({
  kind: z.literal('file'),
  blob: blobRefSchema,
  fileName: z.string().trim().min(1).max(255).optional(),
  fileUniqueId: z.string().trim().min(1).max(128).optional(),
})

export const noteAttachmentSchema = z.discriminatedUnion('kind', [
  noteImageAttachmentSchema,
  noteVideoAttachmentSchema,
  noteAudioAttachmentSchema,
  noteFileAttachmentSchema,
])

export const noteReplySchema = z.object({
  toRkey: rkeySchema,
  excerpt: z.string().trim().min(1).max(200).optional(),
})

export const noteForwardSchema = z.object({
  fromName: z.string().trim().min(1).max(128).optional(),
  fromUrl: safeHttpUrlSchema.optional(),
})

export const noteOriginSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('pds'),
  }),
  z.object({
    kind: z.literal('bsky'),
    post: strongRefSchema.optional(),
  }),
  z.object({
    kind: z.literal('telegram'),
    channelId: z.string().trim().min(1).max(64),
    channelUsername: z.string().trim().min(1).max(64).optional(),
    messageId: z.number().int().positive(),
    groupedMessageIds: z.array(z.number().int().positive()).max(20).optional(),
    url: safeHttpUrlSchema.optional(),
    editedAt: isoDatetimeSchema.optional(),
  }),
])

export const noteRecordV2Schema = z.object({
  $type: z.literal(NOTE_COLLECTION),
  schemaVersion: z.literal(CURRENT_PDS_SCHEMA_VERSION),
  content: z.string(),
  excerpt: z.string().trim().min(1).max(300).optional(),
  lang: z.string().trim().min(1).max(32).default('zh'),
  tags: tagListSchema.default([]),
  hidden: z.boolean().default(false),
  attachments: z.array(noteAttachmentSchema).max(20).optional(),
  reply: noteReplySchema.optional(),
  forward: noteForwardSchema.optional(),
  origin: noteOriginSchema,
  syndication: syndicationSchema.optional(),
  createdAt: isoDatetimeSchema,
  updatedAt: isoDatetimeSchema.optional(),
}).refine(
  val => val.content.trim().length > 0 || (val.attachments?.length ?? 0) > 0,
  { message: 'Note must contain non-empty content or at least one attachment' },
)

export type NoteMediaKind = NoteAttachmentRecord['kind']
export type NoteImageAttachmentRecord = z.infer<typeof noteImageAttachmentSchema>
export type NoteVideoAttachmentRecord = z.infer<typeof noteVideoAttachmentSchema>
export type NoteAudioAttachmentRecord = z.infer<typeof noteAudioAttachmentSchema>
export type NoteFileAttachmentRecord = z.infer<typeof noteFileAttachmentSchema>
export type NoteAttachmentRecord = z.infer<typeof noteAttachmentSchema>
export type NoteReplyRecord = z.infer<typeof noteReplySchema>
export type NoteForwardRecord = z.infer<typeof noteForwardSchema>
export type NoteOriginRecord = z.infer<typeof noteOriginSchema>
export type NoteRecordV2 = z.infer<typeof noteRecordV2Schema>
export type NoteRecord = NoteRecordV2

export const noteRecordCodec = defineVersionedRecordCodec({
  collection: NOTE_COLLECTION,
  currentVersion: CURRENT_PDS_SCHEMA_VERSION,
  currentSchema: noteRecordV2Schema,
})
