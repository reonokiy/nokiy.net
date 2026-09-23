import type { FeedOptions, Item } from 'feed'
import { dirname } from 'node:path'
import fg from 'fast-glob'
import { Feed } from 'feed'
import fs from 'fs-extra'
import matter from 'gray-matter'
import MarkdownIt from 'markdown-it'

const DOMAIN = 'https://nokiy.net'
const AUTHOR = {
  name: 'Nokiy',
  email: 'hi@nokiy.net',
  link: DOMAIN,
}
const markdown = MarkdownIt({
  html: true,
  breaks: true,
  linkify: true,
})

async function run() {
  await buildBlogRSS()
  await buildSitemap()
}

async function buildBlogRSS() {
  const files = await fg('content/posts/**/*.md')

  const options = {
    title: 'Nokiy',
    description: 'Nokiy\' Blog',
    id: 'https://nokiy.net/',
    link: 'https://nokiy.net/',
    copyright: 'CC BY-NC-SA 4.0 2021 © Nokiy',
    feedLinks: {
      json: 'https://nokiy.net/feed.json',
      atom: 'https://nokiy.net/feed.atom',
      rss: 'https://nokiy.net/feed.xml',
    },
  }
  const posts: any[] = (
    await Promise.all(
      files.filter(i => !i.includes('index'))
        .map(async (i) => {
          const raw = await fs.readFile(i, 'utf-8')
          const { data, content } = matter(raw)

          if (data.hidden)
            return null

          const html = markdown.render(content)
            .replaceAll('src="/', `src="${DOMAIN}/`)

          if (data.image?.startsWith('/'))
            data.image = DOMAIN + data.image

          return {
            ...data,
            date: new Date(data.date),
            content: html,
            author: [AUTHOR],
            link: DOMAIN + i.replace(/^content(.+)\.md$/, '$1'),
          }
        }),
    ))
    .filter(Boolean)

  posts.sort((a, b) => +new Date(b.date) - +new Date(a.date))

  await writeFeed('feed', options, posts)
}

async function writeFeed(name: string, options: FeedOptions, items: Item[]) {
  options.author = AUTHOR
  options.image = 'https://nokiy.net/avatar.png'
  options.favicon = 'https://nokiy.net/logo.png'

  const feed = new Feed(options)

  items.forEach(item => feed.addItem(item))
  // items.forEach(i=> console.log(i.title, i.date))

  await fs.ensureDir(dirname(`./public/${name}`))
  await fs.writeFile(`./public/${name}.xml`, feed.rss2(), 'utf-8')
  await fs.writeFile(`./public/${name}.atom`, feed.atom1(), 'utf-8')
  await fs.writeFile(`./public/${name}.json`, feed.json1(), 'utf-8')
}

async function buildSitemap() {
  const pages = await fg('content/**/*.md')

  const urls = pages.filter(file => !file.includes('[')).map((file) => {
    const path = file.replace(/^content/, '').replace(/\.md$/, '').replace(/\/index$/, '') || '/'
    return `  <url><loc>${DOMAIN}${path}</loc></url>`
  })

  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>`

  await fs.writeFile('./public/sitemap.xml', sitemap, 'utf-8')
}

run()
