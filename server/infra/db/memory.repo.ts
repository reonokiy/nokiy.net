import type {
  CommentItem,
  NoteDetail,
  NoteItem,
  PhotoItem,
  PostDetail,
  PostSummary,
} from '../../../shared/atproto'
import type {
  ContentRepository,
  LinkPreviewCacheEntry,
  LinkPreviewThumb,
  ListNotesQuery,
  ListPhotosQuery,
  ListPostsQuery,
  UpsertCommentInput,
  UpsertLinkPreviewInput,
  UpsertNoteInput,
  UpsertPhotoInput,
  UpsertPostInput,
} from './repository'
import {
  blobUrl,
  bskyPostWebUrl,
  buildCommentTree,
  buildNoteTargetKey,
  buildPhotoTargetKey,
  buildPostTargetKey,
  normalizePhotoSlug,
  normalizeSlug,
  normalizeTimeZone,
  toSiteDateKey,
} from '../../../shared/atproto'
import {
  buildNoteReplyPreview,
  extractPublicNoteMetadataFields,
  mapLinkCardRecord,
  mapNoteAttachmentsToItems,
  sortNoteRepliesThreadOrder,
} from './notes.repo'
import { normalizePagination } from './pool'

interface ThreadRow {
  targetKey: string
  bskyPostUri?: string
  bskyPostCid?: string
  replyCount: number
  likeCount: number
}

export function createMemoryRepository(): ContentRepository {
  const posts = new Map<string, PostDetail>()
  const photos = new Map<string, PhotoItem>()
  const notes = new Map<string, NoteItem>()
  const linkPreviews = new Map<string, LinkPreviewCacheEntry>()
  const linkPreviewThumbs = new Map<string, LinkPreviewThumb>()
  const threads = new Map<string, ThreadRow>()
  const comments = new Map<string, CommentItem>()

  function recount(targetKey: string) {
    const thread = threads.get(targetKey)
    if (!thread)
      return
    let count = 0
    for (const c of comments.values()) {
      if (c.targetKey === targetKey)
        count++
    }
    thread.replyCount = count
  }

  function upsertThreadState(targetKey: string, bskyPostUri?: string | null, bskyPostCid?: string | null) {
    if (bskyPostUri) {
      for (const [key, row] of threads) {
        if (key !== targetKey && row.bskyPostUri === bskyPostUri) {
          row.bskyPostUri = undefined
          row.bskyPostCid = undefined
        }
      }
    }
    const existing = threads.get(targetKey)
    threads.set(targetKey, {
      targetKey,
      bskyPostUri: bskyPostUri ?? existing?.bskyPostUri,
      bskyPostCid: bskyPostCid ?? existing?.bskyPostCid,
      replyCount: existing?.replyCount ?? 0,
      likeCount: existing?.likeCount ?? 0,
    })
  }

  return {
    async ping() {
      return true
    },

    async listPosts(query: ListPostsQuery = {}) {
      const results: PostSummary[] = []
      for (const post of posts.values()) {
        if (!query.includeHidden && post.hidden)
          continue
        if (query.type && !post.type.split('+').includes(query.type))
          continue
        if (query.lang && post.lang !== query.lang)
          continue
        if (query.tag && !post.tags.includes(query.tag))
          continue
        if (query.q?.trim()) {
          const needle = query.q.trim().toLowerCase()
          const hay = `${post.title} ${post.description ?? ''} ${post.contentMd}`.toLowerCase()
          if (!hay.includes(needle))
            continue
        }
        const thread = threads.get(buildPostTargetKey(post.slug))
        const { cid: _cid, contentMd: _md, renderedHtml: _html, toc: _toc, bskyPostCid: _bcid, ...summary } = post
        results.push({
          ...summary,
          commentCount: thread?.replyCount ?? 0,
        })
      }
      results.sort((a, b) => +new Date(b.publishedAt) - +new Date(a.publishedAt))
      return results
    },

    async getPostBySlug(rawSlug: string) {
      const slug = normalizeSlug(rawSlug)
      for (const post of posts.values()) {
        if (post.slug === slug) {
          const thread = threads.get(buildPostTargetKey(slug))
          return { ...post, commentCount: thread?.replyCount ?? 0 }
        }
      }
      return null
    },

    async getPostCidMap() {
      const map = new Map<string, string>()
      for (const post of posts.values())
        map.set(post.rkey, post.cid)
      return map
    },

    async upsertPost(input: UpsertPostInput) {
      const slug = normalizeSlug(input.slug)
      for (const [existingRkey, existingPost] of posts) {
        if (existingRkey !== input.rkey && (existingPost.slug === slug || (input.outlineId && existingPost.outlineId === input.outlineId)))
          posts.delete(existingRkey)
      }
      const detail: PostDetail = {
        rkey: input.rkey,
        slug,
        path: `/posts/${slug}`,
        cid: input.cid,
        title: input.title,
        subtitle: input.subtitle ?? undefined,
        description: input.description ?? undefined,
        lang: input.lang,
        type: input.type,
        duration: input.duration ?? undefined,
        art: input.art ?? undefined,
        place: input.place ?? undefined,
        placeLink: input.placeLink ?? undefined,
        tags: [...input.tags],
        ogImageUrl: input.ogImageCid ? blobUrl(input.ogImageCid) : undefined,
        contentMd: input.contentMd,
        renderedHtml: input.renderedHtml,
        toc: input.toc ? [...input.toc] : [],
        source: input.source ?? 'pds',
        outlineId: input.outlineId ?? undefined,
        bskyPostUri: input.bskyPostUri ?? undefined,
        bskyPostCid: input.bskyPostCid ?? undefined,
        hidden: input.hidden,
        publishedAt: input.publishedAt,
        updatedAt: input.updatedAt,
      }
      posts.set(input.rkey, detail)
      upsertThreadState(buildPostTargetKey(slug), input.bskyPostUri, input.bskyPostCid)
    },

    async deleteRemovedPosts(activeRkeys: string[]) {
      const active = new Set(activeRkeys)
      let deleted = 0
      for (const key of Array.from(posts.keys())) {
        if (!active.has(key)) {
          posts.delete(key)
          deleted++
        }
      }
      return deleted
    },

    async listPhotos(query: ListPhotosQuery = {}) {
      const tz = normalizeTimeZone(query.timeZone)
      const tagCounts = new Map<string, number>()
      const cameraCounts = new Map<string, number>()
      const matched: PhotoItem[] = []

      for (const photo of photos.values()) {
        for (const t of photo.tags)
          tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1)
        if (photo.camera)
          cameraCounts.set(photo.camera, (cameraCounts.get(photo.camera) ?? 0) + 1)

        if (query.tag && !photo.tags.includes(query.tag))
          continue
        if (query.camera && photo.camera !== query.camera)
          continue
        if (query.q?.trim()) {
          const needle = query.q.trim().toLowerCase()
          const hay = `${photo.caption ?? ''} ${photo.location ?? ''} ${photo.camera ?? ''} ${photo.slug ?? ''} ${photo.rkey}`.toLowerCase()
          if (!hay.includes(needle))
            continue
        }
        if (query.date && toSiteDateKey(photo.createdAt, tz) !== query.date)
          continue
        const thread = threads.get(buildPhotoTargetKey(photo.rkey))
        matched.push({ ...photo, commentCount: thread?.replyCount ?? 0 })
      }

      if (query.sort === 'created') {
        matched.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.rkey.localeCompare(a.rkey))
      }
      else {
        matched.sort((a, b) => {
          const aTime = a.takenAt ?? a.createdAt
          const bTime = b.takenAt ?? b.createdAt
          return bTime.localeCompare(aTime)
        })
      }

      const { limit, offset } = normalizePagination(query.limit, query.offset)

      return {
        items: matched.slice(offset, offset + limit),
        facets: {
          tags: Array.from(tagCounts.entries())
            .map(([name, count]) => ({ name, count }))
            .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
          cameras: Array.from(cameraCounts.entries())
            .map(([name, count]) => ({ name, count }))
            .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
        },
        total: matched.length,
      }
    },

    async getPhotoByRkey(rkey: string) {
      const photo = photos.get(rkey)
      if (!photo)
        return null
      const thread = threads.get(buildPhotoTargetKey(rkey))
      return { ...photo, commentCount: thread?.replyCount ?? 0 }
    },

    async getPhotoBySlug(rawSlug: string) {
      const slug = normalizePhotoSlug(rawSlug)
      if (!slug)
        return null
      for (const photo of photos.values()) {
        if (photo.slug === slug) {
          const thread = threads.get(buildPhotoTargetKey(photo.rkey))
          return { ...photo, commentCount: thread?.replyCount ?? 0 }
        }
      }
      return null
    },

    async getPhotoBySlugOrRkey(identifier: string) {
      const normalized = normalizePhotoSlug(identifier)
      if (normalized) {
        for (const photo of photos.values()) {
          if (photo.slug === normalized) {
            const thread = threads.get(buildPhotoTargetKey(photo.rkey))
            return { ...photo, commentCount: thread?.replyCount ?? 0 }
          }
        }
      }
      const photo = photos.get(identifier)
      if (!photo)
        return null
      const thread = threads.get(buildPhotoTargetKey(photo.rkey))
      return { ...photo, commentCount: thread?.replyCount ?? 0 }
    },

    async upsertPhoto(input: UpsertPhotoInput) {
      const item: PhotoItem = {
        rkey: input.rkey,
        slug: input.slug ?? undefined,
        cid: input.cid,
        imageCid: input.imageCid,
        originalCid: input.originalCid ?? undefined,
        url: blobUrl(input.originalCid ?? input.imageCid, 1200),
        originalUrl: blobUrl(input.originalCid ?? input.imageCid),
        mimeType: input.mimeType,
        width: input.width ?? undefined,
        height: input.height ?? undefined,
        placeholder: input.placeholder ?? undefined,
        caption: input.caption ?? undefined,
        lang: input.lang ?? undefined,
        takenAt: input.takenAt ?? undefined,
        createdAt: input.createdAt,
        camera: input.camera ?? undefined,
        lens: input.lens ?? undefined,
        location: input.location ?? undefined,
        exif: { ...input.exif },
        tags: [...input.tags],
        bskyPostUri: input.bskyPostUri ?? undefined,
        bskyPostCid: input.bskyPostCid ?? undefined,
      }
      photos.set(input.rkey, item)
      upsertThreadState(buildPhotoTargetKey(input.rkey), input.bskyPostUri, input.bskyPostCid)
    },

    async deletePhotoByRkey(rkey: string) {
      const deleted = photos.delete(rkey)
      if (deleted) {
        const targetKey = buildPhotoTargetKey(rkey)
        threads.delete(targetKey)
        for (const [uri, comment] of comments) {
          if (comment.targetKey === targetKey)
            comments.delete(uri)
        }
      }
      return deleted
    },

    async deleteRemovedPhotos(activeRkeys: string[]) {
      const active = new Set(activeRkeys)
      let deleted = 0
      for (const key of Array.from(photos.keys())) {
        if (!active.has(key)) {
          photos.delete(key)
          deleted++
        }
      }
      return deleted
    },

    async listNotes(query: ListNotesQuery = {}) {
      const tagCounts = new Map<string, number>()
      const matched: NoteItem[] = []

      for (const note of notes.values()) {
        if (!query.includeHidden && note.hidden)
          continue
        for (const t of note.tags)
          tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1)

        if (query.tag && !note.tags.includes(query.tag))
          continue
        if (query.q?.trim()) {
          const needle = query.q.trim().toLowerCase()
          const hay = `${note.contentMd} ${note.excerpt}`.toLowerCase()
          if (!hay.includes(needle))
            continue
        }
        const thread = threads.get(buildNoteTargetKey(note.rkey))
        const parent = note.replyTo ? notes.get(note.replyTo) : undefined
        const replyToNote = note.replyTo
          ? buildNoteReplyPreview(
              note.replyTo,
              parent && !parent.hidden ? parent.excerpt : undefined,
              undefined,
              note.replyToNote?.excerpt,
            )
          : undefined
        if (replyToNote && parent && !parent.hidden && parent.media.length) {
          replyToNote.hasMedia = true
          const firstVisual = parent.media.find(m => m.kind === 'image' || m.thumbUrl)
          if (firstVisual)
            replyToNote.thumbUrl = firstVisual.thumbUrl || firstVisual.url
        }
        matched.push({
          ...note,
          ...(replyToNote ? { replyToNote } : {}),
          commentCount: thread?.replyCount ?? 0,
        })
      }

      matched.sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))
      const { limit, offset } = normalizePagination(query.limit, query.offset, { defaultLimit: 50, maxLimit: 200 })

      return {
        items: matched.slice(offset, offset + limit),
        facets: {
          tags: Array.from(tagCounts.entries())
            .map(([name, count]) => ({ name, count }))
            .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
        },
        total: matched.length,
      }
    },

    async getNoteByRkey(rkey: string): Promise<NoteDetail | null> {
      const enrichNote = (item: NoteItem): NoteItem => {
        const thread = threads.get(buildNoteTargetKey(item.rkey))
        const parent = item.replyTo ? notes.get(item.replyTo) : undefined
        const replyToNote = item.replyTo
          ? buildNoteReplyPreview(
              item.replyTo,
              parent && !parent.hidden ? parent.excerpt : undefined,
              undefined,
              item.replyToNote?.excerpt,
            )
          : undefined
        if (replyToNote && parent && !parent.hidden && parent.media.length) {
          replyToNote.hasMedia = true
          const firstVisual = parent.media.find(m => m.kind === 'image' || m.thumbUrl)
          if (firstVisual)
            replyToNote.thumbUrl = firstVisual.thumbUrl || firstVisual.url
        }
        return {
          ...item,
          ...(replyToNote ? { replyToNote } : {}),
          commentCount: thread?.replyCount ?? 0,
        }
      }

      const rawNote = notes.get(rkey)
      if (!rawNote || rawNote.hidden)
        return null

      const note = enrichNote(rawNote)

      const ancestors: NoteItem[] = []
      const seenAncestors = new Set<string>([note.rkey])
      let cursor = note.replyTo
      while (cursor && ancestors.length < 20 && !seenAncestors.has(cursor)) {
        seenAncestors.add(cursor)
        const parent = notes.get(cursor)
        if (!parent || parent.hidden)
          break
        ancestors.unshift(enrichNote(parent))
        cursor = parent.replyTo
      }

      const descendantRkeys = new Set<string>([note.rkey])
      const repliesRaw: NoteItem[] = []
      const queue: Array<{ parentRkey: string, depth: number }> = [{ parentRkey: note.rkey, depth: 0 }]
      while (queue.length > 0 && repliesRaw.length < 50) {
        const { parentRkey, depth } = queue.shift()!
        if (depth >= 20)
          continue
        for (const candidate of notes.values()) {
          if (candidate.hidden || candidate.replyTo !== parentRkey || descendantRkeys.has(candidate.rkey))
            continue
          descendantRkeys.add(candidate.rkey)
          repliesRaw.push(enrichNote(candidate))
          queue.push({ parentRkey: candidate.rkey, depth: depth + 1 })
          if (repliesRaw.length >= 50)
            break
        }
      }

      return {
        ...note,
        ancestors,
        replies: sortNoteRepliesThreadOrder(note.rkey, repliesRaw),
      }
    },

    async getNoteCidMap() {
      const map = new Map<string, string>()
      for (const note of notes.values())
        map.set(note.rkey, note.cid)
      return map
    },

    async upsertNote(input: UpsertNoteInput) {
      const { externalUrl, forwarded, forwardedFrom, forwardedFromUrl, replyToExcerpt } = extractPublicNoteMetadataFields({
        origin: input.origin,
        ...(input.forward ? { forward: input.forward } : {}),
        ...(input.reply?.excerpt ? { replyExcerpt: input.reply.excerpt } : {}),
      })
      const linkCard = mapLinkCardRecord(input.linkCard)
      const replyTo = input.reply?.toRkey
      const replyToNote = buildNoteReplyPreview(replyTo, undefined, undefined, replyToExcerpt)
      const item: NoteItem = {
        rkey: input.rkey,
        cid: input.cid,
        path: `/notes/${encodeURIComponent(input.rkey)}`,
        contentMd: input.contentMd,
        renderedHtml: input.renderedHtml,
        excerpt: input.excerpt,
        lang: input.lang,
        tags: [...input.tags],
        media: mapNoteAttachmentsToItems(input.attachments ?? []),
        ...(linkCard ? { linkCard } : {}),
        replyTo,
        ...(replyToNote ? { replyToNote } : {}),
        ...(externalUrl ? { externalUrl } : {}),
        ...(forwarded ? { forwarded: true } : {}),
        ...(forwardedFrom ? { forwardedFrom } : {}),
        ...(forwardedFromUrl ? { forwardedFromUrl } : {}),
        bskyPostUri: input.bskyPostUri ?? undefined,
        bskyPostCid: input.bskyPostCid ?? undefined,
        hidden: input.hidden,
        createdAt: input.createdAt,
        updatedAt: input.updatedAt,
      }
      notes.set(input.rkey, item)
      upsertThreadState(buildNoteTargetKey(input.rkey), input.bskyPostUri, input.bskyPostCid)
    },

    async deleteRemovedNotes(activeRkeys: string[]) {
      const active = new Set(activeRkeys)
      let deleted = 0
      for (const key of Array.from(notes.keys())) {
        if (!active.has(key)) {
          notes.delete(key)
          deleted++
        }
      }
      return deleted
    },

    async getLinkPreview(url: string) {
      const entry = linkPreviews.get(url)
      return entry ? { ...entry } : null
    },

    async upsertLinkPreview(input: UpsertLinkPreviewInput) {
      const entry: LinkPreviewCacheEntry = {
        url: input.url,
        title: input.title ?? undefined,
        description: input.description ?? undefined,
        thumbHash: input.thumbHash ?? undefined,
        status: input.status,
        fetchedAt: input.fetchedAt ?? new Date().toISOString(),
      }
      linkPreviews.set(input.url, entry)
      if (input.thumbHash && input.thumbBytes) {
        linkPreviewThumbs.set(input.thumbHash, {
          hash: input.thumbHash,
          bytes: new Uint8Array(input.thumbBytes),
          contentType: input.thumbMime || 'image/webp',
        })
      }
    },

    async getLinkPreviewThumbByHash(hash: string) {
      const thumb = linkPreviewThumbs.get(hash)
      return thumb
        ? { hash: thumb.hash, bytes: new Uint8Array(thumb.bytes), contentType: thumb.contentType }
        : null
    },

    async ensureThread(targetKey: string, bskyPostUri?: string | null, bskyPostCid?: string | null) {
      upsertThreadState(targetKey, bskyPostUri, bskyPostCid)
    },

    async getThread(targetKey: string, bskyHandle?: string) {
      const thread = threads.get(targetKey)
      const flat = Array.from(comments.values())
        .filter(c => c.targetKey === targetKey)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      return {
        targetKey,
        bskyPostUri: thread?.bskyPostUri,
        bskyPostCid: thread?.bskyPostCid,
        bskyWebUrl: bskyPostWebUrl(thread?.bskyPostUri, bskyHandle),
        replyCount: flat.length,
        likeCount: thread?.likeCount ?? 0,
        comments: buildCommentTree(flat),
      }
    },

    async listActiveThreadKeys(limit = 100) {
      return Array.from(threads.values())
        .sort((a, b) => b.replyCount - a.replyCount || a.targetKey.localeCompare(b.targetKey))
        .slice(0, Math.max(0, limit))
        .map(t => t.targetKey)
    },

    async replaceSourceComments(targetKey, source, incoming, counts) {
      await this.ensureThread(targetKey)
      const active = new Set(incoming.map(c => c.uri))
      for (const [uri, item] of comments) {
        if (item.targetKey === targetKey && item.source === source && !active.has(uri))
          comments.delete(uri)
      }
      for (const item of incoming)
        await this.upsertComment(item)
      const thread = threads.get(targetKey)
      if (thread && counts?.likeCount != null)
        thread.likeCount = counts.likeCount
      recount(targetKey)
    },

    async upsertComment(input: UpsertCommentInput) {
      await this.ensureThread(input.targetKey)
      comments.set(input.uri, {
        uri: input.uri,
        cid: input.cid,
        targetKey: input.targetKey,
        parentUri: input.parentUri ?? undefined,
        source: input.source,
        authorDid: input.authorDid ?? undefined,
        authorHandle: input.authorHandle ?? undefined,
        authorName: input.authorName,
        authorUrl: input.authorUrl ?? undefined,
        authorAvatar: input.authorAvatar ?? undefined,
        text: input.text,
        facets: input.facets ?? undefined,
        likeCount: input.likeCount,
        createdAt: input.createdAt,
      })
      recount(input.targetKey)
    },

    async close() {},
  }
}
