import type { OutlineClient } from './client'
import type { OutlineDocument } from './core'
import { OUTLINE_CACHE_TTL } from './client'
import { sha256 } from './core'
import { renderOutline } from './render'

// Bump this version when the renderer or its themes change.
const renderVersion = 1
export const renderCacheKey = (id: string) => `rendered:v${renderVersion}:${id}`

export async function cachedRenderOutline(client: OutlineClient, document: OutlineDocument, documents: OutlineDocument[], render = renderOutline) {
  const version = await sha256(JSON.stringify([
    document.updatedAt,
    document.text,
    client.config.baseUrl,
    documents.map(item => [item.id, item.url]).sort(([a], [b]) => a.localeCompare(b)),
  ]))
  // Authorization and document freshness are checked before reusing cached HTML.
  const cached = await client.cached(renderCacheKey(document.id), async () => ({
    version,
    rendered: await render(document, documents, client.config.baseUrl),
  }), OUTLINE_CACHE_TTL, entry => entry.version === version)
  return cached.rendered
}

export async function outlineArticle(client: OutlineClient, id: string) {
  await client.preload(['collection', 'documents', `document:${id}`, renderCacheKey(id)])
  const document = await client.document(id)
  const rendered = await cachedRenderOutline(client, document, await client.documents())
  return { document, rendered }
}
