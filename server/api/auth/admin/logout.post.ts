import { assertSameOriginCsrf, clearAdminSession } from '../../../infra/auth/oidc'
import { getRuntimeContext } from '../../../infra/runtime'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { config } = await getRuntimeContext()
  assertSameOriginCsrf(event, config)
  clearAdminSession(event, config)
  return { ok: true }
})
