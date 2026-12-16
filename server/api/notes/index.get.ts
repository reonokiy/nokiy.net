import { respondWithJsonCache } from '../../infra/api-cache'
import { getRuntimeContext, parseStrictNonNegativeInt } from '../../infra/runtime'

export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const limit = parseStrictNonNegativeInt(typeof query.limit === 'string' ? query.limit : undefined)
  const offset = parseStrictNonNegativeInt(typeof query.offset === 'string' ? query.offset : undefined)
  if (limit === null || offset === null)
    throw createError({ statusCode: 400, message: 'Invalid pagination parameter' })

  const { repo } = await getRuntimeContext()
  const result = await repo.listNotes({
    tag: typeof query.tag === 'string' && query.tag.trim() ? query.tag.trim() : undefined,
    q: typeof query.q === 'string' && query.q.trim() ? query.q.trim() : undefined,
    limit,
    offset,
  })

  return respondWithJsonCache(event, result, 'public, max-age=30, stale-while-revalidate=300')
})
