import type { H3Event } from 'h3'
import { createHash } from 'node:crypto'
import { getRequestHeader, setResponseHeader, setResponseStatus } from 'h3'

/** Compute a deterministic weak ETag (`W/"<sha256-base64url-16>"`). */
export function computeWeakEtag(content: string | Uint8Array): string {
  const digest = createHash('sha256').update(content).digest('base64url').slice(0, 16)
  return `W/"${digest}"`
}

function normalizeWeakEtag(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed === '*')
    return '*'
  const opaque = trimmed.startsWith('W/') ? trimmed.slice(2) : trimmed
  if (
    opaque.length >= 2
    && opaque.startsWith('"')
    && opaque.endsWith('"')
    && opaque.indexOf('"', 1) === opaque.length - 1
  ) {
    return opaque
  }
  return null
}

function splitIfNoneMatch(header: string): string[] {
  const parts: string[] = []
  let start = 0
  let inQuotes = false
  for (let i = 0; i < header.length; i++) {
    const ch = header[i]
    if (ch === '"') {
      inQuotes = !inQuotes
    }
    else if (ch === ',' && !inQuotes) {
      parts.push(header.slice(start, i))
      start = i + 1
    }
  }
  parts.push(header.slice(start))
  return parts
}

/**
 * Evaluate RFC 9110 weak entity-tag comparison for `If-None-Match`.
 * Supports wildcard `*`, weak (`W/"..."`) and strong (`"..."`) tags, and comma-separated lists.
 */
export function matchesIfNoneMatch(
  ifNoneMatch: string | null | undefined,
  etag: string,
): boolean {
  if (!ifNoneMatch)
    return false
  const target = normalizeWeakEtag(etag)
  if (!target || target === '*')
    return false

  for (const part of splitIfNoneMatch(ifNoneMatch)) {
    const candidate = normalizeWeakEtag(part)
    if (candidate === '*' || candidate === target)
      return true
  }
  return false
}

/**
 * Attach deterministic weak `ETag` and `Cache-Control` headers to a public JSON response,
 * short-circuiting with HTTP 304 Not Modified (empty body) when `If-None-Match` matches.
 */
export function respondWithJsonCache<T>(
  event: H3Event,
  payload: T,
  cacheControl: string,
): T {
  const serialized = JSON.stringify(payload) ?? 'null'
  const etag = computeWeakEtag(serialized)
  setResponseHeader(event, 'Cache-Control', cacheControl)
  setResponseHeader(event, 'ETag', etag)

  const method = event.method?.toUpperCase()
  if (
    (!method || method === 'GET' || method === 'HEAD')
    && matchesIfNoneMatch(getRequestHeader(event, 'if-none-match'), etag)
  ) {
    setResponseStatus(event, 304)
    return null as unknown as T
  }

  return payload
}
