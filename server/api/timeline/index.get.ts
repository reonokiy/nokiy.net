import type { TimelineKind } from '../../../shared/atproto'
import { respondWithJsonCache } from '../../infra/api-cache'
import { getRuntimeContext, parseStrictNonNegativeInt } from '../../infra/runtime'
import { listMixedTimeline } from '../../infra/timeline'

const VALID_KINDS = new Set(['all', 'post', 'photo', 'note'])

export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const rawKind = typeof query.kind === 'string' && query.kind.trim() ? query.kind.trim() : 'all'
  if (!VALID_KINDS.has(rawKind))
    throw createError({ statusCode: 400, message: 'Invalid timeline kind' })

  const limit = parseStrictNonNegativeInt(typeof query.limit === 'string' ? query.limit : undefined)
  const offset = parseStrictNonNegativeInt(typeof query.offset === 'string' ? query.offset : undefined)
  if (limit === null || offset === null)
    throw createError({ statusCode: 400, message: 'Invalid pagination parameter' })

  const { repo, config } = await getRuntimeContext()
  const result = await listMixedTimeline(repo, {
    kind: rawKind as 'all' | TimelineKind,
    tag: typeof query.tag === 'string' && query.tag.trim() ? query.tag.trim() : undefined,
    timeZone: config.siteTimeZone,
    limit,
    offset,
  })

  return respondWithJsonCache(event, result, 'public, max-age=30, stale-while-revalidate=300')
})
