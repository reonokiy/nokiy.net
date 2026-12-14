import { z } from 'zod'
import {
  blobRefSchema,
  CURRENT_PDS_SCHEMA_VERSION,
  defineVersionedRecordCodec,
  isoDatetimeSchema,
  safeHttpUrlSchema,
  syndicationSchema,
  tagListSchema,
} from './primitives'

export const POST_COLLECTION = 'net.nokiy.post' as const
export const OUTLINE_POST_RKEY_PREFIX = 'outline-'

export const postAttachmentSchema = z.object({
  name: z.string().trim().min(1).max(512),
  blob: blobRefSchema,
})

export const postPlaceSchema = z.object({
  name: z.string().trim().min(1).max(200),
  url: safeHttpUrlSchema.optional(),
})

export const postMetaSchema = z.object({
  lang: z.string().trim().min(1).max(32).default('zh'),
  kind: z.string().trim().min(1).max(32).default('blog'),
  tags: tagListSchema.default([]),
  duration: z.string().trim().min(1).max(64).optional(),
  art: z.string().trim().min(1).max(64).optional(),
  place: postPlaceSchema.optional(),
  hidden: z.boolean().default(false),
})

export const postMediaSchema = z.object({
  ogImage: blobRefSchema.optional(),
  attachments: z.array(postAttachmentSchema).max(200).optional(),
})

export const postOriginSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('pds'),
  }),
  z.object({
    kind: z.literal('outline'),
    documentId: z.string().trim().min(1).max(128),
    updatedAt: isoDatetimeSchema.optional(),
  }),
])

export const postRecordV2Schema = z.object({
  $type: z.literal(POST_COLLECTION),
  schemaVersion: z.literal(CURRENT_PDS_SCHEMA_VERSION),
  slug: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(300),
  subtitle: z.string().trim().min(1).max(500).optional(),
  description: z.string().trim().min(1).max(1000).optional(),
  content: z.string(),
  meta: postMetaSchema,
  media: postMediaSchema.optional(),
  origin: postOriginSchema,
  syndication: syndicationSchema.optional(),
  publishedAt: isoDatetimeSchema,
  updatedAt: isoDatetimeSchema.optional(),
})

export type PostAttachmentRecord = z.infer<typeof postAttachmentSchema>
export type PostPlaceRecord = z.infer<typeof postPlaceSchema>
export type PostMetaRecord = z.infer<typeof postMetaSchema>
export type PostMediaRecord = z.infer<typeof postMediaSchema>
export type PostOriginRecord = z.infer<typeof postOriginSchema>
export type PostRecordV2 = z.infer<typeof postRecordV2Schema>
export type PostRecord = PostRecordV2

export const postRecordCodec = defineVersionedRecordCodec({
  collection: POST_COLLECTION,
  currentVersion: CURRENT_PDS_SCHEMA_VERSION,
  currentSchema: postRecordV2Schema,
})
