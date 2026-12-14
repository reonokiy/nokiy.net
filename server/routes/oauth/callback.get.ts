import {
  buildOAuthClientIdentity,
  completeBskyOAuth,
  getRequestOrigin,
  readAndClearBskyTxCookie,
  setBskySessionCookie,
} from '../../infra/auth/bsky-oauth'
import { getRuntimeContext } from '../../infra/runtime'

function firstQueryParam(query: Record<string, unknown>, key: string): string {
  const value = query[key]
  if (typeof value === 'string')
    return value
  if (Array.isArray(value) && typeof value[0] === 'string')
    return value[0]
  return ''
}

function redirectToError(event: Parameters<typeof sendRedirect>[0], message: string) {
  return sendRedirect(event, `/oauth/error?message=${encodeURIComponent(message)}`, 302)
}

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { config, authSecret } = await getRuntimeContext()
  const { secureCookies } = buildOAuthClientIdentity(
    getRequestOrigin(event, config.siteOrigin),
    config.siteOrigin,
  )

  if (!authSecret)
    return redirectToError(event, 'Bluesky sign-in is currently unavailable')

  const tx = readAndClearBskyTxCookie(event, authSecret, secureCookies)
  const query = getQuery(event) as Record<string, unknown>

  const oauthError = firstQueryParam(query, 'error')
  if (oauthError) {
    const desc = firstQueryParam(query, 'error_description')
    return redirectToError(event, desc || oauthError)
  }

  if (!tx)
    return redirectToError(event, 'Sign-in session expired, please try again')

  const code = firstQueryParam(query, 'code')
  const state = firstQueryParam(query, 'state')
  const iss = firstQueryParam(query, 'iss') || undefined
  if (!code || !state)
    return redirectToError(event, 'Missing OAuth callback parameters')

  try {
    const { session, returnTo } = await completeBskyOAuth({
      code,
      state,
      iss,
      tx,
      config,
    })
    setBskySessionCookie(event, session, authSecret, secureCookies)
    return sendRedirect(event, returnTo, 302)
  }
  catch (err) {
    return redirectToError(
      event,
      err instanceof Error ? err.message : 'Bluesky sign-in failed',
    )
  }
})
