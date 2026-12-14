import { negotiateContentType } from '../infra/markdown/accept'

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('render:response', (response, { event }) => {
    const path = getRequestURL(event).pathname
    const isAdminRoute = path === '/admin' || path.startsWith('/admin/')
    const format = negotiateContentType(getRequestHeader(event, 'accept') || null)
    response.headers ||= {}
    response.headers.vary = [response.headers.vary, 'Accept'].filter(Boolean).join(', ')
    if (isAdminRoute) {
      response.headers['cache-control'] = 'private, no-store'
      response.headers['x-robots-tag'] = 'noindex, nofollow'
    }
    else {
      // Shared caches must not serve the HTML representation to Markdown clients.
      response.headers['cache-control'] = 'no-store'
    }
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
    if (event.method === 'HEAD')
      response.body = ''
  })
})
