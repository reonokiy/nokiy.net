import type { AdminSessionResponse } from '../../../../shared/atproto'
import { isOidcConfigured, readAdminSession } from '../../../infra/auth/oidc'
import { getRuntimeContext } from '../../../infra/runtime'

export default defineEventHandler(async (event): Promise<AdminSessionResponse> => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { config } = await getRuntimeContext()
  const enabled = isOidcConfigured(config)
  const user = enabled ? readAdminSession(event, config) : null
  return {
    enabled,
    authenticated: Boolean(user),
    user,
  }
})
