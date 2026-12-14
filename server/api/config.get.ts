import { isOidcConfigured } from '../infra/auth/oidc'
import { getRuntimeContext } from '../infra/runtime'

export default defineEventHandler(async (event) => {
  const { config, runtimeConfig } = await getRuntimeContext()
  setResponseHeader(event, 'Cache-Control', 'public, max-age=300')
  return {
    ...runtimeConfig,
    oidcEnabled: isOidcConfigured(config),
    oidcLabel: 'id.nokiy.net',
  }
})
