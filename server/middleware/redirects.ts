const redirects: Record<string, string> = {
  '/rss': '/feed.xml',
  '/blog': '/posts',
  '/github': 'https://github.com/nokiy',
  '/gh': 'https://github.com/nokiy',
  '/index.html': '/',
}
export default defineEventHandler((event) => {
  const url = getRequestURL(event)
  const target = redirects[url.pathname]
  if (target)
    return sendRedirect(event, new URL(target + url.search, url).href, 301)
})
