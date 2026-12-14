import type { TimelineItem } from '#shared/atproto'

export function getTimelineItemYear(item: TimelineItem): number {
  if (item.kind === 'photo')
    return Number(item.photos.date.slice(0, 4))
  return new Date(item.timestamp).getUTCFullYear()
}

export function isSameTimelineYear(a?: TimelineItem, b?: TimelineItem): boolean {
  return Boolean(a && b && getTimelineItemYear(a) === getTimelineItemYear(b))
}

export function shouldShowTimelineKindIcon(item: TimelineItem, prev?: TimelineItem): boolean {
  if (!prev)
    return true
  if (!isSameTimelineYear(item, prev))
    return true
  return prev.kind !== item.kind
}
