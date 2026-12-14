import type { InternalMediaBlobResponse } from '../../workflows/client'
import { randomUUID } from 'node:crypto'
import { requireAdminSession } from '../../infra/auth/oidc'
import { getRuntimeContext } from '../../infra/runtime'
import {
  getRestateErrorDetails,
  MAX_PHOTO_UPLOAD_BYTES,
  normalizeOptionalIsoTimestamp,
  normalizeOptionalPhotoSlug,
  normalizeOptionalText,
  normalizePhotoMimeType,
  normalizePhotoTags,
  PhotoValidationError,
} from '../../workflows/client'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { config, restateClient } = await getRuntimeContext()
  requireAdminSession(event, config)

  if (!restateClient || !config.syncInternalUrl || !config.syncApiToken)
    throw createError({ statusCode: 503, statusMessage: 'Photo management service is not configured', message: 'Photo management service is not configured' })

  const rawContentLength = getRequestHeader(event, 'content-length')
  if (rawContentLength) {
    const contentLength = Number.parseInt(rawContentLength, 10)
    if (Number.isFinite(contentLength) && contentLength > MAX_PHOTO_UPLOAD_BYTES + 2 * 1024 * 1024)
      throw createError({ statusCode: 413, statusMessage: 'Image file exceeds 25 MiB limit', message: 'Image file exceeds 25 MiB limit' })
  }

  const contentType = getRequestHeader(event, 'content-type') || ''
  if (!contentType.toLowerCase().startsWith('multipart/form-data'))
    throw createError({ statusCode: 400, statusMessage: 'Multipart form data is required', message: 'Multipart form data is required' })

  // Use native Web FormData (Undici streaming parser) instead of h3's readMultipartFormData,
  // whose byte-by-byte JS array/string parser allocates >10x payload size on V8 heap and OOMs on large photos.
  const formData = await readFormData(event).catch(() => null)
  if (!formData)
    throw createError({ statusCode: 400, statusMessage: 'Multipart form data is required', message: 'Multipart form data is required' })

  const fileEntry = formData.get('file')
  if (!fileEntry || typeof fileEntry === 'string' || fileEntry.size <= 0)
    throw createError({ statusCode: 400, statusMessage: 'Image file is required', message: 'Image file is required' })

  if (fileEntry.size > MAX_PHOTO_UPLOAD_BYTES)
    throw createError({ statusCode: 413, statusMessage: 'Image file exceeds 25 MiB limit', message: 'Image file exceeds 25 MiB limit' })

  const filename = fileEntry.name || undefined
  const mimeType = normalizePhotoMimeType(fileEntry.type, filename)
  if (!mimeType)
    throw createError({ statusCode: 415, statusMessage: 'Unsupported image format', message: 'Unsupported image format' })

  const fields = new Map<string, string>()
  for (const [name, value] of formData.entries()) {
    if (typeof value === 'string')
      fields.set(name, value)
  }

  let slug: string | undefined
  let takenAt: string | undefined
  let tags: string[] = []
  try {
    slug = normalizeOptionalPhotoSlug(fields.get('slug'))
    takenAt = normalizeOptionalIsoTimestamp(fields.get('takenAt'))
  }
  catch (err) {
    if (err instanceof PhotoValidationError)
      throw createError({ statusCode: 400, statusMessage: err.message, message: err.message })
    throw err
  }

  const rawTags = fields.get('tags')?.trim()
  if (rawTags) {
    if (rawTags.startsWith('[')) {
      let parsed: unknown
      try {
        parsed = JSON.parse(rawTags)
      }
      catch {
        throw createError({ statusCode: 400, statusMessage: 'Invalid tags JSON', message: 'Invalid tags JSON' })
      }
      if (!Array.isArray(parsed))
        throw createError({ statusCode: 400, statusMessage: 'Invalid tags JSON', message: 'Invalid tags JSON' })
      tags = normalizePhotoTags(parsed)
    }
    else {
      tags = normalizePhotoTags(rawTags.split(','))
    }
  }

  const caption = normalizeOptionalText(fields.get('caption'), 2000)
  const location = normalizeOptionalText(fields.get('location'), 256)
  const lang = normalizeOptionalText(fields.get('lang'), 32)
  const crosspostRaw = fields.get('crosspostBsky')?.trim().toLowerCase()
  const crosspostBsky = crosspostRaw === 'true' || crosspostRaw === '1' || crosspostRaw === 'on'
  const idempotencyKey = getRequestHeader(event, 'idempotency-key')?.trim()
    || fields.get('idempotencyKey')?.trim()
    || `photo-create-${randomUUID()}`

  let blobRes: Response
  try {
    blobRes = await fetch(`${config.syncInternalUrl}/internal/photos/blobs`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${config.syncApiToken}`,
        'Content-Type': mimeType,
        ...(filename ? { 'X-File-Name': encodeURIComponent(filename) } : {}),
      },
      body: fileEntry,
      signal: AbortSignal.timeout(60_000),
    })
  }
  catch {
    throw createError({ statusCode: 502, statusMessage: 'Media processing service is unavailable', message: 'Media processing service is unavailable' })
  }

  if (!blobRes.ok) {
    const errBody = await blobRes.json().catch(() => null) as { error?: string } | null
    const message = errBody?.error || 'Failed to process photo upload'
    if (blobRes.status === 413 || blobRes.status === 415 || blobRes.status === 400 || blobRes.status === 503)
      throw createError({ statusCode: blobRes.status, statusMessage: message, message })
    throw createError({ statusCode: 502, statusMessage: message, message })
  }

  const blobData = await blobRes.json().catch(() => null) as InternalMediaBlobResponse | null
  if (!blobData?.image?.ref?.$link)
    throw createError({ statusCode: 502, statusMessage: 'Media processing service returned invalid response', message: 'Media processing service returned invalid response' })

  try {
    const created = await restateClient.createPhoto(config.mainDid, {
      image: blobData.image,
      original: blobData.original,
      width: blobData.width,
      height: blobData.height,
      placeholder: blobData.placeholder,
      exif: blobData.exif,
      takenAt: takenAt ?? blobData.takenAt,
      slug,
      caption,
      location: location ?? blobData.location,
      tags,
      lang,
      crosspostBsky,
    }, idempotencyKey)

    setResponseStatus(event, 201)
    return created
  }
  catch (err) {
    const { statusCode, statusMessage } = getRestateErrorDetails(err, 'Failed to create photo record')
    throw createError({ statusCode, statusMessage, message: statusMessage })
  }
})
