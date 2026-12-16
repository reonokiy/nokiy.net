import { normalizeSlug } from '../../../shared/atproto'
import { respondWithJsonCache } from '../../infra/api-cache'
import { getRuntimeContext } from '../../infra/runtime'

export default defineEventHandler(async (event) => {
  const rawParam = getRouterParam(event, 'slug') || ''
  let decoded: string
  try {
    decoded = decodeURIComponent(rawParam)
  }
  catch {
    throw createError({ statusCode: 400, statusMessage: 'Invalid post slug' })
  }

  const slug = normalizeSlug(decoded)
  if (!slug)
    throw createError({ statusCode: 400, statusMessage: 'Invalid post slug' })

  const { repo } = await getRuntimeContext()
  const post = await repo.getPostBySlug(slug)
  if (!post)
    throw createError({ statusCode: 404, statusMessage: 'Post not found' })

  return respondWithJsonCache(event, post, 'public, max-age=60, stale-while-revalidate=300')
})
