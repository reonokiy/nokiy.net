import type { PdsReader, PdsWriter } from '../server/infra/pds/client'
import type { OutlineDocument } from '../server/ingest/outline/core'
/* eslint test/no-import-node-test: off -- Exercise Outline webhook verification and Outline->PDS sync boundaries with Node's built-in runner. */
import type { BlobRef, PostRecord } from '../shared/atproto'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { test } from 'node:test'
import { isPublished, verifyWebhook } from '../server/ingest/outline/core'
import { renderOutline } from '../server/ingest/outline/render'
import { syncOutlineCollectionToPds } from '../server/ingest/outline/sync-to-pds'
import { CURRENT_PDS_SCHEMA_VERSION, OUTLINE_POST_RKEY_PREFIX, POST_COLLECTION } from '../shared/atproto'

const collection = '11111111-1111-4111-8111-111111111111'
const webhookSecret = 'test-webhook'
const baseUrl = 'https://outline.example'
const document: OutlineDocument = {
  id: '22222222-2222-4222-8222-222222222222',
  urlId: 'Abc123',
  url: '/doc/example-Abc123',
  title: 'Example',
  text: 'A published document',
  collectionId: collection,
  publishedAt: '2026-10-24T12:00:00Z',
  updatedAt: '2026-10-24T12:00:00Z',
}

test('drafts, archived, deleted and other collections never become public', () => {
  assert.equal(isPublished(document, collection), true)
  for (const changes of [
    { publishedAt: null },
    { archivedAt: '2026-10-24' },
    { deletedAt: '2026-10-24' },
    { collectionId: 'other' },
    { collectionId: null },
    { isCollectionDeleted: true },
  ])
    assert.equal(isPublished({ ...document, ...changes }, collection), false)
})

test('Outline signatures use milliseconds and reject tampering, stale timestamps and wrong secrets', async () => {
  const now = Date.now()
  const body = JSON.stringify({ event: 'documents.update' })
  const signature = createHmac('sha256', webhookSecret).update(`${now}.${body}`).digest('hex')
  const header = `t=${now},s=${signature}`
  assert.equal(await verifyWebhook(body, header, webhookSecret, now), true)
  assert.equal(await verifyWebhook(`${body} `, header, webhookSecret, now), false)
  assert.equal(await verifyWebhook(body, header, 'wrong', now), false)
  assert.equal(await verifyWebhook(body, header, webhookSecret, now + 301_000), false)
  assert.equal(await verifyWebhook(body, 'invalid', webhookSecret, now), false)
})

test('syncOutlineCollectionToPds uploads attachments as PDS blobs, rewrites links, skips unchanged, and prunes removed docs', async () => {
  const attachmentId = '33333333-3333-4333-8333-333333333333'
  const secondDoc: OutlineDocument = {
    id: '44444444-4444-4444-8444-444444444444',
    urlId: 'Second',
    url: '/doc/second-doc',
    title: 'Second Doc',
    text: 'Target body',
    collectionId: collection,
    publishedAt: '2026-10-23T12:00:00Z',
    updatedAt: '2026-10-23T12:00:00Z',
  }
  const primaryDoc: OutlineDocument = {
    ...document,
    text: `See [second](/doc/second-doc#part) and ![pic](${baseUrl}/api/attachments.redirect?id=${attachmentId})`,
  }
  const draftDoc: OutlineDocument = {
    ...document,
    id: '55555555-5555-4555-8555-555555555555',
    publishedAt: null,
  }

  let activeDocs: OutlineDocument[] = [primaryDoc, secondDoc, draftDoc]
  const storedRecords = new Map<string, { uri: string, cid: string, rkey: string, value: PostRecord }>()
  storedRecords.set('home-network', {
    uri: `at://did:plc:main/${POST_COLLECTION}/home-network`,
    cid: 'bafylocal100000000000000',
    rkey: 'home-network',
    value: {
      $type: POST_COLLECTION,
      schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
      slug: 'home-network',
      title: 'Local post',
      content: 'Must never be pruned by Outline sync',
      meta: {
        lang: 'zh',
        kind: 'blog',
        tags: [],
        hidden: false,
      },
      origin: { kind: 'pds' },
      publishedAt: '2026-05-20T00:00:00Z',
    },
  })

  let uploadCalls = 0
  const pdsReader = {
    async listAllRecords<T>() {
      return [...storedRecords.values()] as unknown as Array<{ uri: string, cid: string, rkey: string, value: T }>
    },
  } as unknown as PdsReader

  const pdsWriter = {
    async uploadBlob(bytes: Uint8Array, mimeType: string): Promise<BlobRef> {
      uploadCalls++
      return {
        $type: 'blob',
        ref: { $link: `bafkreiattach${uploadCalls}000000000000000000` },
        mimeType,
        size: bytes.byteLength,
      }
    },
    async putRecord(_collection: string, rkey: string, record: Record<string, unknown>) {
      const uri = `at://did:plc:main/${POST_COLLECTION}/${rkey}`
      const cid = `bafyrec${rkey.slice(0, 12)}`
      storedRecords.set(rkey, { uri, cid, rkey, value: record as unknown as PostRecord })
      return { uri, cid }
    },
    async deleteRecord(_collection: string, rkey: string) {
      storedRecords.delete(rkey)
    },
  } as unknown as PdsWriter

  const mockHttp = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.endsWith('/api/collections.info'))
      return new Response(JSON.stringify({ data: { id: collection, name: 'Blog' } }), { status: 200 })
    if (url.endsWith('/api/documents.list'))
      return new Response(JSON.stringify({ data: activeDocs }), { status: 200 })
    if (url.endsWith('/api/attachments.redirect'))
      return new Response(null, { status: 302, headers: { Location: 'https://files.example/img.png' } })
    if (url === 'https://files.example/img.png')
      return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'Content-Type': 'image/png' } })
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  const first = await syncOutlineCollectionToPds({
    outlineApiUrl: baseUrl,
    outlinePublicUrl: baseUrl,
    outlineCollection: collection,
    outlineApiKey: 'test-key',
    mainDid: 'did:plc:main',
    pdsReader,
    pdsWriter,
    http: mockHttp,
  })
  assert.deepEqual(first, {
    collectionId: collection,
    totalPublished: 2,
    written: 2,
    skipped: 0,
    deleted: 0,
    attachmentsUploaded: 1,
  })
  assert.equal(uploadCalls, 1)

  const syncedPrimary = storedRecords.get(`${OUTLINE_POST_RKEY_PREFIX}${primaryDoc.id}`)?.value
  assert.ok(syncedPrimary)
  assert.equal(syncedPrimary.schemaVersion, 2)
  assert.equal(syncedPrimary.origin.kind, 'outline')
  assert.equal(syncedPrimary.slug, primaryDoc.id)
  assert.match(syncedPrimary.content, new RegExp(`/posts/${secondDoc.id}#part`))
  assert.match(syncedPrimary.content, /\/api\/blob\/bafkreiattach1000000000000000000/)
  assert.equal(syncedPrimary.media?.attachments?.length, 1)
  assert.ok(storedRecords.has('home-network'), 'Non-Outline PDS post must be untouched')

  // Second run without changes skips both docs and avoids re-uploading blobs
  const second = await syncOutlineCollectionToPds({
    outlineApiUrl: baseUrl,
    outlinePublicUrl: baseUrl,
    outlineCollection: collection,
    outlineApiKey: 'test-key',
    mainDid: 'did:plc:main',
    pdsReader,
    pdsWriter,
    http: mockHttp,
  })
  assert.deepEqual(second, {
    collectionId: collection,
    totalPublished: 2,
    written: 0,
    skipped: 2,
    deleted: 0,
    attachmentsUploaded: 0,
  })
  assert.equal(uploadCalls, 1)

  // Unpublishing secondDoc prunes ONLY its outline PDS record, never local PDS posts
  activeDocs = [primaryDoc]
  const third = await syncOutlineCollectionToPds({
    outlineApiUrl: baseUrl,
    outlinePublicUrl: baseUrl,
    outlineCollection: collection,
    outlineApiKey: 'test-key',
    mainDid: 'did:plc:main',
    pdsReader,
    pdsWriter,
    http: mockHttp,
  })
  assert.equal(third.deleted, 1)
  assert.equal(storedRecords.has(`${OUTLINE_POST_RKEY_PREFIX}${secondDoc.id}`), false)
  assert.equal(storedRecords.has('home-network'), true)
})

test('runtime rendering blocks executable HTML and rewrites only allowed document links and referenced attachments', async () => {
  const attachment = '33333333-3333-4333-8333-333333333333'
  const result = await renderOutline({
    ...document,
    text: `## Heading\n\n## Heading\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1))\n\n[self](/doc/example-Abc123#h-heading)\n\n[private](/doc/private-Xyz)\n\n![image](/api/attachments.redirect?id=${attachment})\n\n\`[code](/doc/example-Abc123)\`\n\n$x^2$`,
  }, [document], baseUrl)
  assert.ok(!result.html.includes('<script>'))
  assert.ok(!result.html.includes('href="javascript:'))
  assert.ok(result.html.includes(`href="/posts/${document.id}#h-heading"`))
  assert.ok(result.html.includes('href="https://outline.example/doc/private-Xyz"'))
  assert.ok(result.html.includes(`<code>[code](/doc/example-Abc123)</code>`))
  assert.ok(result.html.includes(`/api/documents/${document.id}/attachments/${attachment}`))
  assert.ok(result.html.includes('katex'))
  assert.deepEqual(result.attachments, [attachment])
  assert.deepEqual(result.toc.map(item => item.id), ['h-heading', 'h-heading-1'])
})

test('article rendering uses repository paragraph flow, heading links, code themes and Mermaid', async () => {
  const result = await renderOutline({
    ...document,
    text: 'First line\nsecond line\n\n## Heading\n\n```ts\nconst value = 1\n```\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\n```unknown-language\n<script>not executable</script>\n```',
  }, [document], baseUrl)
  assert.ok(result.html.includes('<p>First line\nsecond line</p>'))
  assert.ok(result.html.includes('<h2 id="h-heading"><a href="#h-heading">Heading</a></h2>'))
  assert.ok(result.html.includes('shiki'))
  assert.ok(result.html.includes('--shiki-dark:'))
  assert.ok(result.html.includes('--shiki-default:'))
  assert.ok(result.html.includes('class="mermaid-figure"'))
  assert.ok(result.html.includes('<svg'))
  assert.ok(!result.html.includes('<script>'))
  assert.match(result.html, /(?:&lt;|&#x3C;)script(?:&gt;|>)/)
})
