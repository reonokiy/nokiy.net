import {
  completeOidcCallback,
  getOidcRequestOrigin,
  isOidcConfigured,
  isSecureOidcCookie,
  OidcAuthError,
  readAndClearOidcTxCookie,
  resolveOidcSessionSecret,
  setAdminSessionCookie,
} from '../../../infra/auth/oidc'
import { getRuntimeContext } from '../../../infra/runtime'

function firstQueryParam(query: Record<string, unknown>, key: string): string {
  const value = query[key]
  if (typeof value === 'string')
    return value
  if (Array.isArray(value) && typeof value[0] === 'string')
    return value[0]
  return ''
}

function redirectToError(
  event: Parameters<typeof sendRedirect>[0],
  error: string,
  message: string,
  status?: number,
) {
  const params = new URLSearchParams({
    error,
    message,
    ...(status ? { status: String(status) } : {}),
  })
  return sendRedirect(event, `/oauth/error?${params.toString()}`, 302)
}

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { config } = await getRuntimeContext()
  const requestOrigin = getOidcRequestOrigin(event, config.siteOrigin)
  const secureCookies = isSecureOidcCookie(requestOrigin, config.siteOrigin)
  const secret = resolveOidcSessionSecret(config)

  const tx = readAndClearOidcTxCookie(event, secret ?? '', secureCookies)
  const query = getQuery(event) as Record<string, unknown>

  const oauthError = firstQueryParam(query, 'error')
  if (oauthError) {
    const desc = firstQueryParam(query, 'error_description')
    return redirectToError(event, oauthError, desc || oauthError, 401)
  }

  if (!isOidcConfigured(config) || !secret)
    return redirectToError(event, 'unavailable', 'Admin sign-in is not configured', 503)

  if (!tx)
    return redirectToError(event, 'expired_state', 'Sign-in session expired, please try again', 401)

  const code = firstQueryParam(query, 'code')
  const state = firstQueryParam(query, 'state')
  const iss = firstQueryParam(query, 'iss') || undefined
  if (!code || !state)
    return redirectToError(event, 'invalid_request', 'Missing OAuth callback parameters', 401)

  try {
    const { user, returnTo } = await completeOidcCallback({
      code,
      state,
      iss,
      tx,
      config,
    })
    setAdminSessionCookie(event, user, secret, secureCookies)
    return sendRedirect(event, returnTo, 302)
  }
  catch (err) {
    if (err instanceof OidcAuthError)
      return redirectToError(event, err.code, err.message, err.statusCode)
    return redirectToError(
      event,
      'auth_failed',
      err instanceof Error ? err.message : 'Admin sign-in failed',
      401,
    )
  }
})
