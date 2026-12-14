import { requireAdminSession } from '../../../infra/auth/oidc'
import { getRuntimeContext, parseStrictNonNegativeInt } from '../../../infra/runtime'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const { config, repo } = await getRuntimeContext()
  requireAdminSession(event, config)

  const query = getQuery(event)
  const rawLimit = typeof query.limit === 'string' ? query.limit : undefined
  const limit = parseStrictNonNegativeInt(rawLimit)
  const offset = parseStrictNonNegativeInt(typeof query.offset === 'string' ? query.offset : undefined)
  if (limit === null || offset === null)
    throw createError({ statusCode: 400, statusMessage: 'Invalid pagination parameter' })

  return await repo.listPhotos({
    tag: typeof query.tag === 'string' && query.tag ? query.tag : undefined,
    camera: typeof query.camera === 'string' && query.camera ? query.camera : undefined,
    q: typeof query.q === 'string' && query.q ? query.q : undefined,
    limit: Math.min(limit ?? 200, 500),
    offset,
  })
})
