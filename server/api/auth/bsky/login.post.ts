import {
  getRequestOrigin,
  setBskyTxCookie,
  startBskyOAuth,
} from '../../../infra/auth/bsky-oauth'
import { getRuntimeContext } from '../../../infra/runtime'
import { extractClientIp } from '../../../infra/security'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { config, authSecret, bskyAuthLimiter } = await getRuntimeContext()
  if (!authSecret)
    throw createError({ statusCode: 503, message: 'Bluesky sign-in is currently unavailable' })

  const ip = extractClientIp(event.headers)
  const rate = bskyAuthLimiter.check(ip)
  if (!rate.allowed) {
    setResponseHeader(event, 'Retry-After', rate.retryAfterSeconds)
    throw createError({ statusCode: 429, message: 'Too many sign-in attempts, please try again later' })
  }

  const body = await readBody<{
    handle?: string
    returnTo?: string
  }>(event).catch(() => null)

  try {
    const { authorizeUrl, tx, secureCookies } = await startBskyOAuth({
      handle: body?.handle ?? '',
      returnTo: body?.returnTo,
      requestOrigin: getRequestOrigin(event, config.siteOrigin),
      config,
    })
    setBskyTxCookie(event, tx, authSecret, secureCookies)
    return { authorizeUrl }
  }
  catch (err) {
    throw createError({
      statusCode: 400,
      message: err instanceof Error ? err.message : 'Unable to start Bluesky sign-in',
    })
  }
})
