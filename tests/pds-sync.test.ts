/* eslint test/no-import-node-test: off -- Use Node's built-in test runner. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { solveChallenge } from 'altcha-lib'
import { deriveKey as deriveShaKey } from 'altcha-lib/algorithms/sha'
import { loadServerConfig } from '../server/infra/config'
import { createMemoryRepository } from '../server/infra/db/memory.repo'
import { fetchBskyPostThread } from '../server/infra/pds/bsky-appview'
import { createPdsReader } from '../server/infra/pds/client'
import {
  createAltchaService,
  createSlidingWindowRateLimiter,
  hashEmailForAvatar,
  sanitizeExternalUrl,
  verifyBearerToken,
} from '../server/infra/security'
import { syncThreadCommentsOnce } from '../server/projections/comments.projector'
import { syncPhotosFromPds } from '../server/projections/photos.projector'
import { syncPostsFromPds } from '../server/projections/posts.projector'
import {
  buildCommentTree,
  buildPhotoTargetKey,
  buildPostTargetKey,
  COMMENT_COLLECTION,
  CURRENT_PDS_SCHEMA_VERSION,
  extractTextFacets,
  PHOTO_COLLECTION,
  POST_COLLECTION,
} from '../shared/atproto'

test('syncPostsFromPds renders Markdown with KaTeX/Pele Mermaid/TOC, skips unchanged CIDs, and prunes deletions', async () => {
  const repo = createMemoryRepository()
  let records = [
    {
      uri: 'at://did:plc:main/net.nokiy.post/home-network',
      cid: 'bafycidpost1000000000000',
      value: {
        $type: POST_COLLECTION,
        schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
        slug: 'home-network',
        title: '家庭内网方案',
        content: '## 拓扑\n\n公式 $a^2 + b^2 = c^2$\n\n```mermaid\ngraph LR\nA[光猫]-->B[主路由]\n```\n',
        meta: {
          lang: 'zh',
          kind: 'blog',
          tags: ['network', 'homelab'],
          hidden: false,
        },
        origin: { kind: 'pds' },
        syndication: {
          bsky: {
            uri: 'at://did:plc:main/app.bsky.feed.post/root1',
            cid: 'bafyreiroot100000000000000',
          },
        },
        publishedAt: '2026-05-20T00:00:00.000Z',
      },
    },
  ]

  const mockHttp = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('listRecords')) {
      return new Response(JSON.stringify({ records }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  const pdsReader = createPdsReader('http://pds.test', mockHttp)

  const first = await syncPostsFromPds({ pdsReader, repo, did: 'did:plc:main' })
  assert.deepEqual(first, { synced: 1, rendered: 1, deleted: 0 })

  const post = await repo.getPostBySlug('home-network')
  assert.ok(post)
  assert.equal(post.title, '家庭内网方案')
  assert.match(post.renderedHtml, /katex/)
  assert.match(post.renderedHtml, /<svg[^>]+pele-flowchart/)
  assert.deepEqual(post.toc?.map(t => t.text), ['拓扑'])

  // Re-sync with identical CID skips Markdown rendering
  const second = await syncPostsFromPds({ pdsReader, repo, did: 'did:plc:main' })
  assert.deepEqual(second, { synced: 1, rendered: 0, deleted: 0 })

  // Removing from PDS prunes from cache
  records = []
  const third = await syncPostsFromPds({ pdsReader, repo, did: 'did:plc:main' })
  assert.deepEqual(third, { synced: 0, rendered: 0, deleted: 1 })
  assert.equal(await repo.getPostBySlug('home-network'), null)
})

test('syncPhotosFromPds indexes EXIF, tags, and Bluesky thread link', async () => {
  const repo = createMemoryRepository()
  const mockHttp = (async () => {
    return new Response(JSON.stringify({
      records: [
        {
          uri: 'at://did:plc:main/net.nokiy.photo/3ldphoto1',
          cid: 'bafyreiphoto10000000000000',
          value: {
            $type: PHOTO_COLLECTION,
            schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
            caption: '京都傍晚',
            tags: ['kyoto', 'street'],
            asset: {
              display: { $type: 'blob', ref: { $link: 'bafkreidisplay1234567890123456' }, mimeType: 'image/webp', size: 512000 },
              original: { $type: 'blob', ref: { $link: 'bafkreioriginal12345678901234' }, mimeType: 'image/jpeg', size: 8500000 },
              dimensions: { width: 3000, height: 2000 },
            },
            capture: {
              takenAt: '2026-10-12T17:42:00.000Z',
              gear: { camera: 'Sony A7M4', lens: '35mm GM' },
              exposure: { aperture: '1.4', shutter: '1/500', iso: 100 },
              location: { name: 'Kyoto' },
            },
            syndication: {
              bsky: { uri: 'at://did:plc:main/app.bsky.feed.post/3ldphoto1', cid: 'bafyreibsky100000000000000' },
            },
            createdAt: '2026-10-12T18:00:00.000Z',
          },
        },
      ],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch

  const pdsReader = createPdsReader('http://pds.test', mockHttp)
  const result = await syncPhotosFromPds({ pdsReader, repo, did: 'did:plc:main' })
  assert.deepEqual(result, { synced: 1, deleted: 0 })

  const list = await repo.listPhotos({ tag: 'kyoto', camera: 'Sony A7M4' })
  assert.equal(list.total, 1)
  assert.equal(list.items[0]!.caption, '京都傍晚')
  assert.equal(list.facets.cameras[0]!.name, 'Sony A7M4')
  assert.equal(list.facets.tags.length, 2)

  const thread = await repo.getThread(buildPhotoTargetKey('3ldphoto1'), 'nokiy.net')
  assert.equal(thread.bskyPostUri, 'at://did:plc:main/app.bsky.feed.post/3ldphoto1')
  assert.equal(thread.bskyWebUrl, 'https://bsky.app/profile/nokiy.net/post/3ldphoto1')
})

test('syncThreadCommentsOnce merges Bluesky nested thread and anonymous guestbook comments', async () => {
  const repo = createMemoryRepository()
  const targetKey = buildPostTargetKey('home-network')
  await repo.ensureThread(targetKey, 'at://did:plc:main/app.bsky.feed.post/root1', 'bafyroot1')

  const mockHttp = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('getPostThread')) {
      return new Response(JSON.stringify({
        thread: {
          $type: 'app.bsky.feed.defs#threadViewPost',
          post: {
            uri: 'at://did:plc:main/app.bsky.feed.post/root1',
            cid: 'bafyroot1',
            likeCount: 12,
            record: { text: 'root' },
            author: { did: 'did:plc:main', handle: 'nokiy.net' },
          },
          replies: [
            {
              $type: 'app.bsky.feed.defs#threadViewPost',
              post: {
                uri: 'at://did:plc:alice/app.bsky.feed.post/r1',
                cid: 'bafyr1',
                likeCount: 3,
                record: { text: 'Great writeup!', createdAt: '2026-12-10T10:00:00.000Z' },
                author: { did: 'did:plc:alice', handle: 'alice.bsky.social', displayName: 'Alice' },
              },
              replies: [
                {
                  $type: 'app.bsky.feed.defs#threadViewPost',
                  post: {
                    uri: 'at://did:plc:bob/app.bsky.feed.post/r2',
                    cid: 'bafyr2',
                    likeCount: 1,
                    record: { text: 'Agreed!', createdAt: '2026-12-10T10:05:00.000Z' },
                    author: { did: 'did:plc:bob', handle: 'bob.bsky.social', displayName: 'Bob' },
                  },
                },
              ],
            },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url.includes('listRecords') && url.includes(encodeURIComponent(COMMENT_COLLECTION))) {
      return new Response(JSON.stringify({
        records: [
          {
            uri: 'at://did:plc:guestbook/net.nokiy.comment/g1',
            cid: 'bafyreig100000000000000000',
            value: {
              $type: COMMENT_COLLECTION,
              schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
              subject: { kind: 'post', key: 'home-network' },
              replyTo: 'at://did:plc:alice/app.bsky.feed.post/r1',
              author: {
                kind: 'anonymous',
                name: '路人甲',
              },
              text: '匿名回复一下 Alice',
              createdAt: '2026-12-10T10:10:00.000Z',
            },
          },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  const config = loadServerConfig({
    PDS_INTERNAL_URL: 'http://pds.test',
    BSKY_APPVIEW_URL: 'http://appview.test',
    GUESTBOOK_DID: 'did:plc:guestbook',
  })
  const pdsReader = createPdsReader('http://pds.test', mockHttp)

  const syncRes = await syncThreadCommentsOnce({
    config,
    pdsReader,
    repo,
    targetKey,
    http: mockHttp,
  })
  assert.deepEqual(syncRes, { bskyCount: 2, anonymousCount: 1 })

  const thread = await repo.getThread(targetKey, 'nokiy.net')
  assert.equal(thread.likeCount, 12)
  assert.equal(thread.replyCount, 3)
  assert.equal(thread.comments.length, 1)
  assert.equal(thread.comments[0]!.replies!.length, 2)

  const missing = await fetchBskyPostThread({
    appViewUrl: 'http://appview.test',
    postUri: 'at://did:plc:none/app.bsky.feed.post/missing',
    targetKey,
    http: (async () => new Response('missing', { status: 404 })) as typeof fetch,
  })
  assert.equal(missing.comments.length, 0)
})

test('ALTCHA v2 challenge creation, solving, verification, and replay protection', async () => {
  const altcha = createAltchaService({
    hmacSecret: 'test-hmac-secret-for-unit-test',
    maxCounter: 1500,
    ttlSeconds: 120,
  })

  const challenge = await altcha.createChallenge()
  assert.equal(challenge.parameters.algorithm, 'SHA-256')

  const solution = await solveChallenge({
    challenge,
    deriveKey: deriveShaKey,
  })
  assert.ok(solution)

  const encoded = Buffer.from(JSON.stringify({ challenge, solution })).toString('base64')
  const first = await altcha.verifyPayload(encoded)
  assert.equal(first.verified, true)

  const replay = await altcha.verifyPayload(encoded)
  assert.equal(replay.verified, false)
})

test('security helpers, config aliases, and facet/tree utilities', () => {
  const limiter = createSlidingWindowRateLimiter({ maxRequests: 2, windowMs: 1000 })
  assert.equal(limiter.check('1.2.3.4', 1000).allowed, true)
  assert.equal(limiter.check('1.2.3.4', 1100).allowed, true)
  assert.equal(limiter.check('1.2.3.4', 1200).allowed, false)
  assert.equal(limiter.check('1.2.3.4', 2100).allowed, true)

  assert.equal(sanitizeExternalUrl('https://nokiy.net/posts'), 'https://nokiy.net/posts')
  assert.equal(sanitizeExternalUrl('javascript:alert(1)'), undefined)
  assert.ok(hashEmailForAvatar('Test@Example.com'))
  assert.equal(verifyBearerToken('Bearer secret123', 'secret123'), true)
  assert.equal(verifyBearerToken('Bearer wrong', 'secret123'), false)

  const cfg = loadServerConfig({
    MAIN_DID: 'did:plc:alias',
    BSKY_HANDLE: 'alias.nokiy.net',
    POLL_INTERVAL_MINUTES: '7',
    OUTLINE_COLLECTION_ID: 'blog-123',
  })
  assert.equal(cfg.mainDid, 'did:plc:alias')
  assert.equal(cfg.bskyHandle, 'alias.nokiy.net')
  assert.equal(cfg.pollIntervalMinutes, 7)
  assert.equal(cfg.outlineCollection, 'blog-123')

  const facets = extractTextFacets('看看 https://nokiy.net #photography')
  assert.equal(facets.length, 2)

  const tree = buildCommentTree([
    { uri: 'at://a/c/1', cid: 'c1', targetKey: 'post:x', source: 'anonymous', authorName: 'A', text: '1', likeCount: 0, createdAt: '2026-01-01T00:00:00Z' },
    { uri: 'at://a/c/2', cid: 'c2', targetKey: 'post:x', parentUri: 'at://a/c/1', source: 'anonymous', authorName: 'B', text: '2', likeCount: 0, createdAt: '2026-01-01T00:01:00Z' },
  ])
  assert.equal(tree.length, 1)
  assert.equal(tree[0]!.replies!.length, 1)
})
