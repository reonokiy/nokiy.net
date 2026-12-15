import type { MarkdownIt as MarkdownItInstance, Token } from 'markdown-it'
import { parseVideoLink } from '../../../shared/atproto'
import { sanitizeExternalUrl } from '../security'

export type RichLinkProviderId = 'github' | 'arxiv' | 'hackernews' | 'youtube' | 'bilibili'

export interface ParsedRichLink {
  provider: RichLinkProviderId
  canonicalKey: string
  url: string
  /** Concise fallback label available synchronously without network */
  fallbackLabel: string
  /** Optional secondary compact metadata (e.g. "#42", "v1.2.0", "a1b2c3d") */
  fallbackMeta?: string
  /** Optional async metadata resolver for paper/issue/PR titles */
  fetchMetadata?: (fetchImpl: typeof fetch) => Promise<{ label: string, meta?: string, tooltip?: string } | null>
}

export interface ResolvedRichLink {
  provider: RichLinkProviderId
  url: string
  label: string
  meta?: string
  tooltip: string
}

export interface RichLinkProvider {
  id: RichLinkProviderId
  match: (parsedUrl: URL, rawUrl: string) => ParsedRichLink | null
}

const FETCH_TIMEOUT_MS = 4500
const MAX_CACHE_ENTRIES = 500
const SUCCESS_TTL_MS = 6 * 60 * 60 * 1000
const FAILURE_TTL_MS = 5 * 60 * 1000
const MAX_TITLE_LENGTH = 120
const MAX_CONCURRENCY = 4

// Official brand SVG icons:
// - GitHub: Remix Icon (github-fill, monochrome adapts to light/dark theme)
// - arXiv: Official two-tone logomark extracted from https://static.arxiv.org/static/design-system/latest/logos/arxiv-logo.svg
// - Hacker News: Official orange/white Y mark from https://news.ycombinator.com/y18.svg
const PROVIDER_ICON_SVG: Record<RichLinkProviderId, string> = {
  github: '<svg class="smart-link-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12.001 2c-5.525 0-10 4.475-10 10a9.99 9.99 0 0 0 6.837 9.488c.5.087.688-.213.688-.476c0-.237-.013-1.024-.013-1.862c-2.512.463-3.162-.612-3.362-1.175c-.113-.288-.6-1.175-1.025-1.413c-.35-.187-.85-.65-.013-.662c.788-.013 1.35.725 1.538 1.025c.9 1.512 2.337 1.087 2.912.825c.088-.65.35-1.087.638-1.337c-2.225-.25-4.55-1.113-4.55-4.938c0-1.088.387-1.987 1.025-2.687c-.1-.25-.45-1.275.1-2.65c0 0 .837-.263 2.75 1.024a9.3 9.3 0 0 1 2.5-.337c.85 0 1.7.112 2.5.337c1.913-1.3 2.75-1.024 2.75-1.024c.55 1.375.2 2.4.1 2.65c.637.7 1.025 1.587 1.025 2.687c0 3.838-2.337 4.688-4.562 4.938c.362.312.675.912.675 1.85c0 1.337-.013 2.412-.013 2.75c0 .262.188.574.688.474A10.02 10.02 0 0 0 22 12c0-5.525-4.475-10-10-10"/></svg>',
  arxiv: '<svg class="smart-link-icon" viewBox="72.8 0 111.12 111.12" aria-hidden="true"><path fill="#aa142d" d="M127.98,55.61l-32.74,38.85c-1.29,1.37-2.08,3.78-1.36,5.5.75,1.8,2.46,2.91,4.4,2.91,1.09,0,1.99-.38,3.16-1.56l40.19-42.71c1.6-1.69,1.62-4.33.04-6.04l-13.68,3.05Z"/><path fill="#7c7469" d="M127.98,55.61l31.19-38.27c1.49-1.99,2.2-3.03,1.49-4.72-.74-1.77-2.59-3.16-4.48-3.16h0c-1.06,0-1.72.09-3.01,1.11l-38.63,41.76c-1.72,1.84-1.71,4.7.02,6.53l47.79,51.07c1.02,1.05,2.05,1.19,3.14,1.19,1.93,0,3.19-1.14,4.03-2.82.72-1.73-.08-3.44-1.4-5.23l-40.12-47.46Z"/><path fill="#aa142d" d="M141.67,52.56L95,2.13S93.29.04,91.48,0s-3.6,1.02-4.34,2.79c-.7,1.69-.2,2.88,1.35,5.1l40.09,48.42Z"/></svg>',
  hackernews: '<svg class="smart-link-icon" viewBox="4 4 188 188" aria-hidden="true"><rect x="4" y="4" width="188" height="188" rx="24" fill="#f60"/><path fill="#fff" d="M73.25 45.01 96 92.4l22.75-47.39h19.56L103.99 109.5v41.49H88.01V109.5L53.69 45.01z"/></svg>',
  youtube: '<svg class="smart-link-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="#ff0000" d="M21.582 6.186a2.506 2.506 0 0 0-1.768-1.768C18.254 4 12 4 12 4s-6.254 0-7.814.418c-.86.23-1.538.908-1.768 1.768C2 7.746 2 12 2 12s0 4.254.418 5.814c.23.86.908 1.538 1.768 1.768C5.746 20 12 20 12 20s6.254 0 7.814-.418a2.506 2.506 0 0 0 1.768-1.768C22 16.254 22 12 22 12s0-4.254-.418-5.814Z"/><path fill="#fff" d="M10 15.464V8.536L16 12l-6 3.464Z"/></svg>',
  bilibili: '<svg class="smart-link-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="#00a1d6" d="M18.223 3.086a1.25 1.25 0 0 1 0 1.768L17.08 5.996h1.17A3.75 3.75 0 0 1 22 9.747v7.5a3.75 3.75 0 0 1-3.75 3.75H5.75A3.75 3.75 0 0 1 2 17.247v-7.5a3.75 3.75 0 0 1 3.75-3.75h1.166L5.775 4.855a1.25 1.25 0 1 1 1.767-1.768l2.652 2.652c.079.079.145.165.198.257h3.213c.053-.092.12-.18.199-.258l2.651-2.652a1.25 1.25 0 0 1 1.768 0ZM8.5 11.747a1.25 1.25 0 0 0-1.25 1.25v1.25a1.25 1.25 0 1 0 2.5 0v-1.25a1.25 1.25 0 0 0-1.25-1.25Zm7 0a1.25 1.25 0 0 0-1.25 1.25v1.25a1.25 1.25 0 1 0 2.5 0v-1.25a1.25 1.25 0 0 0-1.25-1.25Z"/></svg>',
}

const GITHUB_RESERVED_OWNERS = new Set([
  'about',
  'account',
  'apps',
  'codespaces',
  'collections',
  'contact',
  'copilot',
  'customer-stories',
  'enterprise',
  'events',
  'explore',
  'features',
  'gist',
  'issues',
  'join',
  'login',
  'logout',
  'marketplace',
  'new',
  'notifications',
  'orgs',
  'organizations',
  'pricing',
  'pulls',
  'readme',
  'search',
  'security',
  'sessions',
  'settings',
  'signup',
  'site',
  'solutions',
  'sponsors',
  'stars',
  'team',
  'topics',
  'trending',
  'users',
  'watching',
])

const ARXIV_HOSTS = new Set([
  'arxiv.org',
  'www.arxiv.org',
  'export.arxiv.org',
  'ar5iv.labs.arxiv.org',
  'alphaxiv.org',
  'www.alphaxiv.org',
])

interface CacheEntry {
  value: { label: string, meta?: string, tooltip?: string } | null
  expiresAt: number
}

const metadataCache = new Map<string, CacheEntry>()

function getCachedMetadata(key: string): CacheEntry | undefined {
  const entry = metadataCache.get(key)
  if (!entry)
    return undefined
  if (Date.now() > entry.expiresAt) {
    metadataCache.delete(key)
    return undefined
  }
  return entry
}

function setCachedMetadata(key: string, value: { label: string, meta?: string, tooltip?: string } | null): void {
  if (metadataCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = metadataCache.keys().next().value
    if (firstKey)
      metadataCache.delete(firstKey)
  }
  metadataCache.set(key, {
    value,
    expiresAt: Date.now() + (value ? SUCCESS_TTL_MS : FAILURE_TTL_MS),
  })
}

export function clearRichLinkMetadataCache(): void {
  metadataCache.clear()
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

function cleanTitle(raw: string | undefined, maxLength = MAX_TITLE_LENGTH): string | undefined {
  if (!raw)
    return undefined
  const normalized = decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim()
  if (!normalized)
    return undefined
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength - 1).trimEnd()}…` : normalized
}

async function readTextLimited(res: Response, maxBytes = 128 * 1024): Promise<string> {
  if (!res.body)
    return (await res.text()).slice(0, maxBytes)
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read()
      if (done || !value)
        break
      const remaining = maxBytes - total
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining))
        total += remaining
        break
      }
      chunks.push(value)
      total += value.byteLength
    }
  }
  finally {
    try {
      await reader.cancel()
    }
    catch {}
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

async function fetchArxivPaperTitle(arxivId: string, fetchImpl: typeof fetch): Promise<string | undefined> {
  // Primary: CDN-cached abs page has <meta name="citation_title" content="...">
  try {
    const absRes = await fetchImpl(`https://arxiv.org/abs/${encodeURIComponent(arxivId)}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; NokiyBot/1.0; +https://nokiy.net)',
        'Accept': 'text/html',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    if (absRes.ok) {
      const html = await readTextLimited(absRes, 64 * 1024)
      const metaMatch = html.match(/<meta\s[^>]*name=["']citation_title["'][^>]*content=["']([^"']+)["']/i)
        || html.match(/<meta\s[^>]*content=["']([^"']+)["'][^>]*name=["']citation_title["']/i)
      const title = cleanTitle(metaMatch?.[1])
      if (title)
        return title
    }
  }
  catch {
    // Fall through to Atom API fallback
  }

  // Fallback: Official arXiv Atom query API
  try {
    const apiRes = await fetchImpl(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`, {
      headers: { 'User-Agent': 'nokiy.net/1.0' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    if (apiRes.ok) {
      const xml = await readTextLimited(apiRes, 32 * 1024)
      const entryTitle = xml.match(/<entry>[\s\S]*?<title>([\s\S]*?)<\/title>/i)?.[1]
      const title = cleanTitle(entryTitle)
      if (title && title.toLowerCase() !== 'error')
        return title
    }
  }
  catch {}

  return undefined
}

async function fetchGitHubItemTitle(
  owner: string,
  repo: string,
  kind: 'issues' | 'pull' | 'discussions',
  num: string,
  fetchImpl: typeof fetch,
): Promise<string | undefined> {
  // Primary for issues & PRs: GitHub REST API (works for both issues and pull requests)
  if (kind === 'issues' || kind === 'pull') {
    try {
      const headers: Record<string, string> = {
        'User-Agent': 'nokiy.net/1.0',
        'Accept': 'application/vnd.github+json',
      }
      const token = typeof process !== 'undefined' ? process.env.GITHUB_TOKEN?.trim() : ''
      if (token)
        headers.Authorization = `Bearer ${token}`
      const apiRes = await fetchImpl(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${encodeURIComponent(num)}`,
        {
          headers,
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        },
      )
      if (apiRes.ok) {
        const data = await apiRes.json() as { title?: unknown }
        if (typeof data.title === 'string') {
          const title = cleanTitle(data.title, 90)
          if (title)
            return title
        }
      }
    }
    catch {
      // Fall back to HTML og:title
    }
  }

  // Fallback (and primary for Discussions): HTML og:title
  try {
    const pageUrl = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${kind}/${encodeURIComponent(num)}`
    const res = await fetchImpl(pageUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; NokiyBot/1.0; +https://nokiy.net)',
        'Accept': 'text/html',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    if (res.ok) {
      const html = await readTextLimited(res, 64 * 1024)
      const ogTitle = html.match(/<meta\s[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i)?.[1]
        || html.match(/<meta\s[^>]*content=["']([^"']+)["'][^>]*property=["']og:title["']/i)?.[1]
      if (ogTitle) {
        const stripped = decodeHtmlEntities(ogTitle)
          .replace(/\s*·\s*(?:Issue|Pull Request|Discussion)\s+#\d+\s*·\s*[^\s·]+$/i, '')
          .replace(/\s*by\s+[^\s·]+\s*·\s*Pull Request\s+#\d+\s*·\s*[^\s·]+$/i, '')
          .trim()
        const title = cleanTitle(stripped, 90)
        if (title && title.toLowerCase() !== `${owner}/${repo}`.toLowerCase())
          return title
      }
    }
  }
  catch {}

  return undefined
}

const githubProvider: RichLinkProvider = {
  id: 'github',
  match(parsedUrl, rawUrl) {
    const host = parsedUrl.hostname.toLowerCase()
    if (host !== 'github.com' && host !== 'www.github.com')
      return null

    const segments = parsedUrl.pathname.split('/').filter(Boolean).map((seg) => {
      try {
        return decodeURIComponent(seg)
      }
      catch {
        return seg
      }
    })
    if (segments.length === 0)
      return null

    const owner = segments[0]!
    if (GITHUB_RESERVED_OWNERS.has(owner.toLowerCase()) || !/^[\w.-]{1,64}$/.test(owner))
      return null

    // User / Org profile: github.com/:owner
    if (segments.length === 1) {
      return {
        provider: 'github',
        canonicalKey: `gh:user:${owner.toLowerCase()}`,
        url: rawUrl,
        fallbackLabel: `@${owner}`,
      }
    }

    const repo = segments[1]!.replace(/\.git$/i, '')
    if (!repo || !/^[\w.-]{1,100}$/.test(repo))
      return null

    const slug = `${owner}/${repo}`
    const section = segments[2]?.toLowerCase()
    const target = segments[3]

    // Issue, PR, or Discussion: github.com/:owner/:repo/(issues|pull|discussions)/:num
    if ((section === 'issues' || section === 'pull' || section === 'discussions') && target && /^\d+$/.test(target)) {
      const refLabel = `${slug}#${target}`
      return {
        provider: 'github',
        canonicalKey: `gh:${section}:${owner.toLowerCase()}/${repo.toLowerCase()}#${target}`,
        url: rawUrl,
        fallbackLabel: refLabel,
        fetchMetadata: async (fetchImpl) => {
          const title = await fetchGitHubItemTitle(owner, repo, section, target, fetchImpl)
          if (!title)
            return null
          return {
            label: title,
            meta: refLabel,
            tooltip: `${refLabel} — ${title}`,
          }
        },
      }
    }

    // Release tag: github.com/:owner/:repo/releases/tag/:tag
    if (section === 'releases' && target?.toLowerCase() === 'tag' && segments[4]) {
      const tag = segments.slice(4).join('/')
      return {
        provider: 'github',
        canonicalKey: `gh:release:${owner.toLowerCase()}/${repo.toLowerCase()}@${tag}`,
        url: rawUrl,
        fallbackLabel: slug,
        fallbackMeta: tag,
      }
    }

    // Commit: github.com/:owner/:repo/commit/:sha
    if (section === 'commit' && target && /^[0-9a-f]{7,40}$/i.test(target)) {
      return {
        provider: 'github',
        canonicalKey: `gh:commit:${owner.toLowerCase()}/${repo.toLowerCase()}@${target.slice(0, 7).toLowerCase()}`,
        url: rawUrl,
        fallbackLabel: slug,
        fallbackMeta: target.slice(0, 7),
      }
    }

    // File / folder path: github.com/:owner/:repo/(blob|tree)/:ref/:path...
    if ((section === 'blob' || section === 'tree') && segments.length >= 5) {
      const filePath = segments.slice(4)
      const tail = filePath.length <= 2 ? filePath.join('/') : `…/${filePath.slice(-2).join('/')}`
      return {
        provider: 'github',
        canonicalKey: `gh:path:${owner.toLowerCase()}/${repo.toLowerCase()}/${filePath.join('/')}`,
        url: rawUrl,
        fallbackLabel: slug,
        fallbackMeta: tail,
      }
    }

    // Repository root (or branch tree root / overview tab)
    if (!section || (section === 'tree' && segments.length === 4)) {
      return {
        provider: 'github',
        canonicalKey: `gh:repo:${owner.toLowerCase()}/${repo.toLowerCase()}`,
        url: rawUrl,
        fallbackLabel: slug,
      }
    }

    // Other repo subpages (e.g. /releases, /actions, /wiki)
    return {
      provider: 'github',
      canonicalKey: `gh:sub:${owner.toLowerCase()}/${repo.toLowerCase()}/${section}`,
      url: rawUrl,
      fallbackLabel: slug,
      fallbackMeta: section,
    }
  },
}

function extractArxivId(pathname: string): string | null {
  const cleanPath = pathname.replace(/\/+$/, '')
  // Modern arXiv ID: /abs/2612.13385, /pdf/2612.13385v2.pdf, /html/2609.37725v1
  const modern = cleanPath.match(/^\/(?:abs|pdf|html|src|e-print)\/(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?$/i)
  if (modern?.[1])
    return modern[1]
  // Legacy arXiv ID: /abs/hep-th/9901001, /pdf/cs/0112017.pdf
  const legacy = cleanPath.match(/^\/(?:abs|pdf|html|src|e-print)\/([a-z-]+(?:\.[a-z-]+)?\/\d{7})(?:v\d+)?(?:\.pdf)?$/i)
  if (legacy?.[1])
    return legacy[1]
  return null
}

const arxivProvider: RichLinkProvider = {
  id: 'arxiv',
  match(parsedUrl, rawUrl) {
    const host = parsedUrl.hostname.toLowerCase()
    if (!ARXIV_HOSTS.has(host))
      return null

    const arxivId = extractArxivId(parsedUrl.pathname)
    if (!arxivId)
      return null

    return {
      provider: 'arxiv',
      canonicalKey: `arxiv:${arxivId.toLowerCase()}`,
      url: rawUrl,
      fallbackLabel: `arXiv:${arxivId}`,
      fetchMetadata: async (fetchImpl) => {
        const title = await fetchArxivPaperTitle(arxivId, fetchImpl)
        if (!title)
          return null
        return {
          label: title,
          tooltip: `arXiv:${arxivId} — ${title}`,
        }
      },
    }
  },
}

async function fetchHackerNewsItemTitle(
  itemId: string,
  fetchImpl: typeof fetch,
): Promise<string | undefined> {
  try {
    const apiRes = await fetchImpl(
      `https://hacker-news.firebaseio.com/v0/item/${encodeURIComponent(itemId)}.json`,
      {
        headers: {
          'User-Agent': 'nokiy.net/1.0',
          'Accept': 'application/json',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    )
    if (apiRes.ok) {
      const data = await apiRes.json() as { title?: unknown, by?: unknown, type?: unknown } | null
      if (data && typeof data.title === 'string') {
        const title = cleanTitle(data.title)
        if (title)
          return title
      }
      if (data && data.type === 'comment' && typeof data.by === 'string' && data.by.trim())
        return `Comment by ${data.by.trim()}`
    }
  }
  catch {
    // Fall back to HTML title
  }

  try {
    const htmlRes = await fetchImpl(
      `https://news.ycombinator.com/item?id=${encodeURIComponent(itemId)}`,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; NokiyBot/1.0; +https://nokiy.net)',
          'Accept': 'text/html',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    )
    if (htmlRes.ok) {
      const html = await readTextLimited(htmlRes, 32 * 1024)
      const rawTitle = html.match(/<title>([^<]+)<\/title>/i)?.[1]
      if (rawTitle) {
        const stripped = decodeHtmlEntities(rawTitle).replace(/\s*\|\s*Hacker News\s*$/i, '').trim()
        const title = cleanTitle(stripped)
        if (title && title.toLowerCase() !== 'hacker news')
          return title
      }
    }
  }
  catch {}

  return undefined
}

const hackerNewsProvider: RichLinkProvider = {
  id: 'hackernews',
  match(parsedUrl, rawUrl) {
    const host = parsedUrl.hostname.toLowerCase()
    if (host !== 'news.ycombinator.com')
      return null

    const path = parsedUrl.pathname.replace(/\/+$/, '')
    const idParam = parsedUrl.searchParams.get('id')?.trim() || ''

    if (path === '/item' && /^\d{1,12}$/.test(idParam)) {
      return {
        provider: 'hackernews',
        canonicalKey: `hn:item:${idParam}`,
        url: rawUrl,
        fallbackLabel: `HN #${idParam}`,
        fetchMetadata: async (fetchImpl) => {
          const title = await fetchHackerNewsItemTitle(idParam, fetchImpl)
          if (!title)
            return null
          return {
            label: title,
            tooltip: `Hacker News #${idParam} — ${title}`,
          }
        },
      }
    }

    if (path === '/user' && /^[\w.-]{1,64}$/.test(idParam)) {
      return {
        provider: 'hackernews',
        canonicalKey: `hn:user:${idParam.toLowerCase()}`,
        url: rawUrl,
        fallbackLabel: idParam,
      }
    }

    return null
  },
}

function cleanVideoSmartLabel(raw: string, maxUnits = 44): string | undefined {
  const cleaned = cleanTitle(raw)
  if (!cleaned)
    return undefined
  let units = 0
  let result = ''
  for (const ch of cleaned) {
    const charUnits = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) ? 2 : 1
    if (units + charUnits > maxUnits)
      return `${result.trimEnd()}…`
    units += charUnits
    result += ch
  }
  return result
}

const youtubeProvider: RichLinkProvider = {
  id: 'youtube',
  match(_parsedUrl, rawUrl) {
    const video = parseVideoLink(rawUrl)
    if (!video || video.provider !== 'youtube')
      return null

    return {
      provider: 'youtube',
      canonicalKey: `youtube:${video.videoId}`,
      url: video.canonicalUrl,
      fallbackLabel: video.videoId,
      fallbackMeta: 'YouTube',
      async fetchMetadata(fetchImpl) {
        const endpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${video.videoId}`)}&format=json`
        const res = await fetchImpl(endpoint, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        })
        if (!res.ok)
          return null
        const data = await res.json() as { title?: unknown, author_name?: unknown }
        const fullTitle = typeof data.title === 'string' ? cleanTitle(data.title) : undefined
        const label = fullTitle ? cleanVideoSmartLabel(fullTitle) : undefined
        if (!fullTitle || !label)
          return null
        const author = typeof data.author_name === 'string' ? cleanTitle(data.author_name, 30) : undefined
        return {
          label,
          ...(author ? { meta: author } : {}),
          tooltip: author ? `${fullTitle} · ${author}` : fullTitle,
        }
      },
    }
  },
}

const bilibiliProvider: RichLinkProvider = {
  id: 'bilibili',
  match(_parsedUrl, rawUrl) {
    const video = parseVideoLink(rawUrl)
    if (!video || video.provider !== 'bilibili')
      return null

    const idLabel = video.bvid ?? (video.aid ? `av${video.aid}` : '')
    if (!idLabel)
      return null

    return {
      provider: 'bilibili',
      canonicalKey: `bilibili:${idLabel}`,
      url: video.canonicalUrl,
      fallbackLabel: idLabel,
      async fetchMetadata(fetchImpl) {
        const res = await fetchImpl(
          `https://www.vxbilibili.com/oembed/video?id=${encodeURIComponent(idLabel)}&lang=zh-cn`,
          {
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          },
        )
        if (!res.ok)
          return null
        const payload = await res.json() as { title?: unknown, author_name?: unknown }
        const fullTitle = typeof payload.title === 'string' ? cleanTitle(payload.title) : undefined
        const label = fullTitle ? cleanVideoSmartLabel(fullTitle) : undefined
        if (!fullTitle || !label)
          return null
        const author = typeof payload.author_name === 'string'
          ? cleanTitle(payload.author_name, 30)
          : undefined
        return {
          label,
          meta: idLabel,
          tooltip: author ? `${fullTitle} · ${author}` : `${fullTitle} · ${idLabel}`,
        }
      },
    }
  },
}

export const DEFAULT_RICH_LINK_PROVIDERS: readonly RichLinkProvider[] = [
  githubProvider,
  arxivProvider,
  hackerNewsProvider,
  youtubeProvider,
  bilibiliProvider,
]

export function matchRichLink(
  rawUrl: string,
  providers: readonly RichLinkProvider[] = DEFAULT_RICH_LINK_PROVIDERS,
): ParsedRichLink | null {
  const safe = sanitizeExternalUrl(rawUrl)
  if (!safe)
    return null
  try {
    const parsedUrl = new URL(safe)
    for (const provider of providers) {
      const matched = provider.match(parsedUrl, safe)
      if (matched)
        return matched
    }
  }
  catch {
    return null
  }
  return null
}

function normalizeUrlForComparison(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/+$/, '')
    .toLowerCase()
}

function isBareUrlLinkText(linkText: string, href: string): boolean {
  const text = linkText.trim()
  if (!text)
    return false
  const normHref = normalizeUrlForComparison(href)
  const normText = normalizeUrlForComparison(text)
  if (normText === normHref)
    return true
  // Also match when Telegram/Markdown truncated display URL with trailing "…"
  if (text.endsWith('…') || text.endsWith('...')) {
    const prefix = normalizeUrlForComparison(text.replace(/(?:…|\.{3})$/, ''))
    if (prefix.length >= 12 && normHref.startsWith(prefix))
      return true
  }
  return false
}

async function resolveParsedLink(
  parsed: ParsedRichLink,
  options: { fetchMetadata?: boolean, fetchImpl?: typeof fetch },
): Promise<ResolvedRichLink> {
  const fallback: ResolvedRichLink = {
    provider: parsed.provider,
    url: parsed.url,
    label: parsed.fallbackLabel,
    ...(parsed.fallbackMeta ? { meta: parsed.fallbackMeta } : {}),
    tooltip: parsed.fallbackMeta ? `${parsed.fallbackLabel} · ${parsed.fallbackMeta}` : parsed.url,
  }

  if (!options.fetchMetadata || !parsed.fetchMetadata)
    return fallback

  const useCache = !options.fetchImpl
  if (useCache) {
    const cached = getCachedMetadata(parsed.canonicalKey)
    if (cached) {
      if (!cached.value)
        return fallback
      return {
        provider: parsed.provider,
        url: parsed.url,
        label: cached.value.label,
        ...(cached.value.meta ? { meta: cached.value.meta } : {}),
        tooltip: cached.value.tooltip || cached.value.label,
      }
    }
  }

  const fetched = await parsed.fetchMetadata(options.fetchImpl ?? fetch).catch(() => null)
  if (useCache)
    setCachedMetadata(parsed.canonicalKey, fetched)

  if (!fetched)
    return fallback

  return {
    provider: parsed.provider,
    url: parsed.url,
    label: fetched.label,
    ...(fetched.meta ? { meta: fetched.meta } : {}),
    tooltip: fetched.tooltip || fetched.label,
  }
}

export interface ApplyRichLinksOptions {
  fetchMetadata?: boolean
  fetchImpl?: typeof fetch
  providers?: readonly RichLinkProvider[]
}

interface PendingLinkReplacement {
  inlineToken: Token
  openIdx: number
  closeIdx: number
  parsed: ParsedRichLink
}

export function registerRichLinkRenderRules(md: MarkdownItInstance): void {
  md.renderer.rules.rich_link_icon = (tokens, idx) => {
    const provider = tokens[idx]?.meta?.provider as RichLinkProviderId | undefined
    return (provider && PROVIDER_ICON_SVG[provider]) || ''
  }
}

/**
 * Enrich bare GitHub / arXiv (and future registered site) links inside parsed markdown-it tokens.
 * Leaves custom prose anchor labels untouched and HTML-escapes all fetched titles via text tokens.
 */
export async function applyRichLinksToTokens(
  md: MarkdownItInstance,
  tokens: Token[],
  options: ApplyRichLinksOptions = {},
): Promise<Map<string, ResolvedRichLink>> {
  registerRichLinkRenderRules(md)

  const pending: PendingLinkReplacement[] = []
  const uniqueParsed = new Map<string, ParsedRichLink>()

  function collect(list: Token[]) {
    for (const token of list) {
      if (token.type === 'inline' && token.children?.length) {
        const children = token.children
        for (let i = 0; i < children.length; i++) {
          const open = children[i]!
          if (open.type !== 'link_open')
            continue
          const rawHref = open.attrGet('href')
          const href = typeof rawHref === 'string' ? rawHref : ''
          if (!href)
            continue

          let closeIdx = -1
          let onlyPlainText = true
          let visibleText = ''
          for (let j = i + 1; j < children.length; j++) {
            const child = children[j]!
            if (child.type === 'link_close') {
              closeIdx = j
              break
            }
            if (child.type === 'text') {
              visibleText += child.content
            }
            else {
              onlyPlainText = false
            }
          }

          if (closeIdx < 0 || !onlyPlainText)
            continue
          if (!isBareUrlLinkText(visibleText, href))
            continue

          const parsed = matchRichLink(href, options.providers)
          if (!parsed)
            continue

          pending.push({ inlineToken: token, openIdx: i, closeIdx, parsed })
          if (!uniqueParsed.has(parsed.canonicalKey))
            uniqueParsed.set(parsed.canonicalKey, parsed)
          i = closeIdx
        }
      }
      else if (token.children?.length) {
        collect(token.children)
      }
    }
  }

  collect(tokens)
  const resolvedByUrl = new Map<string, ResolvedRichLink>()
  if (pending.length === 0)
    return resolvedByUrl

  const resolvedByKey = new Map<string, ResolvedRichLink>()
  const entries = [...uniqueParsed.entries()]
  for (let i = 0; i < entries.length; i += MAX_CONCURRENCY) {
    const batch = entries.slice(i, i + MAX_CONCURRENCY)
    await Promise.all(batch.map(async ([key, parsed]) => {
      const resolved = await resolveParsedLink(parsed, options)
      resolvedByKey.set(key, resolved)
    }))
  }

  // Group replacements by inlineToken and apply in reverse index order so indices stay valid
  const byInline = new Map<Token, PendingLinkReplacement[]>()
  for (const item of pending) {
    const group = byInline.get(item.inlineToken) ?? []
    group.push(item)
    byInline.set(item.inlineToken, group)
  }

  const StateToken = tokens[0]?.constructor as typeof Token | undefined

  for (const [inlineToken, group] of byInline) {
    const children = inlineToken.children
    if (!children || !StateToken)
      continue

    group.sort((a, b) => b.openIdx - a.openIdx)
    for (const item of group) {
      const resolved = resolvedByKey.get(item.parsed.canonicalKey)
      if (!resolved)
        continue

      const open = children[item.openIdx]!
      if (resolved.url)
        open.attrSet('href', resolved.url)
      const existingClass = open.attrGet('class')
      const nextClass = [existingClass, 'smart-link', `smart-link--${resolved.provider}`]
        .filter(Boolean)
        .join(' ')
      open.attrSet('class', nextClass)
      open.attrSet('title', resolved.tooltip)

      const iconToken = new StateToken('rich_link_icon', '', 0)
      iconToken.meta = { provider: resolved.provider }

      const labelOpen = new StateToken('rich_link_label_open', 'span', 1)
      labelOpen.attrSet('class', 'smart-link-label')
      const labelText = new StateToken('text', '', 0)
      labelText.content = resolved.label
      const labelClose = new StateToken('rich_link_label_close', 'span', -1)

      const innerTokens: Token[] = [iconToken, labelOpen, labelText, labelClose]

      if (resolved.meta) {
        const metaOpen = new StateToken('rich_link_meta_open', 'span', 1)
        metaOpen.attrSet('class', 'smart-link-meta')
        const metaText = new StateToken('text', '', 0)
        metaText.content = resolved.meta
        const metaClose = new StateToken('rich_link_meta_close', 'span', -1)
        innerTokens.push(metaOpen, metaText, metaClose)
      }

      children.splice(item.openIdx + 1, item.closeIdx - item.openIdx - 1, ...innerTokens)
      const resolvedHref = open.attrGet('href')
      resolvedByUrl.set(typeof resolvedHref === 'string' && resolvedHref ? resolvedHref : item.parsed.url, resolved)
    }
  }

  return resolvedByUrl
}

/** Replace bare GitHub / arXiv URLs in plain text excerpts with their concise resolved labels. */
export function applyRichLinksToExcerpt(
  markdown: string,
  resolvedByUrl: ReadonlyMap<string, ResolvedRichLink>,
): string {
  if (!resolvedByUrl.size)
    return markdown
  let output = markdown
  for (const [href, resolved] of resolvedByUrl) {
    const compact = resolved.meta ? `${resolved.label} (${resolved.meta})` : resolved.label
    output = output.split(href).join(compact)
  }
  return output
}
