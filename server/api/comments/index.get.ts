import { isValidTargetKey } from '../../../shared/atproto'
import { getRuntimeContext } from '../../infra/runtime'

export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const targetKey = typeof query.target === 'string' ? query.target.trim() : ''
  if (!targetKey || !isValidTargetKey(targetKey))
    throw createError({ statusCode: 400, statusMessage: 'Invalid target parameter' })

  const { config, repo, restateClient } = await getRuntimeContext()
  const payload = await repo.getThread(targetKey, config.bskyHandle)

  if (restateClient) {
    void restateClient
      .refreshCommentsIfStale(targetKey, config.commentCooldownSeconds)
      .catch(() => {})
  }

  setResponseHeader(event, 'Cache-Control', 'no-cache')
  return payload
})
