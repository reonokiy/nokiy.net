import type {
  BlobRef,
  CommentRecord,
  NoteAttachmentRecord,
  NoteOriginRecord,
  NoteRecord,
  PhotoExif,
  PhotoRecord,
  PostAttachmentRecord,
  PostOriginRecord,
  PostRecord,
  StrongRef,
} from '../shared/atproto'
import { pathToFileURL } from 'node:url'
import { triggerSiteSync } from '../server/infra/pds/cli'
import { createPdsWriter } from '../server/infra/pds/client'
import {
  buildPhotoCapture,
  COMMENT_COLLECTION,
  commentRecordCodec,
  CURRENT_PDS_SCHEMA_VERSION,
  DEFAULT_BSKY_HANDLE,
  isValidPhotoSlug,
  NOTE_COLLECTION,
  noteRecordCodec,
  OUTLINE_POST_RKEY_PREFIX,
  parseCommentSubjectFromTargetKey,
  PHOTO_COLLECTION,
  photoRecordCodec,
  POST_COLLECTION,
  postRecordCodec,
} from '../shared/atproto'

type RawRecord = Record<string, unknown>

function isObjectRecord(value: unknown): value is RawRecord {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function cleanString(value: unknown, maxLen?: number): string | undefined {
  if (typeof value !== 'string')
    return undefined
  const trimmed = value.trim()
  if (!trimmed)
    return undefined
  return maxLen && trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed
}

function cleanUrl(value: unknown): string | undefined {
  const str = cleanString(value, 2048)
  if (!str)
    return undefined
  try {
    const parsed = new URL(str)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? str : undefined
  }
  catch {
    return undefined
  }
}

function cleanTags(value: unknown): string[] {
  if (!Array.isArray(value))
    return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    const clean = cleanString(item, 64)
    if (!clean || seen.has(clean))
      continue
    seen.add(clean)
    out.push(clean)
    if (out.length >= 50)
      break
  }
  return out
}

function cleanBlobRef(value: unknown): BlobRef | undefined {
  if (!isObjectRecord(value) || value.$type !== 'blob')
    return undefined
  const ref = value.ref
  if (!isObjectRecord(ref) || typeof ref.$link !== 'string' || !ref.$link.trim())
    return undefined
  const mimeType = cleanString(value.mimeType, 128) || 'application/octet-stream'
  const size = typeof value.size === 'number' && Number.isFinite(value.size) && value.size >= 0
    ? Math.round(value.size)
    : 0
  return {
    $type: 'blob',
    ref: { $link: ref.$link.trim() },
    mimeType,
    size,
  }
}

function cleanStrongRef(value: unknown): StrongRef | undefined {
  if (!isObjectRecord(value))
    return undefined
  const uri = cleanString(value.uri, 512)
  const cid = cleanString(value.cid, 128)
  if (!uri || !cid)
    return undefined
  return { uri, cid }
}

function cleanDimensions(widthRaw: unknown, heightRaw: unknown): { width: number, height: number } | undefined {
  const width = typeof widthRaw === 'number' && Number.isFinite(widthRaw) && widthRaw > 0
    ? Math.round(widthRaw)
    : undefined
  const height = typeof heightRaw === 'number' && Number.isFinite(heightRaw) && heightRaw > 0
    ? Math.round(heightRaw)
    : undefined
  return width && height ? { width, height } : undefined
}

function cleanPositiveInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
    return undefined
  return Math.round(value)
}

function cleanNonNegativeNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    return undefined
  return value
}

export function migrateV1PostRecord(raw: unknown, rkey?: string): { migrated: boolean, record: PostRecord } {
  const alreadyV2 = postRecordCodec.safeParse(raw)
  if (alreadyV2.success)
    return { migrated: false, record: alreadyV2.data }

  if (!isObjectRecord(raw))
    throw new Error(`Invalid post record${rkey ? ` (${rkey})` : ''}: expected object`)

  const slug = cleanString(raw.slug, 200) || rkey
  const title = cleanString(raw.title, 300)
  const content = typeof raw.content === 'string' ? raw.content : ''
  const publishedAt = cleanString(raw.publishedAt) || cleanString(raw.updatedAt) || new Date().toISOString()
  const updatedAt = cleanString(raw.updatedAt)

  const attachments: PostAttachmentRecord[] = []
  if (Array.isArray(raw.blobs)) {
    for (const item of raw.blobs) {
      if (!isObjectRecord(item))
        continue
      const name = cleanString(item.name, 512)
      const blob = cleanBlobRef(item.blob)
      if (name && blob)
        attachments.push({ name, blob })
    }
  }
  const ogImage = cleanBlobRef(raw.ogImage)
  const media = (ogImage || attachments.length > 0)
    ? {
        ...(ogImage ? { ogImage } : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
      }
    : undefined

  const placeName = cleanString(raw.place, 200)
  const placeUrl = cleanUrl(raw.placeLink)
  const place = placeName
    ? { name: placeName, ...(placeUrl ? { url: placeUrl } : {}) }
    : undefined

  const isOutline = raw.source === 'outline'
    || Boolean(cleanString(raw.outlineId))
    || Boolean(rkey?.startsWith(OUTLINE_POST_RKEY_PREFIX))

  const origin: PostOriginRecord = isOutline
    ? {
        kind: 'outline',
        documentId: cleanString(raw.outlineId, 128)
          || (rkey?.startsWith(OUTLINE_POST_RKEY_PREFIX) ? rkey.slice(OUTLINE_POST_RKEY_PREFIX.length) : slug || 'unknown'),
        ...(cleanString(raw.outlineUpdatedAt) ? { updatedAt: cleanString(raw.outlineUpdatedAt) } : {}),
      }
    : { kind: 'pds' }

  const bskyPost = cleanStrongRef(raw.bskyPost)

  const record = postRecordCodec.parseCurrent({
    $type: POST_COLLECTION,
    schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
    slug,
    title,
    ...(cleanString(raw.subtitle, 500) ? { subtitle: cleanString(raw.subtitle, 500) } : {}),
    ...(cleanString(raw.description, 1000) ? { description: cleanString(raw.description, 1000) } : {}),
    content,
    meta: {
      lang: cleanString(raw.lang, 32) || 'zh',
      kind: cleanString(raw.type, 32) || 'blog',
      tags: cleanTags(raw.tags),
      ...(cleanString(raw.duration, 64) ? { duration: cleanString(raw.duration, 64) } : {}),
      ...(cleanString(raw.art, 64) ? { art: cleanString(raw.art, 64) } : {}),
      ...(place ? { place } : {}),
      hidden: Boolean(raw.hidden),
    },
    ...(media ? { media } : {}),
    origin,
    ...(bskyPost ? { syndication: { bsky: bskyPost } } : {}),
    publishedAt,
    ...(updatedAt ? { updatedAt } : {}),
  })

  return { migrated: true, record }
}

export function migrateV1PhotoRecord(raw: unknown): { migrated: boolean, record: PhotoRecord } {
  const alreadyV2 = photoRecordCodec.safeParse(raw)
  if (alreadyV2.success)
    return { migrated: false, record: alreadyV2.data }

  if (!isObjectRecord(raw))
    throw new Error('Invalid photo record: expected object')

  const display = cleanBlobRef(raw.image)
  if (!display)
    throw new Error('Invalid v1 photo record: missing image blob')

  const original = cleanBlobRef(raw.original)
  const rawAspect = isObjectRecord(raw.aspectRatio) ? raw.aspectRatio : undefined
  const dimensions = cleanDimensions(rawAspect?.width, rawAspect?.height)
  const rawPlaceholder = cleanString(raw.placeholder, 16_384)
  const placeholder = rawPlaceholder?.startsWith('data:image/') ? rawPlaceholder : undefined

  const rawExif = isObjectRecord(raw.exif) ? raw.exif : undefined
  const exif: PhotoExif = {
    ...(cleanString(rawExif?.camera, 128) ? { camera: cleanString(rawExif?.camera, 128) } : {}),
    ...(cleanString(rawExif?.lens, 128) ? { lens: cleanString(rawExif?.lens, 128) } : {}),
    ...(cleanString(rawExif?.focalLength, 64) ? { focalLength: cleanString(rawExif?.focalLength, 64) } : {}),
    ...(cleanString(rawExif?.aperture, 64) ? { aperture: cleanString(rawExif?.aperture, 64) } : {}),
    ...(cleanString(rawExif?.shutter, 64) ? { shutter: cleanString(rawExif?.shutter, 64) } : {}),
    ...(cleanPositiveInt(rawExif?.iso) ? { iso: cleanPositiveInt(rawExif?.iso) } : {}),
  }

  const rawLocation = isObjectRecord(raw.location) ? cleanString(raw.location.name, 256) : cleanString(raw.location, 256)
  const takenAt = cleanString(raw.takenAt)
  const createdAt = cleanString(raw.createdAt) || takenAt || new Date().toISOString()
  const capture = buildPhotoCapture({
    takenAt,
    exif,
    location: rawLocation,
  })

  const rawSlug = cleanString(raw.slug, 96)?.toLowerCase()
  const slug = rawSlug && isValidPhotoSlug(rawSlug) ? rawSlug : undefined
  const bskyPost = cleanStrongRef(raw.bskyPost)

  const record = photoRecordCodec.parseCurrent({
    $type: PHOTO_COLLECTION,
    schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
    ...(slug ? { slug } : {}),
    ...(cleanString(raw.caption, 2000) ? { caption: cleanString(raw.caption, 2000) } : {}),
    ...(cleanString(raw.lang, 32) ? { lang: cleanString(raw.lang, 32) } : {}),
    tags: cleanTags(raw.tags),
    asset: {
      display,
      ...(original ? { original } : {}),
      ...(dimensions ? { dimensions } : {}),
      ...(placeholder ? { placeholder } : {}),
    },
    ...(capture ? { capture } : {}),
    ...(bskyPost ? { syndication: { bsky: bskyPost } } : {}),
    createdAt,
  })

  return { migrated: true, record }
}

function migrateV1NoteAttachment(item: unknown): NoteAttachmentRecord | null {
  if (!isObjectRecord(item))
    return null
  const blob = cleanBlobRef(item.blob)
  if (!blob)
    return null
  const kind = item.kind
  const dimensions = cleanDimensions(item.width, item.height)
  const alt = cleanString(item.alt, 1000)
  const fileName = cleanString(item.fileName, 255)
  const fileUniqueId = cleanString(item.fileUniqueId, 128)
  const durationSec = cleanNonNegativeNumber(item.durationSec)

  if (kind === 'image') {
    const original = cleanBlobRef(item.original)
    const rawPlaceholder = cleanString(item.placeholder, 16_384)
    const placeholder = rawPlaceholder?.startsWith('data:image/') ? rawPlaceholder : undefined
    return {
      kind: 'image',
      blob,
      ...(original ? { original } : {}),
      ...(dimensions ? { dimensions } : {}),
      ...(alt ? { alt } : {}),
      ...(placeholder ? { placeholder } : {}),
      ...(fileUniqueId ? { fileUniqueId } : {}),
    }
  }
  if (kind === 'video') {
    const thumb = cleanBlobRef(item.thumb)
    return {
      kind: 'video',
      blob,
      ...(thumb ? { thumb } : {}),
      ...(dimensions ? { dimensions } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(alt ? { alt } : {}),
      ...(fileName ? { fileName } : {}),
      ...(fileUniqueId ? { fileUniqueId } : {}),
    }
  }
  if (kind === 'audio') {
    return {
      kind: 'audio',
      blob,
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(fileName ? { fileName } : {}),
      ...(fileUniqueId ? { fileUniqueId } : {}),
    }
  }
  if (kind === 'file') {
    return {
      kind: 'file',
      blob,
      ...(fileName ? { fileName } : {}),
      ...(fileUniqueId ? { fileUniqueId } : {}),
    }
  }
  return null
}

export function migrateV1NoteRecord(raw: unknown, rkey?: string): { migrated: boolean, record: NoteRecord } {
  const alreadyV2 = noteRecordCodec.safeParse(raw)
  if (alreadyV2.success) {
    // Strip legacy linkCard field if an early v2 record still carried it
    if (isObjectRecord(raw) && 'linkCard' in raw)
      return { migrated: true, record: alreadyV2.data }
    return { migrated: false, record: alreadyV2.data }
  }

  if (!isObjectRecord(raw))
    throw new Error(`Invalid note record${rkey ? ` (${rkey})` : ''}: expected object`)

  const content = typeof raw.content === 'string' ? raw.content : ''
  const attachments: NoteAttachmentRecord[] = []
  if (Array.isArray(raw.media)) {
    for (const item of raw.media) {
      const converted = migrateV1NoteAttachment(item)
      if (converted)
        attachments.push(converted)
    }
  }

  const rawSourceRef = isObjectRecord(raw.sourceRef) ? raw.sourceRef : undefined
  const replyToRkey = cleanString(raw.replyTo, 128)
  const replyExcerpt = cleanString(rawSourceRef?.replyToExcerpt, 200)
  const reply = replyToRkey
    ? {
        toRkey: replyToRkey,
        ...(replyExcerpt ? { excerpt: replyExcerpt } : {}),
      }
    : undefined

  const forwardedFrom = cleanString(rawSourceRef?.forwardedFrom, 128)
  const forwardedFromUrl = cleanUrl(rawSourceRef?.forwardedFromUrl)
  const isForwarded = Boolean(rawSourceRef?.forwarded || forwardedFrom || forwardedFromUrl)
  const forward = isForwarded
    ? {
        ...(forwardedFrom ? { fromName: forwardedFrom } : {}),
        ...(forwardedFromUrl ? { fromUrl: forwardedFromUrl } : {}),
      }
    : undefined

  const bskyPost = cleanStrongRef(raw.bskyPost)

  let origin: NoteOriginRecord
  const isTelegram = raw.source === 'telegram' || rawSourceRef?.platform === 'telegram'
  if (isTelegram) {
    const channelId = cleanString(rawSourceRef?.channelId, 64)
      || (rkey?.startsWith('tg-') ? `-${rkey.slice(3).split('-')[0] || '0'}` : '0')
    const parsedRkeyMsgId = rkey?.startsWith('tg-')
      ? Number(rkey.slice(3).split('-')[1])
      : Number.NaN
    const messageId = cleanPositiveInt(rawSourceRef?.messageId)
      || (Number.isInteger(parsedRkeyMsgId) && parsedRkeyMsgId > 0 ? parsedRkeyMsgId : 1)
    const groupedMessageIds = Array.isArray(rawSourceRef?.groupedMessageIds)
      ? rawSourceRef.groupedMessageIds.map(cleanPositiveInt).filter((n): n is number => n !== undefined)
      : undefined
    const channelUsername = cleanString(rawSourceRef?.channelUsername, 64)
    const url = cleanUrl(rawSourceRef?.url)
    const editedAt = cleanString(rawSourceRef?.editedAt)

    origin = {
      kind: 'telegram',
      channelId,
      ...(channelUsername ? { channelUsername } : {}),
      messageId,
      ...(groupedMessageIds && groupedMessageIds.length > 0 ? { groupedMessageIds } : {}),
      ...(url ? { url } : {}),
      ...(editedAt ? { editedAt } : {}),
    }
  }
  else if (raw.source === 'bsky') {
    origin = {
      kind: 'bsky',
      ...(bskyPost ? { post: bskyPost } : {}),
    }
  }
  else {
    origin = { kind: 'pds' }
  }

  const createdAt = cleanString(raw.createdAt) || cleanString(raw.updatedAt) || new Date().toISOString()
  const updatedAt = cleanString(raw.updatedAt)

  const record = noteRecordCodec.parseCurrent({
    $type: NOTE_COLLECTION,
    schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
    content,
    ...(cleanString(raw.excerpt, 300) ? { excerpt: cleanString(raw.excerpt, 300) } : {}),
    lang: cleanString(raw.lang, 32) || 'zh',
    tags: cleanTags(raw.tags),
    hidden: Boolean(raw.hidden),
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(reply ? { reply } : {}),
    ...(forward ? { forward } : {}),
    origin,
    ...(bskyPost ? { syndication: { bsky: bskyPost } } : {}),
    createdAt,
    ...(updatedAt ? { updatedAt } : {}),
  })

  return { migrated: true, record }
}

export function migrateV1CommentRecord(raw: unknown): { migrated: boolean, record: CommentRecord } {
  const alreadyV2 = commentRecordCodec.safeParse(raw)
  if (alreadyV2.success)
    return { migrated: false, record: alreadyV2.data }

  if (!isObjectRecord(raw))
    throw new Error('Invalid comment record: expected object')

  const target = cleanString(raw.target, 256)
  const subject = target ? parseCommentSubjectFromTargetKey(target) : null
  if (!subject)
    throw new Error(`Invalid v1 comment target: ${String(raw.target)}`)

  const authorDid = cleanString(raw.authorDid, 256)
  const authorHandle = cleanString(raw.authorHandle, 253)
  const authorName = cleanString(raw.authorName, 64) || authorHandle || 'Anonymous'
  const authorUrl = cleanUrl(raw.authorUrl)
  const bskyRef = cleanStrongRef(raw.bskyRef)
  const rawAvatarHash = cleanString(raw.avatarHash, 64)
  const avatarHash = rawAvatarHash && /^[a-f0-9]{64}$/i.test(rawAvatarHash)
    ? rawAvatarHash.toLowerCase()
    : undefined
  const replyTo = cleanString(raw.parentUri, 512)

  const author = authorDid && authorHandle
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

  const record = commentRecordCodec.parseCurrent({
    $type: COMMENT_COLLECTION,
    schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
    subject,
    ...(replyTo ? { replyTo } : {}),
    author,
    text: cleanString(raw.text, 2000) || '',
    createdAt: cleanString(raw.createdAt) || new Date().toISOString(),
  })

  return { migrated: true, record }
}

interface RepoMigrationSummary {
  collection: string
  total: number
  migrated: number
  alreadyV2: number
}

async function migrateCollection(params: {
  writer: ReturnType<typeof createPdsWriter>
  did: string
  collection: string
  transform: (raw: unknown, rkey: string) => { migrated: boolean, record: unknown }
  dryRun: boolean
}): Promise<RepoMigrationSummary> {
  const records = await params.writer.listAllRecords<unknown>(params.did, params.collection)
  let migrated = 0
  let alreadyV2 = 0

  for (const rec of records) {
    const result = params.transform(rec.value, rec.rkey)
    if (!result.migrated) {
      alreadyV2++
      continue
    }
    if (!params.dryRun) {
      await params.writer.putRecord(
        params.collection,
        rec.rkey,
        result.record as Record<string, unknown>,
      )
    }
    migrated++
  }

  return {
    collection: params.collection,
    total: records.length,
    migrated,
    alreadyV2,
  }
}

async function main() {
  const args = new Set(process.argv.slice(2))
  const dryRun = args.has('--dry-run')
  const noSync = args.has('--no-sync')

  const pdsUrl = process.env.PDS_URL || process.env.PDS_INTERNAL_URL || 'https://pds.nokiy.net'
  const mainIdentifier = process.env.PDS_IDENTIFIER || process.env.ATPROTO_MAIN_IDENTIFIER || DEFAULT_BSKY_HANDLE
  const mainPassword = process.env.PDS_APP_PASSWORD || process.env.ATPROTO_MAIN_APP_PASSWORD

  if (!mainPassword)
    throw new Error('PDS_APP_PASSWORD or ATPROTO_MAIN_APP_PASSWORD is required')

  const mainWriter = createPdsWriter({
    pdsUrl,
    identifier: mainIdentifier,
    appPassword: mainPassword,
  })
  const { did: mainDid } = await mainWriter.getSession()

  const summaries: RepoMigrationSummary[] = []
  summaries.push(await migrateCollection({
    writer: mainWriter,
    did: mainDid,
    collection: POST_COLLECTION,
    transform: (raw, rkey) => migrateV1PostRecord(raw, rkey),
    dryRun,
  }))
  summaries.push(await migrateCollection({
    writer: mainWriter,
    did: mainDid,
    collection: PHOTO_COLLECTION,
    transform: raw => migrateV1PhotoRecord(raw),
    dryRun,
  }))
  summaries.push(await migrateCollection({
    writer: mainWriter,
    did: mainDid,
    collection: NOTE_COLLECTION,
    transform: (raw, rkey) => migrateV1NoteRecord(raw, rkey),
    dryRun,
  }))
  summaries.push(await migrateCollection({
    writer: mainWriter,
    did: mainDid,
    collection: COMMENT_COLLECTION,
    transform: raw => migrateV1CommentRecord(raw),
    dryRun,
  }))

  const guestIdentifier = process.env.GUESTBOOK_IDENTIFIER
  const guestPassword = process.env.GUESTBOOK_APP_PASSWORD
  if (guestIdentifier && guestPassword) {
    const guestWriter = createPdsWriter({
      pdsUrl,
      identifier: guestIdentifier,
      appPassword: guestPassword,
    })
    const { did: guestDid } = await guestWriter.getSession()
    if (guestDid !== mainDid) {
      summaries.push(await migrateCollection({
        writer: guestWriter,
        did: guestDid,
        collection: COMMENT_COLLECTION,
        transform: raw => migrateV1CommentRecord(raw),
        dryRun,
      }))
    }
  }

  for (const s of summaries) {
    console.log(
      `${dryRun ? '[dry-run] ' : ''}${s.collection}: total=${s.total}, migrated=${s.migrated}, alreadyV2=${s.alreadyV2}`,
    )
  }

  const totalMigrated = summaries.reduce((acc, s) => acc + s.migrated, 0)
  if (!dryRun && !noSync && totalMigrated > 0)
    await triggerSiteSync(undefined, process.env)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
}
