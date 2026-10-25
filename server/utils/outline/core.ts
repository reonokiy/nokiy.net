export interface OutlineCollection {
  id: string
  name: string
  archivedAt?: string | null
  deletedAt?: string | null
}

export interface OutlineDocument {
  id: string
  urlId: string
  url: string
  title: string
  text?: string
  collectionId: string | null
  parentDocumentId?: string | null
  publishedAt?: string | null
  updatedAt: string
  archivedAt?: string | null
  deletedAt?: string | null
  isCollectionDeleted?: boolean
  language?: string | null
}

export interface DocumentSummary {
  id: string
  source: 'repo' | 'outline'
  path: string
  title: string
  date?: string
  updatedAt?: string
  parentId?: string | null
  type?: string
  lang?: string
  duration?: string
  place?: string
  redirect?: string
  description?: string
}

const encoder = new TextEncoder()

export function base64url(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function sha256(value: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))))
}

export function isPublished(document: OutlineDocument, collectionId: string): boolean {
  return document.collectionId === collectionId && !!document.publishedAt
    && !document.archivedAt && !document.deletedAt && !document.isCollectionDeleted
}

export function documentSummary(document: OutlineDocument): DocumentSummary {
  return {
    id: document.id,
    source: 'outline',
    path: `/posts/${document.id}`,
    title: document.title,
    date: document.publishedAt || undefined,
    updatedAt: document.updatedAt,
    parentId: document.parentDocumentId,
    type: 'blog',
    lang: document.language?.split(/[-_]/)[0] || 'zh',
  }
}

/** Verify the signed timestamp and original bytes, before parsing the JSON. */
export async function verifyWebhook(body: string, header: string, secret: string, now = Date.now()): Promise<boolean> {
  const parts = new Map(header.split(',').map((part) => {
    const separator = part.indexOf('=')
    return [part.slice(0, separator).trim(), part.slice(separator + 1).trim()]
  }))
  const timestamp = parts.get('t') || ''
  const signature = parts.get('s') || ''
  if (!/^\d+$/.test(timestamp) || !/^[a-f\d]{64}$/i.test(signature))
    return false
  if (Math.abs(now - Number(timestamp)) > 5 * 60 * 1000)
    return false
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
  const bytes = Uint8Array.from(signature.match(/.{2}/g)!, hex => Number.parseInt(hex, 16))
  return crypto.subtle.verify('HMAC', key, bytes, encoder.encode(`${timestamp}.${body}`))
}
