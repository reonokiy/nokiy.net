import { computeWeakEtag, matchesIfNoneMatch } from './api-cache'
import { BSKY_SESSION_COOKIE, BSKY_TX_COOKIE } from './auth/bsky-oauth'
import { ADMIN_SESSION_COOKIE, OIDC_TX_COOKIE } from './auth/oidc'

export const PUBLIC_HTML_CACHE_CONTROL = 'public, max-age=0, must-revalidate'
export const PUBLIC_HTML_CDN_CACHE_CONTROL = 'public, max-age=60, stale-while-revalidate=86400'
export const PRIVATE_NO_STORE_CACHE_CONTROL = 'private, no-store'

export const AUTH_COOKIE_NAMES = [
  ADMIN_SESSION_COOKIE,
  OIDC_TX_COOKIE,
  BSKY_SESSION_COOKIE,
  BSKY_TX_COOKIE,
] as const

const AUTH_COOKIE_SET = new Set<string>(AUTH_COOKIE_NAMES)

export function hasAuthCookie(cookieHeader?: string | null): boolean {
  if (!cookieHeader)
    return false
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=')
    const name = (eqIdx >= 0 ? part.slice(0, eqIdx) : part).trim()
    if (name && AUTH_COOKIE_SET.has(name))
      return true
  }
  return false
}

export function isAdminOrOauthPath(pathname: string): boolean {
  return pathname === '/admin'
    || pathname.startsWith('/admin/')
    || pathname === '/oauth'
    || pathname.startsWith('/oauth/')
}

/** Explicit allowlist of canonical public HTML routes safe for shared CDN caching. */
export function isPublicCacheableHtmlPath(pathname: string): boolean {
  return pathname === '/'
    || pathname === '/posts'
    || (pathname.startsWith('/posts/') && pathname.length > '/posts/'.length)
    || pathname === '/notes'
    || (pathname.startsWith('/notes/') && pathname.length > '/notes/'.length)
    || pathname === '/photos'
    || (pathname.startsWith('/photos/') && pathname.length > '/photos/'.length)
}

export interface ResolveHtmlCacheHeadersInput {
  pathname: string
  search?: string | null
  method: string
  statusCode: number
  negotiatedFormat?: 'html' | 'markdown' | null
  cookieHeader?: string | null
  authorizationHeader?: string | null
  hasSetCookie?: boolean
}

export interface ResolvedHtmlCacheHeaders {
  cacheControl: string
  cdnCacheControl?: string
  xRobotsTag?: string
}

export function resolveHtmlCacheHeaders(input: ResolveHtmlCacheHeadersInput): ResolvedHtmlCacheHeaders {
  if (isAdminOrOauthPath(input.pathname)) {
    return {
      cacheControl: PRIVATE_NO_STORE_CACHE_CONTROL,
      xRobotsTag: 'noindex, nofollow',
    }
  }

  if (
    hasAuthCookie(input.cookieHeader)
    || Boolean(input.authorizationHeader?.trim())
    || Boolean(input.hasSetCookie)
  ) {
    return {
      cacheControl: PRIVATE_NO_STORE_CACHE_CONTROL,
    }
  }

  const method = input.method.toUpperCase()
  const hasQuery = Boolean(input.search && input.search !== '?')
  if (
    !isPublicCacheableHtmlPath(input.pathname)
    || hasQuery
    || (method !== 'GET' && method !== 'HEAD')
    || input.negotiatedFormat !== 'html'
    || input.statusCode !== 200
  ) {
    return {
      cacheControl: 'no-store',
    }
  }

  return {
    cacheControl: PUBLIC_HTML_CACHE_CONTROL,
    cdnCacheControl: PUBLIC_HTML_CDN_CACHE_CONTROL,
  }
}

export interface HtmlRenderResponseLike {
  statusCode?: number
  headers?: Record<string, any>
  body?: unknown
}

/**
 * Attach a deterministic weak ETag to publicly cacheable HTML responses and
 * short-circuit matching `If-None-Match` requests to HTTP 304 Not Modified.
 */
export function applyPublicHtmlEtag(
  response: HtmlRenderResponseLike,
  cacheHeaders: ResolvedHtmlCacheHeaders,
  ifNoneMatch?: string | null,
): boolean {
  if (cacheHeaders.cacheControl !== PUBLIC_HTML_CACHE_CONTROL)
    return false
  if (typeof response.body !== 'string' && !(response.body instanceof Uint8Array))
    return false

  const etag = computeWeakEtag(response.body)
  response.headers ||= {}
  response.headers.etag = etag

  if (matchesIfNoneMatch(ifNoneMatch, etag)) {
    response.statusCode = 304
    delete response.headers['content-length']
    delete response.headers['Content-Length']
    response.body = null
    return true
  }

  return false
}
