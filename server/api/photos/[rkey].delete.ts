import { isValidRkey } from '../../../shared/atproto'
import { requireAdminSession } from '../../infra/auth/oidc'
import { getRuntimeContext } from '../../infra/runtime'
import { getRestateErrorDetails } from '../../workflows/client'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { config, restateClient } = await getRuntimeContext()
  requireAdminSession(event, config)

  const rkey = getRouterParam(event, 'rkey') || ''
  if (!isValidRkey(rkey))
    throw createError({ statusCode: 400, statusMessage: 'Invalid photo rkey', message: 'Invalid photo rkey' })

  if (!restateClient)
    throw createError({ statusCode: 503, statusMessage: 'Restate ingress is not configured', message: 'Restate ingress is not configured' })

  try {
    return await restateClient.deletePhoto(config.mainDid, { rkey })
  }
  catch (err) {
    const { statusCode, statusMessage } = getRestateErrorDetails(err, 'Failed to delete photo')
    throw createError({ statusCode, statusMessage, message: statusMessage })
  }
})
