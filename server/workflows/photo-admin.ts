import type {
  PhotoExif,
  PhotoItem,
  PhotoMetadataUpdateInput,
  PhotoRecord,
  StrongRef,
} from '../../shared/atproto'
import type { ServerConfig } from '../infra/config'
import type { ContentRepository, UpsertPhotoInput } from '../infra/db/repository'
import type { PdsReader, PdsWriter } from '../infra/pds/client'
import type {
  PhotoAdminCreateInput,
  PhotoAdminDeleteInput,
  PhotoAdminDeleteResult,
  PhotoAdminUpdateInput,
} from './client'
import type { PdsRepoSyncObject } from './pds-repo-sync'
import * as restate from '@restatedev/restate-sdk'
import { ZodError } from 'zod'
import {
  blobUrl,
  BSKY_POST_COLLECTION,
  buildPhotoCapture,
  CURRENT_PDS_SCHEMA_VERSION,
  isValidRkey,
  PHOTO_COLLECTION,
  photoCaptureToExif,
  photoRecordCodec,
} from '../../shared/atproto'
import { buildBskyPostRecord } from '../infra/pds/bsky-appview'
import { PdsHttpError } from '../infra/pds/client'
import {
  normalizeOptionalIsoTimestamp,
  normalizeOptionalPhotoSlug,
  normalizeOptionalText,
  normalizePhotoTags,
  PhotoValidationError,
} from './client'

export interface PhotoAdminDeps {
  config: ServerConfig
  repo: ContentRepository
  pdsReader: PdsReader
  getMainWriter: () => PdsWriter
  pdsRepoSync: PdsRepoSyncObject
}

function parseIsoOrTerminal(raw: unknown): string | undefined {
  try {
    return normalizeOptionalIsoTimestamp(raw)
  }
  catch (err) {
    if (err instanceof PhotoValidationError)
      throw new restate.TerminalError(err.message, { errorCode: 400 })
    throw err
  }
}

function parseSlugOrTerminal(raw: unknown): string | undefined {
  try {
    return normalizeOptionalPhotoSlug(raw)
  }
  catch (err) {
    if (err instanceof PhotoValidationError)
      throw new restate.TerminalError(err.message, { errorCode: 400 })
    throw err
  }
}

export function sanitizePhotoExif(raw?: Partial<PhotoExif> | null): PhotoExif {
  if (!raw || typeof raw !== 'object')
    return {}
  const next: PhotoExif = {}
  const stringKeys = ['camera', 'lens', 'focalLength', 'aperture', 'shutter'] as const
  for (const key of stringKeys) {
    const val = normalizeOptionalText(raw[key], 128)
    if (val)
      next[key] = val
  }
  if (raw.iso !== undefined && raw.iso !== null) {
    if (typeof raw.iso !== 'number' || !Number.isFinite(raw.iso) || raw.iso <= 0)
      throw new restate.TerminalError('Invalid ISO value', { errorCode: 400 })
    next.iso = Math.round(raw.iso)
  }
  return next
}

export function mergePhotoExif(existing: PhotoExif | undefined, patch: PhotoMetadataUpdateInput): PhotoExif {
  const next: PhotoExif = {}
  if (existing && typeof existing === 'object') {
    for (const [k, v] of Object.entries(existing)) {
      if (v !== undefined)
        next[k] = v
    }
  }

  const stringKeys = ['camera', 'lens', 'focalLength', 'aperture', 'shutter'] as const
  for (const key of stringKeys) {
    if (patch[key] !== undefined) {
      const cleaned = normalizeOptionalText(patch[key], 128)
      if (cleaned)
        next[key] = cleaned
      else
        delete next[key]
    }
  }

  if (patch.iso === null) {
    delete next.iso
  }
  else if (patch.iso !== undefined) {
    if (typeof patch.iso !== 'number' || !Number.isFinite(patch.iso) || patch.iso <= 0)
      throw new restate.TerminalError('Invalid ISO value', { errorCode: 400 })
    next.iso = Math.round(patch.iso)
  }

  return next
}

function parsePhotoRecordOrTerminal(raw: unknown): PhotoRecord {
  try {
    return photoRecordCodec.parseCurrent(raw)
  }
  catch (err) {
    if (err instanceof ZodError)
      throw new restate.TerminalError(err.issues.map(i => i.message).join('; '), { errorCode: 400 })
    throw err
  }
}

export function photoRecordToUpsertInput(rkey: string, cid: string, value: PhotoRecord): UpsertPhotoInput {
  const exif = photoCaptureToExif(value.capture)
  return {
    rkey,
    slug: value.slug ?? null,
    cid,
    imageCid: value.asset.display.ref.$link,
    originalCid: value.asset.original?.ref?.$link ?? null,
    mimeType: value.asset.display.mimeType || 'image/webp',
    width: value.asset.dimensions?.width ?? null,
    height: value.asset.dimensions?.height ?? null,
    placeholder: value.asset.placeholder ?? null,
    caption: value.caption ?? null,
    lang: value.lang ?? null,
    takenAt: value.capture?.takenAt ?? null,
    createdAt: value.createdAt || value.capture?.takenAt || new Date().toISOString(),
    camera: value.capture?.gear?.camera ?? null,
    lens: value.capture?.gear?.lens ?? null,
    location: value.capture?.location?.name ?? null,
    exif,
    tags: value.tags,
    bskyPostUri: value.syndication?.bsky?.uri ?? null,
    bskyPostCid: value.syndication?.bsky?.cid ?? null,
    rawJson: value as unknown as Record<string, unknown>,
  }
}

function buildFallbackPhotoItem(rkey: string, cid: string, record: PhotoRecord): PhotoItem {
  const imageCid = record.asset.display.ref.$link
  const originalCid = record.asset.original?.ref?.$link
  const exif = photoCaptureToExif(record.capture)
  return {
    rkey,
    slug: record.slug,
    cid,
    imageCid,
    originalCid,
    url: blobUrl(originalCid ?? imageCid, 1200),
    originalUrl: blobUrl(originalCid ?? imageCid),
    mimeType: record.asset.display.mimeType || 'image/webp',
    width: record.asset.dimensions?.width,
    height: record.asset.dimensions?.height,
    placeholder: record.asset.placeholder,
    caption: record.caption,
    lang: record.lang,
    takenAt: record.capture?.takenAt,
    createdAt: record.createdAt,
    camera: record.capture?.gear?.camera,
    lens: record.capture?.gear?.lens,
    location: record.capture?.location?.name,
    exif,
    tags: record.tags,
    bskyPostUri: record.syndication?.bsky?.uri,
    bskyPostCid: record.syndication?.bsky?.cid,
    commentCount: 0,
  }
}

export function createPhotoAdminHandlers(deps: PhotoAdminDeps) {
  return {
    create: async (ctx: restate.ObjectContext, input: PhotoAdminCreateInput): Promise<PhotoItem> => {
      const did = ctx.key || deps.config.mainDid
      if (!input?.image?.ref?.$link || input.image.$type !== 'blob')
        throw new restate.TerminalError('Valid image blob reference is required', { errorCode: 400 })
      if (input.rkey !== undefined && !isValidRkey(input.rkey))
        throw new restate.TerminalError('Invalid photo rkey', { errorCode: 400 })

      const slug = parseSlugOrTerminal(input.slug)
      const caption = normalizeOptionalText(input.caption, 2000)
      const location = normalizeOptionalText(input.location, 256)
      const lang = normalizeOptionalText(input.lang, 32)
      const tags = normalizePhotoTags(input.tags)
      const takenAt = parseIsoOrTerminal(input.takenAt)

      if (slug) {
        const slugTaken = await ctx.run('check-photo-slug-create', async () =>
          Boolean(await deps.repo.getPhotoBySlug(slug) || await deps.repo.getPhotoByRkey(slug)))
        if (slugTaken)
          throw new restate.TerminalError('This slug is already in use by another photo', { errorCode: 409 })
      }
      const exif = sanitizePhotoExif({
        ...(input.exif ?? {}),
        ...(input.exifOverrides ?? {}),
      })

      const width = typeof input.width === 'number' && Number.isFinite(input.width) && input.width > 0
        ? Math.round(input.width)
        : undefined
      const height = typeof input.height === 'number' && Number.isFinite(input.height) && input.height > 0
        ? Math.round(input.height)
        : undefined
      const placeholder = normalizeOptionalText(input.placeholder, 8192)
      const nowIso = new Date(await ctx.date.now()).toISOString()

      let rkey = input.rkey
      let bskyPostRef: StrongRef | undefined

      if (input.crosspostBsky) {
        const bskyText = caption
          ? `${caption}${tags.length ? `\n\n${tags.map(t => `#${t}`).join(' ')}` : ''}`
          : (tags.map(t => `#${t}`).join(' ') || '📷')
        const bskyRecord = buildBskyPostRecord({
          text: bskyText.slice(0, 300),
          createdAt: nowIso,
          lang,
          images: [{
            blob: input.image,
            alt: caption || 'Photo',
            ...(width && height ? { aspectRatio: { width, height } } : {}),
          }],
        })
        const createdPost = await ctx.run('create-bsky-post', () =>
          deps.getMainWriter().createRecord(BSKY_POST_COLLECTION, bskyRecord))
        bskyPostRef = { uri: createdPost.uri, cid: createdPost.cid }
        if (!rkey)
          rkey = createdPost.rkey
      }

      const capture = buildPhotoCapture({
        takenAt,
        exif,
        location,
      })

      const photoRecord = parsePhotoRecordOrTerminal({
        $type: PHOTO_COLLECTION,
        schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
        ...(slug ? { slug } : {}),
        ...(caption ? { caption } : {}),
        ...(lang ? { lang } : {}),
        tags,
        asset: {
          display: input.image,
          ...(input.original?.ref?.$link ? { original: input.original } : {}),
          ...(width && height ? { dimensions: { width, height } } : {}),
          ...(placeholder ? { placeholder } : {}),
        },
        ...(capture ? { capture } : {}),
        ...(bskyPostRef ? { syndication: { bsky: bskyPostRef } } : {}),
        createdAt: nowIso,
      })

      const written = await ctx.run('write-photo-pds', async () => {
        const writer = deps.getMainWriter()
        if (rkey) {
          const ref = await writer.putRecord(PHOTO_COLLECTION, rkey, photoRecord as unknown as Record<string, unknown>)
          return { uri: ref.uri, cid: ref.cid, rkey }
        }
        return writer.createRecord(PHOTO_COLLECTION, photoRecord as unknown as Record<string, unknown>)
      })

      const photoItem = await ctx.run('upsert-pg-photo', async () => {
        await deps.repo.upsertPhoto(photoRecordToUpsertInput(written.rkey, written.cid, photoRecord))
        return await deps.repo.getPhotoByRkey(written.rkey)
      })

      ctx.objectSendClient(deps.pdsRepoSync, did).sync({ force: false })
      return photoItem ?? buildFallbackPhotoItem(written.rkey, written.cid, photoRecord)
    },

    update: async (ctx: restate.ObjectContext, input: PhotoAdminUpdateInput): Promise<PhotoItem> => {
      const did = ctx.key || deps.config.mainDid
      if (!input?.rkey || !isValidRkey(input.rkey))
        throw new restate.TerminalError('Invalid photo rkey', { errorCode: 400 })
      if (!input.patch || typeof input.patch !== 'object' || Array.isArray(input.patch))
        throw new restate.TerminalError('Invalid photo metadata patch', { errorCode: 400 })

      const existing = await ctx.run('get-photo-pds', () =>
        deps.pdsReader.getRecord<unknown>(did, PHOTO_COLLECTION, input.rkey))

      if (!existing?.value)
        throw new restate.TerminalError('Photo not found', { errorCode: 404 })

      const parsedExisting = photoRecordCodec.safeParse(existing.value)
      if (!parsedExisting.success)
        throw new restate.TerminalError('Photo record does not match schema v2', { errorCode: 422 })

      const prev = parsedExisting.data
      const patch = input.patch

      let slug = prev.slug
      if (patch.slug !== undefined) {
        if (patch.slug === '') {
          slug = undefined
        }
        else {
          slug = parseSlugOrTerminal(patch.slug)
          if (slug && slug !== prev.slug) {
            const slugTarget = slug
            const slugConflict = await ctx.run('check-photo-slug-update', async () => {
              const bySlug = await deps.repo.getPhotoBySlug(slugTarget)
              if (bySlug && bySlug.rkey !== input.rkey)
                return true
              const byRkey = await deps.repo.getPhotoByRkey(slugTarget)
              return Boolean(byRkey && byRkey.rkey !== input.rkey)
            })
            if (slugConflict)
              throw new restate.TerminalError('This slug is already in use by another photo', { errorCode: 409 })
          }
        }
      }

      const caption = patch.caption !== undefined
        ? normalizeOptionalText(patch.caption, 2000)
        : prev.caption
      const lang = patch.lang !== undefined
        ? normalizeOptionalText(patch.lang, 32)
        : prev.lang
      const takenAt = patch.takenAt !== undefined
        ? parseIsoOrTerminal(patch.takenAt)
        : prev.capture?.takenAt

      const location = patch.location !== undefined
        ? normalizeOptionalText(patch.location, 256)
        : prev.capture?.location?.name

      let tags = prev.tags
      if (patch.tags !== undefined) {
        if (!Array.isArray(patch.tags))
          throw new restate.TerminalError('tags must be an array of strings', { errorCode: 400 })
        tags = normalizePhotoTags(patch.tags)
      }

      const nextExif = mergePhotoExif(photoCaptureToExif(prev.capture), patch)
      const nextCapture = buildPhotoCapture({
        takenAt,
        exif: nextExif,
        location,
      })
      const nowIso = new Date(await ctx.date.now()).toISOString()

      const updatedRecord = parsePhotoRecordOrTerminal({
        $type: PHOTO_COLLECTION,
        schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
        ...(slug ? { slug } : {}),
        ...(caption ? { caption } : {}),
        ...(lang ? { lang } : {}),
        tags,
        asset: prev.asset,
        ...(nextCapture ? { capture: nextCapture } : {}),
        ...(prev.syndication ? { syndication: prev.syndication } : {}),
        createdAt: prev.createdAt || prev.capture?.takenAt || nowIso,
      })

      const written = await ctx.run('put-photo-pds', () =>
        deps.getMainWriter().putRecord(
          PHOTO_COLLECTION,
          input.rkey,
          updatedRecord as unknown as Record<string, unknown>,
        ))

      const photoItem = await ctx.run('upsert-pg-photo', async () => {
        await deps.repo.upsertPhoto(photoRecordToUpsertInput(input.rkey, written.cid, updatedRecord))
        return await deps.repo.getPhotoByRkey(input.rkey)
      })

      ctx.objectSendClient(deps.pdsRepoSync, did).sync({ force: false })
      return photoItem ?? buildFallbackPhotoItem(input.rkey, written.cid, updatedRecord)
    },

    delete: async (ctx: restate.ObjectContext, input: PhotoAdminDeleteInput): Promise<PhotoAdminDeleteResult> => {
      const did = ctx.key || deps.config.mainDid
      if (!input?.rkey || !isValidRkey(input.rkey))
        throw new restate.TerminalError('Invalid photo rkey', { errorCode: 400 })

      const exists = await ctx.run('check-photo-exists', async () => {
        const [pdsRecord, dbPhoto] = await Promise.all([
          deps.pdsReader.getRecord<PhotoRecord>(did, PHOTO_COLLECTION, input.rkey),
          deps.repo.getPhotoByRkey(input.rkey),
        ])
        return Boolean(pdsRecord || dbPhoto)
      })

      if (!exists)
        throw new restate.TerminalError('Photo not found', { errorCode: 404 })

      await ctx.run('delete-photo-pds', async () => {
        try {
          await deps.getMainWriter().deleteRecord(PHOTO_COLLECTION, input.rkey)
        }
        catch (err) {
          if (err instanceof PdsHttpError && err.status === 404)
            return
          throw err
        }
      })

      await ctx.run('delete-pg-photo', () => deps.repo.deletePhotoByRkey(input.rkey))

      ctx.objectSendClient(deps.pdsRepoSync, did).sync({ force: false })
      return { ok: true, deleted: true, rkey: input.rkey }
    },
  }
}

export function createPhotoAdminObject(deps: PhotoAdminDeps) {
  const photoAdmin: restate.VirtualObjectDefinition<string, {
    create: (ctx: restate.ObjectContext, input: PhotoAdminCreateInput) => Promise<PhotoItem>
    update: (ctx: restate.ObjectContext, input: PhotoAdminUpdateInput) => Promise<PhotoItem>
    delete: (ctx: restate.ObjectContext, input: PhotoAdminDeleteInput) => Promise<PhotoAdminDeleteResult>
  }> = restate.object({
    name: 'PhotoAdmin',
    handlers: createPhotoAdminHandlers(deps),
  })

  return photoAdmin
}

export type PhotoAdminObject = ReturnType<typeof createPhotoAdminObject>
