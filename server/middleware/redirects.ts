const redirects: Record<string, string> = {
  '/rss': '/feed.xml',
  '/blog': '/posts',
  '/docs': '/posts',
  '/docs/feed.xml': '/feed.xml',
  '/github': 'https://github.com/nokiy',
  '/gh': 'https://github.com/nokiy',
  '/index.html': '/',
}
export default defineEventHandler((event) => {
  const url = getRequestURL(event)
  const outlineDocument = url.pathname.match(/^\/(?:docs|posts\/outline)\/([a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})\/?$/i)
  const target = redirects[url.pathname] || (outlineDocument ? `/posts/${outlineDocument[1]}` : undefined)
  if (target)
    return sendRedirect(event, new URL(target + url.search, url).href, 301)
})
