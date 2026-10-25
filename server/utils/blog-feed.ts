import type { H3Event } from 'h3'
import { Feed } from 'feed'
import { documentCatalog } from './documents'
import { cachedRenderOutline, renderCacheKey } from './outline/article'
import { useOutline } from './outline/context'

interface RepositoryFeedEntry {
  path: string
  content: string
}

export async function blogFeed(event: H3Event): Promise<Feed> {
  const catalog = await documentCatalog(event)
  if (catalog.outline === 'unavailable')
    throw createError({ statusCode: 503, statusMessage: 'Blog feed is temporarily unavailable' })
  const repository = await useStorage('assets:repository-feed').getItem<RepositoryFeedEntry[]>('posts.json') || []
  const repoByPath = new Map(repository.map(post => [post.path, post.content]))
  const outlineDocuments = catalog.outline === 'connected' ? await (await useOutline(event)).documents() : []
  const client = catalog.outline === 'connected' ? await useOutline(event) : undefined
  if (client)
    await client.preload(outlineDocuments.map(document => renderCacheKey(document.id)))
  const outlineById = new Map(outlineDocuments.map(document => [document.id, document]))
  const author = { name: 'Nokiy', email: 'hi@nokiy.net', link: 'https://nokiy.net' }
  const feed = new Feed({
    title: 'Nokiy',
    description: 'Nokiy\'s Blog',
    id: 'https://nokiy.net/',
    link: 'https://nokiy.net/posts',
    copyright: 'CC BY-NC-SA 4.0',
    author,
    image: 'https://nokiy.net/avatar.png',
    favicon: 'https://nokiy.net/logo.png',
    feedLinks: { json: 'https://nokiy.net/feed.json', atom: 'https://nokiy.net/feed.atom', rss: 'https://nokiy.net/feed.xml' },
  })
  const items = catalog.documents.filter(post => post.date && (post.type || 'blog').split('+').includes('blog'))
    .sort((a, b) => +new Date(b.date!) - +new Date(a.date!))
  for (const post of items) {
    const date = new Date(post.date!)
    if (!Number.isFinite(+date))
      continue
    const outline = outlineById.get(post.id)
    const html = outline?.text !== undefined && client
      ? (await cachedRenderOutline(client, outline, outlineDocuments)).html
      : repoByPath.get(post.path)
    feed.addItem({
      title: post.title,
      id: `https://nokiy.net${post.path}`,
      link: post.redirect || `https://nokiy.net${post.path}`,
      date,
      published: date,
      description: post.description,
      content: html?.replace(/(href|src)="\/(?!\/)/g, '$1="https://nokiy.net/'),
      author: [author],
    })
  }
  return feed
}
