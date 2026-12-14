import { createHmac, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'

const PORT = Number(process.env.MOCK_OUTLINE_PORT || 3002)
const API_KEY = process.env.OUTLINE_API_KEY || 'local-dev-outline-api-key'
const WEBHOOK_SECRET = process.env.OUTLINE_WEBHOOK_SIGNING_SECRET || 'local-dev-outline-webhook-secret'
const COLLECTION_ID = process.env.OUTLINE_COLLECTION_ID || 'blog-8L8kxris6V'
const PUBLIC_ORIGIN = process.env.OUTLINE_PUBLIC_URL || 'http://mock-outline:3002'

// 1x1 PNG pixel fixture for verifying Outline attachment -> PDS blob migration
const SAMPLE_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const ATTACHMENT_ID = '11111111-2222-4333-8444-555555555555'
const DOC_A_ID = 'aaaaaaaa-1111-4222-8333-444444444444'
const DOC_B_ID = 'bbbbbbbb-1111-4222-8333-444444444444'

const documents = new Map([
  [DOC_A_ID, {
    id: DOC_A_ID,
    urlId: 'outline-sync-demo',
    url: '/doc/outline-sync-demo-aaaaaaaa',
    title: 'Outline 自动同步至 PDS 实测文章',
    text: [
      '这篇文章最初写在 **Outline**，通过 **Restate `OutlineToPdsSync` Workflow** 自动同步到 ATProto PDS，再统一索引到 PostgreSQL 18。',
      '',
      '## 架构流程图',
      '',
      '```mermaid',
      'graph LR',
      '  O[Outline 编辑器] -->|Webhook| W[Restate OutlineToPdsSync]',
      '  W -->|putRecord + uploadBlob| P[ATProto PDS]',
      '  P -->|PdsRepoSync| D[(PostgreSQL 18)]',
      '```',
      '',
      '## 附件与跨文档链接',
      '',
      `![测试附件图](${PUBLIC_ORIGIN}/api/attachments.redirect?id=${ATTACHMENT_ID})`,
      '',
      `参考姊妹文档：[另一篇 Outline 笔记](${PUBLIC_ORIGIN}/doc/outline-second-bbbbbbbb#details)。`,
    ].join('\n'),
    collectionId: COLLECTION_ID,
    parentDocumentId: null,
    publishedAt: '2026-12-10T08:00:00.000Z',
    updatedAt: '2026-12-10T08:30:00.000Z',
    archivedAt: null,
    deletedAt: null,
    language: 'zh-CN',
  }],
  [DOC_B_ID, {
    id: DOC_B_ID,
    urlId: 'outline-second',
    url: '/doc/outline-second-bbbbbbbb',
    title: 'Outline 第二篇关联笔记',
    text: '## Details\n\n用于验证 Outline 文档之间的站内链接自动重写为 `/posts/<uuid>`。',
    collectionId: COLLECTION_ID,
    parentDocumentId: null,
    publishedAt: '2026-12-09T08:00:00.000Z',
    updatedAt: '2026-12-09T09:00:00.000Z',
    archivedAt: null,
    deletedAt: null,
    language: 'zh-CN',
  }],
])

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      try {
        resolve(raw ? JSON.parse(raw) : {})
      }
      catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`)

  if (req.method === 'GET' && url.pathname === '/_health') {
    return sendJson(res, 200, { ok: true })
  }

  if (req.method === 'GET' && url.pathname === `/files/${ATTACHMENT_ID}.png`) {
    const buf = Buffer.from(SAMPLE_PNG_BASE64, 'base64')
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': buf.byteLength,
    })
    res.end(buf)
    return
  }

  // Test helper: send a real HMAC-signed Outline webhook to the target URL
  if (req.method === 'POST' && url.pathname === '/_test/send-webhook') {
    const body = await readJson(req)
    const targetUrl = body.targetUrl || 'http://nokiy-net-web:3000/api/integrations/outline/webhook'
    const payload = JSON.stringify({
      id: randomUUID(),
      event: body.event || 'documents.update',
      payload: { id: body.documentId || DOC_A_ID },
    })
    const timestamp = String(Date.now())
    const signature = createHmac('sha256', WEBHOOK_SECRET)
      .update(`${timestamp}.${payload}`)
      .digest('hex')
    const whRes = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'outline-signature': `t=${timestamp},s=${signature}`,
      },
      body: payload,
    })
    return sendJson(res, 200, {
      delivered: whRes.ok,
      status: whRes.status,
      body: await whRes.text(),
    })
  }

  // Authenticated Outline RPC endpoints
  const auth = req.headers.authorization || ''
  if (auth !== `Bearer ${API_KEY}`) {
    return sendJson(res, 401, { error: 'authentication_required' })
  }

  const body = await readJson(req).catch(() => ({}))

  if (req.method === 'POST' && url.pathname === '/api/collections.info') {
    if (body.id !== COLLECTION_ID)
      return sendJson(res, 404, { error: 'not_found' })
    return sendJson(res, 200, {
      data: { id: COLLECTION_ID, name: 'Blog', archivedAt: null, deletedAt: null },
    })
  }

  if (req.method === 'POST' && url.pathname === '/api/documents.list') {
    return sendJson(res, 200, {
      data: Array.from(documents.values()),
    })
  }

  if (req.method === 'POST' && url.pathname === '/api/documents.info') {
    const doc = documents.get(body.id)
    if (!doc)
      return sendJson(res, 404, { error: 'not_found' })
    return sendJson(res, 200, { data: { document: doc } })
  }

  if (req.method === 'POST' && url.pathname === '/api/attachments.redirect') {
    if (body.id !== ATTACHMENT_ID)
      return sendJson(res, 404, { error: 'not_found' })
    res.writeHead(302, {
      Location: `${PUBLIC_ORIGIN}/files/${ATTACHMENT_ID}.png`,
    })
    res.end()
    return
  }

  sendJson(res, 404, { error: 'not_found' })
})

server.keepAliveTimeout = 60_000
server.listen(PORT, '0.0.0.0', () => {
  process.stdout.write(`Mock Outline server listening on :${PORT} (collection=${COLLECTION_ID})\n`)
})
