import type { CachedLinkCard, ParsedBilibiliVideoLink, ParsedYouTubeVideoLink } from '../../shared/atproto'
import type { ContentRepository } from './db/repository'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import sharp from 'sharp'
import { isBilibiliShortUrl, parseVideoLink } from '../../shared/atproto'
import { sanitizeExternalUrl } from './security'

const MAX_HTML_BYTES = 512 * 1024
const MAX_API_JSON_BYTES = 128 * 1024
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const BILIBILI_REFERER = 'https://www.bilibili.com/'
const SHORT_URL_CACHE_MAX = 256
const expandedShortUrlCache = new Map<string, string>()
const FETCH_TIMEOUT_MS = 8000
const MAX_REDIRECTS = 4
const MAX_TITLE_LENGTH = 200
const MAX_DESCRIPTION_LENGTH = 320
const DEFAULT_NEGATIVE_CACHE_TTL_MS = 24 * 60 * 60 * 1000
const LINK_PREVIEW_USER_AGENT = 'Mozilla/5.0 (compatible; NokiyBot/1.0; +https://nokiy.net)'

export interface ParsedLinkPreview {
  title?: string
  description?: string
  imageUrl?: string
}

export function isValidLinkPreviewThumbHash(hash: string): boolean {
  return /^[a-f0-9]{64}$/.test(hash)
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase()
  const family = isIP(ip)
  if (family === 4) {
    const parts = ip.split('.').map(Number)
    if (parts.length !== 4 || parts.some(n => Number.isNaN(n)))
      return true
    const [a, b] = parts as [number, number, number, number]
    if (a === 0 || a === 10 || a === 127)
      return true
    if (a === 100 && b >= 64 && b <= 127)
      return true
    if (a === 169 && b === 254)
      return true
    if (a === 172 && b >= 16 && b <= 31)
      return true
    if (a === 192 && b === 168)
      return true
    if (a >= 224)
      return true
    return false
  }
  if (family === 6) {
    if (ip === '::' || ip === '::1')
      return true
    if (ip.startsWith('fc') || ip.startsWith('fd'))
      return true
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb'))
      return true
    const v4Mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (v4Mapped)
      return isPrivateOrReservedIp(v4Mapped[1]!)
    return false
  }
  return true
}

export async function assertPublicHttpUrl(rawUrl: string): Promise<URL> {
  const safe = sanitizeExternalUrl(rawUrl)
  if (!safe)
    throw new Error('Invalid external URL')
  const parsed = new URL(safe)
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (
    !hostname
    || hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname.endsWith('.local')
    || hostname.endsWith('.internal')
  ) {
    throw new Error('Blocked private hostname')
  }

  if (isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname))
      throw new Error('Blocked private IP address')
    return parsed
  }

  const records = await lookup(hostname, { all: true, verbatim: true })
  if (!records.length)
    throw new Error('Hostname did not resolve')
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address))
      throw new Error('Blocked private resolved IP address')
  }
  return parsed
}

function stripTrailingUrlPunctuation(raw: string): string {
  let url = raw.trim()
  while (url.length > 0) {
    const last = url[url.length - 1]!
    if (/[.,;:!?'"，。；：！？】》」』>]/.test(last)) {
      url = url.slice(0, -1)
      continue
    }
    if (last === ')') {
      const opens = (url.match(/\(/g) || []).length
      const closes = (url.match(/\)/g) || []).length
      if (closes > opens) {
        url = url.slice(0, -1)
        continue
      }
    }
    break
  }
  return url
}

const TELEGRAM_IV_HOSTS = new Set(['t.me', 'telegram.me', 'telegram.dog'])

export function unwrapTelegramInstantViewUrl(rawUrl: string): string | undefined {
  const safe = sanitizeExternalUrl(rawUrl)
  if (!safe)
    return undefined
  try {
    const parsed = new URL(safe)
    const host = parsed.hostname.toLowerCase()
    const path = parsed.pathname.replace(/\/+$/, '')
    if (TELEGRAM_IV_HOSTS.has(host) && path === '/iv') {
      const inner = parsed.searchParams.get('url')
      return inner ? sanitizeExternalUrl(inner) : undefined
    }
    return safe
  }
  catch {
    return safe
  }
}

export function extractFirstExternalUrl(markdown: string): string | undefined {
  if (!markdown)
    return undefined

  // Ignore fenced code blocks and inline code spans
  const cleaned = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]+`/g, ' ')

  const tokenRe = /\[[^\]]+\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()[\]"']+)/gi
  for (const match of cleaned.matchAll(tokenRe)) {
    const candidate = stripTrailingUrlPunctuation(match[1] || match[2] || '')
    const resolved = unwrapTelegramInstantViewUrl(candidate)
    if (resolved)
      return resolved
  }
  return undefined
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, '\'')
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec)
      return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : ''
    })
}

function normalizeMetaText(raw: string | undefined, maxLength: number): string | undefined {
  if (!raw)
    return undefined
  const clean = decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim()
  if (!clean)
    return undefined
  return clean.length > maxLength ? `${clean.slice(0, maxLength - 1).trimEnd()}…` : clean
}

function extractMetaAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const attrRe = /([a-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi
  for (const m of tag.matchAll(attrRe)) {
    const key = m[1]!.toLowerCase()
    const value = m[2] ?? m[3] ?? m[4] ?? ''
    attrs[key] = value
  }
  return attrs
}

export function parseLinkPreviewHtml(html: string, baseUrl: string): ParsedLinkPreview {
  const metaMap = new Map<string, string>()
  const metaRe = /<meta\b[^>]*>/gi
  for (const match of html.matchAll(metaRe)) {
    const attrs = extractMetaAttributes(match[0])
    const key = (attrs.property || attrs.name || '').trim().toLowerCase()
    const content = attrs.content?.trim()
    if (key && content && !metaMap.has(key))
      metaMap.set(key, content)
  }

  const titleTagMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
  const title = normalizeMetaText(
    metaMap.get('og:title') || metaMap.get('twitter:title') || titleTagMatch?.[1],
    MAX_TITLE_LENGTH,
  )
  const description = normalizeMetaText(
    metaMap.get('og:description') || metaMap.get('twitter:description') || metaMap.get('description'),
    MAX_DESCRIPTION_LENGTH,
  )

  const rawImage = metaMap.get('og:image') || metaMap.get('og:image:url') || metaMap.get('twitter:image')
  let imageUrl: string | undefined
  if (rawImage) {
    try {
      const resolved = new URL(decodeHtmlEntities(rawImage).trim(), baseUrl).toString()
      imageUrl = sanitizeExternalUrl(resolved)
    }
    catch {
      imageUrl = undefined
    }
  }

  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(imageUrl ? { imageUrl } : {}),
  }
}

async function readResponseBytesWithLimit(res: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLength = Number(res.headers.get('content-length') || '0')
  if (contentLength > maxBytes)
    throw new Error(`Response exceeds max size (${maxBytes} bytes)`)

  if (!res.body)
    return new Uint8Array(0)

  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        break
      if (!value)
        continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        break
      }
      chunks.push(value)
    }
  }
  finally {
    reader.releaseLock()
  }

  const combined = new Uint8Array(total > maxBytes ? chunks.reduce((n, c) => n + c.byteLength, 0) : total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return combined
}

async function safeFetchPublic(params: {
  url: string
  accept: string
  maxBytes: number
  referer?: string
  fetchImpl?: typeof fetch
  validatePublicUrl?: (url: string) => Promise<void>
}): Promise<{ finalUrl: string, contentType: string, bytes: Uint8Array }> {
  const fetchFn = params.fetchImpl ?? fetch
  const validate = params.validatePublicUrl ?? (async (u: string) => {
    await assertPublicHttpUrl(u)
  })

  let currentUrl = params.url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await validate(currentUrl)
    const headers: Record<string, string> = {
      'Accept': params.accept,
      'User-Agent': LINK_PREVIEW_USER_AGENT,
    }
    if (params.referer)
      headers.Referer = params.referer

    const res = await fetchFn(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location || hop === MAX_REDIRECTS)
        throw new Error('Too many redirects')
      currentUrl = new URL(location, currentUrl).toString()
      continue
    }

    if (!res.ok)
      throw new Error(`HTTP ${res.status}`)

    const contentType = (res.headers.get('content-type') || '').toLowerCase()
    const bytes = await readResponseBytesWithLimit(res, params.maxBytes)
    return { finalUrl: currentUrl, contentType, bytes }
  }

  throw new Error('Too many redirects')
}

async function resolveRedirectTargetUrl(params: {
  url: string
  fetchImpl?: typeof fetch
  validatePublicUrl?: (url: string) => Promise<void>
}): Promise<string> {
  const fetchFn = params.fetchImpl ?? fetch
  const validate = params.validatePublicUrl ?? (async (u: string) => {
    await assertPublicHttpUrl(u)
  })

  let currentUrl = params.url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await validate(currentUrl)
    const res = await fetchFn(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'Accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
        'User-Agent': LINK_PREVIEW_USER_AGENT,
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location')
      if (!location || hop === MAX_REDIRECTS)
        break
      currentUrl = new URL(location, currentUrl).toString()
      if (parseVideoLink(currentUrl))
        return currentUrl
      continue
    }

    await res.body?.cancel().catch(() => {})
    return currentUrl
  }

  return currentUrl
}

export async function expandBilibiliShortUrl(
  rawUrl: string,
  opts: {
    fetchImpl?: typeof fetch
    validatePublicUrl?: (url: string) => Promise<void>
  } = {},
): Promise<string> {
  const direct = parseVideoLink(rawUrl)
  if (direct?.provider === 'bilibili')
    return direct.canonicalUrl
  if (!isBilibiliShortUrl(rawUrl))
    return rawUrl

  const cached = !opts.fetchImpl ? expandedShortUrlCache.get(rawUrl) : undefined
  if (cached)
    return cached

  try {
    const expanded = await resolveRedirectTargetUrl({
      url: rawUrl,
      fetchImpl: opts.fetchImpl,
      validatePublicUrl: opts.validatePublicUrl,
    })
    const parsed = parseVideoLink(expanded)
    if (parsed?.provider === 'bilibili') {
      if (!opts.fetchImpl) {
        if (expandedShortUrlCache.size >= SHORT_URL_CACHE_MAX) {
          const oldest = expandedShortUrlCache.keys().next().value
          if (oldest)
            expandedShortUrlCache.delete(oldest)
        }
        expandedShortUrlCache.set(rawUrl, parsed.canonicalUrl)
      }
      return parsed.canonicalUrl
    }
  }
  catch {
    // Keep original URL when short link cannot be expanded.
  }

  return rawUrl
}

function isBilibiliErrorTitle(title?: string): boolean {
  if (!title)
    return false
  return /出错啦|视频去哪了|页面不见了/.test(title)
}

function buildFallbackVideoLinkCard(video: ParsedYouTubeVideoLink | ParsedBilibiliVideoLink): CachedLinkCard {
  const idLabel = video.provider === 'youtube'
    ? video.videoId
    : (video.bvid ?? (video.aid ? `av${video.aid}` : ''))
  return {
    url: video.canonicalUrl,
    title: idLabel ? `${video.providerLabel} · ${idLabel}` : video.providerLabel,
  }
}
interface ProviderLinkPreviewResult {
  preview: ParsedLinkPreview
  canonicalUrl?: string
  thumbReferer?: string
}

async function fetchYouTubeLinkPreview(
  video: ParsedYouTubeVideoLink,
  opts: {
    fetchImpl?: typeof fetch
    validatePublicUrl?: (url: string) => Promise<void>
  },
): Promise<ProviderLinkPreviewResult | null> {
  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${video.videoId}`)}&format=json`
  try {
    const fetched = await safeFetchPublic({
      url: oembedUrl,
      accept: 'application/json',
      maxBytes: MAX_API_JSON_BYTES,
      fetchImpl: opts.fetchImpl,
      validatePublicUrl: opts.validatePublicUrl,
    })
    const payload = JSON.parse(new TextDecoder('utf-8', { fatal: false }).decode(fetched.bytes)) as {
      title?: unknown
      author_name?: unknown
      thumbnail_url?: unknown
    }
    const title = typeof payload.title === 'string'
      ? normalizeMetaText(payload.title, MAX_TITLE_LENGTH)
      : undefined
    const description = typeof payload.author_name === 'string'
      ? normalizeMetaText(payload.author_name, MAX_DESCRIPTION_LENGTH)
      : undefined
    const rawThumb = typeof payload.thumbnail_url === 'string' ? payload.thumbnail_url.trim() : ''
    const imageUrl = sanitizeExternalUrl(rawThumb)
      ?? `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`

    if (!title && !description)
      return null

    return {
      preview: {
        ...(title ? { title } : {}),
        ...(description ? { description } : {}),
        ...(imageUrl ? { imageUrl } : {}),
      },
      canonicalUrl: video.canonicalUrl,
    }
  }
  catch {
    return null
  }
}

async function fetchBilibiliLinkPreview(
  video: ParsedBilibiliVideoLink,
  opts: {
    fetchImpl?: typeof fetch
    validatePublicUrl?: (url: string) => Promise<void>
  },
): Promise<ProviderLinkPreviewResult | null> {
  const id = video.bvid ?? (video.aid ? `av${video.aid}` : '')
  if (!id)
    return null

  const oembedUrl = `https://www.vxbilibili.com/oembed/video?id=${encodeURIComponent(id)}&lang=zh-cn`
  const pageUrl = `https://www.vxbilibili.com/video/${encodeURIComponent(id)}`

  const [oembedResult, pageResult] = await Promise.allSettled([
    safeFetchPublic({
      url: oembedUrl,
      accept: 'application/json',
      maxBytes: MAX_API_JSON_BYTES,
      fetchImpl: opts.fetchImpl,
      validatePublicUrl: opts.validatePublicUrl,
    }),
    safeFetchPublic({
      url: pageUrl,
      accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
      maxBytes: MAX_HTML_BYTES,
      fetchImpl: opts.fetchImpl,
      validatePublicUrl: opts.validatePublicUrl,
    }),
  ])

  let oembedTitle: string | undefined
  let authorName: string | undefined
  if (oembedResult.status === 'fulfilled') {
    try {
      const payload = JSON.parse(new TextDecoder('utf-8', { fatal: false }).decode(oembedResult.value.bytes)) as {
        title?: unknown
        author_name?: unknown
      }
      if (typeof payload.title === 'string')
        oembedTitle = normalizeMetaText(payload.title, MAX_TITLE_LENGTH)
      if (typeof payload.author_name === 'string')
        authorName = normalizeMetaText(payload.author_name, 80)
    }
    catch {}
  }

  let htmlPreview: ParsedLinkPreview | undefined
  if (pageResult.status === 'fulfilled') {
    const html = new TextDecoder('utf-8', { fatal: false }).decode(pageResult.value.bytes)
    htmlPreview = parseLinkPreviewHtml(html, pageResult.value.finalUrl)
  }

  const title = oembedTitle || (htmlPreview?.title && !isBilibiliErrorTitle(htmlPreview.title) ? htmlPreview.title : undefined)
  const rawHtmlDesc = htmlPreview?.description?.trim()
  const cleanHtmlDesc = rawHtmlDesc && rawHtmlDesc !== '-' ? rawHtmlDesc : undefined
  const description = normalizeMetaText(
    [authorName, cleanHtmlDesc].filter(Boolean).join(' — '),
    MAX_DESCRIPTION_LENGTH,
  )
  const imageUrl = htmlPreview?.imageUrl

  if (!title && !description)
    return null

  return {
    preview: {
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
      ...(imageUrl ? { imageUrl } : {}),
    },
    canonicalUrl: video.canonicalUrl,
    thumbReferer: BILIBILI_REFERER,
  }
}

async function fetchAndCompressLinkThumb(params: {
  imageUrl: string
  referer?: string
  fetchImpl?: typeof fetch
  validatePublicUrl?: (url: string) => Promise<void>
}): Promise<{ hash: string, mimeType: string, bytes: Uint8Array } | undefined> {
  try {
    const fetched = await safeFetchPublic({
      url: params.imageUrl,
      accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
      maxBytes: MAX_IMAGE_BYTES,
      referer: params.referer,
      fetchImpl: params.fetchImpl,
      validatePublicUrl: params.validatePublicUrl,
    })
    if (!fetched.bytes.byteLength || (fetched.contentType && !fetched.contentType.startsWith('image/')))
      return undefined

    const webp = await sharp(Buffer.from(fetched.bytes))
      .rotate()
      .resize({ width: 1200, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer()

    const bytes = new Uint8Array(webp)
    const hash = createHash('sha256').update(bytes).digest('hex')
    return {
      hash,
      mimeType: 'image/webp',
      bytes,
    }
  }
  catch {
    return undefined
  }
}

export interface ResolveLinkPreviewResult {
  linkCard?: CachedLinkCard
  cacheHit: boolean
}

/**
 * Resolve OpenGraph link preview for the first external URL in a note's Markdown,
 * backed strictly by PostgreSQL `link_previews` cache (never persisted into PDS).
 */
export async function resolveCachedLinkPreview(params: {
  markdown: string
  repo: Pick<ContentRepository, 'getLinkPreview' | 'upsertLinkPreview'>
  allowFetch?: boolean
  negativeTtlMs?: number
  nowMs?: number
  fetchImpl?: typeof fetch
  validatePublicUrl?: (url: string) => Promise<void>
}): Promise<ResolveLinkPreviewResult> {
  const url = extractFirstExternalUrl(params.markdown)
  if (!url)
    return { linkCard: undefined, cacheHit: false }

  const cached = await params.repo.getLinkPreview(url)
  const nowMs = params.nowMs ?? Date.now()
  const negativeTtlMs = params.negativeTtlMs ?? DEFAULT_NEGATIVE_CACHE_TTL_MS

  if (cached) {
    if (cached.status === 'ok' && (cached.title || cached.description)) {
      return {
        linkCard: {
          url: cached.url,
          ...(cached.title ? { title: cached.title } : {}),
          ...(cached.description ? { description: cached.description } : {}),
          ...(cached.thumbHash ? { thumbHash: cached.thumbHash } : {}),
        },
        cacheHit: true,
      }
    }
    const fetchedAtMs = Date.parse(cached.fetchedAt)
    if (!Number.isNaN(fetchedAtMs) && nowMs - fetchedAtMs < negativeTtlMs)
      return { linkCard: undefined, cacheHit: true }
  }

  if (params.allowFetch === false)
    return { linkCard: undefined, cacheHit: false }

  const nowIso = new Date(nowMs).toISOString()

  let videoLink = parseVideoLink(url)
  try {
    let preview: ParsedLinkPreview | undefined
    let cardUrl = url
    let thumbReferer: string | undefined

    if (!videoLink && isBilibiliShortUrl(url)) {
      const expandedUrl = await expandBilibiliShortUrl(url, {
        fetchImpl: params.fetchImpl,
        validatePublicUrl: params.validatePublicUrl,
      })
      videoLink = parseVideoLink(expandedUrl)
      if (videoLink)
        cardUrl = videoLink.canonicalUrl
    }

    if (videoLink?.provider === 'youtube') {
      const resolved = await fetchYouTubeLinkPreview(videoLink, {
        fetchImpl: params.fetchImpl,
        validatePublicUrl: params.validatePublicUrl,
      })
      if (resolved) {
        preview = resolved.preview
        cardUrl = resolved.canonicalUrl ?? cardUrl
      }
    }
    else if (videoLink?.provider === 'bilibili') {
      const resolved = await fetchBilibiliLinkPreview(videoLink, {
        fetchImpl: params.fetchImpl,
        validatePublicUrl: params.validatePublicUrl,
      })
      if (resolved) {
        preview = resolved.preview
        cardUrl = resolved.canonicalUrl ?? cardUrl
        thumbReferer = resolved.thumbReferer
      }
    }

    if (!preview) {
      try {
        const fetched = await safeFetchPublic({
          url: videoLink ? videoLink.canonicalUrl : url,
          accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
          maxBytes: MAX_HTML_BYTES,
          referer: videoLink?.provider === 'bilibili' ? BILIBILI_REFERER : undefined,
          fetchImpl: params.fetchImpl,
          validatePublicUrl: params.validatePublicUrl,
        })

        if (!fetched.contentType || fetched.contentType.includes('text/html') || fetched.contentType.includes('application/xhtml+xml')) {
          const html = new TextDecoder('utf-8', { fatal: false }).decode(fetched.bytes)
          const parsedHtml = parseLinkPreviewHtml(html, fetched.finalUrl)
          if (!videoLink) {
            const redirectedVideo = parseVideoLink(fetched.finalUrl)
            if (redirectedVideo) {
              videoLink = redirectedVideo
              cardUrl = redirectedVideo.canonicalUrl
            }
          }
          if (!(videoLink?.provider === 'bilibili' && isBilibiliErrorTitle(parsedHtml.title)))
            preview = parsedHtml
        }
      }
      catch {
        if (!videoLink)
          throw new Error('Link preview fetch failed')
      }
    }

    if (!preview || (!preview.title && !preview.description)) {
      if (videoLink) {
        await params.repo.upsertLinkPreview({ url, status: 'failed', fetchedAt: nowIso }).catch(() => {})
        return {
          linkCard: buildFallbackVideoLinkCard(videoLink),
          cacheHit: false,
        }
      }
      await params.repo.upsertLinkPreview({ url, status: 'empty', fetchedAt: nowIso })
      return { linkCard: undefined, cacheHit: false }
    }

    const thumb = preview.imageUrl
      ? await fetchAndCompressLinkThumb({
          imageUrl: preview.imageUrl,
          referer: thumbReferer,
          fetchImpl: params.fetchImpl,
          validatePublicUrl: params.validatePublicUrl,
        })
      : undefined

    await params.repo.upsertLinkPreview({
      url,
      title: preview.title ?? null,
      description: preview.description ?? null,
      thumbHash: thumb?.hash ?? null,
      thumbMime: thumb?.mimeType ?? null,
      thumbBytes: thumb?.bytes ?? null,
      status: 'ok',
      fetchedAt: nowIso,
    })

    return {
      linkCard: {
        url: cardUrl,
        ...(preview.title ? { title: preview.title } : {}),
        ...(preview.description ? { description: preview.description } : {}),
        ...(thumb ? { thumbHash: thumb.hash } : {}),
      },
      cacheHit: false,
    }
  }
  catch {
    await params.repo.upsertLinkPreview({ url, status: 'failed', fetchedAt: nowIso }).catch(() => {})
    if (videoLink) {
      return {
        linkCard: buildFallbackVideoLinkCard(videoLink),
        cacheHit: false,
      }
    }
    return { linkCard: undefined, cacheHit: false }
  }
}
