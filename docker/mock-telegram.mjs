import { createServer } from 'node:http'

const PORT = Number(process.env.MOCK_TELEGRAM_PORT || 3003)
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || 'local-dev-telegram-bot-token'
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET || 'local-dev-telegram-webhook-secret'
const CHANNEL_ID = Number(process.env.TELEGRAM_CHANNEL_ID || -1001234567890)
const CHANNEL_USERNAME = process.env.TELEGRAM_CHANNEL_USERNAME || 'kyiono'

// Valid 1x1 PNG fixtures with distinct bytes so album tests upload 2 unique media blobs
const PHOTO_1_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PHOTO_2_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const FILES = new Map([
  ['file-photo-1', { file_id: 'file-photo-1', file_unique_id: 'uniq-photo-1', file_path: 'photos/photo_1.png', base64: PHOTO_1_BASE64 }],
  ['file-photo-2', { file_id: 'file-photo-2', file_unique_id: 'uniq-photo-2', file_path: 'photos/photo_2.png', base64: PHOTO_2_BASE64 }],
])

// Start from an epoch-based offset so container restarts do not reuse previous Restate idempotency keys.
let nextUpdateId = Date.now()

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

async function deliverWebhook(targetUrl, update) {
  const whRes = await fetch(targetUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Telegram-Bot-Api-Secret-Token': WEBHOOK_SECRET,
    },
    body: JSON.stringify(update),
  })
  return {
    delivered: whRes.ok,
    status: whRes.status,
    body: await whRes.text(),
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`)

  if (req.method === 'GET' && url.pathname === '/_health')
    return sendJson(res, 200, { ok: true })

  // Bot API: getFile
  if (req.method === 'POST' && url.pathname === `/bot${BOT_TOKEN}/getFile`) {
    const body = await readJson(req).catch(() => ({}))
    const entry = FILES.get(body.file_id)
    if (!entry)
      return sendJson(res, 404, { ok: false, description: 'Bad Request: file not found' })
    const buf = Buffer.from(entry.base64, 'base64')
    return sendJson(res, 200, {
      ok: true,
      result: {
        file_id: entry.file_id,
        file_unique_id: entry.file_unique_id,
        file_size: buf.byteLength,
        file_path: entry.file_path,
      },
    })
  }

  // Bot API: download file
  if (req.method === 'GET' && url.pathname.startsWith(`/file/bot${BOT_TOKEN}/`)) {
    const requestedPath = url.pathname.slice(`/file/bot${BOT_TOKEN}/`.length)
    const entry = Array.from(FILES.values()).find(f => f.file_path === requestedPath)
    if (!entry)
      return sendJson(res, 404, { ok: false, description: 'File not found' })
    const buf = Buffer.from(entry.base64, 'base64')
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': buf.byteLength,
    })
    res.end(buf)
    return
  }

  // E2E Test Helpers
  if (req.method === 'POST' && url.pathname === '/_test/send-single') {
    const body = await readJson(req).catch(() => ({}))
    const targetUrl = body.targetUrl || 'http://nokiy-net-web:3000/api/integrations/telegram/webhook'
    const text = '🚀 测试频道单条消息：部署状态 OK，详情见文档 #homelab #daily ||隐藏剧透||'
    const boldStart = text.indexOf('测试频道单条消息')
    const codeStart = text.indexOf('OK')
    const linkStart = text.indexOf('文档')
    const tag1Start = text.indexOf('#homelab')
    const tag2Start = text.indexOf('#daily')
    const spoilerStart = text.indexOf('隐藏剧透')
    const cleanText = text.replaceAll('||', '')

    const result = await deliverWebhook(targetUrl, {
      update_id: nextUpdateId++,
      channel_post: {
        message_id: 101,
        date: 1797050000,
        chat: { id: CHANNEL_ID, type: 'channel', title: '柯一 KYiOnO', username: CHANNEL_USERNAME },
        text: cleanText,
        entities: [
          { type: 'bold', offset: boldStart, length: '测试频道单条消息'.length },
          { type: 'code', offset: codeStart, length: 'OK'.length },
          { type: 'text_link', offset: linkStart, length: '文档'.length, url: 'https://nokiy.net/posts/home-network' },
          { type: 'hashtag', offset: tag1Start, length: '#homelab'.length },
          { type: 'hashtag', offset: tag2Start, length: '#daily'.length },
          { type: 'spoiler', offset: spoilerStart - 2, length: '隐藏剧透'.length },
        ],
      },
    })
    return sendJson(res, 200, result)
  }

  if (req.method === 'POST' && url.pathname === '/_test/send-album') {
    const body = await readJson(req).catch(() => ({}))
    const targetUrl = body.targetUrl || 'http://nokiy-net-web:3000/api/integrations/telegram/webhook'
    const caption = '周末装机两张随拍 #homelab'
    const tagStart = caption.indexOf('#homelab')

    const r1 = await deliverWebhook(targetUrl, {
      update_id: nextUpdateId++,
      channel_post: {
        message_id: 102,
        date: 1797050100,
        media_group_id: 'album-demo-1',
        chat: { id: CHANNEL_ID, type: 'channel', title: '柯一 KYiOnO', username: CHANNEL_USERNAME },
        caption,
        caption_entities: [{ type: 'hashtag', offset: tagStart, length: '#homelab'.length }],
        photo: [{ file_id: 'file-photo-1', file_unique_id: 'uniq-photo-1', width: 1, height: 1 }],
      },
    })

    const r2 = await deliverWebhook(targetUrl, {
      update_id: nextUpdateId++,
      channel_post: {
        message_id: 103,
        date: 1797050101,
        media_group_id: 'album-demo-1',
        chat: { id: CHANNEL_ID, type: 'channel', title: '柯一 KYiOnO', username: CHANNEL_USERNAME },
        photo: [{ file_id: 'file-photo-2', file_unique_id: 'uniq-photo-2', width: 1, height: 1 }],
      },
    })
    return sendJson(res, 200, { delivered: r1.delivered && r2.delivered, first: r1, second: r2 })
  }

  if (req.method === 'POST' && url.pathname === '/_test/send-edit') {
    const body = await readJson(req).catch(() => ({}))
    const targetUrl = body.targetUrl || 'http://nokiy-net-web:3000/api/integrations/telegram/webhook'
    const text = '🚀 测试频道单条消息（已编辑）：状态 OK #homelab #edited'
    const tag1 = text.indexOf('#homelab')
    const tag2 = text.indexOf('#edited')

    const result = await deliverWebhook(targetUrl, {
      update_id: nextUpdateId++,
      edited_channel_post: {
        message_id: 101,
        date: 1797050000,
        edit_date: 1797050200,
        chat: { id: CHANNEL_ID, type: 'channel', title: '柯一 KYiOnO', username: CHANNEL_USERNAME },
        text,
        entities: [
          { type: 'hashtag', offset: tag1, length: '#homelab'.length },
          { type: 'hashtag', offset: tag2, length: '#edited'.length },
        ],
      },
    })
    return sendJson(res, 200, result)
  }

  sendJson(res, 404, { ok: false, description: 'Not found' })
})

server.keepAliveTimeout = 60_000
server.listen(PORT, '0.0.0.0', () => {
  process.stdout.write(`Mock Telegram server listening on :${PORT} (channel=${CHANNEL_ID})\n`)
})
