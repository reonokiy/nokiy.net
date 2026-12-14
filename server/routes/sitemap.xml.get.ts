import { queryCollection } from '@nuxt/content/server'
import { getPhotoPath } from '../../shared/atproto'
import { escapeXml } from '../infra/markdown/xml'
import { getRuntimeContext } from '../infra/runtime'

export default defineEventHandler(async (event) => {
  setResponseHeaders(event, {
    'Cache-Control': 'public, max-age=600, stale-while-revalidate=3600',
    'Content-Type': 'application/xml; charset=utf-8',
  })

  const { config, repo } = await getRuntimeContext()
  const origin = config.siteOrigin.replace(/\/+$/, '')

  const [pages, posts, photosRes, notesRes] = await Promise.all([
    queryCollection(event, 'pages').all(),
    repo.listPosts({ includeHidden: false }),
    repo.listPhotos({ limit: 500 }),
    repo.listNotes({ includeHidden: false, limit: 200 }),
  ])

  const paths = new Set<string>([
    '/',
    '/posts',
    '/notes',
    '/photos',
    ...pages.filter(page => !page.draft).map(page => page.path),
    ...posts.map(post => post.path),
    ...notesRes.items.map(note => note.path),
    ...photosRes.items.map(photo => getPhotoPath(photo)),
  ])

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[...paths].map(path => `<url><loc>${escapeXml(`${origin}${path}`)}</loc></url>`).join('\n')}
</urlset>`
})
