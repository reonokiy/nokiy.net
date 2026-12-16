/* eslint test/no-import-node-test: off -- Use Node test runner for unit tests. */
import type { NuxtApp } from '#app'
import type { NoteDetail, PhotoItem, PostDetail } from '../shared/atproto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  clearClientCacheRuntimeState,
  clearPersistedSnapshots,
  extractPostSlug,
  getCacheUpdatedAt,
  getPayloadCachedData,
  isCacheStale,
  markCacheFresh,
  notifySwCacheInvalidation,
  prefetchCoreTabData,
  prefetchNoteDetail,
  prefetchPhotoDetail,
  prefetchPhotosGallery,
  prefetchPostDetail,
  readPersistedSnapshot,
  revalidateIfStale,
  shouldSkipPrefetch,
  writePersistedSnapshot,
} from '../src/logics/cache'

class MemoryStorage implements Storage {
  private store = new Map<string, string>()

  get length(): number {
    return this.store.size
  }

  clear(): void {
    this.store.clear()
  }

  getItem(key: string): string | null {
    return this.store.get(key) ?? null
  }

  key(index: number): string | null {
    return [...this.store.keys()][index] ?? null
  }

  removeItem(key: string): void {
    this.store.delete(key)
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value)
  }
}

function makeNuxtApp(overrides?: {
  payloadData?: Record<string, unknown>
  staticData?: Record<string, unknown>
  isHydrating?: boolean
}): NuxtApp {
  return {
    isHydrating: overrides?.isHydrating ?? false,
    payload: {
      data: overrides?.payloadData ?? {},
    },
    static: {
      data: overrides?.staticData ?? {},
    },
  } as unknown as NuxtApp
}

async function withClientEnv<T>(
  options: {
    storage?: Storage | null
    connection?: { saveData?: boolean, effectiveType?: string }
    dispatchedEvents?: Event[]
  },
  fn: () => Promise<T> | T,
): Promise<T> {
  const prevWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator')

  const dispatchedEvents = options.dispatchedEvents ?? []
  const mockWindow = {
    localStorage: options.storage === undefined ? new MemoryStorage() : options.storage,
    dispatchEvent(event: Event) {
      dispatchedEvents.push(event)
      return true
    },
  }

  Object.defineProperty(globalThis, 'window', {
    value: mockWindow,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(globalThis, 'navigator', {
    value: options.connection ? { connection: options.connection } : {},
    configurable: true,
    writable: true,
  })

  clearClientCacheRuntimeState()
  try {
    return await fn()
  }
  finally {
    clearClientCacheRuntimeState()
    if (prevWindowDesc)
      Object.defineProperty(globalThis, 'window', prevWindowDesc)
    else
      Reflect.deleteProperty(globalThis, 'window')

    if (prevNavigatorDesc)
      Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc)
    else
      Reflect.deleteProperty(globalThis, 'navigator')
  }
}

function makeNoteDetail(rkey: string): NoteDetail {
  return {
    rkey,
    cid: `cid-${rkey}`,
    path: `/notes/${rkey}`,
    contentMd: `Note ${rkey}`,
    renderedHtml: `<p>Note ${rkey}</p>`,
    excerpt: `Note ${rkey}`,
    lang: 'en',
    tags: [],
    media: [],
    hidden: false,
    createdAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:00.000Z',
    ancestors: [],
    replies: [],
  }
}

function makePostDetail(slug: string): PostDetail {
  return {
    rkey: `rkey-${slug}`,
    slug,
    path: `/posts/${slug}`,
    title: `Post ${slug}`,
    lang: 'en',
    type: 'blog',
    tags: [],
    hidden: false,
    publishedAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:00.000Z',
    cid: `cid-${slug}`,
    contentMd: `# ${slug}`,
    renderedHtml: `<h1>${slug}</h1>`,
  }
}

function makePhoto(rkey: string, slug?: string): PhotoItem {
  return {
    rkey,
    slug,
    cid: `cid-${rkey}`,
    imageCid: `img-${rkey}`,
    url: `/api/blob/img-${rkey}`,
    mimeType: 'image/jpeg',
    createdAt: '2026-12-16T00:00:00.000Z',
    exif: {},
    tags: [],
  }
}

test('persisted snapshots NEVER return during SSR or initial hydration (isHydrating=true)', async () => {
  // SSR environment (window is undefined): never reads or throws.
  clearClientCacheRuntimeState()
  const ssrApp = makeNuxtApp({ isHydrating: false })
  assert.equal(readPersistedSnapshot('timeline:all'), null)
  assert.equal(writePersistedSnapshot('timeline:all', { items: [], total: 0 }), false)
  assert.equal(getPayloadCachedData('timeline:all', ssrApp, { cause: 'initial' }), undefined)

  await withClientEnv({}, () => {
    const savedAt = Date.now() - 45_000
    const persistedTimeline = { items: [{ id: 'note:1' }], total: 1 }
    assert.equal(writePersistedSnapshot('timeline:all', persistedTimeline, { timestamp: savedAt }), true)

    // During initial hydration: MUST NOT read localStorage -> prevents Vue hydration mismatch!
    const hydratingApp = makeNuxtApp({ isHydrating: true })
    assert.equal(
      getPayloadCachedData('timeline:all', hydratingApp, { cause: 'initial' }),
      undefined,
    )

    // During client-side navigation (!isHydrating): returns persisted snapshot and restores its real timestamp.
    const clientNavApp = makeNuxtApp({ isHydrating: false })
    assert.deepEqual(
      getPayloadCachedData('timeline:all', clientNavApp, { cause: 'initial' }),
      persistedTimeline,
    )
    assert.equal(getCacheUpdatedAt('timeline:all'), savedAt)
    assert.equal(isCacheStale('timeline:all', 30_000), true)

    // Manual refresh always bypasses both payload and persisted snapshot.
    assert.equal(
      getPayloadCachedData('timeline:all', clientNavApp, { cause: 'refresh:manual' }),
      undefined,
    )

    // Non-core keys are NOT hydrated from persisted storage automatically.
    assert.equal(writePersistedSnapshot('note:abc', makeNoteDetail('abc')), true)
    assert.equal(
      getPayloadCachedData('note:abc', clientNavApp, { cause: 'initial' }),
      undefined,
    )
  })
})

test('persisted snapshots guard against Safari Private Mode errors, oversized payloads, and expiry', async () => {
  const brokenStorage = {
    get length() {
      return 0
    },
    clear() {
      throw new Error('SecurityError')
    },
    getItem() {
      throw new Error('SecurityError')
    },
    key() {
      return null
    },
    removeItem() {
      throw new Error('SecurityError')
    },
    setItem() {
      throw new Error('QuotaExceededError')
    },
  } as Storage

  await withClientEnv({ storage: brokenStorage }, () => {
    assert.equal(writePersistedSnapshot('photos-gallery', { items: [], total: 0 }), false)
    assert.equal(readPersistedSnapshot('photos-gallery'), null)
    assert.doesNotThrow(() => clearPersistedSnapshots(['photos-gallery']))
  })

  await withClientEnv({}, () => {
    // Reject oversized snapshots cleanly.
    const huge = { payload: 'x'.repeat(2000) }
    assert.equal(writePersistedSnapshot('photos-gallery', huge, { maxChars: 256 }), false)
    assert.equal(readPersistedSnapshot('photos-gallery'), null)

    // Expired snapshots are purged and return null.
    assert.equal(writePersistedSnapshot('notes:all', { items: [], total: 0 }, { timestamp: 1000 }), true)
    assert.equal(readPersistedSnapshot('notes:all', { maxAgeMs: 5000, now: 7000 }), null)
    assert.equal(readPersistedSnapshot('notes:all', { maxAgeMs: 5000, now: 2000 }), null)
  })
})

test('SSR payload hydration records freshness and persists core tab snapshot', async () => {
  await withClientEnv({}, () => {
    const timelineData = { items: [{ id: 'post:hello' }], total: 1 }
    const hydratingApp = makeNuxtApp({
      isHydrating: true,
      payloadData: { 'timeline:all': timelineData },
    })

    const hit = getPayloadCachedData('timeline:all', hydratingApp, { cause: 'initial' })
    assert.deepEqual(hit, timelineData)
    assert.equal(isCacheStale('timeline:all', 30_000), false)
    assert.deepEqual(readPersistedSnapshot('timeline:all')?.data, timelineData)

    clearPersistedSnapshots(['timeline:all'])
    assert.equal(readPersistedSnapshot('timeline:all'), null)
    assert.equal(getCacheUpdatedAt('timeline:all'), undefined)
  })
})

test('SWR revalidateIfStale respects staleness thresholds, dedupes in-flight refreshes, and handles failures', async () => {
  await withClientEnv({}, async () => {
    const baseTime = 1_700_000_000_000
    assert.equal(isCacheStale('timeline:all', 30_000, baseTime), true)

    markCacheFresh('timeline:all', baseTime)
    assert.equal(isCacheStale('timeline:all', 30_000, baseTime + 29_999), false)
    assert.equal(isCacheStale('timeline:all', 30_000, baseTime + 30_000), true)

    let calls = 0
    const skipped = await revalidateIfStale('timeline:all', () => {
      calls += 1
    }, 30_000, { now: baseTime + 10_000 })
    assert.equal(skipped, false)
    assert.equal(calls, 0)

    // Deduplicate concurrent stale revalidations.
    let resolveRefresh!: () => void
    const refreshGate = new Promise<void>((resolve) => {
      resolveRefresh = resolve
    })
    const staleNow = baseTime + 35_000
    const p1 = revalidateIfStale('timeline:all', async () => {
      calls += 1
      await refreshGate
    }, 30_000, { now: staleNow })
    const p2 = revalidateIfStale('timeline:all', async () => {
      calls += 1
      await refreshGate
    }, 30_000, { now: staleNow })

    resolveRefresh()
    assert.deepEqual(await Promise.all([p1, p2]), [true, true])
    assert.equal(calls, 1)
    assert.equal(getCacheUpdatedAt('timeline:all'), staleNow)

    // Fresh immediately afterwards at the same timestamp -> no refetch.
    const skippedAfter = await revalidateIfStale('timeline:all', () => {
      calls += 1
    }, 30_000, { now: staleNow + 5_000 })
    assert.equal(skippedAfter, false)
    assert.equal(calls, 1)

    // Failed refresh (returning false or throwing) must NOT mark fresh so subsequent call retries.
    const failedNow = staleNow + 40_000
    const failedFalse = await revalidateIfStale('timeline:all', () => false, 30_000, { now: failedNow })
    assert.equal(failedFalse, false)
    assert.equal(getCacheUpdatedAt('timeline:all'), staleNow)

    const failedThrow = await revalidateIfStale('timeline:all', () => {
      throw new Error('offline')
    }, 30_000, { now: failedNow })
    assert.equal(failedThrow, false)
    assert.equal(getCacheUpdatedAt('timeline:all'), staleNow)
  })
})

test('saveData, 2g, and slow-2g opt out of core and detail prefetching', async () => {
  assert.equal(shouldSkipPrefetch(null), false)
  assert.equal(shouldSkipPrefetch({ effectiveType: '4g' }), false)
  assert.equal(shouldSkipPrefetch({ effectiveType: '3g' }), false)
  assert.equal(shouldSkipPrefetch({ saveData: true, effectiveType: '4g' }), true)
  assert.equal(shouldSkipPrefetch({ effectiveType: '2g' }), true)
  assert.equal(shouldSkipPrefetch({ effectiveType: 'slow-2g' }), true)

  for (const connection of [
    { saveData: true, effectiveType: '4g' },
    { effectiveType: '2g' },
    { effectiveType: 'slow-2g' },
  ]) {
    await withClientEnv({ connection }, async () => {
      const nuxtApp = makeNuxtApp()
      const fetched: string[] = []
      const fetcher = async <T>(url: string): Promise<T> => {
        fetched.push(url)
        return {} as T
      }

      await prefetchCoreTabData(nuxtApp, '/', { fetcher, staggerMs: 0 })
      await prefetchNoteDetail('rkey1', nuxtApp, { fetcher })
      await prefetchPostDetail('hello-world', nuxtApp, { fetcher })
      await prefetchPhotoDetail('p1', nuxtApp, { fetcher })
      await prefetchPhotosGallery(nuxtApp, { fetcher })

      assert.deepEqual(fetched, [])
    })
  }
})

test('prefetchCoreTabData warms only missing core tabs, skips current path & admin, and dedupes in-flight requests', async () => {
  await withClientEnv({}, async () => {
    const nuxtApp = makeNuxtApp({
      payloadData: {
        'timeline:all': { items: [{ id: 'existing' }], total: 1 },
        'posts-list:blog': { items: [{ slug: 'cached' }] },
      },
    })

    const requestedUrls: string[] = []
    let releaseNotes!: () => void
    const notesGate = new Promise<void>((resolve) => {
      releaseNotes = resolve
    })

    const fetcher = async <T>(url: string): Promise<T> => {
      requestedUrls.push(url)
      if (url.startsWith('/api/notes')) {
        await notesGate
        return { items: [makeNoteDetail('n1')], total: 1 } as T
      }
      if (url.startsWith('/api/photos'))
        return { items: [makePhoto('p1', 'sunset')], total: 1 } as T
      return { items: [], total: 0 } as T
    }

    const p1 = prefetchCoreTabData(nuxtApp, '/', { fetcher, staggerMs: 0, now: 5000 })
    const p2 = prefetchCoreTabData(nuxtApp, '/', { fetcher, staggerMs: 0, now: 5000 })
    const pGallery = prefetchPhotosGallery(nuxtApp, { fetcher, now: 5000 })

    releaseNotes()
    await Promise.all([p1, p2, pGallery])

    assert.deepEqual(requestedUrls.sort(), [
      '/api/notes?limit=30&offset=0',
      '/api/photos?limit=200',
    ])
    assert.ok(nuxtApp.payload.data['notes:all'])
    assert.ok(nuxtApp.payload.data['photos-gallery'])
    assert.equal(getCacheUpdatedAt('notes:all'), 5000)
    assert.equal(getCacheUpdatedAt('photos-gallery'), 5000)
    assert.ok(readPersistedSnapshot('notes:all', { now: 5000 }))
    assert.ok(readPersistedSnapshot('photos-gallery', { now: 5000 }))

    // Detail paths (e.g. /posts/hello) warm all missing core tabs.
    const detailApp = makeNuxtApp()
    const detailRequests: string[] = []
    await prefetchCoreTabData(detailApp, '/posts/hello', {
      staggerMs: 0,
      fetcher: async <T>(url: string) => {
        detailRequests.push(url)
        return { items: [], total: 0 } as T
      },
    })
    assert.deepEqual(detailRequests, [
      '/api/timeline?kind=all&limit=30&offset=0',
      '/api/posts?type=blog',
      '/api/notes?limit=30&offset=0',
      '/api/photos?limit=200',
    ])

    // Admin and OAuth routes skip core tab prewarming completely.
    const adminApp = makeNuxtApp()
    const adminRequests: string[] = []
    await prefetchCoreTabData(adminApp, '/admin/photos', {
      staggerMs: 0,
      fetcher: async <T>(url: string) => {
        adminRequests.push(url)
        return {} as T
      },
    })
    await prefetchCoreTabData(adminApp, '/oauth/callback', {
      staggerMs: 0,
      fetcher: async <T>(url: string) => {
        adminRequests.push(url)
        return {} as T
      },
    })
    assert.deepEqual(adminRequests, [])
  })
})

test('detail prefetchers deduplicate in-flight requests, reuse gallery cache, and normalize slugs', async () => {
  assert.equal(extractPostSlug('/posts/hello-world'), 'hello-world')
  assert.equal(extractPostSlug('/posts/2026/deep-dive/?ref=1#top'), '2026/deep-dive')
  assert.equal(extractPostSlug('posts/readme.md'), 'readme')
  assert.equal(extractPostSlug('/posts/hello%20world'), 'hello world')

  await withClientEnv({}, async () => {
    const nuxtApp = makeNuxtApp({
      payloadData: {
        'photos-gallery': {
          items: [makePhoto('rkey-in-gallery', 'tokyo-dusk')],
          total: 1,
        },
      },
    })

    const calls: string[] = []
    let releasePost!: () => void
    const postGate = new Promise<void>((resolve) => {
      releasePost = resolve
    })
    let releaseNote!: () => void
    const noteGate = new Promise<void>((resolve) => {
      releaseNote = resolve
    })

    const fetcher = async <T>(url: string): Promise<T> => {
      calls.push(url)
      if (url.startsWith('/api/posts/')) {
        await postGate
        return makePostDetail('2026/hello') as T
      }
      if (url.startsWith('/api/notes/')) {
        await noteGate
        return makeNoteDetail('note-1') as T
      }
      if (url.startsWith('/api/photos/'))
        return makePhoto('photo-remote') as T
      throw new Error(`Unexpected URL: ${url}`)
    }

    // Post prefetch dedupes concurrent calls and stores under normalized key.
    const postP1 = prefetchPostDetail('/posts/2026/hello', nuxtApp, { fetcher, now: 1234 })
    const postP2 = prefetchPostDetail('2026/hello', nuxtApp, { fetcher, now: 1234 })
    releasePost()
    const [post1, post2] = await Promise.all([postP1, postP2])
    assert.equal(post1?.slug, '2026/hello')
    assert.equal(post2?.slug, '2026/hello')
    assert.equal(getCacheUpdatedAt('post:2026/hello'), 1234)
    assert.ok(nuxtApp.payload.data['post:2026/hello'])

    // Subsequent call hits payload cache without fetching.
    await prefetchPostDetail('2026/hello', nuxtApp, { fetcher })

    // Photo already present in photos-gallery (by slug or rkey) skips network fetch!
    const galleryHit = await prefetchPhotoDetail('tokyo-dusk', nuxtApp, { fetcher })
    assert.equal(galleryHit?.rkey, 'rkey-in-gallery')

    // Photo NOT in gallery fetches `/api/photos/<id>` and populates payload.data['photo:<id>'].
    const remotePhoto = await prefetchPhotoDetail('photo-remote', nuxtApp, { fetcher, now: 5678 })
    assert.equal(remotePhoto?.rkey, 'photo-remote')
    assert.ok(nuxtApp.payload.data['photo:photo-remote'])
    assert.equal(getCacheUpdatedAt('photo:photo-remote'), 5678)

    // Note detail prefetch dedupes concurrent calls, populates payload.data['note:<rkey>'], and marks timestamp.
    const noteP1 = prefetchNoteDetail('note-1', nuxtApp, { fetcher, now: 9012 })
    const noteP2 = prefetchNoteDetail('note-1', nuxtApp, { fetcher, now: 9012 })
    releaseNote()
    const [note1, note2] = await Promise.all([noteP1, noteP2])
    assert.equal(note1?.rkey, 'note-1')
    assert.equal(note2?.rkey, 'note-1')
    assert.ok(nuxtApp.payload.data['note:note-1'])
    assert.equal(getCacheUpdatedAt('note:note-1'), 9012)

    assert.deepEqual(calls, [
      '/api/posts/2026/hello',
      '/api/photos/photo-remote',
      '/api/notes/note-1',
    ])
  })
})

test('notifySwCacheInvalidation dispatches nokiy:sw-invalidate CustomEvent with prefixes on client', async () => {
  // SSR safe no-op.
  assert.doesNotThrow(() => notifySwCacheInvalidation(['/api/photos']))

  const events: Event[] = []
  await withClientEnv({ dispatchedEvents: events }, () => {
    notifySwCacheInvalidation(['/api/photos', '/api/timeline'])
    assert.equal(events.length, 1)
    const event = events[0] as CustomEvent<{ prefixes: string[] }>
    assert.equal(event.type, 'nokiy:sw-invalidate')
    assert.deepEqual(event.detail, { prefixes: ['/api/photos', '/api/timeline'] })
  })
})
