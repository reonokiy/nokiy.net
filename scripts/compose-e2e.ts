import type { AdminSessionResponse, CommentRecord, PhotoItem, PhotoRecord, PostRecord } from '../shared/atproto'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { solveChallenge } from 'altcha-lib'
import { deriveKey as deriveShaKey } from 'altcha-lib/algorithms/sha'
import sharp from 'sharp'
import { BSKY_SESSION_COOKIE, signBskySession } from '../server/infra/auth/bsky-oauth'
import { isJxlBuffer } from '../server/infra/media/jxl'
import {
  COMMENT_COLLECTION,
  NOTE_COLLECTION,
  OUTLINE_POST_RKEY_PREFIX,
  PHOTO_COLLECTION,
  POST_COLLECTION,
} from '../shared/atproto'

const WEB_URL = process.env.E2E_WEB_URL || 'http://127.0.0.1:3000'
const PDS_URL = process.env.E2E_PDS_URL || 'http://127.0.0.1:3001'
const OUTLINE_URL = process.env.E2E_OUTLINE_URL || 'http://127.0.0.1:3002'
const TELEGRAM_URL = process.env.E2E_TELEGRAM_URL || 'http://127.0.0.1:3003'
const OIDC_URL = process.env.E2E_OIDC_URL || 'http://127.0.0.1:5556'
const RESTATE_INGRESS_URL = process.env.E2E_RESTATE_INGRESS_URL || 'http://127.0.0.1:8080'
const SYNC_TOKEN = process.env.SYNC_API_TOKEN || 'local-dev-sync-token'
const AUTH_SESSION_SECRET = process.env.AUTH_SESSION_SECRET || process.env.ALTCHA_HMAC_SECRET || 'local-dev-altcha-hmac-secret-0123456789'
const OUTLINE_DOC_A_ID = 'aaaaaaaa-1111-4222-8333-444444444444'
const OUTLINE_DOC_B_ID = 'bbbbbbbb-1111-4222-8333-444444444444'
const DEX_ADMIN_EMAIL = 'nokiy@nokiy.net'
const DEX_GUEST_EMAIL = 'guest@nokiy.net'
const DEX_DEV_PASSWORD = 'password'

function createCookieJar() {
  const cookies = new Map<string, string>()
  return {
    update(res: Response) {
      for (const raw of res.headers.getSetCookie()) {
        const parts = raw.split(';').map(part => part.trim())
        const [pair, ...attrs] = parts
        if (!pair)
          continue
        const eq = pair.indexOf('=')
        if (eq <= 0)
          continue
        const name = pair.slice(0, eq)
        const value = pair.slice(eq + 1)
        const expired = !value || attrs.some(attr => /^max-age=0$/i.test(attr) || /^expires=Thu, 01 Jan 1970/i.test(attr))
        if (expired)
          cookies.delete(name)
        else
          cookies.set(name, value)
      }
    },
    header() {
      return Array.from(cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ')
    },
    has(name: string) {
      return cookies.has(name)
    },
  }
}

async function waitForOk(url: string, label: string) {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(url, { headers: { Connection: 'close' } })
      if (res.ok)
        return
    }
    catch {}
    await new Promise(r => setTimeout(r, 1000))
  }
  throw new Error(`Timed out waiting for ${label} at ${url}`)
}

async function waitForCondition(check: () => Promise<boolean>, label: string, maxAttempts = 30) {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      if (await check())
        return
    }
    catch {}
    await new Promise(r => setTimeout(r, 500))
  }
  throw new Error(`Timed out waiting for condition: ${label}`)
}

async function main() {
  await waitForOk(`${WEB_URL}/api/health/ready`, 'nokiy-net-web')
  await waitForOk(`${PDS_URL}/xrpc/_health`, 'local PDS')
  await waitForOk(`${OUTLINE_URL}/_health`, 'mock Outline')
  await waitForOk(`${TELEGRAM_URL}/_health`, 'mock Telegram')
  await waitForOk(`${OIDC_URL}/dex/.well-known/openid-configuration`, 'Dex OIDC')

  // 1. Verify runtime config & dynamically created main DID
  const config = await (await fetch(`${WEB_URL}/api/config`)).json() as {
    mainDid: string
    bskyHandle: string
    altchaChallengeUrl?: string
    anonymousCommentsEnabled: boolean
    oidcEnabled?: boolean
    oidcLabel?: string
  }
  assert.ok(config.mainDid.startsWith('did:plc:'), `Unexpected mainDid: ${config.mainDid}`)
  assert.equal(config.altchaChallengeUrl, '/api/altcha/challenge')
  assert.equal(config.anonymousCommentsEnabled, true)
  assert.equal(config.oidcEnabled, true)
  assert.equal(config.oidcLabel, 'id.nokiy.net')
  console.log(`1. Stack healthy (mainDid=${config.mainDid}, handle=${config.bskyHandle})`)

  // 2. Migrate 3 local Markdown posts + 8 photos into real local PDS via CLI
  const cliEnv = {
    ...process.env,
    PDS_URL,
    PDS_IDENTIFIER: 'nokiy.pds.test',
    PDS_APP_PASSWORD: 'local-main-password-123',
    SITE_ORIGIN: WEB_URL,
    SYNC_API_TOKEN: SYNC_TOKEN,
  }
  execFileSync('pnpm', ['posts:migrate'], { env: cliEnv, stdio: 'inherit' })
  execFileSync('pnpm', ['photos:migrate', '--no-bsky'], { env: cliEnv, stdio: 'inherit' })
  console.log('2. Migrated local posts (3) and photos (8) to local PDS')

  // 3. Trigger real HMAC-signed Outline webhook -> Restate OutlineToPdsSync -> PDS -> PdsRepoSync -> PG18!
  const whRes = await fetch(`${OUTLINE_URL}/_test/send-webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'documents.update', documentId: OUTLINE_DOC_A_ID }),
  })
  assert.equal(whRes.status, 200)
  const whBody = await whRes.json() as { delivered: boolean, status: number, body: string }
  assert.equal(whBody.delivered, true, `Webhook delivery failed: ${JSON.stringify(whBody)}`)

  // Wait for OutlineToPdsSync -> PDS -> PdsRepoSync -> PG18 to land all 5 unified posts
  await waitForCondition(async () => {
    const res = await fetch(`${WEB_URL}/api/posts`)
    if (!res.ok)
      return false
    const data = await res.json() as { items: Array<{ slug: string }> }
    return data.items.some(p => p.slug === OUTLINE_DOC_A_ID)
      && data.items.some(p => p.slug === OUTLINE_DOC_B_ID)
      && data.items.some(p => p.slug === 'home-network')
  }, 'Outline posts synced via Restate -> PDS -> PostgreSQL')

  // Verify Outline records exist directly in the real local PDS repo!
  const pdsPosts = await (await fetch(
    `${PDS_URL}/xrpc/com.atproto.repo.listRecords?repo=${encodeURIComponent(config.mainDid)}&collection=${encodeURIComponent(POST_COLLECTION)}`,
  )).json() as { records: Array<{ uri: string, value: PostRecord }> }

  const outlineRecA = pdsPosts.records.find(r => r.uri.endsWith(`/${OUTLINE_POST_RKEY_PREFIX}${OUTLINE_DOC_A_ID}`))
  assert.ok(outlineRecA, 'Outline doc A must exist in PDS as net.nokiy.post')
  assert.equal(outlineRecA.value.schemaVersion, 2)
  assert.equal(outlineRecA.value.origin.kind, 'outline')
  assert.ok(outlineRecA.value.media?.attachments?.length === 1, 'Outline attachment must be uploaded to PDS as blob')
  const outlineAttachmentCid = outlineRecA.value.media!.attachments![0]!.blob.ref.$link

  // Verify Restate PdsRepoSync lastRev deduplication
  const noopRes = await fetch(
    `${RESTATE_INGRESS_URL}/PdsRepoSync/${encodeURIComponent(config.mainDid)}/sync`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: false }),
    },
  )
  const noopBody = await noopRes.json() as { skipped: boolean }
  assert.equal(noopBody.skipped, true)
  console.log(`3. Outline signed webhook -> Restate OutlineToPdsSync -> PDS (${pdsPosts.records.length} posts, blob=${outlineAttachmentCid}) -> PG18 & lastRev dedup verified!`)

  // 4. Verify New Logo, AGENTS.md, Matrix headers, Outline-synced post, local post, Pele Mermaid, Markdown negotiation, Photos & Blobs
  const homeHtml = await (await fetch(`${WEB_URL}/`)).text()
  assert.match(homeHtml, /\/logo\.svg/)
  assert.match(homeHtml, /\/logo-dark\.svg/)

  const agentsRes = await fetch(`${WEB_URL}/AGENTS.md`)
  assert.equal(agentsRes.status, 200)
  assert.match(agentsRes.headers.get('content-type') || '', /text\/markdown/)

  const matrixRes = await fetch(`${WEB_URL}/.well-known/matrix/client`)
  assert.equal(matrixRes.status, 200)
  assert.equal(matrixRes.headers.get('access-control-allow-origin'), '*')

  const outlinePostHtml = await (await fetch(`${WEB_URL}/posts/${OUTLINE_DOC_A_ID}`)).text()
  assert.match(outlinePostHtml, /Outline 自动同步至 PDS 实测文章/)
  assert.match(outlinePostHtml, /mermaid-render/)
  assert.match(outlinePostHtml, new RegExp(`/posts/${OUTLINE_DOC_B_ID}#details`))
  assert.match(outlinePostHtml, new RegExp(`/api/blob/${outlineAttachmentCid}`))
  assert.match(outlinePostHtml, /comment-section/)

  const outlineBlobRes = await fetch(`${WEB_URL}/api/blob/${outlineAttachmentCid}`)
  assert.equal(outlineBlobRes.status, 200)
  assert.equal(outlineBlobRes.headers.get('content-type'), 'image/png')
  assert.equal(outlineBlobRes.headers.get('cache-control'), 'public, max-age=31536000, immutable')

  const homeNetHtml = await (await fetch(`${WEB_URL}/posts/home-network`)).text()
  assert.match(homeNetHtml, /<title>家庭内网的单线复用方案<\/title>/)
  assert.match(homeNetHtml, /mermaid-render/)
  assert.match(homeNetHtml, /comment-section/)

  const homeNetMdRes = await fetch(`${WEB_URL}/posts/home-network`, { headers: { Accept: 'text/markdown' } })
  assert.equal(homeNetMdRes.status, 200)
  const homeNetMd = await homeNetMdRes.text()
  assert.match(homeNetMd, /^---\ntitle: /)
  assert.match(homeNetMd, /```mermaid\n/)

  const photosList = await (await fetch(`${WEB_URL}/api/photos`)).json() as {
    total: number
    items: Array<{ rkey: string, imageCid: string, originalCid?: string }>
  }
  assert.equal(photosList.total, 8)
  const samplePhoto = photosList.items[0]!
  assert.ok(samplePhoto.originalCid)

  const photoHtml = await (await fetch(`${WEB_URL}/photos/${samplePhoto.rkey}`)).text()
  assert.match(photoHtml, /comment-section/)

  const resizedBlob = await fetch(`${WEB_URL}/api/blob/${samplePhoto.imageCid}?w=400`)
  assert.equal(resizedBlob.status, 200)
  assert.equal(resizedBlob.headers.get('content-type'), 'image/webp')
  assert.equal(resizedBlob.headers.get('cache-control'), 'public, max-age=31536000, immutable')

  // Verify migrated archival blob is stored as JXL and adaptively transcoded & cached
  const origJxlRes = await fetch(`${WEB_URL}/api/blob/${samplePhoto.originalCid}?f=jxl`)
  assert.equal(origJxlRes.status, 200)
  assert.equal(origJxlRes.headers.get('content-type'), 'image/jxl')
  assert.equal(origJxlRes.headers.get('vary'), null)
  const origJxlBytes = new Uint8Array(await origJxlRes.arrayBuffer())
  assert.equal(isJxlBuffer(origJxlBytes), true, 'Migrated original blob must be valid JPEG XL')

  const avifMissRes = await fetch(`${WEB_URL}/api/blob/${samplePhoto.originalCid}?w=1200&f=avif`)
  assert.equal(avifMissRes.status, 200)
  assert.equal(avifMissRes.headers.get('content-type'), 'image/avif')
  assert.equal(avifMissRes.headers.get('vary'), null)
  assert.equal(avifMissRes.headers.get('x-media-cache'), 'MISS')

  const avifHitRes = await fetch(`${WEB_URL}/api/blob/${samplePhoto.originalCid}?w=1200&f=avif`)
  assert.equal(avifHitRes.status, 200)
  assert.equal(avifHitRes.headers.get('content-type'), 'image/avif')
  assert.equal(avifHitRes.headers.get('x-media-cache'), 'HIT')

  const avifEtag = avifHitRes.headers.get('etag')
  assert.ok(avifEtag)
  const avif304Res = await fetch(`${WEB_URL}/api/blob/${samplePhoto.originalCid}?w=1200&f=avif`, {
    headers: { 'If-None-Match': avifEtag },
  })
  assert.equal(avif304Res.status, 304)

  const negotiatedJxl = await fetch(`${WEB_URL}/api/blob/${samplePhoto.originalCid}`, {
    headers: { Accept: 'image/jxl,image/avif,image/webp,*/*' },
  })
  assert.equal(negotiatedJxl.status, 200)
  assert.equal(negotiatedJxl.headers.get('content-type'), 'image/jxl')
  assert.equal(negotiatedJxl.headers.get('vary'), 'Accept')

  const negotiatedAvif = await fetch(`${WEB_URL}/api/blob/${samplePhoto.originalCid}`, {
    headers: { Accept: 'image/avif,image/webp,*/*' },
  })
  assert.equal(negotiatedAvif.status, 200)
  assert.equal(negotiatedAvif.headers.get('content-type'), 'image/avif')
  assert.equal(negotiatedAvif.headers.get('vary'), 'Accept')

  const negotiatedWebp = await fetch(`${WEB_URL}/api/blob/${samplePhoto.originalCid}`, {
    headers: { Accept: 'image/webp,*/*' },
  })
  assert.equal(negotiatedWebp.status, 200)
  assert.equal(negotiatedWebp.headers.get('content-type'), 'image/webp')
  assert.equal(negotiatedWebp.headers.get('vary'), 'Accept')

  const negotiatedJpeg = await fetch(`${WEB_URL}/api/blob/${samplePhoto.originalCid}`, {
    headers: { Accept: '*/*' },
  })
  assert.equal(negotiatedJpeg.status, 200)
  assert.equal(negotiatedJpeg.headers.get('content-type'), 'image/jpeg')
  assert.equal(negotiatedJpeg.headers.get('vary'), 'Accept')

  const badFormatRes = await fetch(`${WEB_URL}/api/blob/${samplePhoto.originalCid}?f=invalid`)
  assert.equal(badFormatRes.status, 400)
  console.log('4. Nuxt 4 SSR, new Logo, AGENTS.md, Matrix CORS, Outline+local posts, Pele Mermaid, Markdown YAML negotiation, Photos, JXL Originals & Adaptive Transcode Cache verified')

  // 5. Verify ALTCHA v2 PoW + Anonymous Comment -> Restate AnonymousComment -> Real Guestbook PDS + Real PostgreSQL 18
  const challenge = await (await fetch(`${WEB_URL}/api/altcha/challenge`)).json()
  const solution = await solveChallenge({ challenge, deriveKey: deriveShaKey })
  assert.ok(solution)
  const altchaPayload = Buffer.from(JSON.stringify({ challenge, solution })).toString('base64')

  const postCommentRes = await fetch(`${WEB_URL}/api/comments/anonymous`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      targetKey: 'post:home-network',
      authorName: 'Compose 实测访客',
      authorUrl: 'https://nokiy.net',
      text: '在全新 Nuxt 4 + Outline->PDS + Restate + PG18 + ALTCHA 环境中发送的留言！',
      altcha: altchaPayload,
    }),
  })
  assert.equal(postCommentRes.status, 201, `Anonymous comment failed: ${await postCommentRes.clone().text()}`)
  const createdComment = await postCommentRes.json() as { uri: string }
  assert.ok(createdComment.uri.includes(`/${COMMENT_COLLECTION}/`))

  // Replay must be rejected with 403
  const replayRes = await fetch(`${WEB_URL}/api/comments/anonymous`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      targetKey: 'post:home-network',
      authorName: 'Replay',
      text: 'should fail',
      altcha: altchaPayload,
    }),
  })
  assert.equal(replayRes.status, 403)

  // Verify comment exists in BOTH real PostgreSQL and real guestbook PDS!
  const thread = await (await fetch(`${WEB_URL}/api/comments?target=post:home-network`)).json() as {
    replyCount: number
    comments: Array<{ uri: string }>
  }
  assert.ok(thread.replyCount >= 1)
  assert.ok(thread.comments.some(c => c.uri === createdComment.uri))

  const guestDid = createdComment.uri.split('/')[2]!
  const pdsGuestRecords = await (await fetch(
    `${PDS_URL}/xrpc/com.atproto.repo.listRecords?repo=${encodeURIComponent(guestDid)}&collection=${encodeURIComponent(COMMENT_COLLECTION)}`,
  )).json() as { records: Array<{ uri: string }> }
  assert.ok(pdsGuestRecords.records.some(r => r.uri === createdComment.uri))

  // Verify read-only nokiy_net_app web role cleanly delegates /api/comments/refresh to Restate
  const refreshRes = await fetch(`${WEB_URL}/api/comments/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetKey: 'post:home-network' }),
  })
  assert.equal(refreshRes.status, 200)
  console.log(`5. ALTCHA + Restate AnonymousComment verified in BOTH real guestbook PDS (${guestDid}) and PostgreSQL 18 (read-only web role enforced)!`)

  // 5b. Verify server-side Bluesky Sign-in session & unified Guestbook PDS storage on posts without a Bluesky thread
  const unauthSession = await (await fetch(`${WEB_URL}/api/auth/bsky/session`)).json() as {
    authenticated: boolean
    viewer: unknown
  }
  assert.equal(unauthSession.authenticated, false)
  assert.equal(unauthSession.viewer, null)

  const unauthBskyComment = await fetch(`${WEB_URL}/api/comments/bsky`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetKey: 'post:home-network', text: 'should be 401' }),
  })
  assert.equal(unauthBskyComment.status, 401)

  const testBskyViewer = {
    did: 'did:plc:composebskytest123456',
    handle: 'alice.bsky.social',
    displayName: 'Alice',
  }
  const sessionCookie = `${BSKY_SESSION_COOKIE}=${signBskySession(testBskyViewer, AUTH_SESSION_SECRET)}`
  const authSession = await (await fetch(`${WEB_URL}/api/auth/bsky/session`, {
    headers: { Cookie: sessionCookie },
  })).json() as { authenticated: boolean, viewer?: typeof testBskyViewer }
  assert.equal(authSession.authenticated, true)
  assert.deepEqual(authSession.viewer, testBskyViewer)

  // Foreign bskyRef pointing to a different DID must be rejected
  const foreignRefRes = await fetch(`${WEB_URL}/api/comments/bsky`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Cookie': sessionCookie },
    body: JSON.stringify({
      targetKey: 'post:home-network',
      text: 'spoofed ref',
      bskyRef: { uri: 'at://did:plc:someoneelse/app.bsky.feed.post/abc', cid: 'bafyreigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi' },
    }),
  })
  assert.equal(foreignRefRes.status, 400)

  const bskyCommentRes = await fetch(`${WEB_URL}/api/comments/bsky`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Cookie': sessionCookie },
    body: JSON.stringify({
      targetKey: 'post:home-network',
      text: 'Signed in with Bluesky and stored directly in our Guestbook PDS!',
    }),
  })
  assert.equal(bskyCommentRes.status, 201, `Bluesky comment failed: ${await bskyCommentRes.clone().text()}`)
  const createdBskyComment = await bskyCommentRes.json() as {
    uri: string
    source: string
    authorDid?: string
    authorHandle?: string
  }
  assert.equal(createdBskyComment.source, 'bsky')
  assert.equal(createdBskyComment.authorDid, testBskyViewer.did)
  assert.equal(createdBskyComment.authorHandle, testBskyViewer.handle)

  // Refresh thread via Restate and verify Bluesky guestbook comment persists in BOTH real PDS and PG18
  const refreshAfterBsky = await fetch(`${WEB_URL}/api/comments/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetKey: 'post:home-network' }),
  })
  assert.equal(refreshAfterBsky.status, 200)

  const threadAfterBsky = await (await fetch(`${WEB_URL}/api/comments?target=post:home-network`)).json() as {
    comments: Array<{ uri: string, source: string, authorDid?: string, authorHandle?: string }>
  }
  const persistedBsky = threadAfterBsky.comments.find(c => c.uri === createdBskyComment.uri)
  assert.ok(persistedBsky, 'Bluesky-authenticated comment must remain after ThreadCommentSync')
  assert.equal(persistedBsky.source, 'bsky')
  assert.equal(persistedBsky.authorDid, testBskyViewer.did)
  assert.equal(persistedBsky.authorHandle, testBskyViewer.handle)

  const pdsGuestRecordsAfterBsky = await (await fetch(
    `${PDS_URL}/xrpc/com.atproto.repo.listRecords?repo=${encodeURIComponent(guestDid)}&collection=${encodeURIComponent(COMMENT_COLLECTION)}`,
  )).json() as { records: Array<{ uri: string, value: CommentRecord }> }
  const pdsBskyRecord = pdsGuestRecordsAfterBsky.records.find(r => r.uri === createdBskyComment.uri)
  assert.ok(pdsBskyRecord)
  assert.equal(pdsBskyRecord.value.schemaVersion, 2)
  assert.equal(pdsBskyRecord.value.author.kind, 'bsky')
  if (pdsBskyRecord.value.author.kind === 'bsky') {
    assert.equal(pdsBskyRecord.value.author.did, testBskyViewer.did)
    assert.equal(pdsBskyRecord.value.author.handle, testBskyViewer.handle)
  }

  const logoutRes = await fetch(`${WEB_URL}/api/auth/bsky/logout`, {
    method: 'POST',
    headers: { Cookie: sessionCookie },
  })
  assert.equal(logoutRes.status, 200)
  console.log('5b. Server-side Bluesky Sign-in session & unified Guestbook PDS comment verified in BOTH PDS and PG18!')

  // 6. Verify Feeds, Sitemap (containing Outline + local posts + photo details), and OAuth client metadata
  for (const path of ['/feed.xml', '/feed.atom', '/feed.json', '/sitemap.xml', '/client-metadata.json']) {
    const res = await fetch(`${WEB_URL}${path}`)
    assert.equal(res.status, 200, path)
  }
  const clientMetadata = await (await fetch(`${WEB_URL}/client-metadata.json`)).json() as {
    scope: string
    grant_types: string[]
  }
  assert.equal(clientMetadata.scope, 'atproto')
  assert.deepEqual(clientMetadata.grant_types, ['authorization_code'])
  const sitemapXml = await (await fetch(`${WEB_URL}/sitemap.xml`)).text()
  assert.match(sitemapXml, /\/posts\/home-network/)
  assert.match(sitemapXml, new RegExp(`/posts/${OUTLINE_DOC_A_ID}`))
  assert.match(sitemapXml, new RegExp(`/photos/${samplePhoto.rkey}`))
  console.log('6. Dynamic RSS, Atom, JSON Feed, Sitemap, and ATProto OAuth client-metadata verified!')

  // 7. Verify Telegram Channel -> Restate TelegramIngest + TelegramAlbumBuffer -> PDS (net.nokiy.note) -> PdsRepoSync -> PG18 -> Mixed Timeline `/` & `/notes`
  const badSecretRes = await fetch(`${WEB_URL}/api/integrations/telegram/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'wrong-secret' },
    body: JSON.stringify({ update_id: 1, channel_post: { message_id: 1, date: 1, chat: { id: -1001234567890, type: 'channel' }, text: 'x' } }),
  })
  assert.equal(badSecretRes.status, 401)

  const wrongChannelRes = await fetch(`${WEB_URL}/api/integrations/telegram/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'local-dev-telegram-webhook-secret' },
    body: JSON.stringify({ update_id: 2, channel_post: { message_id: 2, date: 2, chat: { id: -1009999999999, type: 'channel', username: 'other_channel' }, text: 'ignored' } }),
  })
  assert.equal(wrongChannelRes.status, 200)
  assert.deepEqual(await wrongChannelRes.json(), { ok: true, ignored: true })

  const singleRes = await fetch(`${TELEGRAM_URL}/_test/send-single`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
  assert.equal(singleRes.status, 200)
  assert.equal((await singleRes.json() as { delivered: boolean }).delivered, true)

  const albumRes = await fetch(`${TELEGRAM_URL}/_test/send-album`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
  assert.equal(albumRes.status, 200)
  assert.equal((await albumRes.json() as { delivered: boolean }).delivered, true)

  const singleRkey = 'tg-1001234567890-101'
  const albumRkey = 'tg-1001234567890-102'

  await waitForCondition(async () => {
    const res = await fetch(`${WEB_URL}/api/notes`)
    if (!res.ok)
      return false
    const data = await res.json() as { items: Array<{ rkey: string, media: unknown[] }> }
    const album = data.items.find(n => n.rkey === albumRkey)
    const single = data.items.find(n => n.rkey === singleRkey)
    return Boolean(single && album && album.media.length === 2)
  }, 'Telegram single post and 2-photo debounced album synced via Restate -> PDS -> PostgreSQL')

  // Trigger edited_channel_post on message 101 and verify edit lands cleanly
  const editRes = await fetch(`${TELEGRAM_URL}/_test/send-edit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
  assert.equal(editRes.status, 200)
  assert.equal((await editRes.json() as { delivered: boolean }).delivered, true)

  await waitForCondition(async () => {
    const res = await fetch(`${WEB_URL}/api/notes/${singleRkey}`)
    if (!res.ok)
      return false
    const note = await res.json() as { tags: string[], contentMd: string, externalUrl?: string }
    return note.tags.includes('edited') && note.contentMd.includes('已编辑') && note.externalUrl === 'https://t.me/kyiono/101'
  }, 'Telegram edited_channel_post updated existing PDS note & PG18')

  // Verify edited note link points to https://t.me/kyiono/101
  const singleDetail = await (await fetch(`${WEB_URL}/api/notes/${singleRkey}`)).json() as { externalUrl?: string }
  assert.equal(singleDetail.externalUrl, 'https://t.me/kyiono/101')

  // Verify net.nokiy.note records exist directly in real PDS and album media blobs serve cleanly
  const pdsNotes = await (await fetch(
    `${PDS_URL}/xrpc/com.atproto.repo.listRecords?repo=${encodeURIComponent(config.mainDid)}&collection=${encodeURIComponent(NOTE_COLLECTION)}`,
  )).json() as { records: Array<{ uri: string }> }
  assert.ok(pdsNotes.records.some(r => r.uri.endsWith(`/${singleRkey}`)))
  assert.ok(pdsNotes.records.some(r => r.uri.endsWith(`/${albumRkey}`)))

  const albumDetail = await (await fetch(`${WEB_URL}/api/notes/${albumRkey}`)).json() as {
    media: Array<{ cid: string, url: string }>
  }
  assert.equal(albumDetail.media.length, 2)
  for (const media of albumDetail.media) {
    const blobRes = await fetch(`${WEB_URL}${media.url}`)
    assert.equal(blobRes.status, 200)
    assert.equal(blobRes.headers.get('content-type'), 'image/webp')
  }

  // Verify mixed homepage `/`, `/api/timeline`, `/notes`, `/notes/<rkey>`, Markdown negotiation, `/notes/feed.xml`, & note comments
  const mixedTimeline = await (await fetch(`${WEB_URL}/api/timeline`)).json() as {
    items: Array<{ kind: string, id: string, photos?: { date: string, count: number, path: string } }>
    total: number
  }
  assert.ok(mixedTimeline.items.some(i => i.kind === 'post'))
  assert.ok(mixedTimeline.items.some(i => i.kind === 'photo' && i.photos?.date === '2024-07-22' && i.photos.count === 3 && i.photos.path === '/photos?date=2024-07-22'))
  assert.ok(mixedTimeline.items.some(i => i.kind === 'note' && i.id === `note:${albumRkey}`))

  const timelineHtml = await (await fetch(`${WEB_URL}/`)).text()
  assert.match(timelineHtml, /mixed-timeline/)
  assert.match(timelineHtml, /Shared 3 photos/)
  assert.match(timelineHtml, /\/photos\?date=2024-07-22/)
  assert.doesNotMatch(timelineHtml, new RegExp(`href="/photos/${samplePhoto.rkey}"`))
  assert.match(timelineHtml, /周末装机两张随拍/)
  assert.match(timelineHtml, /2 images/)
  assert.doesNotMatch(timelineHtml, /<img[^>]+src="\/api\/blob\//i)

  const timelineMdRes = await fetch(`${WEB_URL}/`, { headers: { Accept: 'text/markdown' } })
  assert.equal(timelineMdRes.status, 200)
  assert.match(await timelineMdRes.text(), /- \[Shared 3 photos\]\(\/photos\?date=2024-07-22\)/)

  const photosDateRes = await fetch(`${WEB_URL}/api/photos?date=2024-07-22`)
  assert.equal(photosDateRes.status, 200)
  const photosDateJson = await photosDateRes.json() as { items: Array<{ rkey: string }>, total: number }
  assert.equal(photosDateJson.total, 3)
  assert.equal(photosDateJson.items.length, 3)

  const invalidPhotosDateRes = await fetch(`${WEB_URL}/api/photos?date=2024-02-31`)
  assert.equal(invalidPhotosDateRes.status, 400)

  const notesPageHtml = await (await fetch(`${WEB_URL}/notes`)).text()
  assert.match(notesPageHtml, /note-stream/)
  assert.match(notesPageHtml, /已编辑/)
  assert.match(notesPageHtml, /<img[^>]+src="\/api\/blob\//i)

  const noteDetailHtml = await (await fetch(`${WEB_URL}/notes/${singleRkey}`)).text()
  assert.match(noteDetailHtml, /comment-section/)

  const noteMdRes = await fetch(`${WEB_URL}/notes/${singleRkey}`, { headers: { Accept: 'text/markdown' } })
  assert.equal(noteMdRes.status, 200)
  assert.match(await noteMdRes.text(), /已编辑/)

  const notesFeedRes = await fetch(`${WEB_URL}/notes/feed.xml`)
  assert.equal(notesFeedRes.status, 200)
  assert.match(await notesFeedRes.text(), new RegExp(`/notes/${singleRkey}`))

  const updatedSitemap = await (await fetch(`${WEB_URL}/sitemap.xml`)).text()
  assert.match(updatedSitemap, new RegExp(`/notes/${singleRkey}`))

  const noteCommentCookie = `${BSKY_SESSION_COOKIE}=${signBskySession(testBskyViewer, AUTH_SESSION_SECRET)}`
  const noteCommentRes = await fetch(`${WEB_URL}/api/comments/bsky`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Cookie': noteCommentCookie },
    body: JSON.stringify({
      targetKey: `note:${singleRkey}`,
      text: 'Replying directly to a synced note!',
    }),
  })
  assert.equal(noteCommentRes.status, 201)
  console.log(`7. Telegram Bot Webhook -> Restate TelegramIngest + AlbumBuffer -> PDS (${pdsNotes.records.length} notes) -> PG18 -> Mixed Timeline / & /notes verified!`)

  // 8. Verify CDN-isolated /admin/** workspace + Dex OIDC PKCE Admin Auth + Web Photo Upload, Edit & Delete
  for (const publicPath of ['/', '/photos', `/photos/${samplePhoto.rkey}`]) {
    const publicHtml = await (await fetch(`${WEB_URL}${publicPath}`)).text()
    assert.doesNotMatch(publicHtml, /Sign in with id\.nokiy\.net|Upload photos|Confirm delete/)
  }

  const adminRootRedirect = await fetch(`${WEB_URL}/admin`, { redirect: 'manual' })
  assert.equal(adminRootRedirect.status, 302)
  assert.equal(new URL(adminRootRedirect.headers.get('location')!, WEB_URL).pathname, '/admin/photos')
  assert.equal(adminRootRedirect.headers.get('cache-control'), 'private, no-store')
  assert.equal(adminRootRedirect.headers.get('x-robots-tag'), 'noindex, nofollow')

  const robotsTxt = await (await fetch(`${WEB_URL}/robots.txt`)).text()
  assert.match(robotsTxt, /Disallow:\s*\/admin/)
  assert.doesNotMatch(updatedSitemap, /\/admin/)

  const unauthAdminUploadRes = await fetch(`${WEB_URL}/admin/photos/upload`)
  assert.equal(unauthAdminUploadRes.status, 200)
  assert.equal(unauthAdminUploadRes.headers.get('cache-control'), 'private, no-store')
  assert.equal(unauthAdminUploadRes.headers.get('x-robots-tag'), 'noindex, nofollow')
  const unauthAdminUploadHtml = await unauthAdminUploadRes.text()
  assert.match(unauthAdminUploadHtml, /\/api\/auth\/oidc\/login\?returnTo=%2Fadmin%2Fphotos%2Fupload/)
  assert.doesNotMatch(unauthAdminUploadHtml, /Drop photos here/)

  // Admin routes are excluded from Markdown negotiation even when Accept: text/markdown is sent
  const adminMarkdownBypass = await fetch(`${WEB_URL}/admin/photos/upload`, {
    headers: { Accept: 'text/markdown' },
  })
  assert.equal(adminMarkdownBypass.status, 200)
  assert.match(adminMarkdownBypass.headers.get('content-type')!, /text\/html/)

  const unauthAdminPhotosApi = await fetch(`${WEB_URL}/api/admin/photos`)
  assert.equal(unauthAdminPhotosApi.status, 401)
  assert.equal(unauthAdminPhotosApi.headers.get('cache-control'), 'private, no-store')

  const unauthAdminPhotoDetailApi = await fetch(`${WEB_URL}/api/admin/photos/${samplePhoto.rkey}`)
  assert.equal(unauthAdminPhotoDetailApi.status, 401)
  assert.equal(unauthAdminPhotoDetailApi.headers.get('cache-control'), 'private, no-store')

  const unauthAdminSession = await (await fetch(`${WEB_URL}/api/auth/admin/session`)).json() as AdminSessionResponse
  assert.deepEqual(unauthAdminSession, { enabled: true, authenticated: false, user: null })

  const unauthUpload = await fetch(`${WEB_URL}/api/photos/manage`, {
    method: 'POST',
    headers: { Origin: WEB_URL },
  })
  assert.equal(unauthUpload.status, 401)

  const unauthPatch = await fetch(`${WEB_URL}/api/photos/${samplePhoto.rkey}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'Origin': WEB_URL },
    body: JSON.stringify({ caption: 'unauthorized' }),
  })
  assert.equal(unauthPatch.status, 401)

  const unauthDelete = await fetch(`${WEB_URL}/api/photos/${samplePhoto.rkey}`, {
    method: 'DELETE',
    headers: { Origin: WEB_URL },
  })
  assert.equal(unauthDelete.status, 401)

  async function completeDexPasswordLogin(
    authorizeUrl: string,
    credentials: { login: string, password: string },
  ): Promise<{ status: number, callbackUrl?: URL, body?: string }> {
    const dexJar = createCookieJar()
    const webOrigin = new URL(WEB_URL).origin
    let currentUrl = new URL(authorizeUrl)
    let pageRes: Response | undefined

    for (let hop = 0; hop < 6; hop++) {
      const res = await fetch(currentUrl.toString(), {
        redirect: 'manual',
        headers: dexJar.header() ? { Cookie: dexJar.header() } : undefined,
      })
      dexJar.update(res)
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location')
        assert.ok(loc, `Dex authorize redirect missing Location at ${currentUrl}`)
        const nextUrl = new URL(loc, currentUrl)
        if (nextUrl.origin === webOrigin)
          return { status: res.status, callbackUrl: nextUrl }
        assert.equal(nextUrl.origin, OIDC_URL, `Unexpected redirect origin during Dex auth: ${nextUrl}`)
        currentUrl = nextUrl
        continue
      }
      pageRes = res
      break
    }

    assert.ok(pageRes && pageRes.status === 200, `Expected Dex 200 login page at ${currentUrl}, got ${pageRes?.status}`)
    const html = await pageRes.text()
    const formTags = html.match(/<form\b[^>]*>/gi) ?? []
    const postFormTag = formTags.find(tag => /\bmethod=["']?post["']?/i.test(tag)) ?? formTags[0]
    assert.ok(postFormTag, `Missing login <form> on Dex page at ${currentUrl}`)
    const actionMatch = postFormTag.match(/\baction=["']([^"']*)["']/i)
    const rawAction = actionMatch ? actionMatch[1]!.replace(/&amp;/g, '&') : ''
    const postUrl = rawAction ? new URL(rawAction, currentUrl) : currentUrl

    let postRes = await fetch(postUrl.toString(), {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(dexJar.header() ? { Cookie: dexJar.header() } : {}),
      },
      body: new URLSearchParams({
        login: credentials.login,
        password: credentials.password,
      }).toString(),
    })
    dexJar.update(postRes)

    if (postRes.status === 200 || postRes.status === 401)
      return { status: postRes.status, body: await postRes.text() }

    for (let hop = 0; hop < 6; hop++) {
      assert.ok(postRes.status >= 300 && postRes.status < 400, `Expected redirect after Dex POST, got ${postRes.status}`)
      const loc = postRes.headers.get('location')
      assert.ok(loc, `Missing Location on Dex redirect at hop ${hop}`)
      const nextUrl = new URL(loc, currentUrl)
      if (nextUrl.origin === webOrigin)
        return { status: postRes.status, callbackUrl: nextUrl }
      assert.equal(nextUrl.origin, OIDC_URL, `Unexpected redirect origin after Dex POST: ${nextUrl}`)
      currentUrl = nextUrl
      postRes = await fetch(currentUrl.toString(), {
        redirect: 'manual',
        headers: dexJar.header() ? { Cookie: dexJar.header() } : undefined,
      })
      dexJar.update(postRes)
    }

    throw new Error('Exceeded max redirects completing Dex password login')
  }

  // Verify wrong password is rejected by Dex itself
  const wrongPwJar = createCookieJar()
  const wrongPwLoginRes = await fetch(`${WEB_URL}/api/auth/oidc/login?returnTo=%2Fphotos`, { redirect: 'manual' })
  assert.equal(wrongPwLoginRes.status, 302)
  wrongPwJar.update(wrongPwLoginRes)
  const wrongPwAttempt = await completeDexPasswordLogin(wrongPwLoginRes.headers.get('location')!, {
    login: DEX_ADMIN_EMAIL,
    password: 'wrong-password',
  })
  assert.equal(wrongPwAttempt.status, 401)
  assert.equal(wrongPwAttempt.callbackUrl, undefined)

  // Verify unauthorized Dex user (guest@nokiy.net) is rejected fail-closed by allowlist
  const unauthorizedJar = createCookieJar()
  const badLoginRes = await fetch(`${WEB_URL}/api/auth/oidc/login?returnTo=%2Fphotos`, { redirect: 'manual' })
  assert.equal(badLoginRes.status, 302)
  unauthorizedJar.update(badLoginRes)
  const badAuthorizeUrl = new URL(badLoginRes.headers.get('location')!)
  assert.equal(badAuthorizeUrl.origin, OIDC_URL)
  const badIdpResult = await completeDexPasswordLogin(badAuthorizeUrl.toString(), {
    login: DEX_GUEST_EMAIL,
    password: DEX_DEV_PASSWORD,
  })
  const badCallbackUrl = badIdpResult.callbackUrl
  assert.ok(badCallbackUrl, 'Expected Dex callback redirect for guest@nokiy.net')
  assert.equal(badCallbackUrl.pathname, '/api/auth/oidc/callback')

  const badCallbackRes = await fetch(badCallbackUrl.toString(), {
    redirect: 'manual',
    headers: { Cookie: unauthorizedJar.header() },
  })
  assert.equal(badCallbackRes.status, 302)
  unauthorizedJar.update(badCallbackRes)
  const errorRedirectUrl = new URL(badCallbackRes.headers.get('location')!, WEB_URL)
  assert.equal(errorRedirectUrl.pathname, '/oauth/error')
  assert.equal(errorRedirectUrl.searchParams.get('error'), 'access_denied')
  assert.equal(errorRedirectUrl.searchParams.get('status'), '403')
  assert.equal(unauthorizedJar.has('nokiy_admin_session'), false)

  const rejectedSession = await (await fetch(`${WEB_URL}/api/auth/admin/session`, {
    headers: { Cookie: unauthorizedJar.header() },
  })).json() as AdminSessionResponse
  assert.deepEqual(rejectedSession, { enabled: true, authenticated: false, user: null })

  // Perform full Dex OIDC PKCE login flow targeting /admin/photos/upload
  const adminJar = createCookieJar()
  const loginRes = await fetch(`${WEB_URL}/api/auth/oidc/login?returnTo=%2Fadmin%2Fphotos%2Fupload`, { redirect: 'manual' })
  assert.equal(loginRes.status, 302)
  adminJar.update(loginRes)
  const authorizeUrl = new URL(loginRes.headers.get('location')!)
  assert.equal(authorizeUrl.origin, OIDC_URL)
  assert.equal(authorizeUrl.pathname, '/dex/auth')
  assert.equal(authorizeUrl.searchParams.get('response_type'), 'code')
  assert.equal(authorizeUrl.searchParams.get('code_challenge_method'), 'S256')
  assert.ok(authorizeUrl.searchParams.get('code_challenge'))
  assert.ok(authorizeUrl.searchParams.get('state'))
  assert.ok(authorizeUrl.searchParams.get('nonce'))

  const idpResult = await completeDexPasswordLogin(authorizeUrl.toString(), {
    login: DEX_ADMIN_EMAIL,
    password: DEX_DEV_PASSWORD,
  })
  const callbackUrl = idpResult.callbackUrl
  assert.ok(callbackUrl, 'Expected Dex callback redirect for nokiy@nokiy.net')
  assert.equal(callbackUrl.pathname, '/api/auth/oidc/callback')

  const callbackRes = await fetch(callbackUrl.toString(), {
    redirect: 'manual',
    headers: { Cookie: adminJar.header() },
  })
  assert.equal(callbackRes.status, 302)
  adminJar.update(callbackRes)
  assert.equal(new URL(callbackRes.headers.get('location')!, WEB_URL).pathname, '/admin/photos/upload')
  assert.equal(adminJar.has('nokiy_admin_session'), true)

  const authedSession = await (await fetch(`${WEB_URL}/api/auth/admin/session`, {
    headers: { Cookie: adminJar.header() },
  })).json() as AdminSessionResponse
  assert.equal(authedSession.enabled, true)
  assert.equal(authedSession.authenticated, true)
  assert.ok(authedSession.user?.sub)
  assert.equal(authedSession.user?.email, DEX_ADMIN_EMAIL)
  assert.equal(authedSession.user?.emailVerified, true)
  assert.equal(authedSession.user?.name, 'nokiy')

  const authedAdminUploadRes = await fetch(`${WEB_URL}/admin/photos/upload`, {
    headers: { Cookie: adminJar.header() },
  })
  assert.equal(authedAdminUploadRes.status, 200)
  assert.equal(authedAdminUploadRes.headers.get('cache-control'), 'private, no-store')
  assert.equal(authedAdminUploadRes.headers.get('x-robots-tag'), 'noindex, nofollow')
  assert.match(await authedAdminUploadRes.text(), /Drop photos here/)

  const authedAdminPhotosApi = await fetch(`${WEB_URL}/api/admin/photos`, {
    headers: { Cookie: adminJar.header() },
  })
  assert.equal(authedAdminPhotosApi.status, 200)
  assert.equal(authedAdminPhotosApi.headers.get('cache-control'), 'private, no-store')
  const adminPhotosBody = await authedAdminPhotosApi.json() as { total: number, items: PhotoItem[] }
  assert.equal(adminPhotosBody.total, 8)

  const authedAdminPhotoDetailApi = await fetch(`${WEB_URL}/api/admin/photos/${samplePhoto.rkey}`, {
    headers: { Cookie: adminJar.header() },
  })
  assert.equal(authedAdminPhotoDetailApi.status, 200)
  assert.equal(authedAdminPhotoDetailApi.headers.get('cache-control'), 'private, no-store')

  // Verify CSRF Origin enforcement on authenticated admin mutation
  const csrfRejectRes = await fetch(`${WEB_URL}/api/photos/manage`, {
    method: 'POST',
    headers: {
      Cookie: adminJar.header(),
      Origin: 'https://evil.example',
    },
  })
  assert.equal(csrfRejectRes.status, 403)

  // Upload a real JPEG with EXIF via POST /api/photos/manage -> internal-media (:9081) -> PDS -> Restate PhotoAdmin -> PG18
  const sampleJpeg = await sharp({
    create: {
      width: 120,
      height: 80,
      channels: 3,
      background: { r: 36, g: 112, b: 184 },
    },
  })
    .jpeg({ quality: 92 })
    .withExif({
      IFD0: {
        Make: 'Fujifilm',
        Model: 'X100V',
      },
      IFD2: {
        FNumber: '20/10',
        ExposureTime: '1/250',
        ISOSpeedRatings: '160',
        FocalLength: '23/1',
        LensModel: 'Fujinon 23mm F2',
        DateTimeOriginal: '2026:12:12 08:30:00',
      },
    })
    .toBuffer()

  const uploadForm = new FormData()
  uploadForm.append('file', new Blob([new Uint8Array(sampleJpeg)], { type: 'image/jpeg' }), 'compose-admin-test.jpg')
  uploadForm.append('caption', 'Compose Admin Upload Test')
  uploadForm.append('location', 'Kyoto, Japan')
  uploadForm.append('tags', 'compose-e2e,street')
  uploadForm.append('lang', 'en')

  const uploadRes = await fetch(`${WEB_URL}/api/photos/manage`, {
    method: 'POST',
    headers: {
      Cookie: adminJar.header(),
      Origin: WEB_URL,
    },
    body: uploadForm,
  })
  assert.equal(uploadRes.status, 201, `Photo upload failed: ${await uploadRes.clone().text()}`)
  const createdPhoto = await uploadRes.json() as PhotoItem
  assert.ok(createdPhoto.rkey)
  assert.ok(createdPhoto.imageCid)
  assert.ok(createdPhoto.originalCid)
  assert.equal(createdPhoto.caption, 'Compose Admin Upload Test')
  assert.equal(createdPhoto.location, 'Kyoto, Japan')
  assert.deepEqual(createdPhoto.tags, ['compose-e2e', 'street'])
  assert.equal(createdPhoto.exif.camera, 'Fujifilm X100V')
  assert.equal(createdPhoto.exif.lens, 'Fujinon 23mm F2')
  assert.equal(createdPhoto.exif.iso, 160)

  // Verify uploaded photo exists in BOTH real local PDS and PG18 + blobs serve HTTP 200
  const pdsCreatedRes = await fetch(
    `${PDS_URL}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(config.mainDid)}&collection=${encodeURIComponent(PHOTO_COLLECTION)}&rkey=${encodeURIComponent(createdPhoto.rkey)}`,
  )
  assert.equal(pdsCreatedRes.status, 200)
  const pdsCreated = await pdsCreatedRes.json() as { value: PhotoRecord }
  assert.equal(pdsCreated.value.schemaVersion, 2)
  assert.equal(pdsCreated.value.caption, 'Compose Admin Upload Test')
  assert.equal(pdsCreated.value.capture?.location?.name, 'Kyoto, Japan')
  assert.equal(pdsCreated.value.asset.display.ref.$link, createdPhoto.imageCid)
  assert.equal(pdsCreated.value.asset.original?.ref?.$link, createdPhoto.originalCid)
  assert.equal(pdsCreated.value.asset.original?.mimeType, 'image/jxl')

  const pgListAfterUpload = await (await fetch(`${WEB_URL}/api/photos?limit=50`)).json() as {
    total: number
    items: PhotoItem[]
  }
  assert.equal(pgListAfterUpload.total, 9)
  assert.ok(pgListAfterUpload.items.some(item => item.rkey === createdPhoto.rkey))

  const pgDetailRes = await fetch(`${WEB_URL}/api/photos/${encodeURIComponent(createdPhoto.rkey)}`)
  assert.equal(pgDetailRes.status, 200)
  const pgDetail = await pgDetailRes.json() as PhotoItem
  assert.equal(pgDetail.caption, 'Compose Admin Upload Test')

  const uploadedSsrRes = await fetch(`${WEB_URL}/photos/${encodeURIComponent(createdPhoto.rkey)}`)
  assert.equal(uploadedSsrRes.status, 200)
  const uploadedSsrHtml = await uploadedSsrRes.text()
  assert.match(uploadedSsrHtml, /Compose Admin Upload Test/)
  assert.match(uploadedSsrHtml, /Kyoto, Japan/)

  const adminPhotosPageRes = await fetch(`${WEB_URL}/admin/photos`, {
    headers: { Cookie: adminJar.header() },
  })
  assert.equal(adminPhotosPageRes.status, 200)
  assert.equal(adminPhotosPageRes.headers.get('cache-control'), 'private, no-store')
  assert.equal(adminPhotosPageRes.headers.get('x-robots-tag'), 'noindex, nofollow')
  assert.match(await adminPhotosPageRes.text(), /Compose Admin Upload Test/)

  const adminEditPageRes = await fetch(`${WEB_URL}/admin/photos/${encodeURIComponent(createdPhoto.rkey)}`, {
    headers: { Cookie: adminJar.header() },
  })
  assert.equal(adminEditPageRes.status, 200)
  assert.equal(adminEditPageRes.headers.get('cache-control'), 'private, no-store')
  assert.equal(adminEditPageRes.headers.get('x-robots-tag'), 'noindex, nofollow')
  const adminEditHtml = await adminEditPageRes.text()
  assert.match(adminEditHtml, /Compose Admin Upload Test/)
  assert.match(adminEditHtml, /Save changes/)

  const displayBlobRes = await fetch(`${WEB_URL}/api/blob/${createdPhoto.imageCid}`)
  assert.equal(displayBlobRes.status, 200)
  assert.equal(displayBlobRes.headers.get('content-type'), 'image/webp')

  const resizedUploadBlobRes = await fetch(`${WEB_URL}/api/blob/${createdPhoto.imageCid}?w=400`)
  assert.equal(resizedUploadBlobRes.status, 200)
  assert.equal(resizedUploadBlobRes.headers.get('content-type'), 'image/webp')

  const originalBlobRes = await fetch(`${WEB_URL}/api/blob/${createdPhoto.originalCid}?f=jxl`)
  assert.equal(originalBlobRes.status, 200)
  assert.equal(originalBlobRes.headers.get('content-type'), 'image/jxl')
  assert.equal(originalBlobRes.headers.get('vary'), null)
  assert.equal(isJxlBuffer(new Uint8Array(await originalBlobRes.arrayBuffer())), true)

  const uploadedAvifRes = await fetch(`${WEB_URL}/api/blob/${createdPhoto.originalCid}?w=1200&f=avif`)
  assert.equal(uploadedAvifRes.status, 200)
  assert.equal(uploadedAvifRes.headers.get('content-type'), 'image/avif')
  assert.equal(uploadedAvifRes.headers.get('x-media-cache'), 'MISS')
  const uploadedAvifHit = await fetch(`${WEB_URL}/api/blob/${createdPhoto.originalCid}?w=1200&f=avif`)
  assert.equal(uploadedAvifHit.status, 200)
  assert.equal(uploadedAvifHit.headers.get('x-media-cache'), 'HIT')

  // Edit photo metadata via PATCH /api/photos/<rkey> and verify blobs stay intact
  const patchRes = await fetch(`${WEB_URL}/api/photos/${encodeURIComponent(createdPhoto.rkey)}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Cookie': adminJar.header(),
      'Origin': WEB_URL,
    },
    body: JSON.stringify({
      caption: 'Compose Admin Edited Caption',
      location: 'Osaka, Japan',
      tags: ['edited-e2e', 'night'],
      camera: 'Leica M11',
      iso: 800,
    }),
  })
  assert.equal(patchRes.status, 200, `Photo patch failed: ${await patchRes.clone().text()}`)
  const editedPhoto = await patchRes.json() as PhotoItem
  assert.equal(editedPhoto.caption, 'Compose Admin Edited Caption')
  assert.equal(editedPhoto.location, 'Osaka, Japan')
  assert.deepEqual(editedPhoto.tags, ['edited-e2e', 'night'])
  assert.equal(editedPhoto.exif.camera, 'Leica M11')
  assert.equal(editedPhoto.exif.lens, 'Fujinon 23mm F2')
  assert.equal(editedPhoto.exif.iso, 800)
  assert.equal(editedPhoto.imageCid, createdPhoto.imageCid)
  assert.equal(editedPhoto.originalCid, createdPhoto.originalCid)

  const pdsEditedRes = await fetch(
    `${PDS_URL}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(config.mainDid)}&collection=${encodeURIComponent(PHOTO_COLLECTION)}&rkey=${encodeURIComponent(createdPhoto.rkey)}`,
  )
  assert.equal(pdsEditedRes.status, 200)
  const pdsEdited = await pdsEditedRes.json() as { value: PhotoRecord }
  assert.equal(pdsEdited.value.schemaVersion, 2)
  assert.equal(pdsEdited.value.caption, 'Compose Admin Edited Caption')
  assert.equal(pdsEdited.value.capture?.location?.name, 'Osaka, Japan')
  assert.deepEqual(pdsEdited.value.tags, ['edited-e2e', 'night'])
  assert.equal(pdsEdited.value.capture?.gear?.camera, 'Leica M11')
  assert.equal(pdsEdited.value.capture?.exposure?.iso, 800)
  assert.equal(pdsEdited.value.asset.display.ref.$link, createdPhoto.imageCid)
  assert.equal(pdsEdited.value.asset.original?.ref?.$link, createdPhoto.originalCid)

  const pgEdited = await (await fetch(`${WEB_URL}/api/photos/${encodeURIComponent(createdPhoto.rkey)}`)).json() as PhotoItem
  assert.equal(pgEdited.caption, 'Compose Admin Edited Caption')
  assert.equal(pgEdited.location, 'Osaka, Japan')
  assert.deepEqual(pgEdited.tags, ['edited-e2e', 'night'])
  assert.equal(pgEdited.exif.camera, 'Leica M11')
  assert.equal(pgEdited.exif.iso, 800)
  assert.equal(pgEdited.imageCid, createdPhoto.imageCid)
  assert.equal(pgEdited.originalCid, createdPhoto.originalCid)

  const editedSsrHtml = await (await fetch(`${WEB_URL}/photos/${encodeURIComponent(createdPhoto.rkey)}`)).text()
  assert.match(editedSsrHtml, /Compose Admin Edited Caption/)
  assert.match(editedSsrHtml, /Osaka, Japan/)
  assert.match(editedSsrHtml, /Leica M11/)

  // Delete uploaded test photo via DELETE /api/photos/<rkey> and verify removal in PDS + PG18
  const deleteRes = await fetch(`${WEB_URL}/api/photos/${encodeURIComponent(createdPhoto.rkey)}`, {
    method: 'DELETE',
    headers: {
      Cookie: adminJar.header(),
      Origin: WEB_URL,
    },
  })
  assert.equal(deleteRes.status, 200, `Photo delete failed: ${await deleteRes.clone().text()}`)
  assert.deepEqual(await deleteRes.json(), { ok: true, deleted: true, rkey: createdPhoto.rkey })

  const pdsAfterDeleteRes = await fetch(
    `${PDS_URL}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(config.mainDid)}&collection=${encodeURIComponent(PHOTO_COLLECTION)}&rkey=${encodeURIComponent(createdPhoto.rkey)}`,
  )
  assert.equal(pdsAfterDeleteRes.ok, false)

  const pdsListAfterDelete = await (await fetch(
    `${PDS_URL}/xrpc/com.atproto.repo.listRecords?repo=${encodeURIComponent(config.mainDid)}&collection=${encodeURIComponent(PHOTO_COLLECTION)}`,
  )).json() as { records: Array<{ uri: string }> }
  assert.equal(pdsListAfterDelete.records.some(r => r.uri.endsWith(`/${createdPhoto.rkey}`)), false)

  const pgDetailAfterDelete = await fetch(`${WEB_URL}/api/photos/${encodeURIComponent(createdPhoto.rkey)}`)
  assert.equal(pgDetailAfterDelete.status, 404)

  const ssrAfterDelete = await fetch(`${WEB_URL}/photos/${encodeURIComponent(createdPhoto.rkey)}`)
  assert.equal(ssrAfterDelete.status, 404)

  const pgListAfterDelete = await (await fetch(`${WEB_URL}/api/photos`)).json() as {
    total: number
    items: PhotoItem[]
  }
  assert.equal(pgListAfterDelete.total, 8)
  assert.equal(pgListAfterDelete.items.some(item => item.rkey === createdPhoto.rkey), false)

  // Logout and verify session cleared
  const adminLogoutRes = await fetch(`${WEB_URL}/api/auth/admin/logout`, {
    method: 'POST',
    headers: {
      Cookie: adminJar.header(),
      Origin: WEB_URL,
    },
  })
  assert.equal(adminLogoutRes.status, 200)
  assert.deepEqual(await adminLogoutRes.json(), { ok: true })
  adminJar.update(adminLogoutRes)

  const loggedOutSession = await (await fetch(`${WEB_URL}/api/auth/admin/session`, {
    headers: { Cookie: adminJar.header() },
  })).json() as AdminSessionResponse
  assert.deepEqual(loggedOutSession, { enabled: true, authenticated: false, user: null })

  const afterLogoutDelete = await fetch(`${WEB_URL}/api/photos/${samplePhoto.rkey}`, {
    method: 'DELETE',
    headers: {
      Cookie: adminJar.header(),
      Origin: WEB_URL,
    },
  })
  assert.equal(afterLogoutDelete.status, 401)
  console.log('8. Dex OIDC PKCE Admin Auth + Photo Upload/Edit/Delete (PDS + PG18 + Blobs) + Logout verified!')
  console.log('\nALL DOCKER COMPOSE E2E CHECKS PASSED!')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
