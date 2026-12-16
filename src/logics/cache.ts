import type { NuxtApp } from '#app'
import type { NoteDetail, NoteItem, PhotoItem, PostDetail, PostSummary, TimelineItem } from '#shared/atproto'

export interface NavigatorConnectionLike {
  saveData?: boolean
  effectiveType?: string
}

export type CacheFetcher = <T>(url: string) => Promise<T>

export interface PrefetchOptions {
  connection?: NavigatorConnectionLike | null
  fetcher?: CacheFetcher
  now?: number
}

export interface CoreTabPrefetchOptions extends PrefetchOptions {
  staggerMs?: number
}

export interface CoreTabPrefetchTarget {
  key: string
  path: string
  url: string
}

export interface PersistedSnapshot<T = unknown> {
  data: T
  updatedAt: number
}

interface PersistedSnapshotEnvelope<T = unknown> {
  v: 1
  updatedAt: number
  data: T
}

const PERSISTED_STORAGE_PREFIX = 'nokiy:cache:v1:'
const DEFAULT_MAX_PERSISTED_CHARS = 512 * 1024
const DEFAULT_MAX_PERSISTED_AGE_MS = 7 * 24 * 60 * 60 * 1000
const DEFAULT_CORE_PREFETCH_STAGGER_MS = 120

export const PERSISTED_SNAPSHOT_KEYS = new Set<string>([
  'timeline:all',
  'posts-list:blog',
  'notes:all',
  'photos-gallery',
])

export const CORE_TAB_PREFETCH_TARGETS: readonly CoreTabPrefetchTarget[] = [
  { key: 'timeline:all', path: '/', url: '/api/timeline?kind=all&limit=30&offset=0' },
  { key: 'posts-list:blog', path: '/posts', url: '/api/posts?type=blog' },
  { key: 'notes:all', path: '/notes', url: '/api/notes?limit=30&offset=0' },
  { key: 'photos-gallery', path: '/photos', url: '/api/photos?limit=200' },
]

const cacheUpdatedAt = new Map<string, number>()
const inFlightPrefetches = new Map<string, Promise<unknown>>()
const inFlightRevalidations = new Map<string, Promise<boolean>>()

function isClientRuntime(): boolean {
  if (import.meta.server)
    return false
  return Boolean(import.meta.client) || typeof window !== 'undefined'
}

function defaultFetcher<T>(url: string): Promise<T> {
  if (typeof $fetch !== 'function')
    return Promise.reject(new Error('$fetch is unavailable'))
  return $fetch<T>(url) as Promise<T>
}

function getStorage(): Storage | null {
  if (!isClientRuntime())
    return null
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  }
  catch {
    return null
  }
}

function delay(ms: number): Promise<void> {
  if (ms <= 0)
    return Promise.resolve()
  return new Promise(resolve => setTimeout(resolve, ms))
}

function normalizeRoutePath(path?: string): string {
  const clean = (path || '/').split(/[?#]/, 1)[0] || '/'
  return clean.replace(/\/+$/, '') || '/'
}

function ensurePayloadData(nuxtApp: NuxtApp): Record<string, unknown> {
  if (!nuxtApp.payload.data)
    nuxtApp.payload.data = {}
  return nuxtApp.payload.data
}

export function shouldSkipPrefetch(connection?: NavigatorConnectionLike | null): boolean {
  const conn = connection !== undefined
    ? connection
    : (typeof navigator !== 'undefined'
        ? (navigator as Navigator & { connection?: NavigatorConnectionLike }).connection
        : undefined)
  if (!conn)
    return false
  if (conn.saveData)
    return true
  const type = typeof conn.effectiveType === 'string' ? conn.effectiveType.toLowerCase() : ''
  return type === '2g' || type === 'slow-2g'
}

export function markCacheFresh(key: string, timestamp = Date.now()): void {
  if (!key)
    return
  cacheUpdatedAt.set(key, timestamp)
}

export function getCacheUpdatedAt(key: string): number | undefined {
  return cacheUpdatedAt.get(key)
}

export function clearCacheTimestamp(key: string): void {
  cacheUpdatedAt.delete(key)
}

export function isCacheStale(key: string, maxAgeMs: number, now = Date.now()): boolean {
  if (!key)
    return true
  const updatedAt = cacheUpdatedAt.get(key)
  if (updatedAt === undefined)
    return true
  return (now - updatedAt) >= maxAgeMs
}

export function readPersistedSnapshot<T>(
  key: string,
  options?: { maxAgeMs?: number, now?: number },
): PersistedSnapshot<T> | null {
  if (!key)
    return null
  const storage = getStorage()
  if (!storage)
    return null

  const storageKey = `${PERSISTED_STORAGE_PREFIX}${key}`
  try {
    const raw = storage.getItem(storageKey)
    if (!raw)
      return null
    const parsed = JSON.parse(raw) as Partial<PersistedSnapshotEnvelope<T>> | null
    if (
      !parsed
      || typeof parsed !== 'object'
      || parsed.v !== 1
      || typeof parsed.updatedAt !== 'number'
      || !Number.isFinite(parsed.updatedAt)
      || parsed.data === undefined
      || parsed.data === null
    ) {
      storage.removeItem(storageKey)
      return null
    }

    const now = options?.now ?? Date.now()
    const maxAgeMs = options?.maxAgeMs ?? DEFAULT_MAX_PERSISTED_AGE_MS
    if ((now - parsed.updatedAt) > maxAgeMs) {
      storage.removeItem(storageKey)
      return null
    }

    return {
      data: parsed.data,
      updatedAt: parsed.updatedAt,
    }
  }
  catch {
    return null
  }
}

export function writePersistedSnapshot<T>(
  key: string,
  value: T,
  options?: { timestamp?: number, maxChars?: number },
): boolean {
  if (!key || value === undefined || value === null)
    return false
  const storage = getStorage()
  if (!storage)
    return false

  const envelope: PersistedSnapshotEnvelope<T> = {
    v: 1,
    updatedAt: options?.timestamp ?? Date.now(),
    data: value,
  }
  const maxChars = options?.maxChars ?? DEFAULT_MAX_PERSISTED_CHARS

  try {
    const serialized = JSON.stringify(envelope)
    if (!serialized || serialized.length > maxChars)
      return false
    storage.setItem(`${PERSISTED_STORAGE_PREFIX}${key}`, serialized)
    return true
  }
  catch {
    return false
  }
}

export function removePersistedSnapshot(key: string): void {
  if (!key)
    return
  const storage = getStorage()
  if (!storage)
    return
  try {
    storage.removeItem(`${PERSISTED_STORAGE_PREFIX}${key}`)
  }
  catch {
    // Ignore storage removal failures (e.g. restricted storage environments).
  }
}

export function clearPersistedSnapshots(keys: string[]): void {
  for (const key of keys) {
    if (!key)
      continue
    cacheUpdatedAt.delete(key)
    removePersistedSnapshot(key)
  }
}

export function recordCacheFresh<T>(key: string, value?: T, timestamp = Date.now()): void {
  if (!key)
    return
  markCacheFresh(key, timestamp)
  if (value !== undefined && value !== null && PERSISTED_SNAPSHOT_KEYS.has(key))
    writePersistedSnapshot(key, value, { timestamp })
}

export function revalidateIfStale(
  key: string,
  refreshFn: () => Promise<unknown> | unknown,
  maxAgeMs: number,
  options?: { now?: number },
): Promise<boolean> {
  if (!isClientRuntime() || !key)
    return Promise.resolve(false)
  const now = options?.now ?? Date.now()
  if (!isCacheStale(key, maxAgeMs, now))
    return Promise.resolve(false)

  const existing = inFlightRevalidations.get(key)
  if (existing)
    return existing

  const promise = Promise.resolve()
    .then(() => refreshFn())
    .then((result) => {
      if (result === false)
        return false
      markCacheFresh(key, options?.now ?? Date.now())
      return true
    })
    .catch(() => false)
    .finally(() => {
      inFlightRevalidations.delete(key)
    })

  inFlightRevalidations.set(key, promise)
  return promise
}

export function clearClientCacheRuntimeState(): void {
  cacheUpdatedAt.clear()
  inFlightPrefetches.clear()
  inFlightRevalidations.clear()
}

export function notifySwCacheInvalidation(prefixes: string[]): void {
  if (!isClientRuntime() || !prefixes.length)
    return
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('nokiy:sw-invalidate', {
        detail: { prefixes: [...prefixes] },
      }))
    }
  }
  catch {
    // Ignore if CustomEvent/dispatchEvent is unavailable in restricted environments.
  }
}

export function extractPostSlug(input: string): string {
  const clean = input
    .trim()
    .split(/[?#]/, 1)[0]!
    .replace(/^\/+/, '')
    .replace(/^posts\//, '')
    .replace(/\.md$/i, '')
    .replace(/\/+$/, '')

  if (!clean)
    return ''

  return clean
    .split('/')
    .map((segment) => {
      try {
        return decodeURIComponent(segment)
      }
      catch {
        return segment
      }
    })
    .join('/')
}

export function getPayloadCachedData<T>(
  key: string,
  nuxtApp: NuxtApp,
  context: { cause: string },
): T | undefined {
  if (context.cause === 'refresh:manual')
    return undefined
  const value = nuxtApp.payload?.data?.[key] ?? nuxtApp.static?.data?.[key]
  if (value !== undefined) {
    if (isClientRuntime() && nuxtApp.isHydrating && cacheUpdatedAt.get(key) === undefined)
      recordCacheFresh(key, value)
    return value as T
  }

  // Never read localStorage during SSR or initial hydration to prevent Vue hydration mismatches.
  if (!isClientRuntime() || nuxtApp.isHydrating || !PERSISTED_SNAPSHOT_KEYS.has(key))
    return undefined

  const persisted = readPersistedSnapshot<T>(key)
  if (!persisted)
    return undefined

  cacheUpdatedAt.set(key, persisted.updatedAt)
  return persisted.data
}

export function getHydrationCachedData<T>(
  key: string,
  nuxtApp: NuxtApp,
  context: { cause: string },
): T | undefined {
  if (!nuxtApp.isHydrating || context.cause === 'refresh:manual')
    return undefined
  const value = nuxtApp.payload?.data?.[key] ?? nuxtApp.static?.data?.[key]
  return value as T | undefined
}

function collectCachedNotes(nuxtApp: NuxtApp): Map<string, NoteItem> {
  const byRkey = new Map<string, NoteItem>()
  const add = (item?: NoteItem | null) => {
    if (item && typeof item.rkey === 'string' && !byRkey.has(item.rkey))
      byRkey.set(item.rkey, item)
  }

  for (const [entryKey, entryValue] of Object.entries(nuxtApp.payload?.data ?? {})) {
    if (!entryValue || typeof entryValue !== 'object')
      continue
    if (entryKey.startsWith('note:')) {
      const detail = entryValue as Partial<NoteDetail>
      if (detail.rkey) {
        add(detail as NoteItem)
        if (Array.isArray(detail.ancestors))
          detail.ancestors.forEach(add)
        if (Array.isArray(detail.replies))
          detail.replies.forEach(add)
      }
    }
    else if (entryKey.startsWith('notes:') && Array.isArray((entryValue as { items?: unknown }).items)) {
      ;(entryValue as { items: NoteItem[] }).items.forEach(add)
    }
    else if (entryKey.startsWith('timeline:') && Array.isArray((entryValue as { items?: unknown }).items)) {
      for (const item of (entryValue as { items: TimelineItem[] }).items) {
        if (item.kind === 'note')
          add(item.note)
      }
    }
  }

  return byRkey
}

export function findCachedNote(
  rkey: string,
  key: string,
  nuxtApp: NuxtApp,
  context: { cause: string },
): NoteItem | undefined {
  const direct = getPayloadCachedData<NoteItem>(key, nuxtApp, context)
  if (direct)
    return direct
  if (context.cause === 'refresh:manual' || !rkey)
    return undefined
  return collectCachedNotes(nuxtApp).get(rkey)
}

export function findCachedNoteDetail(
  rkey: string,
  nuxtApp: NuxtApp,
): { detail: NoteDetail, hasAllAncestors: boolean } | null {
  if (!rkey)
    return null

  const direct = nuxtApp.payload?.data?.[`note:${rkey}`] as NoteDetail | undefined
  if (direct && direct.rkey === rkey && Array.isArray(direct.ancestors))
    return { detail: direct, hasAllAncestors: true }

  const byRkey = collectCachedNotes(nuxtApp)
  const target = byRkey.get(rkey)
  if (!target)
    return null

  const ancestors: NoteItem[] = []
  const seen = new Set<string>([target.rkey])
  let cursor = target.replyTo
  let hasAllAncestors = true
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor)
    const parent = byRkey.get(cursor)
    if (!parent) {
      hasAllAncestors = false
      break
    }
    ancestors.unshift(parent)
    cursor = parent.replyTo
  }

  const replies = [...byRkey.values()].filter(
    item => item.rkey !== target.rkey && !seen.has(item.rkey) && item.replyTo === target.rkey,
  )
  replies.sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt))

  return {
    detail: { ...target, ancestors, replies },
    hasAllAncestors,
  }
}

function runDedupedPrefetch<T>(
  cacheKey: string,
  task: () => Promise<T | null>,
): Promise<T | null> {
  const existing = inFlightPrefetches.get(cacheKey)
  if (existing)
    return existing as Promise<T | null>

  const promise = task()
    .catch(() => null)
    .finally(() => {
      inFlightPrefetches.delete(cacheKey)
    })

  inFlightPrefetches.set(cacheKey, promise)
  return promise
}

export function prefetchNoteDetail(
  rkey: string,
  nuxtApp: NuxtApp,
  options?: PrefetchOptions,
): Promise<NoteDetail | null> {
  if (!isClientRuntime() || !rkey || shouldSkipPrefetch(options?.connection))
    return Promise.resolve(null)

  const cacheKey = `note:${rkey}`
  const payloadData = ensurePayloadData(nuxtApp)
  const existing = payloadData[cacheKey] as NoteDetail | undefined
  if (existing && Array.isArray(existing.ancestors))
    return Promise.resolve(existing)

  const fetcher = options?.fetcher ?? defaultFetcher
  return runDedupedPrefetch<NoteDetail>(cacheKey, async () => {
    const detail = await fetcher<NoteDetail>(`/api/notes/${encodeURIComponent(rkey)}`)
    if (detail && detail.rkey === rkey && Array.isArray(detail.ancestors)) {
      payloadData[cacheKey] = detail
      markCacheFresh(cacheKey, options?.now ?? Date.now())
      return detail
    }
    return null
  })
}

export function prefetchPostDetail(
  slug: string,
  nuxtApp: NuxtApp,
  options?: PrefetchOptions,
): Promise<PostDetail | null> {
  const normalizedSlug = extractPostSlug(slug)
  if (!isClientRuntime() || !normalizedSlug || shouldSkipPrefetch(options?.connection))
    return Promise.resolve(null)

  const cacheKey = `post:${normalizedSlug}`
  const payloadData = ensurePayloadData(nuxtApp)
  const existing = payloadData[cacheKey] as PostDetail | undefined
  if (existing && typeof existing.renderedHtml === 'string')
    return Promise.resolve(existing)

  const fetcher = options?.fetcher ?? defaultFetcher
  const encodedPath = normalizedSlug.split('/').map(encodeURIComponent).join('/')
  return runDedupedPrefetch<PostDetail>(cacheKey, async () => {
    const detail = await fetcher<PostDetail>(`/api/posts/${encodedPath}`)
    if (detail && typeof detail.renderedHtml === 'string') {
      payloadData[cacheKey] = detail
      markCacheFresh(cacheKey, options?.now ?? Date.now())
      return detail
    }
    return null
  })
}

export function prefetchPhotoDetail(
  identifier: string,
  nuxtApp: NuxtApp,
  options?: PrefetchOptions,
): Promise<PhotoItem | null> {
  const cleanId = identifier.trim()
  if (!isClientRuntime() || !cleanId || shouldSkipPrefetch(options?.connection))
    return Promise.resolve(null)

  const cacheKey = `photo:${cleanId}`
  const cached = findCachedPhoto(cleanId, cacheKey, nuxtApp, { cause: 'initial' })
  if (cached)
    return Promise.resolve(cached)

  const payloadData = ensurePayloadData(nuxtApp)
  const fetcher = options?.fetcher ?? defaultFetcher
  return runDedupedPrefetch<PhotoItem>(cacheKey, async () => {
    const photo = await fetcher<PhotoItem>(`/api/photos/${encodeURIComponent(cleanId)}`)
    if (photo && typeof photo.rkey === 'string') {
      payloadData[cacheKey] = photo
      markCacheFresh(cacheKey, options?.now ?? Date.now())
      return photo
    }
    return null
  })
}

export function prefetchPhotosGallery(
  nuxtApp: NuxtApp,
  options?: PrefetchOptions,
): Promise<{ items: PhotoItem[], total: number, timeZone?: string } | null> {
  if (!isClientRuntime() || shouldSkipPrefetch(options?.connection))
    return Promise.resolve(null)

  const cacheKey = 'photos-gallery'
  const payloadData = ensurePayloadData(nuxtApp)
  const existing = payloadData[cacheKey] as { items: PhotoItem[], total: number, timeZone?: string } | undefined
  if (existing && Array.isArray(existing.items))
    return Promise.resolve(existing)

  const fetcher = options?.fetcher ?? defaultFetcher
  return runDedupedPrefetch<{ items: PhotoItem[], total: number, timeZone?: string }>(cacheKey, async () => {
    const res = await fetcher<{ items: PhotoItem[], total: number, timeZone?: string }>('/api/photos?limit=200')
    if (res && Array.isArray(res.items)) {
      payloadData[cacheKey] = res
      recordCacheFresh(cacheKey, res, options?.now ?? Date.now())
      return res
    }
    return null
  })
}

export async function prefetchCoreTabData(
  nuxtApp: NuxtApp,
  currentPath: string,
  options?: CoreTabPrefetchOptions,
): Promise<void> {
  if (!isClientRuntime() || shouldSkipPrefetch(options?.connection))
    return

  const normalizedPath = normalizeRoutePath(currentPath)
  if (normalizedPath.startsWith('/admin') || normalizedPath.startsWith('/oauth'))
    return

  const payloadData = ensurePayloadData(nuxtApp)
  const fetcher = options?.fetcher ?? defaultFetcher
  const staggerMs = options?.staggerMs ?? DEFAULT_CORE_PREFETCH_STAGGER_MS

  const missingTargets = CORE_TAB_PREFETCH_TARGETS.filter(
    target => target.path !== normalizedPath && payloadData[target.key] === undefined,
  )

  for (let i = 0; i < missingTargets.length; i += 1) {
    const target = missingTargets[i]!
    if (i > 0 && staggerMs > 0)
      await delay(staggerMs)
    if (shouldSkipPrefetch(options?.connection))
      break
    if (payloadData[target.key] !== undefined)
      continue

    await runDedupedPrefetch<unknown>(target.key, async () => {
      const res = await fetcher<unknown>(target.url)
      if (res !== undefined && res !== null) {
        payloadData[target.key] = res
        recordCacheFresh(target.key, res, options?.now ?? Date.now())
        return res
      }
      return null
    })
  }
}

export function findCachedPostSummary(
  slug: string,
  nuxtApp: NuxtApp,
): PostSummary | undefined {
  if (!slug)
    return undefined

  for (const [entryKey, entryValue] of Object.entries(nuxtApp.payload?.data ?? {})) {
    if (!entryValue || typeof entryValue !== 'object')
      continue
    if (entryKey.startsWith('posts-list:') && Array.isArray((entryValue as { items?: unknown }).items)) {
      const match = (entryValue as { items: PostSummary[] }).items.find(item => item.slug === slug)
      if (match)
        return match
    }
    if (entryKey.startsWith('timeline:') && Array.isArray((entryValue as { items?: unknown }).items)) {
      const timelineMatch = (entryValue as { items: TimelineItem[] }).items.find(
        item => item.kind === 'post' && item.post.slug === slug,
      )
      if (timelineMatch?.kind === 'post')
        return timelineMatch.post
    }
  }

  return undefined
}

export function findCachedPhoto(
  identifier: string,
  key: string,
  nuxtApp: NuxtApp,
  context: { cause: string },
): PhotoItem | undefined {
  const direct = getPayloadCachedData<PhotoItem>(key, nuxtApp, context)
  if (direct)
    return direct
  if (context.cause === 'refresh:manual' || !identifier)
    return undefined

  const lower = identifier.toLowerCase()
  for (const [entryKey, entryValue] of Object.entries(nuxtApp.payload?.data ?? {})) {
    if (!entryValue || typeof entryValue !== 'object')
      continue
    if ((entryKey === 'photos-gallery' || entryKey === 'admin-photos') && Array.isArray((entryValue as { items?: unknown }).items)) {
      const match = (entryValue as { items: PhotoItem[] }).items.find(
        item => item.rkey === identifier
          || item.slug === identifier
          || item.rkey.toLowerCase() === lower
          || item.slug?.toLowerCase() === lower,
      )
      if (match)
        return match
    }
  }

  return undefined
}
