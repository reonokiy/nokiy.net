import type { BlobRef, RichTextFacet } from '../../../shared/atproto'
import type { UpsertCommentInput } from '../db/repository'
import {
  BSKY_POST_COLLECTION,
  bskyProfileUrl,
  extractTextFacets,
} from '../../../shared/atproto'
import { sanitizeExternalUrl } from '../security'

export interface FlattenedBskyThread {
  likeCount: number
  replyCount: number
  comments: UpsertCommentInput[]
}

export async function fetchBskyPostThread(options: {
  appViewUrl: string
  postUri: string
  targetKey: string
  depth?: number
  http?: typeof fetch
}): Promise<FlattenedBskyThread> {
  const http = options.http ?? fetch
  const baseUrl = options.appViewUrl.replace(/\/+$/, '')
  const params = new URLSearchParams({
    uri: options.postUri,
    depth: String(options.depth ?? 8),
  })
  const res = await http(`${baseUrl}/xrpc/app.bsky.feed.getPostThread?${params.toString()}`, {
    signal: AbortSignal.timeout(15_000),
  })
  if (res.status === 404 || res.status === 400)
    return { likeCount: 0, replyCount: 0, comments: [] }
  if (!res.ok)
    throw new Error(`Bluesky getPostThread failed with HTTP ${res.status}`)

  const payload = await res.json() as { thread?: any }
  const root = payload.thread
  if (!root || root.$type !== 'app.bsky.feed.defs#threadViewPost' || !root.post)
    return { likeCount: 0, replyCount: 0, comments: [] }

  const comments: UpsertCommentInput[] = []
  const visited = new Set<string>()
  const rootUri = String(root.post.uri)
  visited.add(rootUri)

  function walk(node: any, parentUri: string | null) {
    if (!node || node.$type !== 'app.bsky.feed.defs#threadViewPost' || !node.post)
      return
    const post = node.post
    const record = post.record ?? {}
    const author = post.author ?? {}
    const uri = String(post.uri)
    if (!uri || visited.has(uri))
      return
    visited.add(uri)

    const cid = String(post.cid)
    const handle = author.handle ? String(author.handle) : undefined

    comments.push({
      uri,
      cid,
      targetKey: options.targetKey,
      parentUri: parentUri === rootUri ? null : parentUri,
      source: 'bsky',
      authorDid: author.did ? String(author.did) : null,
      authorHandle: handle ?? null,
      authorName: String(author.displayName || handle || author.did || 'Bluesky user'),
      authorUrl: handle ? bskyProfileUrl(handle) : null,
      authorAvatar: author.avatar ? sanitizeExternalUrl(String(author.avatar)) ?? null : null,
      text: String(record.text ?? ''),
      facets: Array.isArray(record.facets) ? record.facets as RichTextFacet[] : null,
      likeCount: Number(post.likeCount || 0),
      createdAt: String(record.createdAt || post.indexedAt || new Date().toISOString()),
    })

    for (const child of node.replies ?? [])
      walk(child, uri)
  }

  for (const reply of root.replies ?? [])
    walk(reply, rootUri)

  return {
    likeCount: Number(root.post.likeCount || 0),
    replyCount: comments.length,
    comments,
  }
}

export function buildBskyPostRecord(input: {
  text: string
  createdAt?: string
  lang?: string
  images?: Array<{ blob: BlobRef, alt: string, aspectRatio?: { width: number, height: number } }>
  external?: { uri: string, title: string, description: string, thumb?: BlobRef }
}): Record<string, unknown> {
  const facets = extractTextFacets(input.text)
  const record: Record<string, unknown> = {
    $type: BSKY_POST_COLLECTION,
    text: input.text,
    createdAt: input.createdAt ?? new Date().toISOString(),
  }
  if (input.lang)
    record.langs = [input.lang]
  if (facets.length > 0)
    record.facets = facets
  if (input.images?.length) {
    record.embed = {
      $type: 'app.bsky.embed.images',
      images: input.images.slice(0, 4).map(img => ({
        image: img.blob,
        alt: img.alt,
        ...(img.aspectRatio ? { aspectRatio: img.aspectRatio } : {}),
      })),
    }
  }
  else if (input.external) {
    record.embed = {
      $type: 'app.bsky.embed.external',
      external: {
        uri: input.external.uri,
        title: input.external.title,
        description: input.external.description,
        ...(input.external.thumb ? { thumb: input.external.thumb } : {}),
      },
    }
  }
  return record
}
