import { notesFeed } from '../../infra/blog-feed'

export default defineEventHandler(async (event) => {
  setResponseHeaders(event, { 'Cache-Control': 'no-store', 'Content-Type': 'application/rss+xml; charset=utf-8' })
  return (await notesFeed(event)).rss2()
})
