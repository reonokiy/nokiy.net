/* eslint test/no-import-node-test: off -- Use Node's built-in test runner. */
import type { PdsReader, PdsWriter } from '../server/infra/pds/client'
import type { TelegramBotClient } from '../server/ingest/telegram/client'
import type { TelegramMessage } from '../server/ingest/telegram/types'
import type { BlobRef, NoteRecord } from '../shared/atproto'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createMemoryRepository } from '../server/infra/db/memory.repo'
import {
  extractFirstExternalUrl,
  isPrivateOrReservedIp,
  isValidLinkPreviewThumbHash,
  parseLinkPreviewHtml,
  resolveCachedLinkPreview,
  unwrapTelegramInstantViewUrl,
} from '../server/infra/link-preview'
import { renderNoteMarkdown } from '../server/infra/markdown/note-render'
import { renderPostMarkdown } from '../server/infra/markdown/render'
import { matchRichLink } from '../server/infra/markdown/rich-links'
import { verifySecretToken } from '../server/infra/security'
import { listMixedTimeline } from '../server/infra/timeline'
import { isAllowedTelegramChat, normalizeTelegramUsername } from '../server/ingest/telegram/channel'
import { buildTelegramChannelRkey, extractForwardedInfo, telegramEntitiesToMarkdown } from '../server/ingest/telegram/entities'
import { importTelegramExportToPds } from '../server/ingest/telegram/import-export'
import { syncTelegramMessagesToPds } from '../server/ingest/telegram/sync-to-pds'
import { syncNotesFromPds } from '../server/projections/notes.projector'
import { CURRENT_PDS_SCHEMA_VERSION, formatVideoDuration, isBilibiliShortUrl, NOTE_COLLECTION, parseVideoLink } from '../shared/atproto'

const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

test('telegramEntitiesToMarkdown preserves UTF-16 emoji offsets, markup, safe links, spoilers, and #hashtags', () => {
  const raw = '🚀 Deploy bold italic code unsafe safe hidden #Homelab #Daily\nquoted'
  const entities = [
    { type: 'bold', offset: raw.indexOf('bold'), length: 4 },
    { type: 'italic', offset: raw.indexOf('italic'), length: 6 },
    { type: 'code', offset: raw.indexOf('code'), length: 4 },
    { type: 'text_link', offset: raw.indexOf('unsafe'), length: 6, url: 'javascript:alert(1)' },
    { type: 'text_link', offset: raw.lastIndexOf('safe'), length: 4, url: 'https://nokiy.net/posts' },
    { type: 'spoiler', offset: raw.indexOf('hidden'), length: 6 },
    { type: 'hashtag', offset: raw.indexOf('#Homelab'), length: 8 },
    { type: 'hashtag', offset: raw.indexOf('#Daily'), length: 6 },
    { type: 'blockquote', offset: raw.indexOf('quoted'), length: 6 },
  ]

  const result = telegramEntitiesToMarkdown(raw, entities)
  assert.match(result.markdown, /^🚀 Deploy \*\*bold\*\* \*italic\* `code` unsafe \[safe\]\(https:\/\/nokiy\.net\/posts\) \|\|hidden\|\| #Homelab #Daily/)
  assert.match(result.markdown, /\n\n> quoted$/)
  assert.deepEqual(result.tags, ['homelab', 'daily'])
})

test('renderNoteMarkdown blocks raw HTML, preserves line breaks, renders spoilers, and extracts excerpt', async () => {
  const rendered = await renderNoteMarkdown('<script>alert(1)</script>\nLine 2 ||secret||\n#homelab')
  assert.doesNotMatch(rendered.html, /<script>/)
  assert.match(rendered.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(rendered.html, /<span class="note-spoiler" tabindex="0" role="button"/)
  assert.match(rendered.html, /<br>/)
  assert.ok(rendered.excerpt.includes('[spoiler]'))
})

test('verifySecretToken validates header in constant time', () => {
  assert.equal(verifySecretToken('secret-123', 'secret-123'), true)
  assert.equal(verifySecretToken('wrong', 'secret-123'), false)
  assert.equal(verifySecretToken(undefined, 'secret-123'), false)
  assert.equal(verifySecretToken('secret-123', undefined), false)
})

test('syncTelegramMessagesToPds merges album photos, reuses existing media on edit, and projects via syncNotesFromPds', async () => {
  const records = new Map<string, { uri: string, cid: string, rkey: string, value: NoteRecord }>()
  let blobCount = 0
  let cidSeq = 0

  const pdsReader = {
    async listAllRecords<T>(_did: string, collection: string) {
      if (collection !== NOTE_COLLECTION)
        return []
      return [...records.values()] as unknown as Array<{ uri: string, cid: string, rkey: string, value: T }>
    },
    async getRecord<T>(_did: string, _collection: string, rkey: string) {
      return (records.get(rkey) ?? null) as unknown as { uri: string, cid: string, rkey: string, value: T } | null
    },
  } as unknown as PdsReader

  const pdsWriter = {
    async uploadBlob(bytes: Uint8Array, mimeType: string): Promise<BlobRef> {
      blobCount++
      return {
        $type: 'blob',
        ref: { $link: `bafkreinote${blobCount}0000000000000000000` },
        mimeType,
        size: bytes.byteLength,
      }
    },
    async putRecord(_collection: string, rkey: string, record: Record<string, unknown>) {
      cidSeq++
      const uri = `at://did:plc:main/${NOTE_COLLECTION}/${rkey}`
      const cid = `bafynote${cidSeq}`
      records.set(rkey, { uri, cid, rkey, value: record as unknown as NoteRecord })
      return { uri, cid }
    },
  } as unknown as PdsWriter

  let fileDownloads = 0
  const telegramClient: TelegramBotClient = {
    async getFile(fileId: string) {
      return { file_id: fileId, file_unique_id: `u-${fileId}`, file_path: `photos/${fileId}.png`, file_size: SAMPLE_PNG.byteLength }
    },
    async downloadFile() {
      fileDownloads++
      return { bytes: new Uint8Array(SAMPLE_PNG), contentType: 'image/png' }
    },
  }

  const albumMessages: TelegramMessage[] = [
    {
      message_id: 202,
      date: 1797000000,
      media_group_id: 'grp1',
      chat: { id: -100999, type: 'channel', username: 'nokiy_notes' },
      photo: [{ file_id: 'p2', file_unique_id: 'uniq-p2', width: 1, height: 1 }],
    },
    {
      message_id: 201,
      date: 1797000000,
      media_group_id: 'grp1',
      chat: { id: -100999, type: 'channel', username: 'nokiy_notes' },
      caption: 'Album text #photo',
      caption_entities: [{ type: 'hashtag', offset: 11, length: 6 }],
      photo: [{ file_id: 'p1', file_unique_id: 'uniq-p1', width: 1, height: 1 }],
    },
  ]

  const resAlbum = await syncTelegramMessagesToPds({
    messages: albumMessages,
    isEdit: false,
    mainDid: 'did:plc:main',
    pdsReader,
    pdsWriter,
    telegramClient,
  })
  assert.equal(resAlbum.written, true)
  const expectedRkey = buildTelegramChannelRkey(-100999, 201)
  assert.equal(resAlbum.rkey, expectedRkey)
  assert.equal(fileDownloads, 2)

  const stored = records.get(expectedRkey)!.value
  assert.equal(stored.schemaVersion, 2)
  assert.equal(stored.attachments?.length, 2)
  assert.equal(stored.origin.kind, 'telegram')
  if (stored.origin.kind === 'telegram') {
    assert.deepEqual(stored.origin.groupedMessageIds, [201, 202])
    assert.equal(stored.origin.url, 'https://t.me/nokiy_notes/201')
  }
  assert.deepEqual(stored.tags, ['photo'])

  // Edit the SECOND message of the album: must find existing album rkey and avoid re-downloading unchanged files
  const editDownloadsBefore = fileDownloads
  const resEdit = await syncTelegramMessagesToPds({
    messages: [{
      message_id: 202,
      date: 1797000000,
      edit_date: 1797000100,
      media_group_id: 'grp1',
      chat: { id: -100999, type: 'channel', username: 'nokiy_notes' },
      caption: 'Updated album caption #edited',
      photo: [{ file_id: 'p2', file_unique_id: 'uniq-p2', width: 1, height: 1 }],
    }],
    isEdit: true,
    mainDid: 'did:plc:main',
    pdsReader,
    pdsWriter,
    telegramClient,
  })
  assert.equal(resEdit.rkey, expectedRkey)
  assert.equal(fileDownloads, editDownloadsBefore, 'Edit must reuse existing media by fileUniqueId')
  assert.equal(records.get(expectedRkey)!.value.attachments?.length, 2)

  // Project PDS notes -> MemoryRepository -> MixedTimeline
  const repo = createMemoryRepository()
  const proj1 = await syncNotesFromPds({ pdsReader, repo, did: 'did:plc:main' })
  assert.deepEqual(proj1, { synced: 1, rendered: 1, deleted: 0 })

  const proj2 = await syncNotesFromPds({ pdsReader, repo, did: 'did:plc:main' })
  assert.deepEqual(proj2, { synced: 1, rendered: 0, deleted: 0 })

  await repo.upsertPost({
    rkey: 'older-post',
    slug: 'older-post',
    cid: 'bafypost1',
    title: 'Older Article',
    lang: 'en',
    type: 'blog',
    tags: [],
    contentMd: 'hello',
    renderedHtml: '<p>hello</p>',
    hidden: false,
    publishedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })

  const timeline = await listMixedTimeline(repo, { kind: 'all' })
  assert.equal(timeline.total, 2)
  assert.equal(timeline.items[0]!.kind, 'note')
  assert.equal(timeline.items[1]!.kind, 'post')

  // Deletion prunes from cache
  records.clear()
  const proj3 = await syncNotesFromPds({ pdsReader, repo, did: 'did:plc:main' })
  assert.deepEqual(proj3, { synced: 0, rendered: 0, deleted: 1 })
  assert.equal((await repo.listNotes()).total, 0)
})

test('importTelegramExportToPds imports Telegram Desktop result.json idempotently', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nokiy-tg-export-'))
  try {
    await writeFile(join(dir, 'sample.png'), SAMPLE_PNG)
    await writeFile(join(dir, 'result.json'), JSON.stringify({
      id: 123456,
      type: 'public_channel',
      name: 'Nokiy Notes',
      messages: [
        {
          id: 55,
          type: 'message',
          date_unixtime: '1797000000',
          photo: 'sample.png',
          text_entities: [
            { type: 'plain', text: 'Exported ' },
            { type: 'bold', text: 'memory' },
            { type: 'plain', text: ' ' },
            { type: 'hashtag', text: '#archive' },
          ],
        },
      ],
    }))

    const stored = new Map<string, NoteRecord>()
    let uploads = 0
    const pdsReader = {
      async listAllRecords() {
        return [...stored.entries()].map(([rkey, value]) => ({
          uri: `at://did:plc:main/${NOTE_COLLECTION}/${rkey}`,
          cid: `cid-${rkey}`,
          rkey,
          value,
        }))
      },
    } as unknown as PdsReader
    const pdsWriter = {
      async uploadBlob(bytes: Uint8Array, mimeType: string): Promise<BlobRef> {
        uploads++
        return { $type: 'blob', ref: { $link: `bafkreiexp${uploads}00000000000000000` }, mimeType, size: bytes.byteLength }
      },
      async putRecord(_collection: string, rkey: string, rec: Record<string, unknown>) {
        stored.set(rkey, rec as unknown as NoteRecord)
        return { uri: `at://did:plc:main/${NOTE_COLLECTION}/${rkey}`, cid: `cid-${rkey}` }
      },
    } as unknown as PdsWriter

    const first = await importTelegramExportToPds({
      exportDir: dir,
      channelUsername: 'nokiy_notes',
      mainDid: 'did:plc:main',
      pdsReader,
      pdsWriter,
    })
    assert.deepEqual(first, { totalMessages: 1, notesImported: 1, skippedExisting: 0, mediaUploaded: 2 })
    const note = stored.get('tg-100123456-55')
    assert.ok(note)
    assert.equal(note.content, 'Exported **memory** #archive')
    assert.deepEqual(note.tags, ['archive'])

    const second = await importTelegramExportToPds({
      exportDir: dir,
      channelUsername: 'nokiy_notes',
      mainDid: 'did:plc:main',
      pdsReader,
      pdsWriter,
    })
    assert.deepEqual(second, { totalMessages: 1, notesImported: 0, skippedExisting: 1, mediaUploaded: 0 })
  }
  finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('isAllowedTelegramChat enforces channel ID and @username allowlist rules', () => {
  assert.equal(normalizeTelegramUsername(' @KYiOnO '), 'kyiono')
  assert.equal(normalizeTelegramUsername(''), undefined)

  // Username-only mode matches case-insensitively and ignores other channels
  assert.equal(
    isAllowedTelegramChat({ id: -100777, username: 'KYiOnO' }, { telegramChannelUsername: 'kyiono' }),
    true,
  )
  assert.equal(
    isAllowedTelegramChat({ id: -100777, username: 'other_channel' }, { telegramChannelUsername: 'kyiono' }),
    false,
  )
  assert.equal(
    isAllowedTelegramChat({ id: -100777 }, { telegramChannelUsername: 'kyiono' }),
    false,
  )

  // Explicit numeric channel ID takes precedence over username
  assert.equal(
    isAllowedTelegramChat(
      { id: -1001234567890, username: 'other_name' },
      { telegramChannelId: '-1001234567890', telegramChannelUsername: 'kyiono' },
    ),
    true,
  )
  assert.equal(
    isAllowedTelegramChat(
      { id: -100999, username: 'kyiono' },
      { telegramChannelId: '-1001234567890', telegramChannelUsername: 'kyiono' },
    ),
    false,
  )
})

test('link card extraction, OG HTML parsing, SSRF guard, and resolution work safely', async () => {
  assert.equal(
    extractFirstExternalUrl('Check `https://ignored.test` and https://rikiyat.github.io/blog/weight-space-programming/。'),
    'https://rikiyat.github.io/blog/weight-space-programming/',
  )
  assert.equal(
    extractFirstExternalUrl('Read [Weight Space](https://example.org/post) now'),
    'https://example.org/post',
  )
  assert.equal(
    unwrapTelegramInstantViewUrl('https://t.me/iv?rhash=abc&url=https%3A%2F%2Fwww.landian.news%2Farchives%2F127491.html'),
    'https://www.landian.news/archives/127491.html',
  )
  assert.equal(
    extractFirstExternalUrl('[&lrm;](https://t.me/iv?rhash=abc&url=https%3A%2F%2Fwww.landian.news%2Farchives%2F127491.html) text'),
    'https://www.landian.news/archives/127491.html',
  )
  assert.equal(
    extractFirstExternalUrl('[&lrm;](https://t.me/iv?rhash=abc) https://example.org/post'),
    'https://example.org/post',
  )
  assert.equal(extractFirstExternalUrl('No links here'), undefined)

  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true)
  assert.equal(isPrivateOrReservedIp('10.0.0.5'), true)
  assert.equal(isPrivateOrReservedIp('192.168.1.10'), true)
  assert.equal(isPrivateOrReservedIp('::1'), true)
  assert.equal(isPrivateOrReservedIp('1.1.1.1'), false)

  const parsed = parseLinkPreviewHtml(
    `<html><head>
      <meta property="og:title" content="Weight Space &amp; Programming">
      <meta content="Deep dive into neural weights." name="description">
      <meta property="og:image" content="/assets/cover.png">
    </head></html>`,
    'https://rikiyat.github.io/blog/weight-space-programming/',
  )
  assert.deepEqual(parsed, {
    title: 'Weight Space & Programming',
    description: 'Deep dive into neural weights.',
    imageUrl: 'https://rikiyat.github.io/assets/cover.png',
  })

  const repo = createMemoryRepository()

  const mockFetch = (async (input: string | URL) => {
    const u = String(input)
    if (u.endsWith('/cover.png'))
      return new Response(new Uint8Array(SAMPLE_PNG), { status: 200, headers: { 'content-type': 'image/png' } })
    if (u.includes('empty.example'))
      return new Response('<html><head></head><body>bare</body></html>', { status: 200, headers: { 'content-type': 'text/html' } })
    return new Response(
      '<html><head><meta property="og:title" content="Demo Title"><meta property="og:description" content="Demo Desc"><meta property="og:image" content="/cover.png"></head></html>',
      { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
    )
  }) as unknown as typeof fetch

  const resolved = await resolveCachedLinkPreview({
    markdown: 'Nice read https://example.org/article',
    repo,
    fetchImpl: mockFetch,
    validatePublicUrl: async () => {},
  })
  assert.equal(resolved.cacheHit, false)
  assert.equal(resolved.linkCard?.url, 'https://example.org/article')
  assert.equal(resolved.linkCard?.title, 'Demo Title')
  assert.equal(resolved.linkCard?.description, 'Demo Desc')
  assert.ok(resolved.linkCard?.thumbHash && isValidLinkPreviewThumbHash(resolved.linkCard.thumbHash))

  const storedThumb = await repo.getLinkPreviewThumbByHash(resolved.linkCard!.thumbHash!)
  assert.ok(storedThumb)
  assert.equal(storedThumb.contentType, 'image/webp')
  assert.ok(storedThumb.bytes.byteLength > 0)

  // Subsequent lookup hits PG cache with zero outbound HTTP requests
  const reused = await resolveCachedLinkPreview({
    markdown: 'Edited text https://example.org/article',
    repo,
    fetchImpl: (async () => {
      throw new Error('should not refetch')
    }) as unknown as typeof fetch,
  })
  assert.equal(reused.cacheHit, true)
  assert.deepEqual(reused.linkCard, resolved.linkCard)

  // Negative cache suppresses re-fetching empty/failed URLs within TTL
  const emptyMiss = await resolveCachedLinkPreview({
    markdown: 'Bare https://empty.example/page',
    repo,
    fetchImpl: mockFetch,
    validatePublicUrl: async () => {},
  })
  assert.equal(emptyMiss.linkCard, undefined)
  assert.equal(emptyMiss.cacheHit, false)

  const emptyCached = await resolveCachedLinkPreview({
    markdown: 'Bare https://empty.example/page',
    repo,
    fetchImpl: (async () => {
      throw new Error('negative cache should suppress refetch')
    }) as unknown as typeof fetch,
  })
  assert.equal(emptyCached.linkCard, undefined)
  assert.equal(emptyCached.cacheHit, true)

  // Projector populates note.linkCard from PG cache even though PDS note has NO linkCard field
  const pdsReader = {
    async listAllRecords<T>() {
      return [{
        uri: `at://did:plc:main/${NOTE_COLLECTION}/note-with-link`,
        cid: 'bafyreinote000000000000001',
        rkey: 'note-with-link',
        value: {
          $type: NOTE_COLLECTION,
          schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
          content: 'Check https://example.org/article',
          lang: 'en',
          tags: [],
          hidden: false,
          origin: { kind: 'pds' },
          createdAt: '2026-12-10T00:00:00.000Z',
        },
      }] as unknown as Array<{ uri: string, cid: string, rkey: string, value: T }>
    },
  } as unknown as PdsReader

  await syncNotesFromPds({
    pdsReader,
    repo,
    did: 'did:plc:main',
    fetchRichLinkMetadata: false,
    fetchLinkPreviews: true,
    fetchImpl: (async () => {
      throw new Error('should read from link_previews cache')
    }) as unknown as typeof fetch,
  })
  const projected = await repo.getNoteByRkey('note-with-link')
  assert.equal(projected?.linkCard?.url, 'https://example.org/article')
  assert.equal(projected?.linkCard?.title, 'Demo Title')
  assert.equal(projected?.linkCard?.thumbUrl, `/api/link-preview/thumb/${resolved.linkCard!.thumbHash}`)
})

test('extractForwardedInfo handles channel origins with links, hidden/private forwards, and legacy fields', () => {
  const baseChat = { id: -1001, type: 'channel' as const, username: 'kyiono' }

  // Public channel origin with message_id -> source name + clickable URL
  assert.deepEqual(
    extractForwardedInfo({
      message_id: 1,
      date: 1797000000,
      chat: baseChat,
      forward_origin: {
        type: 'channel',
        chat: { id: -1002, type: 'channel', title: 'Hacker News 摘要', username: 'hacker_news_zh' },
        message_id: 25439,
      },
    }),
    {
      forwarded: true,
      forwardedFrom: 'Hacker News 摘要',
      forwardedFromUrl: 'https://t.me/hacker_news_zh/25439',
    },
  )

  // Private channel / hidden source with no public name -> still marked forwarded: true
  assert.deepEqual(
    extractForwardedInfo({
      message_id: 2,
      date: 1797000000,
      chat: baseChat,
      forward_origin: {
        type: 'hidden_user',
      },
    }),
    {
      forwarded: true,
    },
  )

  // Legacy forward_from_chat + forward_from_message_id
  assert.deepEqual(
    extractForwardedInfo({
      message_id: 3,
      date: 1797000000,
      chat: baseChat,
      forward_from_chat: { id: -1003, type: 'channel', title: 'Arcadia', username: 'ningxueye' },
      forward_from_message_id: 1035,
    }),
    {
      forwarded: true,
      forwardedFrom: 'Arcadia',
      forwardedFromUrl: 'https://t.me/ningxueye/1035',
    },
  )

  // Non-forwarded message
  assert.deepEqual(
    extractForwardedInfo({
      message_id: 4,
      date: 1797000000,
      chat: baseChat,
    }),
    {
      forwarded: false,
    },
  )
})

test('rich inline links format GitHub and arXiv URLs in posts and notes, fetch titles safely, and preserve custom anchor text', async () => {
  assert.equal(matchRichLink('https://github.com/reonokiy/covecode')?.fallbackLabel, 'reonokiy/covecode')
  assert.equal(matchRichLink('https://github.com/nuxt/nuxt/issues/30000')?.fallbackLabel, 'nuxt/nuxt#30000')
  assert.equal(matchRichLink('https://github.com/reonokiy/covecode/releases/tag/v1.2.0')?.fallbackMeta, 'v1.2.0')
  assert.equal(matchRichLink('https://arxiv.org/pdf/2612.13385')?.fallbackLabel, 'arXiv:2612.13385')
  assert.equal(matchRichLink('https://arxiv.org/html/2609.37725v1')?.fallbackLabel, 'arXiv:2609.37725')
  assert.equal(matchRichLink('https://github.com/settings/profile'), null)

  const mockFetch = (async (input: string | URL) => {
    const u = String(input)
    if (u.includes('arxiv.org/abs/2612.13385')) {
      return new Response(
        '<html><head><meta name="citation_title" content="Scaling Looped Language Models &amp; &lt;Depth&gt;"></head></html>',
        { status: 200, headers: { 'content-type': 'text/html' } },
      )
    }
    if (u.includes('api.github.com/repos/nuxt/nuxt/issues/30000')) {
      return new Response(
        JSON.stringify({ title: 'Fix <script>xss</script> hydration' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    return new Response('not found', { status: 404 })
  }) as unknown as typeof fetch

  const renderedNote = await renderNoteMarkdown(
    [
      'Check https://github.com/reonokiy/covecode and https://github.com/nuxt/nuxt/issues/30000',
      'Paper: https://arxiv.org/pdf/2612.13385',
      'Keep [my custom label](https://github.com/reonokiy/covecode) intact #Homelab #123 `#code`',
    ].join('\n'),
    { fetchRichLinkMetadata: true, fetchImpl: mockFetch },
  )

  assert.match(renderedNote.html, /class="smart-link smart-link--github"/)
  assert.match(renderedNote.html, /<span class="smart-link-label">reonokiy\/covecode<\/span>/)
  assert.match(renderedNote.html, /<span class="smart-link-label">Fix &lt;script&gt;xss&lt;\/script&gt; hydration<\/span><span class="smart-link-meta">nuxt\/nuxt#30000<\/span>/)
  assert.doesNotMatch(renderedNote.html, /<script>xss<\/script>/)
  assert.match(renderedNote.html, /class="smart-link smart-link--arxiv"/)
  assert.match(renderedNote.html, /<span class="smart-link-label">Scaling Looped Language Models &amp; &lt;Depth&gt;<\/span>/)
  assert.match(renderedNote.html, />my custom label<\/a>/)
  // Inline hashtag rendering (skips numeric #123 and inline code `#code`)
  assert.match(renderedNote.html, /<a href="\/notes\?tag=homelab" class="note-hashtag" data-note-tag="homelab">#Homelab<\/a>/)
  assert.doesNotMatch(renderedNote.html, /data-note-tag="123"/)
  assert.doesNotMatch(renderedNote.html, /data-note-tag="code"/)
  assert.ok(renderedNote.excerpt.includes('reonokiy/covecode'))
  assert.ok(renderedNote.excerpt.includes('Scaling Looped Language Models'))

  const renderedPost = await renderPostMarkdown(
    'See https://arxiv.org/pdf/2612.13385 and https://github.com/reonokiy/covecode',
    { fetchRichLinkMetadata: true, fetchImpl: mockFetch },
  )
  assert.match(renderedPost.html, /smart-link--arxiv/)
  assert.match(renderedPost.html, /Scaling Looped Language Models &amp; &lt;Depth&gt;/)
  assert.match(renderedPost.html, /smart-link--github/)
  assert.match(renderedPost.html, /reonokiy\/covecode/)
})

test('memory repo resolves replyToNote preview from parent note and sourceRef fallback', async () => {
  const repo = createMemoryRepository()
  await repo.upsertNote({
    rkey: 'tg-1-10',
    cid: 'cid-10',
    contentMd: 'Original note',
    renderedHtml: '<p>Original note</p>',
    excerpt: 'Original note excerpt',
    lang: 'en',
    tags: [],
    attachments: [{
      kind: 'image',
      blob: { $type: 'blob', ref: { $link: 'bafkreiparentimg000000000000' }, mimeType: 'image/webp', size: 10 },
    }],
    origin: { kind: 'telegram', channelId: '-1', messageId: 10 },
    hidden: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  })
  await repo.upsertNote({
    rkey: 'tg-1-11',
    cid: 'cid-11',
    contentMd: 'Replying to 10',
    renderedHtml: '<p>Replying to 10</p>',
    excerpt: 'Replying to 10',
    lang: 'en',
    tags: [],
    reply: { toRkey: 'tg-1-10' },
    origin: { kind: 'telegram', channelId: '-1', messageId: 11 },
    hidden: false,
    createdAt: '2026-12-01T00:05:00.000Z',
    updatedAt: '2026-12-01T00:05:00.000Z',
  })
  await repo.upsertNote({
    rkey: 'tg-1-12',
    cid: 'cid-12',
    contentMd: 'Replying to unimported',
    renderedHtml: '<p>Replying to unimported</p>',
    excerpt: 'Replying to unimported',
    lang: 'en',
    tags: [],
    reply: { toRkey: 'tg-1-5', excerpt: 'Older cached quote' },
    origin: { kind: 'telegram', channelId: '-1', messageId: 12 },
    hidden: false,
    createdAt: '2026-12-01T00:06:00.000Z',
    updatedAt: '2026-12-01T00:06:00.000Z',
  })

  const note11 = await repo.getNoteByRkey('tg-1-11')
  assert.equal(note11?.replyToNote?.excerpt, 'Original note excerpt')
  assert.equal(note11?.replyToNote?.hasMedia, true)
  assert.ok(note11?.replyToNote?.thumbUrl?.includes('bafkreiparentimg000000000000'))

  const note12 = await repo.getNoteByRkey('tg-1-12')
  assert.equal(note12?.replyToNote?.excerpt, 'Older cached quote')
  assert.deepEqual(note12?.ancestors, [])
  assert.deepEqual(note12?.replies, [])

  // Add grandchild + branching sibling reply to verify full ancestor/descendant thread ordering
  await repo.upsertNote({
    rkey: 'tg-1-13',
    cid: 'cid-13',
    contentMd: 'Grandchild reply',
    renderedHtml: '<p>Grandchild reply</p>',
    excerpt: 'Grandchild reply',
    lang: 'en',
    tags: [],
    reply: { toRkey: 'tg-1-11' },
    origin: { kind: 'telegram', channelId: '-1', messageId: 13 },
    hidden: false,
    createdAt: '2026-12-01T00:08:00.000Z',
    updatedAt: '2026-12-01T00:08:00.000Z',
  })
  await repo.upsertNote({
    rkey: 'tg-1-14',
    cid: 'cid-14',
    contentMd: 'Second direct reply to root',
    renderedHtml: '<p>Second direct reply to root</p>',
    excerpt: 'Second direct reply to root',
    lang: 'en',
    tags: [],
    reply: { toRkey: 'tg-1-10' },
    origin: { kind: 'telegram', channelId: '-1', messageId: 14 },
    hidden: false,
    createdAt: '2026-12-01T00:07:00.000Z',
    updatedAt: '2026-12-01T00:07:00.000Z',
  })

  const rootDetail = await repo.getNoteByRkey('tg-1-10')
  assert.deepEqual(rootDetail?.ancestors.map(n => n.rkey), [])
  assert.deepEqual(rootDetail?.replies.map(n => n.rkey), ['tg-1-11', 'tg-1-13', 'tg-1-14'])

  const midDetail = await repo.getNoteByRkey('tg-1-11')
  assert.deepEqual(midDetail?.ancestors.map(n => n.rkey), ['tg-1-10'])
  assert.deepEqual(midDetail?.replies.map(n => n.rkey), ['tg-1-13'])

  const leafDetail = await repo.getNoteByRkey('tg-1-13')
  assert.deepEqual(leafDetail?.ancestors.map(n => n.rkey), ['tg-1-10', 'tg-1-11'])
  assert.deepEqual(leafDetail?.replies.map(n => n.rkey), [])
})

test('rich inline links resolve Hacker News stories, comments, and users with official icons', async () => {
  const hnStory = matchRichLink('https://news.ycombinator.com/item?id=50585962')
  assert.equal(hnStory?.provider, 'hackernews')
  assert.equal(hnStory?.fallbackLabel, 'HN #50585962')

  const hnUser = matchRichLink('https://news.ycombinator.com/user?id=pg')
  assert.equal(hnUser?.provider, 'hackernews')
  assert.equal(hnUser?.fallbackLabel, 'pg')

  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input)
    if (url.includes('hacker-news.firebaseio.com/v0/item/50585962.json')) {
      return new Response(JSON.stringify({
        id: 50585962,
        type: 'story',
        title: 'Tell HN: OpenRouter prompts to Minimax may have been read',
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response('not found', { status: 404 })
  }

  const rendered = await renderNoteMarkdown(
    'See https://news.ycombinator.com/item?id=50585962 and https://arxiv.org/abs/2501.00001',
    { fetchRichLinkMetadata: true, fetchImpl: fakeFetch },
  )
  assert.match(rendered.html, /smart-link--hackernews/)
  assert.match(rendered.html, /Tell HN: OpenRouter prompts to Minimax may have been read/)
  assert.match(rendered.html, /fill="#f60"/)
  // Official two-tone arXiv logo paths
  assert.match(rendered.html, /fill="#aa142d"/)
  assert.match(rendered.html, /fill="#7c7469"/)
})

test('importTelegramExportToPds merges consecutive album photos and supports explicit photos arrays', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nokiy-tg-album-'))
  try {
    await writeFile(join(dir, 'a.png'), SAMPLE_PNG)
    await writeFile(join(dir, 'b.png'), SAMPLE_PNG)
    await writeFile(join(dir, 'c.png'), SAMPLE_PNG)
    await writeFile(join(dir, 'result.json'), JSON.stringify({
      id: 2522711001,
      type: 'public_channel',
      messages: [
        { id: 10, type: 'message', date_unixtime: '1797000000', text: 'Two-shot album', photo: 'a.png' },
        { id: 11, type: 'message', date_unixtime: '1797000000', text: '', photo: 'b.png' },
        { id: 20, type: 'message', date_unixtime: '1797000100', text: 'Explicit array album', photos: ['a.png', 'b.png', 'c.png'] },
      ],
    }))

    const written = new Map<string, NoteRecord>()
    let blobSeq = 0
    const pdsReader = {
      async listAllRecords() {
        return []
      },
    } as unknown as PdsReader
    const pdsWriter = {
      async uploadBlob(bytes: Uint8Array, mimeType: string): Promise<BlobRef> {
        blobSeq++
        return { $type: 'blob', ref: { $link: `bafkreialbum${blobSeq}000000000000` }, mimeType, size: bytes.byteLength }
      },
      async putRecord(_collection: string, rkey: string, record: Record<string, unknown>) {
        written.set(rkey, record as unknown as NoteRecord)
        return { uri: `at://did:plc:main/${NOTE_COLLECTION}/${rkey}`, cid: `cid-${rkey}` }
      },
    } as unknown as PdsWriter

    const res = await importTelegramExportToPds({
      exportDir: dir,
      channelUsername: 'kyiono',
      mainDid: 'did:plc:main',
      pdsReader,
      pdsWriter,
    })

    assert.equal(res.notesImported, 2)
    const grouped = written.get('tg-1002522711001-10')
    assert.equal(grouped?.schemaVersion, 2)
    assert.equal(grouped?.attachments?.length, 2)
    assert.equal(grouped?.origin.kind, 'telegram')
    if (grouped?.origin.kind === 'telegram')
      assert.deepEqual(grouped.origin.groupedMessageIds, [10, 11])
    assert.equal(written.has('tg-1002522711001-11'), false)

    const explicit = written.get('tg-1002522711001-20')
    assert.equal(explicit?.attachments?.length, 3)
  }
  finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('parseVideoLink and resolveCachedLinkPreview handle YouTube and Bilibili (including b23.tv short links)', async () => {
  const ytWatch = parseVideoLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s')
  assert.equal(ytWatch?.provider, 'youtube')
  assert.equal(ytWatch?.videoId, 'dQw4w9WgXcQ')
  assert.equal(ytWatch?.startSeconds, 90)
  assert.equal(ytWatch?.embedUrl, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0&start=90')

  const ytShort = parseVideoLink('https://youtu.be/dQw4w9WgXcQ?t=45')
  assert.equal(ytShort?.provider, 'youtube')
  assert.equal(ytShort?.startSeconds, 45)

  const ytShorts = parseVideoLink('https://www.youtube.com/shorts/dQw4w9WgXcQ')
  assert.equal(ytShorts?.provider, 'youtube')
  assert.equal(ytShorts?.videoId, 'dQw4w9WgXcQ')

  const biliBv = parseVideoLink('https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=30')
  assert.equal(biliBv?.provider, 'bilibili')
  assert.equal(biliBv?.bvid, 'BV1xx411c7mD')
  assert.equal(biliBv?.page, 2)
  assert.equal(biliBv?.startSeconds, 30)
  assert.match(biliBv!.embedUrl, /player\.bilibili\.com\/player\.html\?bvid=BV1xx411c7mD&page=2&high_quality=1&danmaku=0&autoplay=1&t=30/)

  const biliAv = parseVideoLink('https://m.bilibili.com/video/av170001')
  assert.equal(biliAv?.provider, 'bilibili')
  assert.equal(biliAv?.aid, '170001')

  assert.equal(isBilibiliShortUrl('https://b23.tv/abc1234'), true)
  assert.equal(isBilibiliShortUrl('https://b23.tv/BV1xx411c7mD'), false)
  assert.equal(parseVideoLink('https://example.com/watch?v=12345678901'), null)
  assert.equal(formatVideoDuration(95), '1:35')
  assert.equal(formatVideoDuration(3665), '1:01:05')

  const repo = createMemoryRepository()
  const seenHeaders: Record<string, Record<string, string>> = {}
  const mockFetch = (async (input: string | URL, init?: RequestInit) => {
    const u = String(input)
    const headers = (init?.headers ?? {}) as Record<string, string>
    seenHeaders[u] = headers

    if (u.startsWith('https://www.youtube.com/oembed?')) {
      return new Response(
        JSON.stringify({
          title: 'YouTube Demo Video',
          author_name: 'Nokiy Channel',
          thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    if (u === 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg') {
      return new Response(SAMPLE_PNG, { status: 200, headers: { 'content-type': 'image/png' } })
    }
    if (u === 'https://b23.tv/short99') {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://www.bilibili.com/video/BV1xx411c7mD?p=1' },
      })
    }
    if (u === 'https://www.vxbilibili.com/oembed/video?id=BV1xx411c7mD&lang=zh-cn') {
      return new Response(
        JSON.stringify({
          title: 'Bilibili Demo Video',
          author_name: 'UP Tester',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    if (u === 'https://www.vxbilibili.com/video/BV1xx411c7mD') {
      return new Response(
        '<html><head><meta property="og:title" content="Bilibili Demo Video"><meta property="og:description" content="A great video description"><meta property="og:image" content="https://i0.hdslb.com/bfs/archive/demo.png"></head></html>',
        { status: 200, headers: { 'content-type': 'text/html' } },
      )
    }
    if (u === 'https://i0.hdslb.com/bfs/archive/demo.png') {
      return new Response(SAMPLE_PNG, { status: 200, headers: { 'content-type': 'image/png' } })
    }
    return new Response('not found', { status: 404 })
  }) as unknown as typeof fetch

  const ytRes = await resolveCachedLinkPreview({
    markdown: 'Watch https://youtu.be/dQw4w9WgXcQ',
    repo,
    fetchImpl: mockFetch,
    validatePublicUrl: async () => {},
  })
  assert.equal(ytRes.linkCard?.title, 'YouTube Demo Video')
  assert.equal(ytRes.linkCard?.description, 'Nokiy Channel')
  assert.equal(ytRes.linkCard?.url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')
  assert.ok(ytRes.linkCard?.thumbHash && isValidLinkPreviewThumbHash(ytRes.linkCard.thumbHash))

  const biliRes = await resolveCachedLinkPreview({
    markdown: '看这个 https://b23.tv/short99',
    repo,
    fetchImpl: mockFetch,
    validatePublicUrl: async () => {},
  })
  assert.equal(biliRes.linkCard?.title, 'Bilibili Demo Video')
  assert.equal(biliRes.linkCard?.description, 'UP Tester — A great video description')
  assert.equal(biliRes.linkCard?.url, 'https://www.bilibili.com/video/BV1xx411c7mD')
  assert.ok(biliRes.linkCard?.thumbHash && isValidLinkPreviewThumbHash(biliRes.linkCard.thumbHash))
  assert.equal(seenHeaders['https://i0.hdslb.com/bfs/archive/demo.png']?.Referer, 'https://www.bilibili.com/')

  // When Bilibili API returns 412 (e.g. datacenter IP WAF), b23.tv still resolves to a playable fallback card.
  const blockedFetch = (async (input: string | URL) => {
    const u = String(input)
    if (u === 'https://b23.tv/rpvkHZF') {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://www.bilibili.com/video/BV1YvkSzDENs?p=1' },
      })
    }
    return new Response('<html><head><title>出错啦! - bilibili.com</title></head></html>', {
      status: 412,
      headers: { 'content-type': 'text/html' },
    })
  }) as unknown as typeof fetch

  const biliFallback = await resolveCachedLinkPreview({
    markdown: '看看 https://b23.tv/rpvkHZF',
    repo,
    fetchImpl: blockedFetch,
    validatePublicUrl: async () => {},
  })
  assert.equal(biliFallback.linkCard?.url, 'https://www.bilibili.com/video/BV1YvkSzDENs')
  assert.equal(biliFallback.linkCard?.title, 'Bilibili · BV1YvkSzDENs')

  // Verify renderNoteMarkdown expands b23.tv to BV URL and renders Bilibili & YouTube smart-link pills.
  const smartVideoFetch = (async (input: string | URL) => {
    const u = String(input)
    if (u === 'https://b23.tv/rpvkHZF') {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://www.bilibili.com/video/BV1YvkSzDENs?p=1' },
      })
    }
    if (u.startsWith('https://api.bilibili.com/')) {
      return new Response('blocked', { status: 412 })
    }
    if (u.startsWith('https://www.vxbilibili.com/oembed/video?id=BV1YvkSzDENs')) {
      return new Response(
        JSON.stringify({ title: 'Bili Smart Title', author_name: 'UP Demo' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    if (u.startsWith('https://www.youtube.com/oembed?')) {
      return new Response(
        JSON.stringify({ title: 'YT Smart Title', author_name: 'YT Channel' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    return new Response('not found', { status: 404 })
  }) as unknown as typeof fetch

  const renderedSmart = await renderNoteMarkdown(
    '看 https://b23.tv/rpvkHZF 和 https://youtu.be/dQw4w9WgXcQ',
    { fetchRichLinkMetadata: true, fetchImpl: smartVideoFetch, validatePublicUrl: async () => {} },
  )
  assert.doesNotMatch(renderedSmart.html, /b23\.tv/)
  assert.match(renderedSmart.html, /href="https:\/\/www\.bilibili\.com\/video\/BV1YvkSzDENs"/)
  assert.match(renderedSmart.html, /smart-link--bilibili/)
  assert.match(renderedSmart.html, /Bili Smart Title/)
  assert.match(renderedSmart.html, /BV1YvkSzDENs/)
  assert.match(renderedSmart.html, /href="https:\/\/www\.youtube\.com\/watch\?v=dQw4w9WgXcQ"/)
  assert.match(renderedSmart.html, /smart-link--youtube/)
  assert.match(renderedSmart.html, /YT Smart Title/)
})
