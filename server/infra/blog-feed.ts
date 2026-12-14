import type { H3Event } from 'h3'
import { Feed } from 'feed'
import { escapeXml } from './markdown/xml'
import { getRuntimeContext } from './runtime'

export async function blogFeed(_event?: H3Event): Promise<Feed> {
  const { config, repo } = await getRuntimeContext()
  const origin = config.siteOrigin.replace(/\/+$/, '')
  const posts = await repo.listPosts({ includeHidden: false })
  const items = posts
    .filter(post => post.publishedAt && (post.type || 'blog').split('+').includes('blog'))
    .sort((a, b) => +new Date(b.publishedAt) - +new Date(a.publishedAt))

  const author = { name: 'Nokiy', email: 'hi@nokiy.net', link: origin }
  const feed = new Feed({
    title: 'Nokiy',
    description: 'Nokiy\'s Blog',
    id: `${origin}/`,
    link: `${origin}/posts`,
    copyright: 'CC BY-NC-SA 4.0',
    author,
    image: `${origin}/avatar.png`,
    favicon: `${origin}/favicon.png`,
    feedLinks: {
      json: `${origin}/feed.json`,
      atom: `${origin}/feed.atom`,
      rss: `${origin}/feed.xml`,
    },
  })

  const details = await Promise.all(items.map(post => repo.getPostBySlug(post.slug)))

  for (let i = 0; i < items.length; i++) {
    const post = items[i]!
    const detail = details[i]
    const date = new Date(post.publishedAt)
    if (!Number.isFinite(+date))
      continue

    feed.addItem({
      title: post.title,
      id: `${origin}${post.path}`,
      link: `${origin}${post.path}`,
      date,
      published: date,
      description: post.description,
      content: detail?.renderedHtml?.replace(/(href|src)="\/(?!\/)/g, `$1="${origin}/`),
      author: [author],
    })
  }

  return feed
}

export async function notesFeed(_event?: H3Event): Promise<Feed> {
  const { config, repo } = await getRuntimeContext()
  const origin = config.siteOrigin.replace(/\/+$/, '')
  const { items } = await repo.listNotes({ includeHidden: false, limit: 100 })

  const author = { name: 'Nokiy', email: 'hi@nokiy.net', link: origin }
  const feed = new Feed({
    title: 'Nokiy — Notes',
    description: 'Daily notes by Nokiy',
    id: `${origin}/notes`,
    link: `${origin}/notes`,
    copyright: 'CC BY-NC-SA 4.0',
    author,
    image: `${origin}/avatar.png`,
    favicon: `${origin}/favicon.png`,
    feedLinks: {
      rss: `${origin}/notes/feed.xml`,
    },
  })

  for (const note of items) {
    const date = new Date(note.createdAt)
    if (!Number.isFinite(+date))
      continue

    const mediaHtml = note.media
      .map((item) => {
        if (item.kind === 'image')
          return `<p><img src="${escapeXml(`${origin}${item.url}`)}" alt="${escapeXml(item.alt || '')}"></p>`
        if (item.kind === 'video')
          return `<p><video controls src="${escapeXml(`${origin}${item.url}`)}"></video></p>`
        if (item.kind === 'audio')
          return `<p><audio controls src="${escapeXml(`${origin}${item.url}`)}"></audio></p>`
        return `<p><a href="${escapeXml(`${origin}${item.url}`)}">${escapeXml(item.fileName || 'Attachment')}</a></p>`
      })
      .join('\n')

    const bodyHtml = `${note.renderedHtml.replace(/(href|src)="\/(?!\/)/g, `$1="${origin}/`)}${mediaHtml}`
    const firstImage = note.media.find(m => m.kind === 'image')

    feed.addItem({
      title: note.excerpt || `Note ${date.toISOString().slice(0, 10)}`,
      id: `${origin}${note.path}`,
      link: `${origin}${note.path}`,
      date,
      published: date,
      description: note.excerpt,
      content: bodyHtml,
      ...(firstImage ? { image: `${origin}${firstImage.url}` } : {}),
      author: [author],
    })
  }

  return feed
}
