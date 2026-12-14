import {
  buildOAuthClientIdentity,
  clearBskySessionCookies,
  getRequestOrigin,
} from '../../../infra/auth/bsky-oauth'
import { getRuntimeContext } from '../../../infra/runtime'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { config } = await getRuntimeContext()
  const { secureCookies } = buildOAuthClientIdentity(
    getRequestOrigin(event, config.siteOrigin),
    config.siteOrigin,
  )
  clearBskySessionCookies(event, secureCookies)
  return { ok: true }
})
