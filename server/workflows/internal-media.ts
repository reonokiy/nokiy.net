import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { ServerConfig } from '../infra/config'
import type { PdsWriter } from '../infra/pds/client'
import type { InternalMediaBlobResponse } from './client'
import { createServer } from 'node:http'
import { reverseGeocodeLocation } from '../infra/location/geocode'
import { PdsHttpError } from '../infra/pds/client'
import { compressPhotoForDisplay, encodePhotoArchiveJxl, extractPhotoExif } from '../infra/pds/photo-processing'
import { verifySecretToken } from '../infra/security'
import { MAX_PHOTO_UPLOAD_BYTES, normalizePhotoMimeType } from './client'

class PayloadTooLargeError extends Error {
  constructor() {
    super('Image exceeds 25 MiB limit')
    this.name = 'PayloadTooLargeError'
  }
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown, closeConnection = false): void {
  if (res.headersSent || res.writableEnded)
    return
  const payload = JSON.stringify(body)
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Content-Length', Buffer.byteLength(payload))
  res.setHeader('Cache-Control', 'no-store')
  if (closeConnection)
    res.setHeader('Connection', 'close')
  res.end(payload)
}

function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let exceeded = false

    req.on('data', (chunk: Buffer | string) => {
      if (exceeded)
        return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buf.byteLength
      if (total > maxBytes) {
        exceeded = true
        chunks.length = 0
        reject(new PayloadTooLargeError())
        return
      }
      chunks.push(buf)
    })

    req.on('end', () => {
      if (!exceeded)
        resolve(Buffer.concat(chunks, total))
    })

    req.on('error', (err) => {
      if (!exceeded)
        reject(err)
    })
  })
}

function extractBearerToken(authHeader: string | undefined): string | undefined {
  if (!authHeader)
    return undefined
  const trimmed = authHeader.trim()
  if (!trimmed.toLowerCase().startsWith('bearer '))
    return undefined
  return trimmed.slice(7).trim() || undefined
}

export function createInternalMediaHandler(deps: {
  config: ServerConfig
  getMainWriter: () => PdsWriter
}) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const method = (req.method || 'GET').toUpperCase()

      if (url.pathname === '/health') {
        if (method !== 'GET' && method !== 'HEAD') {
          sendJson(res, 405, { error: 'Method Not Allowed' })
          return
        }
        if (method === 'HEAD') {
          res.statusCode = 200
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end()
          return
        }
        sendJson(res, 200, { ok: true })
        return
      }

      if (url.pathname !== '/internal/photos/blobs') {
        sendJson(res, 404, { error: 'Not Found' })
        return
      }

      if (method !== 'POST') {
        sendJson(res, 405, { error: 'Method Not Allowed' })
        return
      }

      if (!deps.config.syncApiToken) {
        req.resume()
        sendJson(res, 503, { error: 'Internal sync API token is not configured' }, true)
        return
      }

      const token = extractBearerToken(req.headers.authorization)
      if (!verifySecretToken(token, deps.config.syncApiToken)) {
        req.resume()
        sendJson(res, 401, { error: 'Unauthorized' }, true)
        return
      }

      const rawContentType = typeof req.headers['content-type'] === 'string'
        ? req.headers['content-type']
        : undefined
      let rawFileName: string | undefined
      if (typeof req.headers['x-file-name'] === 'string') {
        try {
          rawFileName = decodeURIComponent(req.headers['x-file-name'])
        }
        catch {
          rawFileName = req.headers['x-file-name']
        }
      }

      const mimeType = normalizePhotoMimeType(rawContentType, rawFileName)
      if (!mimeType) {
        req.resume()
        sendJson(res, 415, { error: 'Unsupported image MIME type' }, true)
        return
      }

      const contentLengthHeader = req.headers['content-length']
      if (typeof contentLengthHeader === 'string' && contentLengthHeader.trim()) {
        const contentLength = Number.parseInt(contentLengthHeader, 10)
        if (Number.isFinite(contentLength) && contentLength > MAX_PHOTO_UPLOAD_BYTES) {
          req.resume()
          sendJson(res, 413, { error: 'Image exceeds 25 MiB limit' }, true)
          return
        }
      }

      let body: Buffer
      try {
        body = await readBoundedBody(req, MAX_PHOTO_UPLOAD_BYTES)
      }
      catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendJson(res, 413, { error: err.message }, true)
          return
        }
        sendJson(res, 400, { error: 'Failed to read image payload' }, true)
        return
      }

      if (body.byteLength === 0) {
        sendJson(res, 400, { error: 'Empty image payload' })
        return
      }

      let writer: PdsWriter
      try {
        writer = deps.getMainWriter()
      }
      catch (err) {
        const errorCode = (err as { errorCode?: number } | null)?.errorCode
        sendJson(res, errorCode === 503 ? 503 : 500, {
          error: err instanceof Error ? err.message : 'Main PDS write credentials are not configured',
        })
        return
      }

      const { exif, takenAt, gps } = extractPhotoExif(body)
      let display: Awaited<ReturnType<typeof compressPhotoForDisplay>>
      let archiveJxl: Uint8Array
      try {
        ;[display, archiveJxl] = await Promise.all([
          compressPhotoForDisplay(body),
          encodePhotoArchiveJxl(body),
        ])
      }
      catch {
        sendJson(res, 400, { error: 'Invalid or unsupported image file' })
        return
      }

      try {
        const [image, original, detectedLocation] = await Promise.all([
          writer.uploadBlob(display.bytes, 'image/webp'),
          writer.uploadBlob(archiveJxl, 'image/jxl'),
          gps ? reverseGeocodeLocation(gps.lat, gps.lng) : Promise.resolve(undefined),
        ])

        const payload: InternalMediaBlobResponse = {
          image,
          original,
          width: display.width,
          height: display.height,
          placeholder: display.placeholder,
          exif,
          ...(takenAt ? { takenAt } : {}),
          ...(detectedLocation ? { location: detectedLocation } : {}),
        }
        sendJson(res, 200, payload)
      }
      catch (err) {
        if (err instanceof PdsHttpError) {
          sendJson(res, err.status >= 500 ? 502 : 400, { error: err.message })
          return
        }
        sendJson(res, 502, { error: 'Failed to upload image blobs to PDS' })
      }
    }
    catch (err) {
      if (!res.headersSent && !res.writableEnded) {
        sendJson(res, 500, {
          error: err instanceof Error ? err.message : 'Internal media server error',
        })
      }
    }
  }
}

export function createInternalMediaServer(deps: {
  config: ServerConfig
  getMainWriter: () => PdsWriter
}): Server {
  return createServer(createInternalMediaHandler(deps))
}
