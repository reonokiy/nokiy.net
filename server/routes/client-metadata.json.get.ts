import { getRuntimeContext } from '../infra/runtime'

export default defineEventHandler(async (event) => {
  const { config } = await getRuntimeContext()
  setResponseHeaders(event, {
    'Cache-Control': 'public, max-age=3600',
    'Access-Control-Allow-Origin': '*',
  })
  return {
    client_id: `${config.siteOrigin}/client-metadata.json`,
    client_name: 'nokiy.net',
    client_uri: config.siteOrigin,
    redirect_uris: [`${config.siteOrigin}/oauth/callback`],
    grant_types: ['authorization_code'],
    response_types: ['code'],
    scope: 'atproto',
    token_endpoint_auth_method: 'none',
    application_type: 'web',
    dpop_bound_access_tokens: true,
  }
})
