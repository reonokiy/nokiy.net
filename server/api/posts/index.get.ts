import { respondWithJsonCache } from '../../infra/api-cache'
import { getRuntimeContext } from '../../infra/runtime'

export default defineEventHandler(async (event) => {
  const { repo } = await getRuntimeContext()
  const query = getQuery(event)
  const items = await repo.listPosts({
    type: typeof query.type === 'string' && query.type ? query.type : undefined,
    lang: typeof query.lang === 'string' && query.lang ? query.lang : undefined,
    tag: typeof query.tag === 'string' && query.tag ? query.tag : undefined,
    q: typeof query.q === 'string' && query.q ? query.q : undefined,
    includeHidden: query.includeHidden === 'true',
  })
  return respondWithJsonCache(event, { items }, 'public, max-age=60, stale-while-revalidate=300')
})
