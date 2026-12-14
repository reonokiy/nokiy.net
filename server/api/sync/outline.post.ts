import { getRuntimeContext } from '../../infra/runtime'
import { verifyBearerToken } from '../../infra/security'

export default defineEventHandler(async (event) => {
  const { config, restateClient } = await getRuntimeContext()
  if (!verifyBearerToken(getRequestHeader(event, 'authorization'), config.syncApiToken))
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  if (!restateClient)
    throw createError({ statusCode: 503, statusMessage: 'Restate ingress is not configured' })

  const body = await readBody<{ force?: boolean, collection?: string }>(event).catch(() => ({} as { force?: boolean, collection?: string }))
  const collectionKey = body?.collection?.trim() || config.outlineCollection || 'default'

  try {
    await restateClient.triggerOutlineSync(collectionKey, { force: Boolean(body?.force) })
  }
  catch {
    throw createError({ statusCode: 502, statusMessage: 'Restate ingress unavailable' })
  }

  return { accepted: true, collection: collectionKey }
})
