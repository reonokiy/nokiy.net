import { isValidDateKey } from '../../../shared/atproto'
import { respondWithJsonCache } from '../../infra/api-cache'
import { getRuntimeContext, parseStrictNonNegativeInt } from '../../infra/runtime'

export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const limit = parseStrictNonNegativeInt(typeof query.limit === 'string' ? query.limit : undefined)
  const offset = parseStrictNonNegativeInt(typeof query.offset === 'string' ? query.offset : undefined)
  if (limit === null || offset === null)
    throw createError({ statusCode: 400, statusMessage: 'Invalid pagination parameter' })

  const rawDate = typeof query.date === 'string' && query.date.trim() ? query.date.trim() : undefined
  if (rawDate && !isValidDateKey(rawDate))
    throw createError({ statusCode: 400, statusMessage: 'Invalid date parameter' })

  const { repo, config } = await getRuntimeContext()
  const result = await repo.listPhotos({
    tag: typeof query.tag === 'string' && query.tag ? query.tag : undefined,
    camera: typeof query.camera === 'string' && query.camera ? query.camera : undefined,
    q: typeof query.q === 'string' && query.q ? query.q : undefined,
    date: rawDate,
    timeZone: config.siteTimeZone,
    limit,
    offset,
  })
  return respondWithJsonCache(
    event,
    {
      ...result,
      timeZone: config.siteTimeZone,
    },
    'public, max-age=60, stale-while-revalidate=300',
  )
})
