import { z } from 'zod'
import {
  blobRefSchema,
  CURRENT_PDS_SCHEMA_VERSION,
  defineVersionedRecordCodec,
  dimensionsSchema,
  isoDatetimeSchema,
  placeholderDataUrlSchema,
  syndicationSchema,
  tagListSchema,
} from './primitives'

export const PHOTO_COLLECTION = 'net.nokiy.photo' as const

const RESERVED_PHOTO_SLUGS = new Set(['upload', 'manage', 'feed.xml'])

export function normalizePhotoSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^\/+/, '')
    .replace(/^photos\//, '')
    .replace(/\/+$/, '')
}

export function isValidPhotoSlug(slug: string): boolean {
  return slug.length > 0
    && slug.length <= 96
    && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)
    && !RESERVED_PHOTO_SLUGS.has(slug)
}

export const photoSlugSchema = z.string().trim().refine(isValidPhotoSlug, {
  message: 'Slug must use lowercase letters, digits, and hyphens only',
})

export const photoAssetSchema = z.object({
  display: blobRefSchema,
  original: blobRefSchema.optional(),
  dimensions: dimensionsSchema.optional(),
  placeholder: placeholderDataUrlSchema.optional(),
})

export const photoGearSchema = z.object({
  camera: z.string().trim().min(1).max(128).optional(),
  lens: z.string().trim().min(1).max(128).optional(),
})

export const photoExposureSchema = z.object({
  focalLength: z.string().trim().min(1).max(64).optional(),
  aperture: z.string().trim().min(1).max(64).optional(),
  shutter: z.string().trim().min(1).max(64).optional(),
  iso: z.number().int().positive().max(1_000_000).optional(),
})

export const photoLocationSchema = z.object({
  name: z.string().trim().min(1).max(256),
})

export const photoCaptureSchema = z.object({
  takenAt: isoDatetimeSchema.optional(),
  gear: photoGearSchema.optional(),
  exposure: photoExposureSchema.optional(),
  location: photoLocationSchema.optional(),
})

export const photoRecordV2Schema = z.object({
  $type: z.literal(PHOTO_COLLECTION),
  schemaVersion: z.literal(CURRENT_PDS_SCHEMA_VERSION),
  slug: photoSlugSchema.optional(),
  caption: z.string().trim().min(1).max(2000).optional(),
  lang: z.string().trim().min(1).max(32).optional(),
  tags: tagListSchema.default([]),
  asset: photoAssetSchema,
  capture: photoCaptureSchema.optional(),
  syndication: syndicationSchema.optional(),
  createdAt: isoDatetimeSchema,
})

export type PhotoAssetRecord = z.infer<typeof photoAssetSchema>
export type PhotoGearRecord = z.infer<typeof photoGearSchema>
export type PhotoExposureRecord = z.infer<typeof photoExposureSchema>
export type PhotoCaptureRecord = z.infer<typeof photoCaptureSchema>
export type PhotoRecordV2 = z.infer<typeof photoRecordV2Schema>
export type PhotoRecord = PhotoRecordV2

export const photoRecordCodec = defineVersionedRecordCodec({
  collection: PHOTO_COLLECTION,
  currentVersion: CURRENT_PDS_SCHEMA_VERSION,
  currentSchema: photoRecordV2Schema,
})
