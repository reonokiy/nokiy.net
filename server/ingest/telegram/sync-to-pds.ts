import type { NoteAttachmentRecord, NoteRecord, StrongRef } from '../../../shared/atproto'
import type { PdsReader, PdsWriter } from '../../infra/pds/client'
import type { TelegramBotClient } from './client'
import type { TelegramMessage } from './types'
import {
  CURRENT_PDS_SCHEMA_VERSION,
  NOTE_COLLECTION,
  noteRecordCodec,
} from '../../../shared/atproto'
import { extractNoteExcerpt } from '../../infra/markdown/note-render'
import { buildBskyPostRecord } from '../../infra/pds/bsky-appview'
import {
  buildTelegramChannelRkey,
  buildTelegramPublicUrl,
  extractForwardedInfo,
  telegramEntitiesToMarkdown,
} from './entities'
import { ingestTelegramMessageMedia } from './media'

export interface SyncTelegramResult {
  written: boolean
  rkey?: string
  uri?: string
  cid?: string
  mediaUploaded: number
}

function detectLanguage(text: string): string {
  if (/[\u3040-\u30FF]/.test(text))
    return 'ja'
  if (/[\u4E00-\u9FFF]/.test(text))
    return 'zh'
  return 'en'
}

function extractMessageTextAndEntities(messages: TelegramMessage[]): {
  markdown: string
  tags: string[]
} {
  const sections: string[] = []
  const tags = new Set<string>()

  for (const msg of messages) {
    if (msg.text) {
      const parsed = telegramEntitiesToMarkdown(msg.text, msg.entities)
      if (parsed.markdown)
        sections.push(parsed.markdown)
      for (const t of parsed.tags)
        tags.add(t)
    }
    if (msg.caption) {
      const parsed = telegramEntitiesToMarkdown(msg.caption, msg.caption_entities)
      if (parsed.markdown)
        sections.push(parsed.markdown)
      for (const t of parsed.tags)
        tags.add(t)
    }
  }

  return {
    markdown: sections.join('\n\n'),
    tags: [...tags],
  }
}

async function findExistingNoteRecord(params: {
  pdsReader: PdsReader
  mainDid: string
  primaryRkey: string
  message: TelegramMessage
  isEdit: boolean
}): Promise<{ rkey: string, value: NoteRecord } | null> {
  const direct = await params.pdsReader.getRecord<unknown>(
    params.mainDid,
    NOTE_COLLECTION,
    params.primaryRkey,
  )
  if (direct?.value) {
    const parsed = noteRecordCodec.safeParse(direct.value)
    if (parsed.success)
      return { rkey: direct.rkey, value: parsed.data }
  }

  if (params.isEdit && params.message.media_group_id) {
    const all = await params.pdsReader.listAllRecords<unknown>(params.mainDid, NOTE_COLLECTION)
    const chatId = String(params.message.chat.id)
    for (const rec of all) {
      const parsed = noteRecordCodec.safeParse(rec.value)
      if (!parsed.success)
        continue
      const origin = parsed.data.origin
      if (
        origin.kind === 'telegram'
        && origin.channelId === chatId
        && Array.isArray(origin.groupedMessageIds)
        && origin.groupedMessageIds.includes(params.message.message_id)
      ) {
        return { rkey: rec.rkey, value: parsed.data }
      }
    }
  }

  return null
}

function buildBlueskyCrosspostText(plainText: string, noteUrl: string): string {
  const maxBody = 270
  const cleaned = plainText.trim()
  if (cleaned.length <= maxBody)
    return `${cleaned}\n\n${noteUrl}`.trim()
  return `${cleaned.slice(0, maxBody - 1).trimEnd()}…\n\n${noteUrl}`
}

export async function syncTelegramMessagesToPds(deps: {
  messages: TelegramMessage[]
  isEdit?: boolean
  channelUsername?: string
  siteOrigin?: string
  mainDid: string
  pdsReader: PdsReader
  pdsWriter: PdsWriter
  telegramClient?: TelegramBotClient
  crosspostBsky?: boolean
}): Promise<SyncTelegramResult> {
  if (!deps.messages.length)
    return { written: false, mediaUploaded: 0 }

  const sorted = [...deps.messages].sort((a, b) => a.message_id - b.message_id)
  const primary = sorted[0]!
  const primaryRkey = buildTelegramChannelRkey(primary.chat.id, primary.message_id)
  const isEdit = Boolean(deps.isEdit)

  const existing = await findExistingNoteRecord({
    pdsReader: deps.pdsReader,
    mainDid: deps.mainDid,
    primaryRkey,
    message: primary,
    isEdit,
  })

  const targetRkey = existing?.rkey ?? primaryRkey
  const existingMediaByUniqueId = new Map<string, NoteAttachmentRecord>()
  for (const m of existing?.value.attachments ?? []) {
    if (m.fileUniqueId)
      existingMediaByUniqueId.set(m.fileUniqueId, m)
  }

  const { markdown, tags } = extractMessageTextAndEntities(sorted)
  const attachments: NoteAttachmentRecord[] = []
  let mediaUploaded = 0

  if (deps.telegramClient) {
    for (const msg of sorted) {
      const ingested = await ingestTelegramMessageMedia({
        message: msg,
        telegramClient: deps.telegramClient,
        pdsWriter: deps.pdsWriter,
        existingMediaByUniqueId,
      })
      attachments.push(...ingested.media)
      mediaUploaded += ingested.uploadedBlobs
    }
  }

  // On an edited item from an album, keep all untouched items' media from the existing record
  if (isEdit && primary.media_group_id && existing?.value.attachments?.length && sorted.length === 1) {
    const merged: NoteAttachmentRecord[] = [...existing.value.attachments]
    const indexByUniqueId = new Map<string, number>()
    for (const [index, item] of merged.entries()) {
      if (item.fileUniqueId)
        indexByUniqueId.set(item.fileUniqueId, index)
    }

    for (const m of attachments) {
      const existingIndex = m.fileUniqueId ? indexByUniqueId.get(m.fileUniqueId) : undefined
      if (existingIndex !== undefined) {
        merged[existingIndex] = m
      }
      else {
        if (m.fileUniqueId)
          indexByUniqueId.set(m.fileUniqueId, merged.length)
        merged.push(m)
      }
    }

    attachments.splice(0, attachments.length, ...merged)
  }

  if (!markdown && attachments.length === 0)
    return { written: false, mediaUploaded }

  const prevTelegramOrigin = existing?.value.origin.kind === 'telegram' ? existing.value.origin : undefined
  const username = primary.chat.username || deps.channelUsername || prevTelegramOrigin?.channelUsername
  const primaryMsgId = prevTelegramOrigin?.messageId ?? primary.message_id
  const groupedMessageIds = prevTelegramOrigin?.groupedMessageIds
    ?? (sorted.length > 1 ? sorted.map(m => m.message_id) : undefined)

  const replyMsg = primary.reply_to_message && String(primary.reply_to_message.chat.id) === String(primary.chat.id)
    ? primary.reply_to_message
    : undefined
  const replyToRkey = replyMsg
    ? buildTelegramChannelRkey(primary.chat.id, replyMsg.message_id)
    : existing?.value.reply?.toRkey
  const replyExcerpt = replyMsg
    ? (extractNoteExcerpt(replyMsg.text || replyMsg.caption || '', 140) || existing?.value.reply?.excerpt)
    : existing?.value.reply?.excerpt
  const reply = replyToRkey
    ? { toRkey: replyToRkey, ...(replyExcerpt ? { excerpt: replyExcerpt } : {}) }
    : undefined

  const extractedForward = extractForwardedInfo(primary)
  const forwardFromName = extractedForward.forwardedFrom ?? existing?.value.forward?.fromName
  const forwardFromUrl = extractedForward.forwardedFromUrl ?? existing?.value.forward?.fromUrl
  const isForwarded = Boolean(extractedForward.forwarded || existing?.value.forward || forwardFromName || forwardFromUrl)
  const forward = isForwarded
    ? {
        ...(forwardFromName ? { fromName: forwardFromName } : {}),
        ...(forwardFromUrl ? { fromUrl: forwardFromUrl } : {}),
      }
    : undefined

  const createdAt = existing?.value.createdAt ?? new Date(primary.date * 1000).toISOString()
  const updatedAt = primary.edit_date
    ? new Date(primary.edit_date * 1000).toISOString()
    : (isEdit ? new Date().toISOString() : createdAt)
  const excerpt = extractNoteExcerpt(markdown)

  let bskyPost: StrongRef | undefined = existing?.value.syndication?.bsky
  if (!isEdit && deps.crosspostBsky && !bskyPost) {
    try {
      const noteUrl = `${(deps.siteOrigin || 'https://nokiy.net').replace(/\/+$/, '')}/notes/${encodeURIComponent(targetRkey)}`
      const images = attachments
        .filter((m): m is Extract<NoteAttachmentRecord, { kind: 'image' }> => m.kind === 'image')
        .slice(0, 4)
        .map(m => ({
          blob: m.blob,
          alt: m.alt || excerpt || 'Note image',
          ...(m.dimensions ? { aspectRatio: m.dimensions } : {}),
        }))
      const postRecord = buildBskyPostRecord({
        text: buildBlueskyCrosspostText(excerpt || markdown, noteUrl),
        createdAt,
        lang: detectLanguage(markdown),
        ...(images.length ? { images } : {}),
      })
      const createdBsky = await deps.pdsWriter.createRecord('app.bsky.feed.post', postRecord)
      bskyPost = { uri: createdBsky.uri, cid: createdBsky.cid }
    }
    catch {
      // Cross-post failure should never block note archival in PDS
    }
  }

  const publicUrl = buildTelegramPublicUrl(username, primaryMsgId)
  const record: NoteRecord = noteRecordCodec.parseCurrent({
    $type: NOTE_COLLECTION,
    schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
    content: markdown,
    ...(excerpt ? { excerpt } : {}),
    lang: detectLanguage(markdown),
    tags,
    hidden: existing?.value.hidden ?? false,
    ...(attachments.length ? { attachments } : {}),
    ...(reply ? { reply } : {}),
    ...(forward ? { forward } : {}),
    origin: {
      kind: 'telegram',
      channelId: String(primary.chat.id),
      ...(username ? { channelUsername: username } : {}),
      messageId: primaryMsgId,
      ...(groupedMessageIds ? { groupedMessageIds } : {}),
      ...(publicUrl ? { url: publicUrl } : {}),
      ...(primary.edit_date ? { editedAt: new Date(primary.edit_date * 1000).toISOString() } : {}),
    },
    ...(bskyPost ? { syndication: { bsky: bskyPost } } : {}),
    createdAt,
    updatedAt,
  })

  const put = await deps.pdsWriter.putRecord(
    NOTE_COLLECTION,
    targetRkey,
    record as unknown as Record<string, unknown>,
  )

  return {
    written: true,
    rkey: targetRkey,
    uri: put.uri,
    cid: put.cid,
    mediaUploaded,
  }
}
