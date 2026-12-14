import type { BlobRef, PostAttachmentRecord } from '../../../shared/atproto'
import type { PdsReader, PdsWriter } from '../../infra/pds/client'
import type { OutlineCollection, OutlineDocument } from './core'
import MarkdownIt from 'markdown-it'
import { fromMarkdown } from 'mdast-util-from-markdown'
import {
  blobUrl,
  CURRENT_PDS_SCHEMA_VERSION,
  OUTLINE_POST_RKEY_PREFIX,
  POST_COLLECTION,
  postRecordCodec,
} from '../../../shared/atproto'
import { isPublished } from './core'

const ATTACHMENT_UUID_RE = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

export interface OutlineSyncDeps {
  outlineApiUrl: string
  outlinePublicUrl?: string
  outlineCollection: string
  outlineApiKey: string
  mainDid: string
  pdsReader: PdsReader
  pdsWriter: PdsWriter
  http?: typeof fetch
  force?: boolean
}

export interface OutlineSyncResult {
  collectionId: string
  totalPublished: number
  written: number
  skipped: number
  deleted: number
  attachmentsUploaded: number
}

function normalizeOrigin(raw: string): string {
  return new URL(raw).origin
}

function outlineForwardedHeaders(apiUrl: string): Record<string, string> {
  // In-cluster Outline services with FORCE_HTTPS=true reject plain-HTTP POST
  // RPCs with HTTP 405 unless the reverse-proxy proto header is present.
  return apiUrl.startsWith('http://') ? { 'X-Forwarded-Proto': 'https' } : {}
}

async function outlineRpc<T>(
  apiUrl: string,
  apiKey: string,
  method: string,
  body: Record<string, unknown>,
  http: typeof fetch,
): Promise<{ data: T }> {
  const res = await http(`${apiUrl}/api/${method}`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'X-API-Version': '2',
      ...outlineForwardedHeaders(apiUrl),
    },
    body: JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`Outline API ${method} failed with HTTP ${res.status}: ${detail.slice(0, 200)}`)
  }
  return await res.json() as { data: T }
}

async function fetchPublishedOutlineDocuments(
  apiUrl: string,
  apiKey: string,
  collectionRef: string,
  http: typeof fetch,
): Promise<{ collection: OutlineCollection, documents: OutlineDocument[] }> {
  const { data: collection } = await outlineRpc<OutlineCollection>(
    apiUrl,
    apiKey,
    'collections.info',
    { id: collectionRef },
    http,
  )
  if (!collection?.id || collection.archivedAt || collection.deletedAt)
    throw new Error(`Outline collection ${collectionRef} is unavailable`)

  const summaries: OutlineDocument[] = []
  for (let offset = 0; offset < 10_000; offset += 100) {
    const page = await outlineRpc<OutlineDocument[]>(
      apiUrl,
      apiKey,
      'documents.list',
      { collectionId: collection.id, limit: 100, offset, sort: 'index', direction: 'ASC' },
      http,
    )
    if (!Array.isArray(page.data))
      throw new TypeError('Outline documents.list returned non-array data')
    for (const doc of page.data) {
      if (isPublished(doc, collection.id))
        summaries.push(doc)
    }
    if (page.data.length < 100)
      break
  }

  const documents: OutlineDocument[] = []
  for (const summary of summaries) {
    if (typeof summary.text === 'string') {
      documents.push(summary)
      continue
    }
    const { data } = await outlineRpc<{ document: OutlineDocument }>(
      apiUrl,
      apiKey,
      'documents.info',
      { id: summary.id },
      http,
    )
    if (data?.document && isPublished(data.document, collection.id))
      documents.push(data.document)
  }

  return { collection, documents }
}

export function extractOutlineAttachmentIds(
  sourceMarkdown: string,
  allowedOrigins: Set<string>,
  fallbackBaseUrl: string,
): string[] {
  const ids = new Set<string>()
  const tree = fromMarkdown(sourceMarkdown)

  function inspect(urlValue: string) {
    if (!urlValue || urlValue.startsWith('#'))
      return
    let parsed: URL
    try {
      parsed = new URL(urlValue, fallbackBaseUrl)
    }
    catch {
      return
    }
    if (!allowedOrigins.has(parsed.origin))
      return
    if (parsed.pathname === '/api/attachments.redirect') {
      const id = parsed.searchParams.get('id') || ''
      if (ATTACHMENT_UUID_RE.test(id))
        ids.add(id)
    }
  }

  function visit(node: (typeof tree) | (typeof tree.children)[number]) {
    if (node.type === 'link' || node.type === 'image' || node.type === 'definition')
      inspect(node.url)
    if ('children' in node) {
      for (const child of node.children)
        visit(child as (typeof tree.children)[number])
    }
  }

  visit(tree)
  return [...ids]
}

/**
 * Rewrites Outline cross-document links to `/posts/<id>` and attachment links to `/api/blob/<cid>`
 * while preserving every other byte of the source Markdown untouched.
 */
export function rewriteOutlineMarkdownForPds(params: {
  sourceMarkdown: string
  documents: OutlineDocument[]
  allowedOrigins: Set<string>
  fallbackBaseUrl: string
  attachmentCidMap: Map<string, string>
}): string {
  const { sourceMarkdown, documents, allowedOrigins, fallbackBaseUrl, attachmentCidMap } = params
  const byPath = new Map<string, OutlineDocument>()
  for (const doc of documents) {
    try {
      byPath.set(new URL(doc.url, fallbackBaseUrl).pathname, doc)
    }
    catch {
      // ignore malformed URL
    }
  }

  function rewriteUrl(value: string): string {
    if (!value || value.startsWith('#'))
      return value
    let parsed: URL
    try {
      parsed = new URL(value, fallbackBaseUrl)
    }
    catch {
      return value
    }
    if (!allowedOrigins.has(parsed.origin))
      return value

    const linkedDoc = byPath.get(parsed.pathname)
    if (linkedDoc)
      return `/posts/${linkedDoc.id}${parsed.hash}`

    if (parsed.pathname === '/api/attachments.redirect') {
      const id = parsed.searchParams.get('id') || ''
      const cid = attachmentCidMap.get(id)
      if (cid)
        return blobUrl(cid)
    }
    return parsed.href
  }

  const parser = new MarkdownIt()
  const edits: Array<{ start: number, end: number, text: string }> = []
  const tree = fromMarkdown(sourceMarkdown)

  function visit(node: (typeof tree) | (typeof tree.children)[number]) {
    if ((node.type === 'link' || node.type === 'image' || node.type === 'definition') && node.position) {
      const target = rewriteUrl(node.url)
      const start = node.position.start.offset!
      const raw = sourceMarkdown.slice(start, node.position.end.offset)
      if (target !== node.url) {
        if (raw.startsWith('<') && raw.endsWith('>')) {
          edits.push({ start, end: node.position.end.offset!, text: `[${node.url}](${target})` })
        }
        else {
          const labelEnd = node.type === 'link'
            ? (node.children.at(-1)?.position?.end.offset ?? start) - start
            : 0
          const candidates = node.type === 'definition'
            ? [raw.match(/^\[[\s\S]*?\]:\s*/)?.[0].length ?? -1]
            : Array.from(raw.matchAll(/\]\(\s*/g))
                .filter(match => match.index! >= labelEnd)
                .map(match => match.index! + match[0].length)
          for (const offset of candidates) {
            if (offset < 0)
              continue
            const destination = parser.helpers.parseLinkDestination(raw, offset, raw.length)
            if (!destination.ok || parser.utils.unescapeAll(destination.str) !== node.url)
              continue
            const angled = raw[offset] === '<'
            edits.push({
              start: start + offset,
              end: start + destination.pos,
              text: angled ? `<${target}>` : target,
            })
            break
          }
        }
      }
    }
    if ('children' in node) {
      for (const child of node.children)
        visit(child as (typeof tree.children)[number])
    }
  }

  visit(tree)
  return edits
    .sort((a, b) => b.start - a.start)
    .reduce(
      (text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end),
      sourceMarkdown,
    )
}

async function downloadOutlineAttachment(
  apiUrl: string,
  apiKey: string,
  attachmentId: string,
  http: typeof fetch,
): Promise<{ bytes: Uint8Array, contentType: string }> {
  const redirectRes = await http(`${apiUrl}/api/attachments.redirect`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...outlineForwardedHeaders(apiUrl),
    },
    body: JSON.stringify({ id: attachmentId }),
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  })

  let binaryRes: Response
  if (redirectRes.status >= 300 && redirectRes.status < 400) {
    const location = redirectRes.headers.get('location')
    if (!location)
      throw new Error(`Outline attachment ${attachmentId} redirect missing Location`)
    const target = new URL(location, apiUrl)
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password)
      throw new Error(`Unsafe Outline attachment URL protocol for ${attachmentId}`)
    binaryRes = await http(target.href, { signal: AbortSignal.timeout(30_000) })
  }
  else if (redirectRes.ok) {
    binaryRes = redirectRes
  }
  else {
    throw new Error(`Outline attachment ${attachmentId} failed with HTTP ${redirectRes.status}`)
  }

  if (!binaryRes.ok)
    throw new Error(`Outline attachment download ${attachmentId} failed with HTTP ${binaryRes.status}`)

  const bytes = new Uint8Array(await binaryRes.arrayBuffer())
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES)
    throw new Error(`Outline attachment ${attachmentId} exceeds ${MAX_ATTACHMENT_BYTES} byte limit`)

  const contentType = (binaryRes.headers.get('content-type') || 'application/octet-stream')
    .split(';')[0]!
    .trim()
  return { bytes, contentType }
}

function estimateReadingDuration(markdown: string): string {
  const cjk = (markdown.match(/[\u4E00-\u9FFF]/g) || []).length
  const latin = (markdown.replace(/[\u4E00-\u9FFF]/g, ' ').match(/[a-z0-9]+/gi) || []).length
  const minutes = Math.max(1, Math.round(cjk / 350 + latin / 220))
  return `${minutes}min`
}

export async function syncOutlineCollectionToPds(deps: OutlineSyncDeps): Promise<OutlineSyncResult> {
  const http = deps.http ?? fetch
  const fallbackBaseUrl = deps.outlinePublicUrl || deps.outlineApiUrl
  const allowedOrigins = new Set<string>([
    normalizeOrigin(deps.outlineApiUrl),
    normalizeOrigin(fallbackBaseUrl),
  ])

  const [{ collection, documents }, existingRecords] = await Promise.all([
    fetchPublishedOutlineDocuments(deps.outlineApiUrl, deps.outlineApiKey, deps.outlineCollection, http),
    deps.pdsReader.listAllRecords<unknown>(deps.mainDid, POST_COLLECTION),
  ])

  const existingByRkey = new Map(existingRecords.map(rec => [rec.rkey, rec]))
  const activeOutlineRkeys = new Set<string>()
  const uploadedBlobCache = new Map<string, BlobRef>()

  let written = 0
  let skipped = 0
  let deleted = 0
  let attachmentsUploaded = 0

  for (const doc of documents) {
    const rkey = `${OUTLINE_POST_RKEY_PREFIX}${doc.id}`
    activeOutlineRkeys.add(rkey)
    const rawExisting = existingByRkey.get(rkey)?.value
    const parsedExisting = rawExisting ? postRecordCodec.safeParse(rawExisting) : null
    const existing = parsedExisting?.success ? parsedExisting.data : undefined
    const sourceMd = doc.text || ''
    const attachmentIds = extractOutlineAttachmentIds(sourceMd, allowedOrigins, fallbackBaseUrl)

    const existingBlobMap = new Map<string, BlobRef>()
    if (!deps.force && existing?.media?.attachments) {
      for (const entry of existing.media.attachments) {
        if (entry.name && entry.blob?.ref?.$link)
          existingBlobMap.set(entry.name, entry.blob)
      }
    }

    const attachmentCidMap = new Map<string, string>()
    const attachments: PostAttachmentRecord[] = []

    for (const attachmentId of attachmentIds) {
      let blobRef = uploadedBlobCache.get(attachmentId) ?? existingBlobMap.get(attachmentId)
      if (!blobRef) {
        const downloaded = await downloadOutlineAttachment(deps.outlineApiUrl, deps.outlineApiKey, attachmentId, http)
        blobRef = await deps.pdsWriter.uploadBlob(downloaded.bytes, downloaded.contentType)
        uploadedBlobCache.set(attachmentId, blobRef)
        attachmentsUploaded++
      }
      attachmentCidMap.set(attachmentId, blobRef.ref.$link)
      attachments.push({ name: attachmentId, blob: blobRef })
    }

    const rewrittenContent = rewriteOutlineMarkdownForPds({
      sourceMarkdown: sourceMd,
      documents,
      allowedOrigins,
      fallbackBaseUrl,
      attachmentCidMap,
    })

    const lang = doc.language?.split(/[-_]/)[0] || 'zh'
    const publishedAt = doc.publishedAt || doc.updatedAt || new Date().toISOString()
    const updatedAt = doc.updatedAt || publishedAt

    if (
      !deps.force
      && existing
      && existing.origin.kind === 'outline'
      && existing.origin.updatedAt === doc.updatedAt
      && existing.title === doc.title
      && existing.meta.lang === lang
      && existing.content === rewrittenContent
    ) {
      skipped++
      continue
    }

    const record = postRecordCodec.parseCurrent({
      $type: POST_COLLECTION,
      schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
      slug: doc.id,
      title: doc.title,
      content: rewrittenContent,
      meta: {
        lang,
        kind: 'blog',
        tags: [],
        duration: estimateReadingDuration(rewrittenContent),
        art: 'dots',
        hidden: false,
      },
      ...(attachments.length ? { media: { attachments } } : {}),
      origin: {
        kind: 'outline',
        documentId: doc.id,
        ...(doc.updatedAt ? { updatedAt: doc.updatedAt } : {}),
      },
      ...(existing?.syndication ? { syndication: existing.syndication } : {}),
      publishedAt,
      updatedAt,
    })

    await deps.pdsWriter.putRecord(
      POST_COLLECTION,
      rkey,
      record as unknown as Record<string, unknown>,
    )
    written++
  }

  for (const rec of existingRecords) {
    const parsed = postRecordCodec.safeParse(rec.value)
    const isOutlineRecord = (parsed.success && parsed.data.origin.kind === 'outline') || rec.rkey.startsWith(OUTLINE_POST_RKEY_PREFIX)
    if (isOutlineRecord && !activeOutlineRkeys.has(rec.rkey)) {
      await deps.pdsWriter.deleteRecord(POST_COLLECTION, rec.rkey)
      deleted++
    }
  }

  return {
    collectionId: collection.id,
    totalPublished: documents.length,
    written,
    skipped,
    deleted,
    attachmentsUploaded,
  }
}
