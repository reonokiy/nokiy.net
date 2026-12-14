import { normalizeSlug } from '../../../shared/atproto'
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

  setResponseHeader(event, 'Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  return post
})
