import { applyPublicHtmlEtag, resolveHtmlCacheHeaders } from '../infra/html-cache'
import { negotiateContentType } from '../infra/markdown/accept'

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('render:response', (response, { event }) => {
    const requestUrl = getRequestURL(event)
    const path = requestUrl.pathname
    const format = negotiateContentType(getRequestHeader(event, 'accept') || null)
    response.headers ||= {}
    response.headers.vary = [response.headers.vary, 'Accept'].filter(Boolean).join(', ')

    if (!['GET', 'HEAD'].includes(event.method)) {
      response.statusCode = 405
      response.headers.allow = 'GET, HEAD'
      response.headers['content-type'] = 'text/plain; charset=utf-8'
      response.body = 'Method Not Allowed'
    }
    else if (!format) {
      response.statusCode = 406
      response.headers['content-type'] = 'text/plain; charset=utf-8'
      response.body = 'Supported formats: text/html, text/markdown'
    }

    const statusCode = response.statusCode ?? 200
    const hasSetCookie = Boolean(
      response.headers['set-cookie']
      || response.headers['Set-Cookie']
      || event.node.res.getHeader('set-cookie'),
    )
    const cacheHeaders = resolveHtmlCacheHeaders({
      pathname: path,
      search: requestUrl.search,
      method: event.method,
      statusCode,
      negotiatedFormat: format,
      cookieHeader: getRequestHeader(event, 'cookie') || null,
      authorizationHeader: getRequestHeader(event, 'authorization') || null,
      hasSetCookie,
    })

    response.headers['cache-control'] = cacheHeaders.cacheControl
    if (cacheHeaders.cdnCacheControl)
      response.headers['cdn-cache-control'] = cacheHeaders.cdnCacheControl
    else
      delete response.headers['cdn-cache-control']
    if (cacheHeaders.xRobotsTag)
      response.headers['x-robots-tag'] = cacheHeaders.xRobotsTag

    const isNotModified = applyPublicHtmlEtag(
      response,
      cacheHeaders,
      getRequestHeader(event, 'if-none-match') || null,
    )

    if (!isNotModified && event.method === 'HEAD')
      response.body = ''
  })
})
