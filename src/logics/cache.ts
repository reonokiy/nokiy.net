import type { NuxtApp } from '#app'
import type { NoteDetail, NoteItem, PhotoItem, PostSummary, TimelineItem } from '#shared/atproto'

const inFlightNotePrefetches = new Map<string, Promise<NoteDetail | null>>()

export function getPayloadCachedData<T>(
  key: string,
  nuxtApp: NuxtApp,
  context: { cause: string },
): T | undefined {
  if (context.cause === 'refresh:manual')
    return undefined
  const value = nuxtApp.payload.data[key] ?? nuxtApp.static.data[key]
  return value as T | undefined
}

export function getHydrationCachedData<T>(
  key: string,
  nuxtApp: NuxtApp,
  context: { cause: string },
): T | undefined {
  if (!nuxtApp.isHydrating || context.cause === 'refresh:manual')
    return undefined
  const value = nuxtApp.payload.data[key] ?? nuxtApp.static.data[key]
  return value as T | undefined
}

function collectCachedNotes(nuxtApp: NuxtApp): Map<string, NoteItem> {
  const byRkey = new Map<string, NoteItem>()
  const add = (item?: NoteItem | null) => {
    if (item && typeof item.rkey === 'string' && !byRkey.has(item.rkey))
      byRkey.set(item.rkey, item)
  }

  for (const [entryKey, entryValue] of Object.entries(nuxtApp.payload.data)) {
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

  const direct = nuxtApp.payload.data[`note:${rkey}`] as NoteDetail | undefined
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

export function prefetchNoteDetail(rkey: string, nuxtApp: NuxtApp): void {
  if (!import.meta.client || !rkey)
    return
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
  if (connection?.saveData)
    return

  const cacheKey = `note:${rkey}`
  const existing = nuxtApp.payload.data[cacheKey] as NoteDetail | undefined
  if (existing && Array.isArray(existing.ancestors))
    return
  if (inFlightNotePrefetches.has(rkey))
    return

  const promise = $fetch<NoteDetail>(`/api/notes/${encodeURIComponent(rkey)}`)
    .then((detail) => {
      if (detail && detail.rkey === rkey && Array.isArray(detail.ancestors))
        nuxtApp.payload.data[cacheKey] = detail
      return detail
    })
    .catch(() => null)
    .finally(() => {
      inFlightNotePrefetches.delete(rkey)
    })

  inFlightNotePrefetches.set(rkey, promise)
}

export function findCachedPostSummary(
  slug: string,
  nuxtApp: NuxtApp,
): PostSummary | undefined {
  if (!slug)
    return undefined

  for (const [entryKey, entryValue] of Object.entries(nuxtApp.payload.data)) {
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
  for (const [entryKey, entryValue] of Object.entries(nuxtApp.payload.data)) {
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
