import { getRuntimeContext } from '../../../infra/runtime'
import { verifyBearerToken } from '../../../infra/security'

export default defineEventHandler(async (event) => {
  const { config, restateClient } = await getRuntimeContext()
  if (!verifyBearerToken(getRequestHeader(event, 'authorization'), config.syncApiToken))
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  if (!restateClient)
    throw createError({ statusCode: 503, statusMessage: 'Restate ingress is not configured' })

  const body = await readBody<{ intervalMinutes?: unknown, outlineIntervalMinutes?: unknown }>(event)
    .catch(() => ({} as { intervalMinutes?: unknown, outlineIntervalMinutes?: unknown }))

  let intervalMinutes: number | undefined
  if (body?.intervalMinutes !== undefined) {
    if (
      typeof body.intervalMinutes !== 'number'
      || !Number.isInteger(body.intervalMinutes)
      || body.intervalMinutes < 1
      || body.intervalMinutes > 1440
    ) {
      throw createError({ statusCode: 400, statusMessage: 'intervalMinutes must be an integer between 1 and 1440' })
    }
    intervalMinutes = body.intervalMinutes
  }

  let outlineIntervalMinutes: number | undefined
  if (body?.outlineIntervalMinutes !== undefined) {
    if (
      typeof body.outlineIntervalMinutes !== 'number'
      || !Number.isInteger(body.outlineIntervalMinutes)
      || body.outlineIntervalMinutes < 1
      || body.outlineIntervalMinutes > 1440
    ) {
      throw createError({ statusCode: 400, statusMessage: 'outlineIntervalMinutes must be an integer between 1 and 1440' })
    }
    outlineIntervalMinutes = body.outlineIntervalMinutes
  }

  try {
    await restateClient.startRepoPolling(config.mainDid, intervalMinutes)
    if (config.outlineCollection)
      await restateClient.startOutlinePolling(config.outlineCollection, outlineIntervalMinutes)
  }
  catch {
    throw createError({ statusCode: 502, statusMessage: 'Restate ingress unavailable' })
  }

  return {
    started: true,
    did: config.mainDid,
    ...(config.outlineCollection ? { outlineCollection: config.outlineCollection } : {}),
  }
})
