import type { NoteMediaKind } from '../schemas/note'

export {
  NOTE_COLLECTION,
  type NoteAttachmentRecord,
  type NoteAudioAttachmentRecord,
  type NoteFileAttachmentRecord,
  type NoteForwardRecord,
  type NoteImageAttachmentRecord,
  type NoteMediaKind,
  type NoteOriginRecord,
  type NoteRecord,
  type NoteRecordV2,
  type NoteReplyRecord,
  type NoteVideoAttachmentRecord,
  TELEGRAM_NOTE_RKEY_PREFIX,
} from '../schemas/note'

/** Derived OpenGraph link preview cached in PostgreSQL (never stored in PDS records). */
export interface CachedLinkCard {
  url: string
  title?: string
  description?: string
  thumbHash?: string
}

export function linkPreviewThumbUrl(hash: string): string {
  return `/api/link-preview/thumb/${encodeURIComponent(hash)}`
}

export interface NoteMediaItem {
  kind: NoteMediaKind
  cid: string
  url: string
  originalUrl?: string
  thumbUrl?: string
  mimeType: string
  alt?: string
  width?: number
  height?: number
  durationSec?: number
  placeholder?: string
  fileName?: string
}

export interface NoteReplyPreview {
  rkey: string
  path: string
  excerpt: string
  thumbUrl?: string
  hasMedia?: boolean
}

export interface NoteItem {
  rkey: string
  cid: string
  path: string
  contentMd: string
  renderedHtml: string
  excerpt: string
  lang: string
  tags: string[]
  media: NoteMediaItem[]
  linkCard?: {
    url: string
    title?: string
    description?: string
    thumbUrl?: string
  }
  replyTo?: string
  replyToNote?: NoteReplyPreview
  externalUrl?: string
  forwarded?: boolean
  forwardedFrom?: string
  forwardedFromUrl?: string
  bskyPostUri?: string
  bskyPostCid?: string
  hidden: boolean
  createdAt: string
  updatedAt: string
  commentCount?: number
}

export interface NoteDetail extends NoteItem {
  /** Ancestor notes from thread root down to direct parent (oldest -> newest). */
  ancestors: NoteItem[]
  /** Follow-up replies under this note in depth-first chronological thread order. */
  replies: NoteItem[]
}

export interface NoteFacets {
  tags: Array<{ name: string, count: number }>
}

export function buildNoteTargetKey(rkey: string): string {
  return `note:${rkey.trim()}`
}
