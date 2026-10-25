import { queryCollection } from '@nuxt/content/server'
import { documentCatalog } from '../utils/documents'
import { escapeXml } from '../utils/xml'

export default defineEventHandler(async (event) => {
  setResponseHeaders(event, { 'Cache-Control': 'no-store', 'Content-Type': 'application/xml; charset=utf-8' })
  const catalog = await documentCatalog(event)
  if (catalog.outline === 'unavailable')
    throw createError({ statusCode: 503, statusMessage: 'Document sitemap is temporarily unavailable' })
  const pages = await queryCollection(event, 'pages').all()
  const paths = new Set([
    ...pages.filter(page => !page.draft).map(page => page.path),
    ...catalog.documents.map(document => document.path),
  ])
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[...paths].map(path => `<url><loc>${escapeXml(`https://nokiy.net${path}`)}</loc></url>`).join('\n')}
</urlset>`
})
