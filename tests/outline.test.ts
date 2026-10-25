import type { OutlineConfig } from '../server/utils/outline/client'
import type { OutlineDocument } from '../server/utils/outline/core'
import type { OutlineDatabase } from '../server/utils/outline/storage'
/* eslint test/no-import-node-test: off -- Exercise authorization and publication boundaries with Node's built-in runner. */
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { cachedRenderOutline, outlineArticle, renderCacheKey } from '../server/utils/outline/article'
import { OutlineClient } from '../server/utils/outline/client'
import { isPublished, verifyWebhook } from '../server/utils/outline/core'
import { renderOutline } from '../server/utils/outline/render'
import { createD1Store } from '../server/utils/outline/storage'

const config: OutlineConfig = {
  baseUrl: 'https://outline.example',
  collection: 'blog-collection',
  apiKey: 'test-api-key',
  webhookSecret: 'test-webhook',
}
const collection = '11111111-1111-4111-8111-111111111111'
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

async function store(onQuery: (sql: string) => void = () => {}) {
  const db = new DatabaseSync(':memory:')
  db.exec(readFileSync(new URL('../server/database/outline.sql', import.meta.url), 'utf8'))
  const adapter: OutlineDatabase = {
    prepare(sql) {
      onQuery(sql)
      let values: (string | number | null)[] = []
      const statement = {
        bind(...parameters: typeof values) {
          values = parameters
          return statement
        },
        async first<T>() { return db.prepare(sql).get(...values) as T || null },
        async all<T>() { return { results: db.prepare(sql).all(...values) as T[] } },
        async run() { return db.prepare(sql).run(...values) },
      }
      return statement
    },
  }
  return createD1Store(adapter)
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

test('API requests use the configured key without OAuth or persisted credentials', async () => {
  const state = await store()
  let calls = 0
  const client = new OutlineClient(config, state, async function (this: void, url, options) {
    assert.equal(this, undefined)
    calls++
    assert.equal(String(url), 'https://outline.example/api/collections.info')
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer test-api-key')
    assert.equal(options?.redirect, 'manual')
    return json({ data: { id: collection, name: 'Blog' } })
  })
  assert.equal((await client.collection()).id, collection)
  assert.equal(calls, 1)
  assert.equal(await state.get('tokens'), null)
})

test('invalid keys are not refreshed or retried and upstream details never escape', async () => {
  for (const status of [301, 302, 307, 401, 403, 404, 500]) {
    let calls = 0
    const client = new OutlineClient(config, await store(), async () => {
      calls++
      return json({ error: 'private-provider-detail' }, status)
    })
    await assert.rejects(client.collection(), (error: any) => {
      assert.equal(error.statusCode, [403, 404].includes(status) ? 404 : 503)
      assert.ok(!error.message.includes('private-provider-detail'))
      assert.ok(!error.message.includes(config.apiKey))
      return true
    })
    assert.equal(calls, 1)
  }
})

test('missing API keys fail before sending a request', async () => {
  const client = new OutlineClient({ ...config, apiKey: '' }, await store(), async () => {
    assert.fail('An unauthenticated request must not be sent')
  })
  await assert.rejects(client.collection(), { statusCode: 503 })
})

test('cache storage expires entries and shares invalidation between clients', async () => {
  const state = await store()
  await state.set('expired', 'must-not-be-returned', -100)
  assert.equal(await state.get('expired'), null)
  let reads = 0
  const fetcher: typeof fetch = async () => {
    reads++
    return json({ data: { id: collection, name: 'Blog' } })
  }
  const a = new OutlineClient(config, state, fetcher)
  const b = new OutlineClient(config, state, fetcher)
  await a.collection()
  await b.collection()
  assert.equal(reads, 1)
  await a.invalidate()
  await new OutlineClient(config, state, fetcher).collection()
  assert.equal(reads, 2)
})

test('warm article requests use two read queries, no writes and no upstream calls', async () => {
  const queries: string[] = []
  const state = await store(sql => queries.push(sql))
  let calls = 0
  const fetcher: typeof fetch = async (url) => {
    calls++
    if (String(url).endsWith('collections.info'))
      return json({ data: { id: collection, name: 'Blog' } })
    if (String(url).endsWith('documents.list'))
      return json({ data: [document] })
    return json({ data: { document } })
  }
  const cold = await outlineArticle(new OutlineClient(config, state, fetcher), document.id)
  assert.ok(cold.rendered.html.includes('A published document'))
  assert.equal(calls, 3)
  queries.length = 0
  const client = new OutlineClient(config, state, fetcher)
  const [warm, concurrent] = await Promise.all([
    outlineArticle(client, document.id),
    outlineArticle(client, document.id),
  ])
  assert.deepEqual(warm, JSON.parse(JSON.stringify(cold)))
  assert.deepEqual(concurrent, warm)
  assert.equal(calls, 3)
  assert.equal(queries.length, 2)
  assert.ok(queries.every(sql => sql.startsWith('SELECT')))
})

test('24-hour caches expire and webhook invalidation rechecks content, links and publication', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const state = await store()
  let current = { ...document }
  let linked = { ...document, id: 'linked-document', url: '/doc/linked-one' }
  let renders = 0
  let calls = 0
  const fetcher: typeof fetch = async (url) => {
    calls++
    if (String(url).endsWith('collections.info'))
      return json({ data: { id: collection, name: 'Blog' } })
    if (String(url).endsWith('documents.list'))
      return json({ data: [current, linked] })
    return json({ data: { document: current } })
  }
  async function request() {
    const client = new OutlineClient(config, state, fetcher)
    await client.preload(['collection', 'documents', `document:${document.id}`, renderCacheKey(document.id)])
    const fresh = await client.document(document.id)
    return cachedRenderOutline(client, fresh, await client.documents(), async (...args) => {
      renders++
      return renderOutline(...args)
    })
  }
  await request()
  await request()
  assert.equal(renders, 1)
  now += 86_399_999
  await request()
  assert.equal(renders, 1)
  assert.equal(calls, 3)
  now += 1
  await request()
  assert.equal(renders, 2)
  assert.equal(calls, 6)
  current = { ...current, text: '[Linked](/doc/linked-one)' }
  await new OutlineClient(config, state, fetcher).invalidate()
  assert.ok((await request()).html.includes('href="/posts/linked-document"'))
  assert.equal(renders, 3)
  linked = { ...linked, url: '/doc/linked-two' }
  await new OutlineClient(config, state, fetcher).invalidate()
  assert.ok((await request()).html.includes('href="https://outline.example/doc/linked-one"'))
  assert.equal(renders, 4)
  current = { ...current, publishedAt: undefined }
  await new OutlineClient(config, state, fetcher).invalidate()
  await assert.rejects(request(), { statusCode: 404 })
  assert.equal(renders, 4)
  current = { ...current, publishedAt: document.publishedAt }
  await new OutlineClient(config, state, fetcher).invalidate()
  await request()
  assert.equal(renders, 5)
  current = { ...current, collectionId: 'private-collection' }
  await new OutlineClient(config, state, fetcher).invalidate()
  await assert.rejects(request(), { statusCode: 404 })
})

test('render cache checks changed text and links even before its expiry', async () => {
  const state = await store()
  let renders = 0
  const text = '[Self](/doc/example-Abc123)'
  async function render(current: OutlineDocument, documents = [document]) {
    return cachedRenderOutline(new OutlineClient(config, state), current, documents, async (...args) => {
      renders++
      return renderOutline(...args)
    })
  }
  await render(document)
  await render(document)
  assert.equal(renders, 1)
  const changed = { ...document, text }
  assert.ok((await render(changed)).html.includes(`href="/posts/${document.id}"`))
  assert.equal(renders, 2)
  assert.ok((await render(changed, [])).html.includes('href="https://outline.example/doc/example-Abc123"'))
  assert.equal(renders, 3)
})

test('batch cache reads exclude expired values and split large feeds into bounded queries', async () => {
  const queries: string[] = []
  const state = await store(sql => queries.push(sql))
  for (let index = 0; index < 101; index++)
    await state.set(`entry:${index}`, `${index}`, index === 0 ? -1 : 15_000)
  queries.length = 0
  const values = await state.getMany(Array.from({ length: 101 }, (_, index) => `entry:${index}`))
  assert.equal(values.size, 100)
  assert.equal(values.has('entry:0'), false)
  assert.equal(values.get('entry:100'), '100')
  assert.equal(queries.length, 2)
  assert.deepEqual(await state.getMany([]), new Map())
  assert.equal(queries.length, 2)
})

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

test('invalidation rechecks publication even for an already cached document', async () => {
  let current = document
  let bodyReads = 0
  const state = await store()
  const client = new OutlineClient(config, state, async (url) => {
    const method = String(url).split('/').pop()
    if (method === 'collections.info')
      return json({ data: { id: collection, name: 'Blog' } })
    if (method === 'documents.list')
      return json({ data: [current, { ...document, id: 'private-draft', publishedAt: null }] })
    bodyReads++
    return json({ data: { document: current } })
  })
  assert.equal((await client.documents()).length, 1)
  assert.equal((await client.document(document.id)).text, 'A published document')
  current = { ...document, text: 'Changed without a deployment' }
  assert.equal((await client.document(document.id)).text, 'A published document')
  await client.invalidate()
  assert.equal((await client.document(document.id)).text, 'Changed without a deployment')
  current = { ...current, collectionId: 'moved-away' }
  await client.invalidate()
  await assert.rejects(client.document(document.id), { statusCode: 404 })
  assert.equal(bodyReads, 2)
})

test('Outline signatures use milliseconds and reject tampering, stale timestamps and wrong secrets', async () => {
  const now = Date.now()
  const body = JSON.stringify({ event: 'documents.update' })
  const signature = createHmac('sha256', config.webhookSecret).update(`${now}.${body}`).digest('hex')
  const header = `t=${now},s=${signature}`
  assert.equal(await verifyWebhook(body, header, config.webhookSecret, now), true)
  assert.equal(await verifyWebhook(`${body} `, header, config.webhookSecret, now), false)
  assert.equal(await verifyWebhook(body, header, 'wrong', now), false)
  assert.equal(await verifyWebhook(body, header, config.webhookSecret, now + 301_000), false)
  assert.equal(await verifyWebhook(body, 'invalid', config.webhookSecret, now), false)
})

test('runtime rendering blocks executable HTML and rewrites only allowed document links and referenced attachments', async () => {
  const attachment = '33333333-3333-4333-8333-333333333333'
  const result = await renderOutline({
    ...document,
    text: `## Heading\n\n## Heading\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1))\n\n[self](/doc/example-Abc123#h-heading)\n\n[private](/doc/private-Xyz)\n\n![image](/api/attachments.redirect?id=${attachment})\n\n\`[code](/doc/example-Abc123)\`\n\n$x^2$`,
  }, [document], config.baseUrl)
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
  }, [document], config.baseUrl)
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
