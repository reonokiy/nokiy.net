/* global caches, self */
/* eslint-disable no-restricted-globals */

const CACHE_NAMES = {
  static: 'nokiy-static-v2',
  media: 'nokiy-media-v1',
  api: 'nokiy-api-v1',
  pages: 'nokiy-pages-v1',
}

const VALID_CACHE_NAMES = new Set(Object.values(CACHE_NAMES))
const MEDIA_CACHE_MAX_ENTRIES = 150
const PAGE_NETWORK_TIMEOUT_MS = 3000

const BYPASS_PATH_PREFIXES = [
  '/admin',
  '/oauth',
  '/api/auth',
  '/api/admin',
  '/api/comments',
  '/api/altcha',
  '/api/sync',
  '/api/integrations',
  '/api/health',
  '/api/photos/manage',
]

const PUBLIC_API_PREFIXES = [
  '/api/timeline',
  '/api/posts',
  '/api/notes',
  '/api/photos',
  '/api/config',
]

const PUBLIC_PAGE_PREFIXES = [
  '/posts',
  '/notes',
  '/photos',
]

let mediaAccessSeq = 0
const mediaAccessOrder = new Map()

function matchesPathPrefix(pathname, rawPrefix) {
  if (typeof rawPrefix !== 'string' || !rawPrefix)
    return false
  const prefix = rawPrefix.length > 1 && rawPrefix.endsWith('/')
    ? rawPrefix.slice(0, -1)
    : rawPrefix
  if (prefix === '/')
    return pathname === '/'
  return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

function shouldBypassRequest(request, url, origin) {
  if (!request || !url)
    return true
  if (request.method !== 'GET')
    return true
  if (request.headers && typeof request.headers.has === 'function' && request.headers.has('range'))
    return true
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    return true
  if (url.origin !== origin)
    return true

  const lowerPath = url.pathname.toLowerCase()
  if (lowerPath === '/sw.js')
    return true
  return BYPASS_PATH_PREFIXES.some(prefix => matchesPathPrefix(lowerPath, prefix))
}

function isStaticAssetPath(pathname) {
  return (
    pathname.startsWith('/_nuxt/')
    || pathname.startsWith('/assets/fonts/')
    || pathname.startsWith('/favicon.')
    || pathname.startsWith('/logo')
    || pathname === '/og-icon.png'
    || pathname === '/manifest.webmanifest'
  )
}

function isMediaBlobPath(pathname) {
  return (
    pathname.startsWith('/api/blob/')
    || pathname.startsWith('/api/link-preview/thumb/')
  )
}

function isPublicApiPath(pathname) {
  return PUBLIC_API_PREFIXES.some(prefix => matchesPathPrefix(pathname, prefix))
}

function isPublicPagePath(pathname) {
  if (pathname === '/')
    return true
  return PUBLIC_PAGE_PREFIXES.some(prefix => matchesPathPrefix(pathname, prefix))
}

function classifyRequest(request, origin = self.location.origin) {
  let url
  try {
    url = new URL(request.url, origin)
  }
  catch {
    return null
  }

  if (shouldBypassRequest(request, url, origin))
    return null

  const { pathname } = url

  if (request.mode === 'navigate') {
    if (isPublicPagePath(pathname))
      return { strategy: 'page', cacheName: CACHE_NAMES.pages }
    return null
  }

  if (isStaticAssetPath(pathname))
    return { strategy: 'static', cacheName: CACHE_NAMES.static }

  if (isMediaBlobPath(pathname))
    return { strategy: 'media', cacheName: CACHE_NAMES.media }

  if (isPublicApiPath(pathname))
    return { strategy: 'api', cacheName: CACHE_NAMES.api }

  return null
}

function hasPrivateOrNoStoreCacheControl(response) {
  const cacheControl = (response.headers.get('cache-control') || '').toLowerCase()
  return cacheControl.includes('no-store') || cacheControl.includes('private')
}

function isCacheableBasicResponse(response) {
  return Boolean(
    response
    && response.ok
    && response.status === 200
    && response.type === 'basic'
    && !hasPrivateOrNoStoreCacheControl(response),
  )
}

function isCacheableApiResponse(response) {
  if (!isCacheableBasicResponse(response))
    return false
  const contentType = (response.headers.get('content-type') || '').toLowerCase()
  return contentType.includes('application/json')
}

function isCacheableHtmlResponse(response) {
  if (!isCacheableBasicResponse(response))
    return false
  const contentType = (response.headers.get('content-type') || '').toLowerCase()
  return contentType.includes('text/html')
}

function touchMediaKey(url) {
  mediaAccessSeq += 1
  mediaAccessOrder.set(url, mediaAccessSeq)
}

async function safeCachePut(cache, request, response) {
  try {
    await cache.put(request, response)
  }
  catch {}
}

async function trimMediaCache(cache, maxEntries = MEDIA_CACHE_MAX_ENTRIES) {
  const keys = await cache.keys()
  if (keys.length <= maxEntries) {
    if (mediaAccessOrder.size > maxEntries * 2) {
      const liveUrls = new Set(keys.map(key => key.url))
      for (const cachedUrl of mediaAccessOrder.keys()) {
        if (!liveUrls.has(cachedUrl))
          mediaAccessOrder.delete(cachedUrl)
      }
    }
    return 0
  }

  const excess = keys.length - maxEntries
  const ranked = keys.map((key, index) => ({
    key,
    rank: mediaAccessOrder.get(key.url) ?? -1,
    index,
  }))

  ranked.sort((a, b) => {
    if (a.rank !== b.rank)
      return a.rank - b.rank
    return a.index - b.index
  })

  const toEvict = ranked.slice(0, excess)
  await Promise.all(
    toEvict.map(async ({ key }) => {
      mediaAccessOrder.delete(key.url)
      await cache.delete(key)
    }),
  )
  return toEvict.length
}

async function handleStaticRequest(request, event) {
  const cache = await caches.open(CACHE_NAMES.static)
  const cached = await cache.match(request)
  if (cached)
    return cached

  const response = await fetch(request)
  if (isCacheableBasicResponse(response))
    event.waitUntil(safeCachePut(cache, request, response.clone()))
  return response
}

async function handleMediaRequest(request, event) {
  const cache = await caches.open(CACHE_NAMES.media)
  const cached = await cache.match(request)
  if (cached) {
    touchMediaKey(request.url)
    return cached
  }

  const response = await fetch(request)
  if (isCacheableBasicResponse(response)) {
    const responseClone = response.clone()
    event.waitUntil((async () => {
      try {
        await cache.put(request, responseClone)
        touchMediaKey(request.url)
        await trimMediaCache(cache, MEDIA_CACHE_MAX_ENTRIES)
      }
      catch (err) {
        if (err && err.name === 'QuotaExceededError')
          await trimMediaCache(cache, Math.floor(MEDIA_CACHE_MAX_ENTRIES / 2)).catch(() => {})
      }
    })())
  }
  return response
}

async function handleApiRequest(request, event) {
  const cache = await caches.open(CACHE_NAMES.api)
  const cached = await cache.match(request)

  if (cached) {
    event.waitUntil(
      fetch(request)
        .then((response) => {
          if (isCacheableApiResponse(response))
            return safeCachePut(cache, request, response.clone())
          return undefined
        })
        .catch(() => {}),
    )
    return cached
  }

  const response = await fetch(request)
  if (isCacheableApiResponse(response))
    event.waitUntil(safeCachePut(cache, request, response.clone()))
  return response
}

async function handlePageRequest(request, event) {
  const cache = await caches.open(CACHE_NAMES.pages)
  const cached = await cache.match(request)

  const networkFetch = fetch(request).then((response) => {
    if (isCacheableHtmlResponse(response))
      event.waitUntil(safeCachePut(cache, request, response.clone()))
    return response
  })

  if (!cached)
    return networkFetch

  event.waitUntil(networkFetch.catch(() => {}))

  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        resolve(cached)
      }
    }, PAGE_NETWORK_TIMEOUT_MS)

    networkFetch.then(
      (response) => {
        if (settled)
          return
        settled = true
        clearTimeout(timer)
        if (response.status >= 500)
          resolve(cached)
        else
          resolve(response)
      },
      () => {
        if (settled)
          return
        settled = true
        clearTimeout(timer)
        resolve(cached)
      },
    )
  })
}

async function invalidateCachePrefixes(prefixes) {
  if (!Array.isArray(prefixes) || !prefixes.length)
    return 0

  const normalized = prefixes.filter(prefix => typeof prefix === 'string' && prefix.startsWith('/'))
  if (!normalized.length)
    return 0

  let deleted = 0
  for (const cacheName of [CACHE_NAMES.api, CACHE_NAMES.pages]) {
    const cache = await caches.open(cacheName)
    const keys = await cache.keys()
    for (const key of keys) {
      let pathname
      try {
        pathname = new URL(key.url, self.location.origin).pathname
      }
      catch {
        continue
      }
      if (normalized.some(prefix => matchesPathPrefix(pathname, prefix))) {
        const removed = await cache.delete(key)
        if (removed)
          deleted += 1
      }
    }
  }
  return deleted
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(
      names
        .filter(name => !VALID_CACHE_NAMES.has(name))
        .map(name => caches.delete(name)),
    )
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', (event) => {
  const match = classifyRequest(event.request)
  if (!match)
    return

  if (match.strategy === 'static')
    event.respondWith(handleStaticRequest(event.request, event))
  else if (match.strategy === 'media')
    event.respondWith(handleMediaRequest(event.request, event))
  else if (match.strategy === 'api')
    event.respondWith(handleApiRequest(event.request, event))
  else if (match.strategy === 'page')
    event.respondWith(handlePageRequest(event.request, event))
})

self.addEventListener('message', (event) => {
  const data = event.data
  if (!data || data.type !== 'INVALIDATE_PREFIXES' || !Array.isArray(data.prefixes))
    return

  const task = invalidateCachePrefixes(data.prefixes).then((deleted) => {
    if (event.ports && event.ports[0])
      event.ports[0].postMessage({ ok: true, deleted })
    return deleted
  })

  if (typeof event.waitUntil === 'function')
    event.waitUntil(task)
})

self.__NOKIY_SW__ = {
  CACHE_NAMES,
  MEDIA_CACHE_MAX_ENTRIES,
  PAGE_NETWORK_TIMEOUT_MS,
  classifyRequest,
  invalidateCachePrefixes,
  isCacheableApiResponse,
  isCacheableBasicResponse,
  isCacheableHtmlResponse,
  matchesPathPrefix,
  trimMediaCache,
}
