import type { CachedLinkCard, NoteRecord } from '../../shared/atproto'
import type { ContentRepository } from '../infra/db/repository'
import type { PdsReader } from '../infra/pds/client'
import { NOTE_COLLECTION, noteRecordCodec } from '../../shared/atproto'
import { resolveCachedLinkPreview } from '../infra/link-preview'
import { renderNoteMarkdown } from '../infra/markdown/note-render'

export async function syncNotesFromPds(deps: {
  pdsReader: PdsReader
  repo: ContentRepository
  did: string
  force?: boolean
  fetchRichLinkMetadata?: boolean
  fetchLinkPreviews?: boolean
  fetchImpl?: typeof fetch
  validatePublicUrl?: (url: string) => Promise<void>
}): Promise<{ synced: number, rendered: number, deleted: number }> {
  const records = await deps.pdsReader.listAllRecords<unknown>(deps.did, NOTE_COLLECTION)
  const validRecords: Array<{ rkey: string, cid: string, value: NoteRecord }> = []
  for (const item of records) {
    const parsed = noteRecordCodec.safeParse(item.value)
    if (!parsed.success)
      continue
    validRecords.push({ rkey: item.rkey, cid: item.cid, value: parsed.data })
  }
  const activeRkeys = validRecords.map(item => item.rkey)

  const deleted = await deps.repo.deleteRemovedNotes(activeRkeys)
  const existingCids = await deps.repo.getNoteCidMap()
  let rendered = 0

  for (const item of validRecords) {
    if (!deps.force && existingCids.get(item.rkey) === item.cid)
      continue

    const value = item.value
    const { html: renderedHtml, excerpt } = await renderNoteMarkdown(value.content, {
      fetchRichLinkMetadata: deps.fetchRichLinkMetadata ?? true,
      fetchImpl: deps.fetchImpl,
      validatePublicUrl: deps.validatePublicUrl,
    })

    let linkCard: CachedLinkCard | null = null
    if (!value.attachments?.length && value.content.trim()) {
      const resolved = await resolveCachedLinkPreview({
        markdown: value.content,
        repo: deps.repo,
        allowFetch: deps.fetchLinkPreviews ?? deps.fetchRichLinkMetadata ?? true,
        fetchImpl: deps.fetchImpl,
        validatePublicUrl: deps.validatePublicUrl,
      })
      linkCard = resolved.linkCard ?? null
    }

    rendered++

    await deps.repo.upsertNote({
      rkey: item.rkey,
      cid: item.cid,
      contentMd: value.content,
      renderedHtml,
      excerpt: excerpt || value.excerpt?.trim() || '',
      lang: value.lang,
      tags: value.tags.map(t => t.toLowerCase()),
      attachments: value.attachments ?? [],
      linkCard,
      reply: value.reply ?? null,
      forward: value.forward ?? null,
      origin: value.origin,
      bskyPostUri: value.syndication?.bsky?.uri ?? null,
      bskyPostCid: value.syndication?.bsky?.cid ?? null,
      hidden: value.hidden,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt || value.createdAt,
    })
  }

  return { synced: activeRkeys.length, rendered, deleted }
}
