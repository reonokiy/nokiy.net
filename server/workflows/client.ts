import type {
  BlobRef,
  CommentItem,
  PhotoExif,
  PhotoItem,
  PhotoMetadataUpdateInput,
  StrongRef,
} from '../../shared/atproto'
import type { TelegramUpdate } from '../ingest/telegram/types'
import { isValidPhotoSlug, normalizePhotoSlug } from '../../shared/atproto'

export const MAX_PHOTO_UPLOAD_BYTES = 25 * 1024 * 1024

export const ALLOWED_PHOTO_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/avif',
  'image/jxl',
])

const EXTENSION_MIME_MAP: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.avif': 'image/avif',
  '.jxl': 'image/jxl',
}

export class PhotoValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PhotoValidationError'
  }
}

export function normalizePhotoMimeType(contentType?: string, filename?: string): string | null {
  const base = contentType?.split(';')[0]?.trim().toLowerCase()
  if (base === 'image/jpg')
    return 'image/jpeg'
  if (base && ALLOWED_PHOTO_MIME_TYPES.has(base))
    return base

  if ((!base || base === 'application/octet-stream') && filename) {
    const cleanName = filename.trim().toLowerCase()
    for (const [ext, mime] of Object.entries(EXTENSION_MIME_MAP)) {
      if (cleanName.endsWith(ext))
        return mime
    }
  }

  return null
}

export function normalizeOptionalText(raw: unknown, maxLength = 256): string | undefined {
  if (typeof raw !== 'string')
    return undefined
  const trimmed = raw.trim()
  if (!trimmed)
    return undefined
  return trimmed.slice(0, maxLength)
}

export function normalizeOptionalPhotoSlug(raw: unknown): string | undefined {
  if (typeof raw !== 'string')
    return undefined
  const trimmed = raw.trim()
  if (!trimmed)
    return undefined
  const normalized = normalizePhotoSlug(trimmed)
  if (!isValidPhotoSlug(normalized))
    throw new PhotoValidationError('Slug must use lowercase letters, numbers, and hyphens only')
  return normalized
}

export function normalizeOptionalIsoTimestamp(raw: unknown): string | undefined {
  const cleaned = normalizeOptionalText(raw, 64)
  if (!cleaned)
    return undefined
  const parsed = new Date(cleaned)
  if (Number.isNaN(parsed.getTime()))
    throw new PhotoValidationError('Invalid takenAt timestamp')
  return parsed.toISOString()
}

export function normalizePhotoTags(raw: unknown): string[] {
  if (!Array.isArray(raw))
    return []
  const seen = new Set<string>()
  const tags: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string')
      continue
    const trimmed = item.trim().slice(0, 64)
    if (!trimmed || seen.has(trimmed))
      continue
    seen.add(trimmed)
    tags.push(trimmed)
    if (tags.length >= 32)
      break
  }
  return tags
}

export function sanitizePhotoMetadataPatch(raw: unknown): PhotoMetadataUpdateInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new PhotoValidationError('Invalid JSON body')

  const input = raw as Record<string, unknown>
  const patch: PhotoMetadataUpdateInput = {}

  const stringFieldLimits: Array<[keyof Omit<PhotoMetadataUpdateInput, 'tags' | 'iso'>, number]> = [
    ['slug', 96],
    ['caption', 2000],
    ['location', 256],
    ['takenAt', 64],
    ['lang', 32],
    ['camera', 128],
    ['lens', 128],
    ['focalLength', 128],
    ['aperture', 128],
    ['shutter', 128],
  ]

  for (const [field, maxLen] of stringFieldLimits) {
    const value = input[field]
    if (value === undefined)
      continue
    if (value === null) {
      patch[field] = ''
      continue
    }
    if (typeof value !== 'string')
      throw new PhotoValidationError(`Field "${field}" must be a string`)

    const trimmed = value.trim()
    if (field === 'takenAt' && trimmed) {
      patch.takenAt = normalizeOptionalIsoTimestamp(trimmed)
    }
    else if (field === 'slug' && trimmed) {
      patch.slug = normalizeOptionalPhotoSlug(trimmed) ?? ''
    }
    else {
      patch[field] = trimmed.slice(0, maxLen)
    }
  }

  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags) || input.tags.some(item => typeof item !== 'string'))
      throw new PhotoValidationError('Field "tags" must be an array of strings')
    patch.tags = normalizePhotoTags(input.tags)
  }

  if (input.iso !== undefined) {
    if (input.iso === null || input.iso === '') {
      patch.iso = null
    }
    else if (typeof input.iso === 'number' && Number.isFinite(input.iso) && input.iso > 0) {
      patch.iso = Math.round(input.iso)
    }
    else {
      throw new PhotoValidationError('Field "iso" must be a positive number or null')
    }
  }

  return patch
}

export interface InternalMediaBlobResponse {
  image: BlobRef
  original: BlobRef
  width: number
  height: number
  placeholder: string
  exif: PhotoExif
  takenAt?: string
  location?: string
}

export interface AnonymousCommentSubmitInput {
  targetKey: string
  parentUri?: string
  authorDid?: string
  authorHandle?: string
  authorName: string
  authorUrl?: string
  bskyRef?: StrongRef
  avatarHash?: string
  text: string
}

export interface OptimisticBskyReplyInput {
  replyUri: string
  replyCid: string
  parentUri?: string
  authorDid: string
  authorHandle?: string
  authorName?: string
  authorAvatar?: string
  text: string
}

export interface PhotoAdminCreateInput {
  image: BlobRef
  original?: BlobRef
  width?: number
  height?: number
  placeholder?: string
  exif?: PhotoExif
  takenAt?: string
  slug?: string
  caption?: string
  location?: string
  tags?: string[]
  lang?: string
  crosspostBsky?: boolean
  exifOverrides?: Partial<PhotoExif>
  rkey?: string
}

export interface PhotoAdminUpdateInput {
  rkey: string
  patch: PhotoMetadataUpdateInput
}

export interface PhotoAdminDeleteInput {
  rkey: string
}

export interface PhotoAdminDeleteResult {
  ok: true
  deleted: true
  rkey: string
}

export class RestateHttpError extends Error {
  readonly status: number
  readonly code?: number
  readonly detail: string

  constructor(message: string, status: number, detail = '', code?: number) {
    super(message)
    this.name = 'RestateHttpError'
    this.status = status
    this.detail = detail
    this.code = code
  }
}

export function getRestateErrorDetails(
  err: unknown,
  fallbackMessage: string,
): { statusCode: number, statusMessage: string } {
  if (err instanceof RestateHttpError) {
    const code = err.code ?? err.status
    if (code === 404)
      return { statusCode: 404, statusMessage: 'Photo not found' }
    if (code === 400)
      return { statusCode: 400, statusMessage: err.detail || 'Invalid photo request' }
    if (code === 503)
      return { statusCode: 503, statusMessage: err.detail || 'Photo storage service is not configured' }
  }
  return { statusCode: 502, statusMessage: fallbackMessage }
}

export interface RestateTriggerClient {
  triggerRepoSync: (did: string, options?: { force?: boolean, idempotencyKey?: string }) => Promise<void>
  startRepoPolling: (did: string, intervalMinutes?: number) => Promise<void>
  triggerOutlineSync: (collectionKey: string, options?: { force?: boolean, idempotencyKey?: string }) => Promise<void>
  startOutlinePolling: (collectionKey: string, intervalMinutes?: number) => Promise<void>
  ingestTelegramUpdate: (channelKey: string, update: TelegramUpdate, idempotencyKey: string) => Promise<void>
  refreshCommentsIfStale: (targetKey: string, cooldownSeconds?: number) => Promise<void>
  forceSyncComments: (
    targetKey: string,
    options?: {
      delaySeconds?: number
      idempotencyKey?: string
      optimisticReply?: OptimisticBskyReplyInput
    },
  ) => Promise<void>
  submitAnonymousComment: (input: AnonymousCommentSubmitInput, idempotencyKey: string) => Promise<CommentItem>
  createPhoto: (did: string, input: PhotoAdminCreateInput, idempotencyKey?: string) => Promise<PhotoItem>
  updatePhoto: (did: string, input: PhotoAdminUpdateInput, idempotencyKey?: string) => Promise<PhotoItem>
  deletePhoto: (did: string, input: PhotoAdminDeleteInput, idempotencyKey?: string) => Promise<PhotoAdminDeleteResult>
}

export function createRestateIngressClient(ingressUrl: string, http: typeof fetch = fetch): RestateTriggerClient {
  const baseUrl = ingressUrl.replace(/\/+$/, '')

  async function postRestate(
    path: string,
    body: unknown,
    options: { idempotencyKey?: string, timeoutMs: number, includeBodyInError: boolean },
  ): Promise<Response> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (options.idempotencyKey)
      headers['idempotency-key'] = options.idempotencyKey

    const res = await http(`${baseUrl}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs),
    })
    if (!res.ok) {
      const rawDetail = options.includeBodyInError ? await res.text().catch(() => '') : ''
      let parsedCode: number | undefined
      let parsedMessage = rawDetail
      if (rawDetail) {
        try {
          const parsed = JSON.parse(rawDetail) as { code?: unknown, message?: unknown } | null
          if (parsed && typeof parsed === 'object') {
            if (typeof parsed.code === 'number' && Number.isFinite(parsed.code))
              parsedCode = parsed.code
            if (typeof parsed.message === 'string' && parsed.message)
              parsedMessage = parsed.message
          }
        }
        catch {}
      }
      const detail = rawDetail ? `: ${rawDetail}` : ''
      throw new RestateHttpError(
        `Restate request ${path} failed with HTTP ${res.status}${detail}`,
        res.status,
        parsedMessage,
        parsedCode,
      )
    }
    return res
  }

  return {
    async triggerRepoSync(did, options = {}) {
      await postRestate(
        `/PdsRepoSync/${encodeURIComponent(did)}/sync/send`,
        { force: Boolean(options.force) },
        { idempotencyKey: options.idempotencyKey, timeoutMs: 10_000, includeBodyInError: false },
      )
    },

    async startRepoPolling(did, intervalMinutes) {
      await postRestate(
        `/PdsRepoSync/${encodeURIComponent(did)}/startPolling/send`,
        intervalMinutes ? { intervalMinutes } : {},
        { timeoutMs: 10_000, includeBodyInError: false },
      )
    },

    async triggerOutlineSync(collectionKey, options = {}) {
      await postRestate(
        `/OutlineToPdsSync/${encodeURIComponent(collectionKey)}/syncCollection/send`,
        { force: Boolean(options.force) },
        { idempotencyKey: options.idempotencyKey, timeoutMs: 10_000, includeBodyInError: false },
      )
    },

    async startOutlinePolling(collectionKey, intervalMinutes) {
      await postRestate(
        `/OutlineToPdsSync/${encodeURIComponent(collectionKey)}/startPolling/send`,
        intervalMinutes ? { intervalMinutes } : {},
        { timeoutMs: 10_000, includeBodyInError: false },
      )
    },

    async ingestTelegramUpdate(channelKey, update, idempotencyKey) {
      await postRestate(
        `/TelegramIngest/${encodeURIComponent(channelKey)}/handleUpdate/send`,
        update,
        { idempotencyKey, timeoutMs: 10_000, includeBodyInError: false },
      )
    },

    async refreshCommentsIfStale(targetKey, cooldownSeconds) {
      await postRestate(
        `/ThreadCommentSync/${encodeURIComponent(targetKey)}/refreshIfStale/send`,
        cooldownSeconds ? { cooldownSeconds } : {},
        { timeoutMs: 10_000, includeBodyInError: false },
      )
    },

    async forceSyncComments(targetKey, options = {}) {
      await postRestate(
        `/ThreadCommentSync/${encodeURIComponent(targetKey)}/forceSync/send`,
        {
          delaySeconds: options.delaySeconds ?? 0,
          ...(options.optimisticReply ? { optimisticReply: options.optimisticReply } : {}),
        },
        { idempotencyKey: options.idempotencyKey, timeoutMs: 10_000, includeBodyInError: false },
      )
    },

    async submitAnonymousComment(input, idempotencyKey) {
      const res = await postRestate('/AnonymousComment/submit', input, {
        idempotencyKey,
        timeoutMs: 30_000,
        includeBodyInError: true,
      })
      return await res.json() as CommentItem
    },

    async createPhoto(did, input, idempotencyKey) {
      const res = await postRestate(`/PhotoAdmin/${encodeURIComponent(did)}/create`, input, {
        idempotencyKey,
        timeoutMs: 30_000,
        includeBodyInError: true,
      })
      return await res.json() as PhotoItem
    },

    async updatePhoto(did, input, idempotencyKey) {
      const res = await postRestate(`/PhotoAdmin/${encodeURIComponent(did)}/update`, input, {
        idempotencyKey,
        timeoutMs: 30_000,
        includeBodyInError: true,
      })
      return await res.json() as PhotoItem
    },

    async deletePhoto(did, input, idempotencyKey) {
      const res = await postRestate(`/PhotoAdmin/${encodeURIComponent(did)}/delete`, input, {
        idempotencyKey,
        timeoutMs: 30_000,
        includeBodyInError: true,
      })
      return await res.json() as PhotoAdminDeleteResult
    },
  }
}
