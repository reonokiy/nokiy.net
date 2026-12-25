/* eslint test/no-import-node-test: off -- Use Node test runner for unit tests. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'

const SW_SOURCE = readFileSync(resolve(import.meta.dirname, '../public/sw.js'), 'utf8')
const ORIGIN = 'https://nokiy.net'

interface MockHeaders {
  get: (name: string) => string | null
  has: (name: string) => boolean
}

interface MockRequest {
  url: string
  method: string
  mode: string
  headers: MockHeaders
}

interface MockResponse {
  ok: boolean
  status: number
  type: string
  headers: MockHeaders
  body: string
  clone: () => MockResponse
  text: () => Promise<string>
}

interface MockCache {
  match: (request: MockRequest | string) => Promise<MockResponse | undefined>
  put: (request: MockRequest | string, response: MockResponse) => Promise<void>
  delete: (request: MockRequest | string) => Promise<boolean>
  keys: () => Promise<Array<{ url: string }>>
  _entries: Map<string, MockResponse>
}

function createHeaders(init: Record<string, string> = {}): MockHeaders {
  const map = new Map<string, string>()
  for (const [k, v] of Object.entries(init))
    map.set(k.toLowerCase(), v)
  return {
    get(name: string) {
      return map.get(name.toLowerCase()) ?? null
    },
    has(name: string) {
      return map.has(name.toLowerCase())
    },
  }
}

function createRequest(
  pathOrUrl: string,
  options: { method?: string, mode?: string, headers?: Record<string, string> } = {},
): MockRequest {
  const url = pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')
    ? pathOrUrl
    : new URL(pathOrUrl, ORIGIN).href
  return {
    url,
    method: (options.method ?? 'GET').toUpperCase(),
    mode: options.mode ?? 'cors',
    headers: createHeaders(options.headers),
  }
}

function createResponse(
  body: string,
  options: { status?: number, type?: string, headers?: Record<string, string> } = {},
): MockResponse {
  const status = options.status ?? 200
  const type = options.type ?? 'basic'
  const headerInit = options.headers ?? {}
  const response: MockResponse = {
    ok: status >= 200 && status < 300,
    status,
    type,
    headers: createHeaders(headerInit),
    body,
    clone() {
      return createResponse(body, { status, type, headers: { ...headerInit } })
    },
    async text() {
      return body
    },
  }
  return response
}

function createMockCache(): MockCache {
  const entries = new Map<string, MockResponse>()
  const toKey = (req: MockRequest | string) => (typeof req === 'string' ? req : req.url)
  return {
    _entries: entries,
    async match(request) {
      return entries.get(toKey(request))?.clone()
    },
    async put(request, response) {
      const key = toKey(request)
      entries.delete(key)
      entries.set(key, response.clone())
    },
    async delete(request) {
      return entries.delete(toKey(request))
    },
    async keys() {
      return [...entries.keys()].map(url => ({ url }))
    },
  }
}

interface SwTestHarness {
  sw: {
    CACHE_NAMES: { static: string, media: string, api: string, pages: string }
    MEDIA_CACHE_MAX_ENTRIES: number
    classifyRequest: (request: MockRequest, origin?: string) => { strategy: string, cacheName: string } | null
    isCacheableApiResponse: (response: MockResponse) => boolean
    isCacheableHtmlResponse: (response: MockResponse) => boolean
    trimMediaCache: (cache: MockCache, maxEntries?: number) => Promise<number>
  }
  cacheStore: Map<string, MockCache>
  listeners: Map<string, Array<(event: any) => void>>
  dispatchFetch: (request: MockRequest) => Promise<{ intercepted: boolean, response?: MockResponse, waitUntilPromises: Promise<unknown>[] }>
  dispatchLifecycle: (type: 'install' | 'activate') => Promise<void>
  dispatchMessage: (data: unknown) => Promise<{ portMessages: unknown[] }>
  getSkipWaitingCount: () => number
  getClientsClaimCount: () => number
  setFetchHandler: (fn: (request: MockRequest) => Promise<MockResponse>) => void
}

function loadServiceWorker(): SwTestHarness {
  const cacheStore = new Map<string, MockCache>()
  const listeners = new Map<string, Array<(event: any) => void>>()
  let skipWaitingCount = 0
  let clientsClaimCount = 0
  let fetchHandler: (request: MockRequest) => Promise<MockResponse> = async () =>
    createResponse('ok', { status: 200, headers: { 'content-type': 'text/plain' } })

  const caches = {
    async open(name: string) {
      let cache = cacheStore.get(name)
      if (!cache) {
        cache = createMockCache()
        cacheStore.set(name, cache)
      }
      return cache
    },
    async keys() {
      return [...cacheStore.keys()]
    },
    async delete(name: string) {
      return cacheStore.delete(name)
    },
  }

  const selfObj: Record<string, any> = {
    location: { origin: ORIGIN },
    addEventListener(type: string, fn: (event: any) => void) {
      const list = listeners.get(type) ?? []
      list.push(fn)
      listeners.set(type, list)
    },
    async skipWaiting() {
      skipWaitingCount += 1
    },
    clients: {
      async claim() {
        clientsClaimCount += 1
      },
    },
  }

  const context = vm.createContext({
    self: selfObj,
    caches,
    fetch: (request: MockRequest) => fetchHandler(request),
    URL,
    Promise,
    Set,
    Map,
    setTimeout,
    clearTimeout,
  })

  vm.runInContext(SW_SOURCE, context, { filename: 'public/sw.js' })

  return {
    sw: selfObj.__NOKIY_SW__,
    cacheStore,
    listeners,
    getSkipWaitingCount: () => skipWaitingCount,
    getClientsClaimCount: () => clientsClaimCount,
    setFetchHandler: (fn) => {
      fetchHandler = fn
    },
    async dispatchFetch(request) {
      const waitUntilPromises: Promise<unknown>[] = []
      let responsePromise: Promise<MockResponse> | null = null
      const event = {
        request,
        respondWith(promise: Promise<MockResponse> | MockResponse) {
          responsePromise = Promise.resolve(promise)
        },
        waitUntil(promise: Promise<unknown>) {
          waitUntilPromises.push(Promise.resolve(promise))
        },
      }
      for (const fn of listeners.get('fetch') ?? [])
        fn(event)

      if (!responsePromise)
        return { intercepted: false, waitUntilPromises }

      const response = await responsePromise
      return { intercepted: true, response, waitUntilPromises }
    },
    async dispatchLifecycle(type) {
      const waitUntilPromises: Promise<unknown>[] = []
      const event = {
        waitUntil(promise: Promise<unknown>) {
          waitUntilPromises.push(Promise.resolve(promise))
        },
      }
      for (const fn of listeners.get(type) ?? [])
        fn(event)
      await Promise.all(waitUntilPromises)
    },
    async dispatchMessage(data) {
      const waitUntilPromises: Promise<unknown>[] = []
      const portMessages: unknown[] = []
      const event = {
        data,
        ports: [{ postMessage: (msg: unknown) => portMessages.push(msg) }],
        waitUntil(promise: Promise<unknown>) {
          waitUntilPromises.push(Promise.resolve(promise))
        },
      }
      for (const fn of listeners.get('message') ?? [])
        fn(event)
      await Promise.all(waitUntilPromises)
      return { portMessages }
    },
  }
}

test('strictly bypasses sensitive routes, non-GET, cross-origin, and Range requests without calling respondWith', async () => {
  const harness = loadServiceWorker()

  const bypassedRequests: Array<[string, MockRequest]> = [
    ['/admin root', createRequest('/admin', { mode: 'navigate' })],
    ['/admin/photos', createRequest('/admin/photos', { mode: 'navigate' })],
    ['/admin/photos/upload', createRequest('/admin/photos/upload', { mode: 'navigate' })],
    ['/Admin mixed-case', createRequest('/Admin/photos', { mode: 'navigate' })],
    ['/oauth root', createRequest('/oauth', { mode: 'navigate' })],
    ['/oauth/callback', createRequest('/oauth/callback?code=123', { mode: 'navigate' })],
    ['/api/admin/photos', createRequest('/api/admin/photos')],
    ['/api/auth/admin/session', createRequest('/api/auth/admin/session')],
    ['/api/auth/bsky/session', createRequest('/api/auth/bsky/session')],
    ['/api/comments list', createRequest('/api/comments?target=post:hello')],
    ['/api/comments/anonymous', createRequest('/api/comments/anonymous')],
    ['/api/altcha/challenge', createRequest('/api/altcha/challenge')],
    ['/api/sync/repo', createRequest('/api/sync/repo')],
    ['/api/integrations/telegram/webhook', createRequest('/api/integrations/telegram/webhook')],
    ['/api/health/live', createRequest('/api/health/live')],
    ['/api/health/ready', createRequest('/api/health/ready')],
    ['/api/photos/manage', createRequest('/api/photos/manage')],
    ['/sw.js', createRequest('/sw.js')],
    ['POST /api/photos', createRequest('/api/photos', { method: 'POST' })],
    ['PATCH /api/photos/3labc', createRequest('/api/photos/3labc', { method: 'PATCH' })],
    ['DELETE /api/photos/3labc', createRequest('/api/photos/3labc', { method: 'DELETE' })],
    ['POST /api/timeline', createRequest('/api/timeline', { method: 'POST' })],
    ['Range /api/blob', createRequest('/api/blob/bafkrei123', { headers: { Range: 'bytes=0-1023' } })],
    ['Range /assets/fonts', createRequest('/assets/fonts/inter-34af753a.woff2', { headers: { range: 'bytes=0-511' } })],
    ['Cross-origin static', createRequest('https://cdn.example.com/_nuxt/entry.js')],
    ['Cross-origin API', createRequest('https://other.example.com/api/timeline')],
  ]

  for (const [label, req] of bypassedRequests) {
    assert.equal(harness.sw.classifyRequest(req), null, `classifyRequest should bypass: ${label}`)
    const result = await harness.dispatchFetch(req)
    assert.equal(result.intercepted, false, `fetch listener must not call respondWith for: ${label}`)
  }
})

function fromVm<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

test('classifies static assets, media blobs, public JSON APIs, and public navigations into versioned caches', () => {
  const { sw } = loadServiceWorker()

  assert.deepEqual(fromVm(sw.CACHE_NAMES), {
    static: 'nokiy-static-v2',
    media: 'nokiy-media-v1',
    api: 'nokiy-api-v1',
    pages: 'nokiy-pages-v1',
  })

  for (const path of [
    '/_nuxt/entry.abc123.js',
    '/assets/fonts/inter-34af753a.woff2',
    '/favicon.svg',
    '/favicon.png',
    '/logo.svg',
    '/logo-dark.svg',
    '/og-icon.png',
    '/manifest.webmanifest',
  ]) {
    assert.deepEqual(
      fromVm(sw.classifyRequest(createRequest(path))),
      { strategy: 'static', cacheName: 'nokiy-static-v2' },
      path,
    )
  }

  for (const path of [
    '/api/blob/bafkrei123?w=800&f=avif',
    '/api/link-preview/thumb/abc123',
  ]) {
    assert.deepEqual(
      fromVm(sw.classifyRequest(createRequest(path))),
      { strategy: 'media', cacheName: 'nokiy-media-v1' },
      path,
    )
  }

  for (const path of [
    '/api/timeline',
    '/api/timeline?kind=all&limit=30&offset=0',
    '/api/posts',
    '/api/posts/home-network',
    '/api/notes',
    '/api/notes/3labc123',
    '/api/photos',
    '/api/photos/sunset-tokyo',
    '/api/config',
  ]) {
    assert.deepEqual(
      fromVm(sw.classifyRequest(createRequest(path))),
      { strategy: 'api', cacheName: 'nokiy-api-v1' },
      path,
    )
  }

  for (const path of ['/', '/posts', '/posts/home-network', '/notes', '/notes/3labc', '/photos', '/photos/sunset']) {
    assert.deepEqual(
      fromVm(sw.classifyRequest(createRequest(path, { mode: 'navigate' }))),
      { strategy: 'page', cacheName: 'nokiy-pages-v1' },
      path,
    )
  }
})

test('static assets use Cache-First and serve cached responses without hitting network again', async () => {
  const harness = loadServiceWorker()
  let networkHits = 0
  harness.setFetchHandler(async () => {
    networkHits += 1
    return createResponse(`font-bytes-${networkHits}`, {
      headers: { 'content-type': 'font/woff2', 'cache-control': 'public, max-age=31536000, immutable' },
    })
  })

  const req = createRequest('/assets/fonts/inter-34af753a.woff2')
  const first = await harness.dispatchFetch(req)
  assert.equal(first.intercepted, true)
  assert.equal(await first.response!.text(), 'font-bytes-1')
  await Promise.all(first.waitUntilPromises)
  assert.equal(networkHits, 1)

  const second = await harness.dispatchFetch(req)
  assert.equal(second.intercepted, true)
  assert.equal(await second.response!.text(), 'font-bytes-1')
  assert.equal(networkHits, 1)
})

test('media blobs use Cache-First with bounded LRU eviction cap', async () => {
  const harness = loadServiceWorker()
  let networkHits = 0
  harness.setFetchHandler(async (req) => {
    networkHits += 1
    return createResponse(`blob:${req.url}`, {
      headers: { 'content-type': 'image/avif' },
    })
  })

  assert.equal(harness.sw.MEDIA_CACHE_MAX_ENTRIES, 150)

  // Fill 150 entries (0..149)
  for (let i = 0; i < 150; i++) {
    const res = await harness.dispatchFetch(createRequest(`/api/blob/cid-${i}?w=800&f=avif`))
    await Promise.all(res.waitUntilPromises)
  }
  assert.equal(networkHits, 150)

  // Touch cid-0 via cache hit so cid-0 becomes most-recently-used and cid-1 becomes LRU
  const hit0 = await harness.dispatchFetch(createRequest('/api/blob/cid-0?w=800&f=avif'))
  assert.equal(await hit0.response!.text(), `blob:${ORIGIN}/api/blob/cid-0?w=800&f=avif`)
  assert.equal(networkHits, 150)

  // Insert two new blobs (150 and 151) -> should evict cid-1 and cid-2 while keeping cid-0
  for (const idx of [150, 151]) {
    const res = await harness.dispatchFetch(createRequest(`/api/blob/cid-${idx}?w=800&f=avif`))
    await Promise.all(res.waitUntilPromises)
  }

  const mediaCache = harness.cacheStore.get('nokiy-media-v1')!
  const keys = (await mediaCache.keys()).map(k => k.url)
  assert.equal(keys.length, 150)
  assert.ok(keys.includes(`${ORIGIN}/api/blob/cid-0?w=800&f=avif`), 'recently used entry should survive LRU eviction')
  assert.ok(!keys.includes(`${ORIGIN}/api/blob/cid-1?w=800&f=avif`), 'oldest unused entry should be evicted')
  assert.ok(!keys.includes(`${ORIGIN}/api/blob/cid-2?w=800&f=avif`), 'second oldest unused entry should be evicted')
  assert.ok(keys.includes(`${ORIGIN}/api/blob/cid-151?w=800&f=avif`), 'newest entry should be retained')
})

test('public JSON APIs use Stale-While-Revalidate and only cache 200 basic JSON responses', async () => {
  const harness = loadServiceWorker()
  let version = 1
  harness.setFetchHandler(async () => createResponse(JSON.stringify({ version }), {
    status: 200,
    type: 'basic',
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=30' },
  }))

  const req = createRequest('/api/timeline?kind=all&limit=30&offset=0')

  // Cold miss -> fetches v1 and caches it
  const first = await harness.dispatchFetch(req)
  assert.equal(await first.response!.text(), '{"version":1}')
  await Promise.all(first.waitUntilPromises)

  // Network now serves v2 -> warm hit immediately returns cached v1 and refreshes cache to v2 in background
  version = 2
  const second = await harness.dispatchFetch(req)
  assert.equal(await second.response!.text(), '{"version":1}')
  await Promise.all(second.waitUntilPromises)

  // Next read gets refreshed v2 immediately
  version = 3
  const third = await harness.dispatchFetch(req)
  assert.equal(await third.response!.text(), '{"version":2}')
  await Promise.all(third.waitUntilPromises)

  // Verify response guard rejects non-basic, non-JSON, non-200, and private/no-store responses
  assert.equal(harness.sw.isCacheableApiResponse(createResponse('{}', { status: 200, type: 'opaque', headers: { 'content-type': 'application/json' } })), false)
  assert.equal(harness.sw.isCacheableApiResponse(createResponse('<html>', { status: 200, type: 'basic', headers: { 'content-type': 'text/html' } })), false)
  assert.equal(harness.sw.isCacheableApiResponse(createResponse('{}', { status: 500, type: 'basic', headers: { 'content-type': 'application/json' } })), false)
  assert.equal(harness.sw.isCacheableApiResponse(createResponse('{}', { status: 200, type: 'basic', headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' } })), false)
})

test('public HTML navigations use Network-First with cache fallback and never cache private/no-store HTML', async () => {
  const harness = loadServiceWorker()

  // Private / no-store HTML (e.g. authenticated admin cookie) must not be cached
  harness.setFetchHandler(async () => createResponse('<html>private</html>', {
    status: 200,
    type: 'basic',
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store' },
  }))
  const privateNav = await harness.dispatchFetch(createRequest('/photos', { mode: 'navigate' }))
  assert.equal(await privateNav.response!.text(), '<html>private</html>')
  await Promise.all(privateNav.waitUntilPromises)
  assert.equal((await harness.cacheStore.get('nokiy-pages-v1')!.keys()).length, 0)

  // Clean public 200 HTML is cached
  harness.setFetchHandler(async () => createResponse('<html>public-v1</html>', {
    status: 200,
    type: 'basic',
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=0, must-revalidate' },
  }))
  const publicNav = await harness.dispatchFetch(createRequest('/photos', { mode: 'navigate' }))
  assert.equal(await publicNav.response!.text(), '<html>public-v1</html>')
  await Promise.all(publicNav.waitUntilPromises)
  assert.equal((await harness.cacheStore.get('nokiy-pages-v1')!.keys()).length, 1)

  // Offline / network error falls back cleanly to cached public HTML
  harness.setFetchHandler(async () => {
    throw new Error('Network offline')
  })
  const offlineNav = await harness.dispatchFetch(createRequest('/photos', { mode: 'navigate' }))
  assert.equal(await offlineNav.response!.text(), '<html>public-v1</html>')
})

test('install/activate clean up stale caches and INVALIDATE_PREFIXES evicts matching API and page keys cleanly', async () => {
  const harness = loadServiceWorker()

  // Seed a stale cache plus current caches
  harness.cacheStore.set('nokiy-api-v0', createMockCache())
  harness.cacheStore.set('old-unrelated-cache', createMockCache())
  const staticCache = createMockCache()
  const mediaCache = createMockCache()
  const apiCache = createMockCache()
  const pagesCache = createMockCache()
  harness.cacheStore.set('nokiy-static-v2', staticCache)
  harness.cacheStore.set('nokiy-media-v1', mediaCache)
  harness.cacheStore.set('nokiy-api-v1', apiCache)
  harness.cacheStore.set('nokiy-pages-v1', pagesCache)

  await harness.dispatchLifecycle('install')
  assert.equal(harness.getSkipWaitingCount(), 1)

  await harness.dispatchLifecycle('activate')
  assert.equal(harness.getClientsClaimCount(), 1)
  assert.equal(harness.cacheStore.has('nokiy-api-v0'), false)
  assert.equal(harness.cacheStore.has('old-unrelated-cache'), false)
  assert.equal(harness.cacheStore.has('nokiy-api-v1'), true)

  const jsonRes = createResponse('{}', { headers: { 'content-type': 'application/json' } })
  const htmlRes = createResponse('<html/>', { headers: { 'content-type': 'text/html' } })

  await staticCache.put(`${ORIGIN}/_nuxt/entry.js`, createResponse('js'))
  await mediaCache.put(`${ORIGIN}/api/blob/bafkrei1`, createResponse('img'))
  await apiCache.put(`${ORIGIN}/api/photos?limit=200`, jsonRes)
  await apiCache.put(`${ORIGIN}/api/photos/3labc`, jsonRes)
  await apiCache.put(`${ORIGIN}/api/timeline?kind=all&limit=30&offset=0`, jsonRes)
  await apiCache.put(`${ORIGIN}/api/posts?type=blog`, jsonRes)
  await apiCache.put(`${ORIGIN}/api/config`, jsonRes)
  await pagesCache.put(`${ORIGIN}/photos`, htmlRes)
  await pagesCache.put(`${ORIGIN}/photos/3labc`, htmlRes)
  await pagesCache.put(`${ORIGIN}/posts`, htmlRes)

  const { portMessages } = await harness.dispatchMessage({
    type: 'INVALIDATE_PREFIXES',
    prefixes: ['/api/photos', '/api/timeline', '/photos'],
  })

  assert.deepEqual(fromVm(portMessages), [{ ok: true, deleted: 5 }])

  const remainingApi = (await apiCache.keys()).map(k => new URL(k.url).pathname)
  assert.deepEqual(remainingApi, ['/api/posts', '/api/config'])

  const remainingPages = (await pagesCache.keys()).map(k => new URL(k.url).pathname)
  assert.deepEqual(remainingPages, ['/posts'])

  // Static & media caches must remain intact
  assert.equal((await staticCache.keys()).length, 1)
  assert.equal((await mediaCache.keys()).length, 1)
})
