import type { OutlineCollection, OutlineDocument } from './core'
import type { OutlineStore } from './storage'
import { createError } from 'h3'
import { isPublished } from './core'

export const OUTLINE_CACHE_TTL = 86_400_000

export interface OutlineConfig {
  baseUrl: string
  collection: string
  apiKey: string
  webhookSecret: string
}

export class OutlineClient {
  // A client belongs to one request; never share these snapshots between visitors.
  private generation?: Promise<string>
  private reads = new Map<string, Promise<string | null>>()
  private results = new Map<string, Promise<unknown>>()

  constructor(readonly config: OutlineConfig, readonly store: OutlineStore, private fetcher: typeof fetch = fetch) {}

  async api<T>(method: string, body: Record<string, unknown> = {}): Promise<{ data: T, pagination?: { nextPath?: string } }> {
    if (!this.config.apiKey)
      throw createError({ statusCode: 503, statusMessage: 'Outline API key is not configured' })
    let response: Response
    try {
      // Workers rejects native fetch when invoked as an instance method.
      const fetcher = this.fetcher
      response = await fetcher(`${this.config.baseUrl}/api/${method}`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${this.config.apiKey}`, 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-API-Version': '2' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
        redirect: 'manual',
      })
    }
    catch {
      throw createError({ statusCode: 502, statusMessage: 'Outline is temporarily unavailable' })
    }
    if (response.status === 401)
      throw createError({ statusCode: 503, statusMessage: 'Outline API key is invalid or expired' })
    if (response.status === 404 || response.status === 403)
      throw createError({ statusCode: 404, statusMessage: 'Document not found' })
    if (!response.ok)
      throw createError({ statusCode: 503, statusMessage: 'Outline content is temporarily unavailable' })
    return await response.json() as { data: T, pagination?: { nextPath?: string } }
  }

  private cacheGeneration() {
    return this.generation ??= this.store.get('generation').then(value => value || 'initial')
  }

  async preload(keys: string[]) {
    const generation = await this.cacheGeneration()
    const missing = [...new Set(keys)].filter(key => !this.reads.has(key))
    if (!missing.length)
      return
    const prefix = `cache:${generation}:`
    const batch = this.store.getMany(missing.map(key => `${prefix}${key}`))
    await Promise.all(missing.map((key) => {
      const read = batch.then(values => values.get(`${prefix}${key}`) ?? null)
      this.reads.set(key, read)
      return read
    }))
  }

  cached<T>(key: string, load: () => Promise<T>, ttl = OUTLINE_CACHE_TTL, accept: (value: T) => boolean = () => true): Promise<T> {
    const existing = this.results.get(key)
    if (existing)
      return existing as Promise<T>
    const result = this.loadCached(key, load, ttl, accept)
    this.results.set(key, result)
    return result
  }

  private async loadCached<T>(key: string, load: () => Promise<T>, ttl: number, accept: (value: T) => boolean): Promise<T> {
    const generation = await this.cacheGeneration()
    const cacheKey = `cache:${generation}:${key}`
    let read = this.reads.get(key)
    if (!read) {
      read = this.store.get(cacheKey)
      this.reads.set(key, read)
    }
    const cached = await read
    if (cached) {
      const value = JSON.parse(cached) as T
      if (accept(value))
        return value
    }
    const result = await load()
    await this.store.set(cacheKey, JSON.stringify(result), ttl)
    return result
  }

  async invalidate() {
    const generation = crypto.randomUUID()
    await this.store.set('generation', generation)
    this.generation = Promise.resolve(generation)
    this.reads.clear()
    this.results.clear()
  }

  async collection(): Promise<OutlineCollection> {
    return this.cached('collection', async () => {
      const { data } = await this.api<OutlineCollection>('collections.info', { id: this.config.collection })
      if (!data?.id || data.archivedAt || data.deletedAt)
        throw createError({ statusCode: 404, statusMessage: 'Document collection not found' })
      return { id: data.id, name: data.name }
    })
  }

  async documents(): Promise<OutlineDocument[]> {
    await this.preload(['collection', 'documents'])
    const collection = await this.collection()
    return this.cached('documents', async () => {
      const documents: OutlineDocument[] = []
      for (let offset = 0; offset < 10_000; offset += 100) {
        const page = await this.api<OutlineDocument[]>('documents.list', { collectionId: collection.id, limit: 100, offset, sort: 'index', direction: 'ASC' })
        if (!Array.isArray(page.data))
          throw createError({ statusCode: 502, statusMessage: 'Invalid Outline document list' })
        for (const document of page.data) {
          if (isPublished(document, collection.id)) {
            documents.push({
              id: document.id,
              urlId: document.urlId,
              url: document.url,
              title: document.title,
              text: document.text,
              language: document.language,
              collectionId: collection.id,
              parentDocumentId: document.parentDocumentId,
              publishedAt: document.publishedAt,
              updatedAt: document.updatedAt,
            })
          }
        }
        if (page.data.length < 100)
          return documents
      }
      throw createError({ statusCode: 503, statusMessage: 'Outline collection exceeds the configured document limit' })
    })
  }

  async document(id: string): Promise<OutlineDocument> {
    await this.preload(['collection', 'documents', `document:${id}`])
    const collection = await this.collection()
    // Check membership even on a cache hit; a document may have moved or been unpublished.
    const documents = await this.documents()
    if (!documents.some(document => document.id === id))
      throw createError({ statusCode: 404, statusMessage: 'Document not found' })
    return this.cached(`document:${id}`, async () => {
      const { data: result } = await this.api<{ document: OutlineDocument }>('documents.info', { id })
      const data = result?.document
      if (!data || !isPublished(data, collection.id) || typeof data.text !== 'string')
        throw createError({ statusCode: 404, statusMessage: 'Document not found' })
      return {
        id: data.id,
        urlId: data.urlId,
        url: data.url,
        title: data.title,
        text: data.text,
        language: data.language,
        collectionId: collection.id,
        parentDocumentId: data.parentDocumentId,
        publishedAt: data.publishedAt,
        updatedAt: data.updatedAt,
      }
    })
  }
}
