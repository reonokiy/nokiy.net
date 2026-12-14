import { getRuntimeContext } from '../../infra/runtime'
import { verifyBearerToken } from '../../infra/security'

export default defineEventHandler(async (event) => {
  const { config, restateClient } = await getRuntimeContext()
  if (!verifyBearerToken(getRequestHeader(event, 'authorization'), config.syncApiToken))
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  if (!restateClient)
    throw createError({ statusCode: 503, statusMessage: 'Restate ingress is not configured' })

  const body = await readBody<{ force?: boolean, rev?: string }>(event).catch(() => ({} as { force?: boolean, rev?: string }))
  const idempotencyKey = body?.rev && !body.force ? `repo-sync-${body.rev}` : undefined

  try {
    await restateClient.triggerRepoSync(config.mainDid, {
      force: Boolean(body?.force),
      idempotencyKey,
    })
  }
  catch {
    throw createError({ statusCode: 502, statusMessage: 'Restate ingress unavailable' })
  }

  return { accepted: true, did: config.mainDid }
})
