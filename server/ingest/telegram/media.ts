import type { NoteAttachmentRecord } from '../../../shared/atproto'
import type { PdsWriter } from '../../infra/pds/client'
import type { TelegramBotClient } from './client'
import type { TelegramMessage } from './types'
import sharp from 'sharp'
import { generatePhotoPlaceholder } from '../../infra/pds/placeholder'

const MAX_ORIGINAL_UPLOAD_BYTES = 15 * 1024 * 1024

export async function processImageBufferToMedia(params: {
  bytes: Uint8Array
  mimeType: string
  pdsWriter: PdsWriter
  alt?: string
  fileUniqueId?: string
}): Promise<{ media: NoteAttachmentRecord, uploadedBlobs: number }> {
  const buf = Buffer.from(params.bytes)
  const pipeline = sharp(buf).rotate()
  const webpBuf = await pipeline
    .resize({ width: 2000, withoutEnlargement: true })
    .webp({ quality: 88 })
    .toBuffer()

  const [meta, placeholder, webpBlob] = await Promise.all([
    sharp(webpBuf).metadata(),
    generatePhotoPlaceholder(buf),
    params.pdsWriter.uploadBlob(new Uint8Array(webpBuf), 'image/webp'),
  ])

  let uploadedBlobs = 1
  let originalBlob
  if (params.mimeType !== 'image/webp' && params.bytes.byteLength <= MAX_ORIGINAL_UPLOAD_BYTES) {
    originalBlob = await params.pdsWriter.uploadBlob(params.bytes, params.mimeType)
    uploadedBlobs++
  }

  return {
    uploadedBlobs,
    media: {
      kind: 'image',
      blob: webpBlob,
      ...(originalBlob ? { original: originalBlob } : {}),
      ...(meta.width && meta.height ? { dimensions: { width: meta.width, height: meta.height } } : {}),
      placeholder,
      ...(params.alt ? { alt: params.alt } : {}),
      ...(params.fileUniqueId ? { fileUniqueId: params.fileUniqueId } : {}),
    },
  }
}

async function uploadOptionalThumbnail(
  fileId: string | undefined,
  telegramClient: TelegramBotClient,
  pdsWriter: PdsWriter,
) {
  if (!fileId)
    return undefined
  try {
    const info = await telegramClient.getFile(fileId)
    if (!info.file_path)
      return undefined
    const downloaded = await telegramClient.downloadFile(info.file_path)
    const webp = await sharp(Buffer.from(downloaded.bytes))
      .rotate()
      .resize({ width: 1200, withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer()
    return await pdsWriter.uploadBlob(new Uint8Array(webp), 'image/webp')
  }
  catch {
    return undefined
  }
}

export async function ingestTelegramMessageMedia(params: {
  message: TelegramMessage
  telegramClient: TelegramBotClient
  pdsWriter: PdsWriter
  existingMediaByUniqueId?: ReadonlyMap<string, NoteAttachmentRecord>
}): Promise<{ media: NoteAttachmentRecord[], uploadedBlobs: number }> {
  const { message, telegramClient, pdsWriter, existingMediaByUniqueId } = params
  const result: NoteAttachmentRecord[] = []
  let uploadedBlobs = 0

  if (message.photo?.length) {
    const largest = message.photo[message.photo.length - 1]!
    const existing = existingMediaByUniqueId?.get(largest.file_unique_id)
    if (existing) {
      result.push(existing)
      return { media: result, uploadedBlobs }
    }

    const fileInfo = await telegramClient.getFile(largest.file_id)
    const downloaded = await telegramClient.downloadFile(fileInfo.file_path!)
    const processed = await processImageBufferToMedia({
      bytes: downloaded.bytes,
      mimeType: downloaded.contentType.startsWith('image/') ? downloaded.contentType : 'image/jpeg',
      pdsWriter,
      fileUniqueId: largest.file_unique_id,
    })
    result.push(processed.media)
    uploadedBlobs += processed.uploadedBlobs
    return { media: result, uploadedBlobs }
  }

  const videoOrAnim = message.video || message.animation
  if (videoOrAnim) {
    const existing = existingMediaByUniqueId?.get(videoOrAnim.file_unique_id)
    if (existing) {
      result.push(existing)
      return { media: result, uploadedBlobs }
    }

    const fileInfo = await telegramClient.getFile(videoOrAnim.file_id)
    const downloaded = await telegramClient.downloadFile(fileInfo.file_path!)
    const mimeType = videoOrAnim.mime_type || (downloaded.contentType.startsWith('video/') ? downloaded.contentType : 'video/mp4')
    const blob = await pdsWriter.uploadBlob(downloaded.bytes, mimeType)
    uploadedBlobs++
    const thumb = await uploadOptionalThumbnail(videoOrAnim.thumbnail?.file_id, telegramClient, pdsWriter)
    if (thumb)
      uploadedBlobs++

    result.push({
      kind: 'video',
      blob,
      ...(thumb ? { thumb } : {}),
      ...(videoOrAnim.width && videoOrAnim.height
        ? { dimensions: { width: videoOrAnim.width, height: videoOrAnim.height } }
        : {}),
      ...(videoOrAnim.duration !== undefined ? { durationSec: videoOrAnim.duration } : {}),
      ...(videoOrAnim.file_name ? { fileName: videoOrAnim.file_name } : {}),
      fileUniqueId: videoOrAnim.file_unique_id,
    })
    return { media: result, uploadedBlobs }
  }

  const audioOrVoice = message.audio || message.voice
  if (audioOrVoice) {
    const existing = existingMediaByUniqueId?.get(audioOrVoice.file_unique_id)
    if (existing) {
      result.push(existing)
      return { media: result, uploadedBlobs }
    }

    const fileInfo = await telegramClient.getFile(audioOrVoice.file_id)
    const downloaded = await telegramClient.downloadFile(fileInfo.file_path!)
    const defaultMime = message.voice ? 'audio/ogg' : 'audio/mpeg'
    const mimeType = audioOrVoice.mime_type || (downloaded.contentType.startsWith('audio/') ? downloaded.contentType : defaultMime)
    const blob = await pdsWriter.uploadBlob(downloaded.bytes, mimeType)
    uploadedBlobs++

    const fileName = message.audio
      ? message.audio.file_name || [message.audio.performer, message.audio.title].filter(Boolean).join(' - ') || undefined
      : undefined

    result.push({
      kind: 'audio',
      blob,
      durationSec: audioOrVoice.duration,
      ...(fileName ? { fileName } : {}),
      fileUniqueId: audioOrVoice.file_unique_id,
    })
    return { media: result, uploadedBlobs }
  }

  if (message.document) {
    const doc = message.document
    const existing = existingMediaByUniqueId?.get(doc.file_unique_id)
    if (existing) {
      result.push(existing)
      return { media: result, uploadedBlobs }
    }

    const fileInfo = await telegramClient.getFile(doc.file_id)
    const downloaded = await telegramClient.downloadFile(fileInfo.file_path!)
    const mimeType = doc.mime_type || downloaded.contentType

    if (mimeType.startsWith('image/') && !mimeType.includes('svg')) {
      const processed = await processImageBufferToMedia({
        bytes: downloaded.bytes,
        mimeType,
        pdsWriter,
        fileUniqueId: doc.file_unique_id,
      })
      result.push(processed.media)
      uploadedBlobs += processed.uploadedBlobs
      return { media: result, uploadedBlobs }
    }

    const blob = await pdsWriter.uploadBlob(downloaded.bytes, mimeType)
    uploadedBlobs++
    result.push({
      kind: 'file',
      blob,
      ...(doc.file_name ? { fileName: doc.file_name } : {}),
      fileUniqueId: doc.file_unique_id,
    })
    return { media: result, uploadedBlobs }
  }

  return { media: result, uploadedBlobs }
}
