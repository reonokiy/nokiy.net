import { blogFeed } from '../utils/blog-feed'

export default defineEventHandler(async (event) => {
  setResponseHeaders(event, { 'Cache-Control': 'no-store', 'Content-Type': 'application/atom+xml; charset=utf-8' })
  return (await blogFeed(event)).atom1()
})
