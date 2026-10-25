import { blogFeed } from '../utils/blog-feed'

export default defineEventHandler(async (event) => {
  setResponseHeaders(event, { 'Cache-Control': 'no-store', 'Content-Type': 'application/feed+json; charset=utf-8' })
  return (await blogFeed(event)).json1()
})
