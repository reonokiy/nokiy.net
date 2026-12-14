export const DEFAULT_MAIN_DID = 'did:plc:tjrehwuuw7i3adzthya6qcja'
export const DEFAULT_SITE_ORIGIN = 'https://nokiy.net'
export const DEFAULT_BSKY_HANDLE = 'nokiy.net'
export const BSKY_POST_COLLECTION = 'app.bsky.feed.post'

export interface BlobRef {
  $type: 'blob'
  ref: {
    $link: string
  }
  mimeType: string
  size: number
}

export interface StrongRef {
  uri: string
  cid: string
}

export interface RichTextFacet {
  index: {
    byteStart: number
    byteEnd: number
  }
  features: Array<
    | { $type: 'app.bsky.richtext.facet#link', uri: string }
    | { $type: 'app.bsky.richtext.facet#tag', tag: string }
    | { $type: 'app.bsky.richtext.facet#mention', did: string }
  >
}

export function extractRkey(uri: string): string {
  const parts = uri.split('/')
  const rkey = parts[parts.length - 1]
  if (!rkey)
    throw new Error(`Invalid AT URI: ${uri}`)
  return rkey
}

export function buildAtUri(did: string, collection: string, rkey: string): string {
  return `at://${did}/${collection}/${rkey}`
}

export function normalizeSlug(slug: string): string {
  return slug
    .trim()
    .replace(/^\/+/, '')
    .replace(/^posts\//, '')
    .replace(/\.md$/i, '')
    .replace(/\/+$/, '')
}

export function slugToRkey(slug: string): string {
  return normalizeSlug(slug)
    .replaceAll('/', '--')
    .replace(/[^\w.:~-]/g, '-')
    .slice(0, 120)
}

export function isValidDid(did: string): boolean {
  return /^did:[a-z0-9]+:[\w.:%-]{1,256}$/.test(did)
}

export function isValidAtUri(uri: string): boolean {
  return uri.startsWith('at://')
    && uri.length > 5
    && uri.length <= 512
    && !/\s/.test(uri)
}

export function isValidCid(cid: string): boolean {
  return /^[a-z0-9]{20,128}$/i.test(cid)
}

export function isValidRkey(rkey: string): boolean {
  return /^[\w.:~-]{1,128}$/.test(rkey) && rkey !== '.' && rkey !== '..'
}

export type AdaptiveImageFormat = 'jxl' | 'avif' | 'webp' | 'jpeg'

export function blobUrl(cid: string, width?: number, format?: AdaptiveImageFormat): string {
  const base = `/api/blob/${encodeURIComponent(cid)}`
  const params = new URLSearchParams()
  if (width)
    params.set('w', String(width))
  if (format)
    params.set('f', format)
  const qs = params.toString()
  return qs ? `${base}?${qs}` : base
}

export function bskyProfileUrl(handle: string): string {
  return `https://bsky.app/profile/${encodeURIComponent(handle)}`
}

export function gravatarAvatarUrl(avatarHash: string): string {
  return `https://www.gravatar.com/avatar/${encodeURIComponent(avatarHash)}?d=identicon&s=80`
}

export function bskyPostWebUrl(atUri?: string, handle?: string): string | undefined {
  if (!atUri)
    return undefined
  const match = atUri.match(/^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/)
  if (!match)
    return undefined
  const actor = handle || match[1]!
  return `${bskyProfileUrl(actor)}/post/${encodeURIComponent(match[2]!)}`
}

const textEncoder = new TextEncoder()

function utf8ByteLength(value: string): number {
  return textEncoder.encode(value).byteLength
}

export function extractTextFacets(text: string): RichTextFacet[] {
  const facets: RichTextFacet[] = []
  const overlaps = (start: number, end: number) =>
    facets.some(f => start < f.index.byteEnd && end > f.index.byteStart)

  for (const match of text.matchAll(/https?:\/\/[^\s<>"')\]]+/g)) {
    const cleaned = match[0].replace(/[.,;:!?。，；：！？]+$/, '')
    if (!cleaned)
      continue
    const startChar = match.index ?? 0
    const byteStart = utf8ByteLength(text.slice(0, startChar))
    const byteEnd = byteStart + utf8ByteLength(cleaned)
    if (!overlaps(byteStart, byteEnd)) {
      facets.push({
        index: { byteStart, byteEnd },
        features: [{ $type: 'app.bsky.richtext.facet#link', uri: cleaned }],
      })
    }
  }

  for (const match of text.matchAll(/(?:^|\s)(#([^\s#.,;:!?。，；：！？()[\]{}]+))/g)) {
    const full = match[1]
    const tag = match[2]
    if (!full || !tag || tag.length > 64)
      continue
    const startChar = (match.index ?? 0) + match[0].indexOf(full)
    const byteStart = utf8ByteLength(text.slice(0, startChar))
    const byteEnd = byteStart + utf8ByteLength(full)
    if (!overlaps(byteStart, byteEnd)) {
      facets.push({
        index: { byteStart, byteEnd },
        features: [{ $type: 'app.bsky.richtext.facet#tag', tag }],
      })
    }
  }

  facets.sort((a, b) => a.index.byteStart - b.index.byteStart)
  return facets
}
