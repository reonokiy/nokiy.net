import type { PostRecord } from '../../shared/atproto'
import type { ContentRepository } from '../infra/db/repository'
import type { PdsReader } from '../infra/pds/client'
import { normalizeSlug, POST_COLLECTION, postRecordCodec } from '../../shared/atproto'
import { renderPostMarkdown } from '../infra/markdown/render'

export async function syncPostsFromPds(deps: {
  pdsReader: PdsReader
  repo: ContentRepository
  did: string
  force?: boolean
  fetchRichLinkMetadata?: boolean
}): Promise<{ synced: number, rendered: number, deleted: number }> {
  const records = await deps.pdsReader.listAllRecords<unknown>(deps.did, POST_COLLECTION)
  const validRecords: Array<{ rkey: string, cid: string, value: PostRecord }> = []
  for (const item of records) {
    const parsed = postRecordCodec.safeParse(item.value)
    if (!parsed.success)
      continue
    validRecords.push({ rkey: item.rkey, cid: item.cid, value: parsed.data })
  }
  const activeRkeys = validRecords.map(item => item.rkey)

  // Delete removed records first so recreated posts reusing a slug cannot collide on UNIQUE(slug)
  const deleted = await deps.repo.deleteRemovedPosts(activeRkeys)
  const existingCids = await deps.repo.getPostCidMap()
  let rendered = 0

  for (const item of validRecords) {
    const value = item.value
    const slug = normalizeSlug(value.slug)

    if (!deps.force && existingCids.get(item.rkey) === item.cid)
      continue

    const { html: renderedHtml, toc } = await renderPostMarkdown(value.content, {
      blobs: value.media?.attachments,
      renderMermaid: true,
      fetchRichLinkMetadata: deps.fetchRichLinkMetadata ?? true,
    })
    rendered++

    await deps.repo.upsertPost({
      rkey: item.rkey,
      slug,
      cid: item.cid,
      title: value.title,
      subtitle: value.subtitle ?? null,
      description: value.description ?? null,
      lang: value.meta.lang,
      type: value.meta.kind,
      duration: value.meta.duration ?? null,
      art: value.meta.art ?? null,
      place: value.meta.place?.name ?? null,
      placeLink: value.meta.place?.url ?? null,
      tags: value.meta.tags,
      ogImageCid: value.media?.ogImage?.ref.$link ?? null,
      contentMd: value.content,
      renderedHtml,
      toc,
      source: value.origin.kind,
      outlineId: value.origin.kind === 'outline' ? value.origin.documentId : null,
      bskyPostUri: value.syndication?.bsky?.uri ?? null,
      bskyPostCid: value.syndication?.bsky?.cid ?? null,
      hidden: value.meta.hidden,
      publishedAt: value.publishedAt,
      updatedAt: value.updatedAt || value.publishedAt,
    })
  }

  return { synced: activeRkeys.length, rendered, deleted }
}
