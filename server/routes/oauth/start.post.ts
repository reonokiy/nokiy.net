import {
  getRequestOrigin,
  setBskyTxCookie,
  startBskyOAuth,
} from '../../infra/auth/bsky-oauth'
import { getRuntimeContext } from '../../infra/runtime'
import { extractClientIp } from '../../infra/security'

function redirectToError(event: Parameters<typeof sendRedirect>[0], message: string) {
  return sendRedirect(event, `/oauth/error?message=${encodeURIComponent(message)}`, 303)
}

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { config, authSecret, bskyAuthLimiter } = await getRuntimeContext()
  if (!authSecret)
    return redirectToError(event, 'Bluesky sign-in is currently unavailable')

  const ip = extractClientIp(event.headers)
  const rate = bskyAuthLimiter.check(ip)
  if (!rate.allowed) {
    setResponseHeader(event, 'Retry-After', rate.retryAfterSeconds)
    return redirectToError(event, 'Too many sign-in attempts, please try again later')
  }

  const body = await readBody<{
    handle?: string
    returnTo?: string
  }>(event).catch(() => null)

  try {
    const { authorizeUrl, tx, secureCookies } = await startBskyOAuth({
      handle: typeof body?.handle === 'string' ? body.handle : '',
      returnTo: typeof body?.returnTo === 'string' ? body.returnTo : '/',
      requestOrigin: getRequestOrigin(event, config.siteOrigin),
      config,
    })
    setBskyTxCookie(event, tx, authSecret, secureCookies)
    return sendRedirect(event, authorizeUrl, 303)
  }
  catch (err) {
    return redirectToError(
      event,
      err instanceof Error ? err.message : 'Unable to start Bluesky sign-in',
    )
  }
})
