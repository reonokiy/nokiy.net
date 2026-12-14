import type { H3Event } from 'h3'
import type { DocumentSummary } from '../ingest/outline/core'
import { getRuntimeContext } from './runtime'

export async function documentCatalog(_event?: H3Event) {
  const { repo } = await getRuntimeContext()
  const posts = await repo.listPosts({ includeHidden: false })
  const documents: DocumentSummary[] = posts.map(post => ({
    id: post.slug,
    source: post.source === 'outline' ? 'outline' : 'repo',
    path: post.path,
    title: post.title,
    date: post.publishedAt,
    updatedAt: post.updatedAt,
    type: post.type,
    lang: post.lang,
    duration: post.duration,
    place: post.place,
    description: post.description,
  }))
  return { documents, outline: 'connected' as const }
}
