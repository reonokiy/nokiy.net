import { queryCollection } from '@nuxt/content/server'
import { getPhotoPath, isValidDateKey, isValidPhotoSlug, isValidRkey, normalizePhotoSlug, normalizeSlug } from '../../shared/atproto'
import { documentCatalog } from '../infra/documents'
import { negotiateContentType } from '../infra/markdown/accept'
import {
  markdownNoteDetail,
  markdownNoteList,
  markdownPage,
  markdownPhotoGallery,
  markdownPostList,
  markdownTimeline,
} from '../infra/markdown/page'
import { getRuntimeContext } from '../infra/runtime'
import { listMixedTimeline } from '../infra/timeline'

export default defineEventHandler(async (event) => {
  const path = getRequestURL(event).pathname
  // APIs, admin pages, feeds, discovery documents and static files keep their own representations.
  if (path === '/admin' || path.startsWith('/admin/') || path.startsWith('/api/') || path.startsWith('/_') || path.startsWith('/.well-known/') || /\.[^/]+$/.test(path))
    return
  if (!['GET', 'HEAD'].includes(event.method) || negotiateContentType(getRequestHeader(event, 'accept') || null) !== 'markdown')
    return

  setResponseHeaders(event, {
    'Content-Type': 'text/markdown; charset=utf-8',
    'Cache-Control': 'no-store',
    'Vary': 'Accept',
  })

  let output: string
  try {
    const { repo, config } = await getRuntimeContext()

    if (path === '/') {
      const timeline = await listMixedTimeline(repo, { limit: 100, timeZone: config.siteTimeZone })
      output = markdownPage({
        path: '/',
        title: 'nokiy.net',
        body: markdownTimeline(timeline.items),
        noNav: true,
      })
    }
    else if (path.startsWith('/posts/') && path !== '/posts/') {
      const slug = normalizeSlug(decodeURIComponent(path.slice('/posts/'.length)))
      const post = slug ? await repo.getPostBySlug(slug) : null
      if (!post) {
        setResponseStatus(event, 404)
        output = markdownPage({ path, title: '404 - Page not found', body: '404 — Page not found.', noNav: true })
      }
      else {
        output = markdownPage({
          path: post.path,
          title: post.title,
          body: post.contentMd,
          backLink: '/posts',
        })
      }
    }
    else if (path === '/notes' || path === '/notes/') {
      const notesRes = await repo.listNotes({ includeHidden: false, limit: 100 })
      output = markdownPage({
        path: '/notes',
        title: 'Notes - Nokiy',
        body: markdownNoteList(notesRes.items),
        backLink: '/',
      })
    }
    else if (path.startsWith('/notes/') && path !== '/notes/') {
      const rkey = decodeURIComponent(path.slice('/notes/'.length))
      const note = isValidRkey(rkey) ? await repo.getNoteByRkey(rkey) : null
      if (!note) {
        setResponseStatus(event, 404)
        output = markdownPage({ path, title: '404 - Page not found', body: '404 — Page not found.', noNav: true })
      }
      else {
        output = markdownPage({
          path: note.path,
          title: note.excerpt || note.rkey,
          body: markdownNoteDetail(note),
          backLink: '/notes',
        })
      }
    }
    else if (path.startsWith('/photos/') && path !== '/photos/') {
      const identifier = decodeURIComponent(path.slice('/photos/'.length))
      const normalizedSlug = normalizePhotoSlug(identifier)
      const photo = (isValidRkey(identifier) || isValidPhotoSlug(normalizedSlug))
        ? await repo.getPhotoBySlugOrRkey(identifier)
        : null
      if (!photo) {
        setResponseStatus(event, 404)
        output = markdownPage({ path, title: '404 - Page not found', body: '404 — Page not found.', noNav: true })
      }
      else {
        const lines = [
          `![${photo.caption || photo.rkey}](${photo.url})`,
          ...(photo.camera ? [`- Camera: ${photo.camera}`] : []),
          ...(photo.lens ? [`- Lens: ${photo.lens}`] : []),
          ...(photo.location ? [`- Location: ${photo.location}`] : []),
          ...(photo.takenAt ? [`- Taken: ${photo.takenAt.slice(0, 10)}`] : []),
        ]
        output = markdownPage({
          path: getPhotoPath(photo),
          title: photo.caption || photo.rkey,
          body: lines.join('\n\n'),
          backLink: '/photos',
        })
      }
    }
    else {
      const page = await queryCollection(event, 'pages').path(path).select('title', 'rawbody', 'backLink', 'noNav').first()
      if (!page) {
        setResponseStatus(event, 404)
        output = markdownPage({ path, title: '404 - Page not found', body: '404 — Page not found.', noNav: true })
      }
      else {
        let body = page.rawbody
        if (path === '/posts') {
          const catalog = await documentCatalog(event)
          body = markdownPostList(catalog.documents)
        }
        else if (path === '/photos') {
          const rawDate = getRequestURL(event).searchParams.get('date')?.trim()
          const photosRes = await repo.listPhotos({
            date: rawDate && isValidDateKey(rawDate) ? rawDate : undefined,
            timeZone: config.siteTimeZone,
            limit: 500,
          })
          body = markdownPhotoGallery(photosRes.items.map(item => ({
            url: item.url,
            text: item.caption || item.rkey,
          })))
        }
        output = markdownPage({ path, title: page.title, body, backLink: page.backLink, noNav: page.noNav })
      }
    }
  }
  catch (error) {
    const status = (error as { statusCode?: number }).statusCode || 503
    setResponseStatus(event, status)
    output = markdownPage({
      path,
      title: status === 404 ? '404 - Page not found' : 'Content temporarily unavailable',
      body: status === 404 ? '404 — Page not found.' : 'Content temporarily unavailable. Please try again later.',
      noNav: true,
    })
  }
  return event.method === 'HEAD' ? '' : output
})
