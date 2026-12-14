import { normalizeSlug } from '../../../shared/atproto'
import { getRuntimeContext } from '../../infra/runtime'

export default defineEventHandler(async (event) => {
  const id = normalizeSlug(getRouterParam(event, 'id') || '')
  if (!id)
    throw createError({ statusCode: 404, statusMessage: 'Document not found' })

  const { repo } = await getRuntimeContext()
  const post = await repo.getPostBySlug(id)
  if (!post)
    throw createError({ statusCode: 404, statusMessage: 'Document not found' })

  setResponseHeader(event, 'Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  return {
    id: post.slug,
    source: post.source === 'outline' ? 'outline' : 'repo',
    path: post.path,
    title: post.title,
    date: post.publishedAt,
    updatedAt: post.updatedAt,
    type: post.type,
    lang: post.lang,
    duration: post.duration,
    description: post.description,
    html: post.renderedHtml,
    toc: post.toc ?? [],
  }
})
