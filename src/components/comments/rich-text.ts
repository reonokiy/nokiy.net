import type { RichTextFacet } from '#shared/atproto'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'

dayjs.extend(utc)

export interface TextSegment {
  text: string
  href?: string
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export function sanitizeHttpUrl(raw?: string): string | undefined {
  if (!raw)
    return undefined
  try {
    const parsed = new URL(raw.trim())
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      return parsed.href
  }
  catch {
    // Reject invalid URLs
  }
  return undefined
}

export function parseCommentFacets(text: string, facets?: RichTextFacet[]): TextSegment[] {
  if (!facets?.length)
    return [{ text }]

  const bytes = textEncoder.encode(text)
  const sorted = [...facets].sort((a, b) => a.index.byteStart - b.index.byteStart)
  const result: TextSegment[] = []
  let cursor = 0

  for (const facet of sorted) {
    const start = Math.max(cursor, Math.min(facet.index.byteStart, bytes.length))
    const end = Math.max(start, Math.min(facet.index.byteEnd, bytes.length))
    if (start > cursor)
      result.push({ text: textDecoder.decode(bytes.subarray(cursor, start)) })

    const slice = textDecoder.decode(bytes.subarray(start, end))
    const feature = facet.features[0]
    let href: string | undefined
    if (feature?.$type === 'app.bsky.richtext.facet#link')
      href = sanitizeHttpUrl(feature.uri)
    else if (feature?.$type === 'app.bsky.richtext.facet#tag')
      href = `https://bsky.app/hashtag/${encodeURIComponent(feature.tag)}`
    else if (feature?.$type === 'app.bsky.richtext.facet#mention')
      href = `https://bsky.app/profile/${encodeURIComponent(feature.did)}`

    result.push({ text: slice, href })
    cursor = end
  }

  if (cursor < bytes.length)
    result.push({ text: textDecoder.decode(bytes.subarray(cursor)) })

  return result
}

export function formatCommentTime(iso: string, useLocalTime: boolean): string {
  const parsed = useLocalTime ? dayjs(iso) : dayjs.utc(iso)
  if (!parsed.isValid())
    return iso
  return parsed.format('YYYY-MM-DD HH:mm')
}
