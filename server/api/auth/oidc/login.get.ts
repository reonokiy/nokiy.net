import {
  getOidcRequestOrigin,
  isOidcConfigured,
  resolveOidcSessionSecret,
  setOidcTxCookie,
  startOidcLogin,
} from '../../../infra/auth/oidc'
import { getRuntimeContext } from '../../../infra/runtime'

function firstQueryParam(query: Record<string, unknown>, key: string): string | undefined {
  const value = query[key]
  if (typeof value === 'string')
    return value
  if (Array.isArray(value) && typeof value[0] === 'string')
    return value[0]
  return undefined
}

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { config } = await getRuntimeContext()
  const secret = resolveOidcSessionSecret(config)
  if (!isOidcConfigured(config) || !secret)
    throw createError({ statusCode: 503, message: 'Admin sign-in is not configured' })

  const query = getQuery(event) as Record<string, unknown>
  const returnTo = firstQueryParam(query, 'returnTo')

  try {
    const { authorizeUrl, tx, secureCookies } = await startOidcLogin({
      returnTo,
      requestOrigin: getOidcRequestOrigin(event, config.siteOrigin),
      config,
    })
    setOidcTxCookie(event, tx, secret, secureCookies)
    return sendRedirect(event, authorizeUrl, 302)
  }
  catch (err) {
    throw createError({
      statusCode: 502,
      message: err instanceof Error ? err.message : 'Unable to start admin sign-in',
    })
  }
})
