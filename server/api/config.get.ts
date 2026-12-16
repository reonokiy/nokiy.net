import { respondWithJsonCache } from '../infra/api-cache'
import { isOidcConfigured } from '../infra/auth/oidc'
import { getRuntimeContext } from '../infra/runtime'

export default defineEventHandler(async (event) => {
  const { config, runtimeConfig } = await getRuntimeContext()
  return respondWithJsonCache(
    event,
    {
      ...runtimeConfig,
      oidcEnabled: isOidcConfigured(config),
      oidcLabel: 'id.nokiy.net',
    },
    'public, max-age=300',
  )
})
