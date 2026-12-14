import type { NoteAttachmentRecord } from '../../../shared/atproto'
import type { PdsReader, PdsWriter } from '../../infra/pds/client'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import {
  CURRENT_PDS_SCHEMA_VERSION,
  NOTE_COLLECTION,
  noteRecordCodec,
} from '../../../shared/atproto'
import { extractNoteExcerpt } from '../../infra/markdown/note-render'
import { guessImageMimeType } from '../../infra/pds/cli'
import { sanitizeExternalUrl } from '../../infra/security'
import { guessMimeTypeFromPath } from './client'
import {
  buildTelegramChannelRkey,
  buildTelegramPublicUrl,
  extractHashtagsFromText,
} from './entities'
import { processImageBufferToMedia } from './media'

export interface TelegramExportTextEntity {
  type: string
  text: string
  href?: string
  language?: string
}

export interface TelegramExportMessage {
  id: number
  type: string
  date?: string
  date_unixtime?: string
  edited_unixtime?: string
  text?: string | Array<string | TelegramExportTextEntity>
  text_entities?: TelegramExportTextEntity[]
  photo?: string
  photos?: string[]
  file?: string
  media_type?: string
  mime_type?: string
  width?: number
  height?: number
  duration_seconds?: number
  forwarded?: boolean
  forwarded_from?: string
  forwarded_from_url?: string
  reply_to_message_id?: number
  reply_to_excerpt?: string
}

export interface TelegramExportJson {
  id: number | string
  name?: string
  type?: string
  messages: TelegramExportMessage[]
}

export interface ImportTelegramExportResult {
  totalMessages: number
  notesImported: number
  skippedExisting: number
  mediaUploaded: number
}

function renderExportEntitiesToMarkdown(msg: TelegramExportMessage): { markdown: string, tags: string[] } {
  const tags = new Set<string>()
  let markdown = ''

  if (Array.isArray(msg.text_entities) && msg.text_entities.length > 0) {
    for (const part of msg.text_entities) {
      const txt = part.text || ''
      switch (part.type) {
        case 'bold':
          markdown += txt.trim() ? `**${txt}**` : txt
          break
        case 'italic':
          markdown += txt.trim() ? `*${txt}*` : txt
          break
        case 'strikethrough':
          markdown += txt.trim() ? `~~${txt}~~` : txt
          break
        case 'spoiler':
          markdown += txt.trim() ? `||${txt}||` : txt
          break
        case 'code':
          markdown += `\`${txt}\``
          break
        case 'pre': {
          const lang = (part.language || '').replace(/[^\w+-]/g, '').slice(0, 32)
          markdown += `\n\n\`\`\`${lang}\n${txt.replace(/\n$/, '')}\n\`\`\`\n\n`
          break
        }
        case 'blockquote':
          markdown += `\n\n${txt.trimEnd().split('\n').map(l => `> ${l}`).join('\n')}\n\n`
          break
        case 'text_link': {
          const visibleText = txt.replace(/[\s\u200B-\u200F\u2060]|&(?:lrm|rlm|zwj|zwnj);/gi, '')
          if (!visibleText)
            break
          const safe = sanitizeExternalUrl(part.href)
          markdown += safe ? `[${txt.replace(/[[\]]/g, '\\$&')}](${safe})` : txt
          break
        }
        case 'hashtag': {
          const clean = txt.trim().replace(/^#/, '').toLowerCase()
          if (clean && clean.length <= 64)
            tags.add(clean)
          markdown += txt
          break
        }
        default:
          markdown += txt
      }
    }
  }
  else if (typeof msg.text === 'string') {
    markdown = msg.text
  }
  else if (Array.isArray(msg.text)) {
    markdown = msg.text.map(p => (typeof p === 'string' ? p : p.text || '')).join('')
  }

  markdown = markdown.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  for (const tag of extractHashtagsFromText(markdown))
    tags.add(tag)

  return { markdown, tags: [...tags] }
}

async function resolveSafeExportFile(exportDir: string, relPath: string | undefined): Promise<string | null> {
  if (!relPath)
    return null
  const root = resolve(exportDir)
  const target = resolve(root, relPath)
  if (target !== root && !target.startsWith(`${root}/`))
    return null
  try {
    const info = await stat(target)
    return info.isFile() ? target : null
  }
  catch {
    return null
  }
}

interface GroupedExportEntry {
  primary: TelegramExportMessage
  members: TelegramExportMessage[]
}

function hasExportMedia(msg: TelegramExportMessage): boolean {
  return Boolean(msg.photo || msg.file || (Array.isArray(msg.photos) && msg.photos.length > 0))
}

function hasExportText(msg: TelegramExportMessage): boolean {
  if (Array.isArray(msg.text_entities) && msg.text_entities.some(p => (p.text || '').trim().length > 0))
    return true
  if (typeof msg.text === 'string')
    return msg.text.trim().length > 0
  if (Array.isArray(msg.text))
    return msg.text.some(p => (typeof p === 'string' ? p : p.text || '').trim().length > 0)
  return false
}

/**
 * Telegram Desktop exports multi-photo albums as consecutive messages sharing
 * the same date_unixtime where follow-up items carry media without a new caption.
 */
function groupExportAlbumMessages(sorted: TelegramExportMessage[]): GroupedExportEntry[] {
  const groups: GroupedExportEntry[] = []
  for (const msg of sorted) {
    const prev = groups[groups.length - 1]
    const lastMember = prev?.members[prev.members.length - 1]
    const canJoinAlbum = Boolean(
      prev
      && lastMember
      && prev.members.length < 10
      && hasExportMedia(lastMember)
      && hasExportMedia(msg)
      && !hasExportText(msg)
      && msg.id === lastMember.id + 1
      && msg.date_unixtime
      && msg.date_unixtime === lastMember.date_unixtime
      && (msg.forwarded_from || '') === (prev.primary.forwarded_from || ''),
    )
    if (canJoinAlbum && prev) {
      prev.members.push(msg)
    }
    else {
      groups.push({ primary: msg, members: [msg] })
    }
  }
  return groups
}

export async function importTelegramExportToPds(deps: {
  exportDir: string
  channelIdOverride?: string
  channelUsername?: string
  mainDid: string
  pdsReader: PdsReader
  pdsWriter: PdsWriter
  force?: boolean
  dryRun?: boolean
}): Promise<ImportTelegramExportResult> {
  const resultPath = resolve(deps.exportDir, 'result.json')
  const rawJson = await readFile(resultPath, 'utf8')
  const parsed = JSON.parse(rawJson) as TelegramExportJson
  if (!Array.isArray(parsed.messages))
    throw new TypeError(`Invalid Telegram export format in ${resultPath}`)

  const rawId = deps.channelIdOverride?.trim() || String(parsed.id)
  const channelId = /^\d+$/.test(rawId) && (parsed.type === 'public_channel' || parsed.type === 'private_channel')
    ? `-100${rawId}`
    : rawId

  const messagePosts = parsed.messages
    .filter(m => m.type === 'message')
    .sort((a, b) => a.id - b.id)
  const groupedEntries = groupExportAlbumMessages(messagePosts)

  const existingRecords = await deps.pdsReader.listAllRecords<unknown>(deps.mainDid, NOTE_COLLECTION)
  const existingByRkey = new Map<string, ReturnType<typeof noteRecordCodec.parseCurrent>>()
  for (const rec of existingRecords) {
    const parsedExisting = noteRecordCodec.safeParse(rec.value)
    if (parsedExisting.success)
      existingByRkey.set(rec.rkey, parsedExisting.data)
  }
  const existingRkeys = new Set(existingRecords.map(r => r.rkey))

  let notesImported = 0
  let skippedExisting = 0
  let mediaUploaded = 0

  for (const group of groupedEntries) {
    const msg = group.primary
    const rkey = buildTelegramChannelRkey(channelId, msg.id)
    if (!deps.force && existingRkeys.has(rkey)) {
      skippedExisting++
      continue
    }

    const { markdown, tags } = renderExportEntitiesToMarkdown(msg)
    const attachments: NoteAttachmentRecord[] = []

    for (const member of group.members) {
      const candidatePhotos = [
        ...(Array.isArray(member.photos) ? member.photos : []),
        ...(member.photo ? [member.photo] : []),
      ]
      const seenPaths = new Set<string>()
      for (const relPhoto of candidatePhotos) {
        if (attachments.length >= 10 || seenPaths.has(relPhoto))
          continue
        seenPaths.add(relPhoto)
        const photoPath = await resolveSafeExportFile(deps.exportDir, relPhoto)
        if (!photoPath)
          continue
        if (!deps.dryRun) {
          const bytes = new Uint8Array(await readFile(photoPath))
          const uniqueId = createHash('sha1').update(bytes).digest('hex').slice(0, 16)
          const processed = await processImageBufferToMedia({
            bytes,
            mimeType: guessImageMimeType(photoPath),
            pdsWriter: deps.pdsWriter,
            fileUniqueId: uniqueId,
          })
          attachments.push(processed.media)
          mediaUploaded += processed.uploadedBlobs
        }
      }

      if (candidatePhotos.length === 0 && member.file && attachments.length < 10) {
        const filePath = await resolveSafeExportFile(deps.exportDir, member.file)
        if (!deps.dryRun && filePath) {
          const bytes = new Uint8Array(await readFile(filePath))
          if (bytes.byteLength <= 20 * 1024 * 1024) {
            const uniqueId = createHash('sha1').update(bytes).digest('hex').slice(0, 16)
            const mimeType = member.mime_type || guessMimeTypeFromPath(filePath)
            if (mimeType.startsWith('image/') && !mimeType.includes('svg')) {
              const processed = await processImageBufferToMedia({
                bytes,
                mimeType,
                pdsWriter: deps.pdsWriter,
                fileUniqueId: uniqueId,
              })
              attachments.push(processed.media)
              mediaUploaded += processed.uploadedBlobs
            }
            else {
              const blob = await deps.pdsWriter.uploadBlob(bytes, mimeType)
              mediaUploaded++
              const fileName = basename(filePath)
              if (member.media_type === 'video_file' || member.media_type === 'animation' || mimeType.startsWith('video/')) {
                attachments.push({
                  kind: 'video',
                  blob,
                  ...(member.width && member.height ? { dimensions: { width: Math.round(member.width), height: Math.round(member.height) } } : {}),
                  ...(member.duration_seconds !== undefined ? { durationSec: Math.round(member.duration_seconds) } : {}),
                  fileName,
                  fileUniqueId: uniqueId,
                })
              }
              else if (member.media_type === 'audio_file' || member.media_type === 'voice_message' || mimeType.startsWith('audio/')) {
                attachments.push({
                  kind: 'audio',
                  blob,
                  ...(member.duration_seconds !== undefined ? { durationSec: Math.round(member.duration_seconds) } : {}),
                  fileName,
                  fileUniqueId: uniqueId,
                })
              }
              else {
                attachments.push({
                  kind: 'file',
                  blob,
                  fileName,
                  fileUniqueId: uniqueId,
                })
              }
            }
          }
        }
      }
    }

    if (!markdown && attachments.length === 0)
      continue

    const groupedMessageIds = group.members.length > 1
      ? group.members.map(m => m.id)
      : undefined

    const createdAt = msg.date_unixtime
      ? new Date(Number(msg.date_unixtime) * 1000).toISOString()
      : (msg.date ? new Date(msg.date).toISOString() : new Date().toISOString())
    const updatedAt = msg.edited_unixtime
      ? new Date(Number(msg.edited_unixtime) * 1000).toISOString()
      : createdAt
    const excerpt = extractNoteExcerpt(markdown)

    if (!deps.dryRun) {
      const forwardedFrom = typeof msg.forwarded_from === 'string' && msg.forwarded_from.trim()
        ? msg.forwarded_from.trim().slice(0, 128)
        : undefined
      const forwardedFromUrl = sanitizeExternalUrl(msg.forwarded_from_url)
      const forwarded = Boolean(msg.forwarded || forwardedFrom || forwardedFromUrl)

      const replyToExcerpt = typeof msg.reply_to_excerpt === 'string' && msg.reply_to_excerpt.trim()
        ? msg.reply_to_excerpt.trim().slice(0, 140)
        : undefined

      const publicUrl = buildTelegramPublicUrl(deps.channelUsername, msg.id)

      const existingRecord = existingByRkey.get(rkey)
      const record = noteRecordCodec.parseCurrent({
        $type: NOTE_COLLECTION,
        schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
        content: markdown,
        ...(excerpt ? { excerpt } : {}),
        lang: /[\u4E00-\u9FFF]/.test(markdown) ? 'zh' : 'en',
        tags,
        hidden: existingRecord?.hidden ?? false,
        ...(attachments.length ? { attachments } : {}),
        ...(msg.reply_to_message_id
          ? {
              reply: {
                toRkey: buildTelegramChannelRkey(channelId, msg.reply_to_message_id),
                ...(replyToExcerpt ? { excerpt: replyToExcerpt } : {}),
              },
            }
          : {}),
        ...(forwarded
          ? {
              forward: {
                ...(forwardedFrom ? { fromName: forwardedFrom } : {}),
                ...(forwardedFromUrl ? { fromUrl: forwardedFromUrl } : {}),
              },
            }
          : {}),
        origin: {
          kind: 'telegram',
          channelId,
          ...(deps.channelUsername ? { channelUsername: deps.channelUsername } : {}),
          messageId: msg.id,
          ...(groupedMessageIds ? { groupedMessageIds } : {}),
          ...(publicUrl ? { url: publicUrl } : {}),
          ...(msg.edited_unixtime ? { editedAt: updatedAt } : {}),
        },
        ...(existingRecord?.syndication ? { syndication: existingRecord.syndication } : {}),
        createdAt,
        updatedAt,
      })

      await deps.pdsWriter.putRecord(
        NOTE_COLLECTION,
        rkey,
        record as unknown as Record<string, unknown>,
      )
    }

    notesImported++
  }

  return {
    totalMessages: messagePosts.length,
    notesImported,
    skippedExisting,
    mediaUploaded,
  }
}
