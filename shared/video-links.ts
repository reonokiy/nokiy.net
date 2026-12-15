export type VideoLinkProvider = 'youtube' | 'bilibili'

export interface ParsedYouTubeVideoLink {
  provider: 'youtube'
  providerLabel: 'YouTube'
  videoId: string
  canonicalUrl: string
  embedUrl: string
  startSeconds?: number
}

export interface ParsedBilibiliVideoLink {
  provider: 'bilibili'
  providerLabel: 'Bilibili'
  bvid?: string
  aid?: string
  page?: number
  canonicalUrl: string
  embedUrl: string
  startSeconds?: number
}

export type ParsedVideoLink = ParsedYouTubeVideoLink | ParsedBilibiliVideoLink

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
])

const BILIBILI_HOSTS = new Set([
  'bilibili.com',
  'www.bilibili.com',
  'm.bilibili.com',
  'b23.tv',
])

const YOUTUBE_ID_RE = /^[\w-]{11}$/
const BILIBILI_BVID_RE = /^BV[0-9A-Za-z]{10}$/
const BILIBILI_AID_RE = /^av(\d+)$/i

function parseTimestampSeconds(raw: string | null): number | undefined {
  if (!raw)
    return undefined
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed)
    return undefined
  if (/^\d+s?$/.test(trimmed)) {
    const secs = Number.parseInt(trimmed, 10)
    return Number.isFinite(secs) && secs > 0 ? secs : undefined
  }
  const hms = trimmed.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/)
  if (!hms)
    return undefined
  const hours = hms[1] ? Number.parseInt(hms[1], 10) : 0
  const mins = hms[2] ? Number.parseInt(hms[2], 10) : 0
  const secs = hms[3] ? Number.parseInt(hms[3], 10) : 0
  const total = hours * 3600 + mins * 60 + secs
  return total > 0 ? total : undefined
}

function parsePositiveInt(raw: string | null): number | undefined {
  if (!raw || !/^\d+$/.test(raw.trim()))
    return undefined
  const num = Number.parseInt(raw.trim(), 10)
  return Number.isFinite(num) && num > 0 ? num : undefined
}

export function formatVideoDuration(seconds?: number): string | undefined {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0)
    return undefined
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0)
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

export function parseVideoLink(rawUrl: string): ParsedVideoLink | null {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  }
  catch {
    return null
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    return null

  const host = parsed.hostname.toLowerCase()
  const segments = parsed.pathname.split('/').filter(Boolean)

  if (YOUTUBE_HOSTS.has(host)) {
    let videoId: string | null = null
    if (host === 'youtu.be') {
      videoId = segments[0] ?? null
    }
    else if (segments[0] === 'watch') {
      videoId = parsed.searchParams.get('v')
    }
    else if (segments[0] === 'shorts' || segments[0] === 'live' || segments[0] === 'embed') {
      videoId = segments[1] ?? null
    }

    if (!videoId || !YOUTUBE_ID_RE.test(videoId))
      return null

    const startSeconds = parseTimestampSeconds(parsed.searchParams.get('t') ?? parsed.searchParams.get('start'))
    const canonicalUrl = startSeconds
      ? `https://www.youtube.com/watch?v=${videoId}&t=${startSeconds}s`
      : `https://www.youtube.com/watch?v=${videoId}`
    const embedParams = new URLSearchParams({
      autoplay: '1',
      rel: '0',
    })
    if (startSeconds)
      embedParams.set('start', String(startSeconds))

    return {
      provider: 'youtube',
      providerLabel: 'YouTube',
      videoId,
      canonicalUrl,
      embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?${embedParams.toString()}`,
      ...(startSeconds ? { startSeconds } : {}),
    }
  }

  if (BILIBILI_HOSTS.has(host)) {
    let idSegment: string | undefined
    if (host === 'b23.tv') {
      idSegment = segments[0]
    }
    else if (segments[0] === 'video') {
      idSegment = segments[1]
    }

    if (!idSegment)
      return null

    let bvid: string | undefined
    let aid: string | undefined
    if (BILIBILI_BVID_RE.test(idSegment)) {
      bvid = idSegment
    }
    else {
      const aidMatch = idSegment.match(BILIBILI_AID_RE)
      if (aidMatch)
        aid = aidMatch[1]
    }

    if (!bvid && !aid)
      return null

    const page = parsePositiveInt(parsed.searchParams.get('p'))
    const startSeconds = parseTimestampSeconds(parsed.searchParams.get('t'))
    const canonicalBase = `https://www.bilibili.com/video/${bvid ?? `av${aid}`}`
    const canonicalUrl = page && page > 1 ? `${canonicalBase}?p=${page}` : canonicalBase
    const embedParams = new URLSearchParams()
    if (bvid)
      embedParams.set('bvid', bvid)
    else if (aid)
      embedParams.set('aid', aid)
    if (page && page > 1)
      embedParams.set('page', String(page))
    embedParams.set('high_quality', '1')
    embedParams.set('danmaku', '0')
    embedParams.set('autoplay', '1')
    if (startSeconds)
      embedParams.set('t', String(startSeconds))

    return {
      provider: 'bilibili',
      providerLabel: 'Bilibili',
      ...(bvid ? { bvid } : {}),
      ...(aid ? { aid } : {}),
      ...(page ? { page } : {}),
      canonicalUrl,
      embedUrl: `https://player.bilibili.com/player.html?${embedParams.toString()}`,
      ...(startSeconds ? { startSeconds } : {}),
    }
  }

  return null
}

export function isBilibiliShortUrl(rawUrl: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  }
  catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    return false
  if (parsed.hostname.toLowerCase() !== 'b23.tv')
    return false
  const firstSegment = parsed.pathname.split('/').filter(Boolean)[0]
  if (!firstSegment)
    return false
  return !BILIBILI_BVID_RE.test(firstSegment) && !BILIBILI_AID_RE.test(firstSegment)
}
