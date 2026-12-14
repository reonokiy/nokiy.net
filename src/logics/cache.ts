import type { NuxtApp } from '#app'
import type { NoteItem, PhotoItem, PostSummary, TimelineItem } from '#shared/atproto'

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

  for (const [entryKey, entryValue] of Object.entries(nuxtApp.payload.data)) {
    if (!entryValue || typeof entryValue !== 'object')
      continue
    if (entryKey.startsWith('notes:') && Array.isArray((entryValue as { items?: unknown }).items)) {
      const match = (entryValue as { items: NoteItem[] }).items.find(item => item.rkey === rkey)
      if (match)
        return match
    }
    if (entryKey.startsWith('timeline:') && Array.isArray((entryValue as { items?: unknown }).items)) {
      const timelineMatch = (entryValue as { items: TimelineItem[] }).items.find(
        item => item.kind === 'note' && item.note.rkey === rkey,
      )
      if (timelineMatch?.kind === 'note')
        return timelineMatch.note
    }
  }

  return undefined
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
