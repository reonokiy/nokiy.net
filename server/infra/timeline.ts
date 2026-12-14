import type { PhotoItem, TimelineItem, TimelineKind, TimelineResponse } from '../../shared/atproto'
import type { ContentRepository } from './db/repository'
import { normalizeTimeZone, toSiteDateKey } from '../../shared/atproto'
import { normalizePagination } from './db/pool'

export interface ListTimelineQuery {
  kind?: 'all' | TimelineKind
  tag?: string
  timeZone?: string
  limit?: number
  offset?: number
}

const TIMELINE_PHOTO_SCAN_PAGE_SIZE = 500
const TIMELINE_PHOTO_SCAN_LIMIT = 5000

async function fetchPhotosForTimeline(
  repo: ContentRepository,
  tag?: string,
): Promise<PhotoItem[]> {
  const collected: PhotoItem[] = []
  let offset = 0

  while (collected.length < TIMELINE_PHOTO_SCAN_LIMIT) {
    const batch = await repo.listPhotos({
      tag,
      sort: 'created',
      limit: TIMELINE_PHOTO_SCAN_PAGE_SIZE,
      offset,
    })
    if (!batch.items.length)
      break
    collected.push(...batch.items)
    offset += batch.items.length
    if (collected.length >= batch.total || batch.items.length < TIMELINE_PHOTO_SCAN_PAGE_SIZE)
      break
  }

  return collected.slice(0, TIMELINE_PHOTO_SCAN_LIMIT)
}

function pushUniqueTrimmed(target: string[], seen: Set<string>, value?: string) {
  const trimmed = value?.trim()
  if (!trimmed || seen.has(trimmed))
    return
  seen.add(trimmed)
  target.push(trimmed)
}

function groupPhotosByUploadDay(
  photos: PhotoItem[],
  options: { timeZone: string, tag?: string },
): TimelineItem[] {
  const ordered = [...photos].sort((a, b) =>
    +new Date(b.createdAt) - +new Date(a.createdAt) || b.rkey.localeCompare(a.rkey),
  )

  interface DayBucket {
    date: string
    timestamp: string
    count: number
    rkeys: string[]
    locations: string[]
    locationSet: Set<string>
    cameras: string[]
    cameraSet: Set<string>
    tags: string[]
    tagSet: Set<string>
  }

  const buckets = new Map<string, DayBucket>()

  for (const photo of ordered) {
    const date = toSiteDateKey(photo.createdAt, options.timeZone) || photo.createdAt.slice(0, 10)
    let bucket = buckets.get(date)
    if (!bucket) {
      bucket = {
        date,
        timestamp: photo.createdAt,
        count: 0,
        rkeys: [],
        locations: [],
        locationSet: new Set<string>(),
        cameras: [],
        cameraSet: new Set<string>(),
        tags: [],
        tagSet: new Set<string>(),
      }
      buckets.set(date, bucket)
    }
    else if (+new Date(photo.createdAt) > +new Date(bucket.timestamp)) {
      bucket.timestamp = photo.createdAt
    }

    bucket.count += 1
    bucket.rkeys.push(photo.rkey)
    pushUniqueTrimmed(bucket.locations, bucket.locationSet, photo.location)
    pushUniqueTrimmed(bucket.cameras, bucket.cameraSet, photo.camera)
    for (const photoTag of photo.tags)
      pushUniqueTrimmed(bucket.tags, bucket.tagSet, photoTag)
  }

  return Array.from(buckets.values(), bucket => ({
    kind: 'photo' as const,
    id: `photo-day:${bucket.date}`,
    timestamp: bucket.timestamp,
    photos: {
      date: bucket.date,
      count: bucket.count,
      path: options.tag
        ? `/photos?date=${bucket.date}&tag=${encodeURIComponent(options.tag)}`
        : `/photos?date=${bucket.date}`,
      locations: bucket.locations,
      cameras: bucket.cameras,
      tags: bucket.tags,
      rkeys: bucket.rkeys,
    },
  }))
}

export async function listMixedTimeline(
  repo: ContentRepository,
  query: ListTimelineQuery = {},
): Promise<TimelineResponse> {
  const kind = query.kind ?? 'all'
  const tag = query.tag?.trim() || undefined
  const timeZone = normalizeTimeZone(query.timeZone)
  const { limit, offset } = normalizePagination(query.limit, query.offset, {
    defaultLimit: 40,
    maxLimit: 200,
  })
  const fetchWindow = Math.min(offset + limit + 20, 500)

  const [posts, photos, notesRes] = await Promise.all([
    kind === 'all' || kind === 'post'
      ? repo.listPosts({ includeHidden: false, tag })
      : Promise.resolve([]),
    kind === 'all' || kind === 'photo'
      ? fetchPhotosForTimeline(repo, tag)
      : Promise.resolve([]),
    kind === 'all' || kind === 'note'
      ? repo.listNotes({ includeHidden: false, tag, limit: Math.min(fetchWindow, 500), offset: 0 })
      : Promise.resolve({ items: [], facets: { tags: [] }, total: 0 }),
  ])

  const blogPosts = posts.filter(p => (p.type || 'blog').split('+').includes('blog'))
  const photoGroups = groupPhotosByUploadDay(photos, { timeZone, tag })

  const combined: TimelineItem[] = [
    ...blogPosts.map(post => ({
      kind: 'post' as const,
      id: `post:${post.rkey}`,
      timestamp: post.publishedAt,
      post,
    })),
    ...photoGroups,
    ...notesRes.items.map(note => ({
      kind: 'note' as const,
      id: `note:${note.rkey}`,
      timestamp: note.createdAt,
      note,
    })),
  ]

  combined.sort((a, b) => +new Date(b.timestamp) - +new Date(a.timestamp) || b.id.localeCompare(a.id))

  const total = kind === 'all'
    ? blogPosts.length + photoGroups.length + notesRes.total
    : kind === 'post'
      ? blogPosts.length
      : kind === 'photo'
        ? photoGroups.length
        : notesRes.total

  return {
    items: combined.slice(offset, offset + limit),
    total,
  }
}
