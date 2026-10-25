import type { H3Event } from 'h3'
import type { DocumentSummary } from './outline/core'
import { queryCollection } from '@nuxt/content/server'
import { outlineConfigured, useOutline } from './outline/context'
import { documentSummary } from './outline/core'

export async function documentCatalog(event: H3Event) {
  const pages = await queryCollection(event, 'pages').all()
  const documents: DocumentSummary[] = pages
    .filter(page => page.path.startsWith('/posts/') && !!page.date && !page.draft)
    .map(page => ({
      id: page.id,
      source: 'repo',
      path: page.path,
      title: page.title,
      date: page.date,
      type: page.type,
      lang: page.lang,
      duration: page.duration,
      place: page.place,
      redirect: page.redirect,
      description: page.description,
    }))
  let outline: 'disabled' | 'connected' | 'unavailable' = 'disabled'
  if (outlineConfigured(event)) {
    try {
      const client = await useOutline(event)
      documents.push(...(await client.documents()).map(documentSummary))
      outline = 'connected'
    }
    catch {
      outline = 'unavailable'
    }
  }
  return { documents, outline }
}
