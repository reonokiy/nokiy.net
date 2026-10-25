import type { MarkdownPhoto } from '../utils/markdown'
import { queryCollection } from '@nuxt/content/server'
import { negotiateContentType } from '../utils/accept'
import { documentCatalog } from '../utils/documents'
import { markdownPage, markdownPhotoGallery, markdownPostList } from '../utils/markdown'
import { useOutline } from '../utils/outline/context'
import { outlineMarkdown } from '../utils/outline/markdown'

export default defineEventHandler(async (event) => {
  const path = getRequestURL(event).pathname
  // APIs, feeds, discovery documents and static files keep their own representations.
  if (path.startsWith('/api/') || path.startsWith('/_') || path.startsWith('/.well-known/') || /\.[^/]+$/.test(path))
    return
  if (!['GET', 'HEAD'].includes(event.method) || negotiateContentType(getRequestHeader(event, 'accept') || null) !== 'markdown')
    return
  setResponseHeaders(event, {
    'Content-Type': 'text/markdown; charset=utf-8',
    'Cache-Control': 'no-store',
    'Vary': 'Accept',
  })
  let output: string
  try {
    const match = path.match(/^\/posts\/([a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/i)
    if (match) {
      const client = await useOutline(event)
      const document = await client.document(match[1])
      output = markdownPage({
        path,
        title: document.title,
        body: outlineMarkdown(document, await client.documents(), client.config.baseUrl),
        backLink: '/posts',
      })
    }
    else {
      const page = await queryCollection(event, 'pages').path(path).select('title', 'rawbody', 'backLink', 'noNav').first()
      if (!page) {
        setResponseStatus(event, 404)
        output = markdownPage({ path, title: '404 - Page not found', body: '404 — Page not found.', noNav: true })
      }
      else {
        let body = page.rawbody
        if (path === '/posts') {
          const catalog = await documentCatalog(event)
          if (catalog.outline === 'unavailable')
            throw createError({ statusCode: 503, statusMessage: 'Document index is temporarily unavailable' })
          body = markdownPostList(catalog.documents)
        }
        else if (path === '/photos') {
          const photos = await useStorage('assets:markdown').getItem<MarkdownPhoto[]>('photos.json')
          if (!photos)
            throw createError({ statusCode: 503, statusMessage: 'Photo catalog is temporarily unavailable' })
          body = markdownPhotoGallery(photos)
        }
        output = markdownPage({ path, title: page.title, body, backLink: page.backLink, noNav: page.noNav })
      }
    }
  }
  catch (error) {
    const status = (error as { statusCode?: number }).statusCode || 503
    setResponseStatus(event, status)
    output = markdownPage({
      path,
      title: status === 404 ? '404 - Page not found' : 'Content temporarily unavailable',
      body: status === 404 ? '404 — Page not found.' : 'Content temporarily unavailable. Please try again later.',
      noNav: true,
    })
  }
  return event.method === 'HEAD' ? '' : output
})
