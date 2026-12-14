import type { MediaTranscodeCache } from './transcode-cache'
import { Buffer } from 'node:buffer'
import { isJxlBuffer, transcodeImageBuffer } from './jxl'
import {
  ADAPTIVE_IMAGE_EXT,
  ADAPTIVE_IMAGE_MIME,
  negotiateImageFormat,
  parseFormatParam,
} from './negotiate'

export const ALLOWED_IMAGE_WIDTHS = new Set([400, 800, 1200, 1600, 2400])

export class BlobRequestValidationError extends Error {
  readonly statusCode: number

  constructor(statusCode: number, message: string) {
    super(message)
    this.name = 'BlobRequestValidationError'
    this.statusCode = statusCode
  }
}

export type BlobSourceKind = 'jxl' | 'raster' | 'other'

const MAX_SOURCE_KIND_ENTRIES = 2048
const globalSourceKindByCid = new Map<string, BlobSourceKind>()

function classifyBlobSource(blob: { bytes: Uint8Array, contentType: string }): BlobSourceKind {
  const mime = blob.contentType.split(';')[0]?.trim().toLowerCase() || ''
  if (mime === 'image/jxl' || isJxlBuffer(blob.bytes))
    return 'jxl'
  if (mime.startsWith('image/') && !mime.includes('svg'))
    return 'raster'
  return 'other'
}

function parseWidthParam(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '')
    return undefined
  if (typeof raw !== 'string' || !/^\d+$/.test(raw))
    throw new BlobRequestValidationError(400, 'Unsupported width parameter')
  const width = Number.parseInt(raw, 10)
  if (!ALLOWED_IMAGE_WIDTHS.has(width))
    throw new BlobRequestValidationError(400, 'Unsupported width parameter')
  return width
}

function matchesIfNoneMatch(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch)
    return false
  return ifNoneMatch
    .split(',')
    .map(part => part.trim().replace(/^W\//, ''))
    .some(tag => tag === '*' || tag === etag)
}

export interface ServeBlobResult {
  statusCode: number
  headers: Record<string, string>
  body: Buffer | string
}

export interface ServeBlobOptions {
  cid: string
  method: string
  queryWidth?: unknown
  queryFormat?: unknown
  acceptHeader?: string
  rangeHeader?: string
  ifNoneMatch?: string
  fetchRawBlob: () => Promise<{ bytes: Uint8Array, contentType: string }>
  mediaTranscodeCache: MediaTranscodeCache
  sourceKindMap?: Map<string, BlobSourceKind>
}

export async function serveBlobRequest(options: ServeBlobOptions): Promise<ServeBlobResult> {
  const width = parseWidthParam(options.queryWidth)
  const parsedFormat = parseFormatParam(options.queryFormat)
  if (parsedFormat === null)
    throw new BlobRequestValidationError(400, 'Unsupported format parameter')

  const requestedExplicit = parsedFormat !== 'auto'
  const sourceKindMap = options.sourceKindMap ?? globalSourceKindByCid

  let cachedRawBlob: { bytes: Uint8Array, contentType: string } | undefined
  const loadBlob = async () => {
    cachedRawBlob ??= await options.fetchRawBlob()
    return cachedRawBlob
  }

  let sourceKind = sourceKindMap.get(options.cid)
  if (!sourceKind) {
    const raw = await loadBlob()
    sourceKind = classifyBlobSource(raw)
    if (sourceKindMap.has(options.cid))
      sourceKindMap.delete(options.cid)
    sourceKindMap.set(options.cid, sourceKind)
    while (sourceKindMap.size > MAX_SOURCE_KIND_ENTRIES) {
      const oldest = sourceKindMap.keys().next().value
      if (!oldest)
        break
      sourceKindMap.delete(oldest)
    }
  }

  let bodyBytes: Uint8Array
  let contentType: string
  let cacheStatus: 'HIT' | 'MISS' | 'BYPASS'
  let varyAccept = false
  let etag: string

  const needsTransform = sourceKind !== 'other' && (
    sourceKind === 'jxl' || width !== undefined || requestedExplicit
  )

  if (!needsTransform) {
    const raw = await loadBlob()
    bodyBytes = raw.bytes
    contentType = raw.contentType
    cacheStatus = 'BYPASS'
    etag = `"${options.cid}-raw"`
  }
  else {
    const sourceIsJxl = sourceKind === 'jxl'
    const targetFormat = requestedExplicit
      ? parsedFormat
      : negotiateImageFormat(options.acceptHeader, {
          sourceIsJxl,
          hasResize: Boolean(width),
        })
    varyAccept = !requestedExplicit

    if (sourceIsJxl && targetFormat === 'jxl' && !width) {
      const raw = await loadBlob()
      bodyBytes = raw.bytes
      contentType = ADAPTIVE_IMAGE_MIME.jxl
      cacheStatus = 'BYPASS'
      etag = `"${options.cid}-worig-jxl"`
    }
    else {
      const isCompactTier = targetFormat !== 'jxl' && width !== undefined && width <= 800
      const cacheKey = `${options.cid}:w${width ?? 'orig'}:f${targetFormat}${isCompactTier ? ':compact' : ''}`
      const ext = ADAPTIVE_IMAGE_EXT[targetFormat]
      const res = await options.mediaTranscodeCache.getOrCompute(cacheKey, ext, async () => {
        const raw = await loadBlob()
        return transcodeImageBuffer(raw.bytes, { sourceIsJxl, targetFormat, width })
      })
      bodyBytes = res.bytes
      contentType = res.contentType
      cacheStatus = res.cacheStatus
      etag = `"${options.cid}-w${width ?? 'orig'}-${targetFormat}${isCompactTier ? '-c1' : ''}"`
    }
  }

  const baseHeaders: Record<string, string> = {
    'Cache-Control': 'public, max-age=31536000, s-maxage=31536000, immutable',
    'CDN-Cache-Control': 'public, max-age=31536000, immutable',
    'ETag': etag,
    'X-Content-Type-Options': 'nosniff',
    'X-Media-Cache': cacheStatus,
    ...(varyAccept ? { Vary: 'Accept' } : {}),
  }

  if (matchesIfNoneMatch(options.ifNoneMatch, etag)) {
    return {
      statusCode: 304,
      headers: baseHeaders,
      body: '',
    }
  }

  const totalLength = bodyBytes.byteLength
  const rangeHeader = !width ? options.rangeHeader?.trim() : undefined

  if (rangeHeader) {
    const match = rangeHeader.match(/^bytes=(\d+)-(\d*)$/)
    if (match) {
      const start = Number.parseInt(match[1]!, 10)
      const end = match[2] ? Math.min(Number.parseInt(match[2], 10), totalLength - 1) : totalLength - 1
      if (start >= totalLength || end < start) {
        return {
          statusCode: 416,
          headers: {
            ...baseHeaders,
            'Content-Range': `bytes */${totalLength}`,
            'Accept-Ranges': 'bytes',
          },
          body: '',
        }
      }

      const chunk = bodyBytes.subarray(start, end + 1)
      return {
        statusCode: 206,
        headers: {
          ...baseHeaders,
          'Content-Type': contentType,
          'Content-Length': String(chunk.byteLength),
          'Content-Range': `bytes ${start}-${end}/${totalLength}`,
          'Accept-Ranges': 'bytes',
        },
        body: options.method === 'HEAD' ? '' : Buffer.from(chunk),
      }
    }
  }

  return {
    statusCode: 200,
    headers: {
      ...baseHeaders,
      'Content-Type': contentType,
      'Content-Length': String(totalLength),
      'Accept-Ranges': 'bytes',
    },
    body: options.method === 'HEAD' ? '' : Buffer.from(bodyBytes),
  }
}
