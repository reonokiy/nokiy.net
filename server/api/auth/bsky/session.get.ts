import { readBskySessionCookie } from '../../../infra/auth/bsky-oauth'
import { getRuntimeContext } from '../../../infra/runtime'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { authSecret } = await getRuntimeContext()
  const viewer = authSecret ? readBskySessionCookie(event, authSecret) : null
  return {
    authenticated: Boolean(viewer),
    viewer,
  }
})
