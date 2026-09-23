import { negotiateContentType } from '../utils/accept'
import { toMarkdown } from '../utils/markdown'

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('render:response', (response, { event }) => {
    const format = negotiateContentType(getRequestHeader(event, 'accept') || null)
    response.headers ||= {}
    response.headers.vary = [response.headers.vary, 'Accept'].filter(Boolean).join(', ')
    // Shared caches must not serve the HTML representation to Markdown clients.
    response.headers['cache-control'] = 'no-store'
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
    else if (format === 'markdown') {
      const html = String(response.body)
      const title = html.match(/<title>([\s\S]*?)<\/title>/)?.[1]
      response.body = toMarkdown(html.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] || html, title)
      response.headers['content-type'] = 'text/markdown; charset=utf-8'
    }
    if (event.method === 'HEAD')
      response.body = ''
  })
})
