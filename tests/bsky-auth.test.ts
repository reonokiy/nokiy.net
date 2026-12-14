/* eslint test/no-import-node-test: off -- Use Node's built-in test runner. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  assertSafeAuthUrl,
  BSKY_OAUTH_SCOPE,
  buildOAuthClientIdentity,
  completeBskyOAuth,
  sealOAuthTx,
  signBskySession,
  startBskyOAuth,
  unsealOAuthTx,
  verifyBskySession,
} from '../server/infra/auth/bsky-oauth'
import { loadServerConfig } from '../server/infra/config'
import { createMemoryRepository } from '../server/infra/db/memory.repo'
import { createPdsReader } from '../server/infra/pds/client'
import { syncThreadCommentsOnce } from '../server/projections/comments.projector'
import { buildPostTargetKey, COMMENT_COLLECTION, CURRENT_PDS_SCHEMA_VERSION } from '../shared/atproto'

const TEST_SECRET = 'test-auth-session-secret-0123456789abcdef'

test('sealOAuthTx / unsealOAuthTx encrypts transaction state and rejects tampering or expiry', () => {
  const now = 1_700_000_000_000
  const tx = {
    state: 'state-token-123',
    codeVerifier: 'verifier-456',
    dpopPrivateJwk: { kty: 'EC', crv: 'P-256', x: 'a', y: 'b', d: 'c' },
    dpopPublicJwk: { kty: 'EC', crv: 'P-256', x: 'a', y: 'b' },
    clientId: 'https://nokiy.net/client-metadata.json',
    redirectUri: 'https://nokiy.net/oauth/callback',
    issuer: 'https://bsky.social',
    tokenEndpoint: 'https://bsky.social/oauth/token',
    returnTo: '/posts/home-network',
    exp: now + 60_000,
  }

  const sealed = sealOAuthTx(tx, TEST_SECRET)
  assert.ok(!sealed.includes('verifier-456'))

  const decoded = unsealOAuthTx(sealed, TEST_SECRET, now + 1000)
  assert.deepEqual(decoded, tx)

  // Tampering fails GCM auth tag check
  const tampered = `${sealed.slice(0, -2)}AA`
  assert.equal(unsealOAuthTx(tampered, TEST_SECRET, now + 1000), null)

  // Wrong secret fails
  assert.equal(unsealOAuthTx(sealed, 'different-secret', now + 1000), null)

  // Expired tx fails
  assert.equal(unsealOAuthTx(sealed, TEST_SECRET, now + 60_001), null)
})

test('signBskySession / verifyBskySession verifies HMAC signature and expiry', () => {
  const now = 1_700_000_000_000
  const token = signBskySession({
    did: 'did:plc:alice1234567890',
    handle: 'alice.bsky.social',
    displayName: 'Alice',
  }, TEST_SECRET, now)

  const verified = verifyBskySession(token, TEST_SECRET, now + 10_000)
  assert.deepEqual(verified, {
    did: 'did:plc:alice1234567890',
    handle: 'alice.bsky.social',
    displayName: 'Alice',
  })

  // Tampered payload rejected
  const [, mac] = token.split('.')
  const spoofPayload = Buffer.from(JSON.stringify({
    did: 'did:plc:mallory123456',
    handle: 'mallory.bsky.social',
    exp: now + 999_999,
  })).toString('base64url')
  assert.equal(verifyBskySession(`${spoofPayload}.${mac}`, TEST_SECRET, now + 1000), null)

  // Wrong secret rejected
  assert.equal(verifyBskySession(token, 'wrong-secret', now + 1000), null)

  // Expired session rejected (>30d)
  assert.equal(verifyBskySession(token, TEST_SECRET, now + 31 * 24 * 60 * 60 * 1000), null)
})

test('assertSafeAuthUrl blocks private/non-HTTPS hosts unless allowlisted', () => {
  const allow = new Set(['http://pds.local:3000'])
  assert.equal(assertSafeAuthUrl('https://bsky.social/oauth/par', allow).origin, 'https://bsky.social')
  assert.equal(assertSafeAuthUrl('http://pds.local:3000/.well-known/oauth-protected-resource', allow).origin, 'http://pds.local:3000')

  for (const blocked of [
    'http://bsky.social/oauth/par',
    'https://127.0.0.1/oauth/par',
    'https://localhost/oauth/par',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.5/oauth/par',
    'https://192.168.1.1/oauth/par',
    'https://[::1]/oauth/par',
    'https://metadata.google.internal/computeMetadata',
  ]) {
    assert.throws(() => assertSafeAuthUrl(blocked, allow), `Should block ${blocked}`)
  }
})

test('buildOAuthClientIdentity generates standard production metadata and RFC8252 loopback identity', () => {
  const prod = buildOAuthClientIdentity('https://nokiy.net', 'https://nokiy.net')
  assert.deepEqual(prod, {
    clientId: 'https://nokiy.net/client-metadata.json',
    redirectUri: 'https://nokiy.net/oauth/callback',
    secureCookies: true,
  })

  const loopback = buildOAuthClientIdentity('http://localhost:3000', 'https://nokiy.net')
  assert.equal(loopback.redirectUri, 'http://127.0.0.1:3000/oauth/callback')
  assert.equal(loopback.secureCookies, false)
  const parsed = new URL(loopback.clientId)
  assert.equal(parsed.origin, 'http://localhost')
  assert.equal(parsed.searchParams.get('redirect_uri'), 'http://127.0.0.1:3000/oauth/callback')
  assert.equal(parsed.searchParams.get('scope'), BSKY_OAUTH_SCOPE)
})

test('startBskyOAuth + completeBskyOAuth performs PAR, DPoP nonce retry, issuer authorization check, and handle verification', async () => {
  const aliceDid = 'did:plc:aliceverified123456'
  const bobDid = 'did:plc:bobrogue123456789'
  let parAttempts = 0
  let tokenAttempts = 0
  let tokenSub = aliceDid

  const mockHttp = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === `https://plc.directory/${encodeURIComponent(aliceDid)}`) {
      return new Response(JSON.stringify({
        id: aliceDid,
        alsoKnownAs: ['at://alice.example.com'],
        service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.alice.example' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url === `https://plc.directory/${encodeURIComponent(bobDid)}`) {
      return new Response(JSON.stringify({
        id: bobDid,
        alsoKnownAs: ['at://bob.example.com'],
        service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.other.example' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url === 'https://pds.alice.example/.well-known/oauth-protected-resource') {
      return new Response(JSON.stringify({
        authorization_servers: ['https://auth.alice.example'],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url === 'https://pds.other.example/.well-known/oauth-protected-resource') {
      return new Response(JSON.stringify({
        authorization_servers: ['https://auth.other.example'],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url === 'https://auth.alice.example/.well-known/oauth-authorization-server') {
      return new Response(JSON.stringify({
        issuer: 'https://auth.alice.example',
        authorization_endpoint: 'https://auth.alice.example/oauth/authorize',
        token_endpoint: 'https://auth.alice.example/oauth/token',
        pushed_authorization_request_endpoint: 'https://auth.alice.example/oauth/par',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url === 'https://auth.alice.example/oauth/par') {
      parAttempts++
      const headers = new Headers(init?.headers)
      const dpop = headers.get('DPoP') || ''
      assert.equal(dpop.split('.').length, 3, 'PAR request must carry an ES256 DPoP JWT')
      const bodyParams = new URLSearchParams(String(init?.body || ''))
      assert.equal(bodyParams.get('scope'), 'atproto')
      if (parAttempts === 1) {
        return new Response(JSON.stringify({ error: 'use_dpop_nonce' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json', 'DPoP-Nonce': 'nonce-par-1' },
        })
      }
      const dpopPayload = JSON.parse(Buffer.from(dpop.split('.')[1]!, 'base64url').toString('utf8')) as { nonce?: string }
      assert.equal(dpopPayload.nonce, 'nonce-par-1')
      return new Response(JSON.stringify({ request_uri: 'urn:ietf:params:oauth:request_uri:req-1' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (url === 'https://auth.alice.example/oauth/token') {
      tokenAttempts++
      const headers = new Headers(init?.headers)
      const dpop = headers.get('DPoP') || ''
      if (tokenAttempts === 1) {
        return new Response(JSON.stringify({ error: 'use_dpop_nonce' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json', 'DPoP-Nonce': 'nonce-tok-1' },
        })
      }
      const dpopPayload = JSON.parse(Buffer.from(dpop.split('.')[1]!, 'base64url').toString('utf8')) as { nonce?: string }
      assert.equal(dpopPayload.nonce, 'nonce-tok-1')
      return new Response(JSON.stringify({
        access_token: 'unused-atproto-identity-token',
        token_type: 'DPoP',
        sub: tokenSub,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url.includes('/xrpc/app.bsky.actor.getProfile')) {
      return new Response(JSON.stringify({
        did: aliceDid,
        handle: 'alice.example.com',
        displayName: 'Alice Example',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  const resolveTxtRecords = async (host: string): Promise<string[][]> => {
    if (host === '_atproto.alice.example.com')
      return [[`did=${aliceDid}`]]
    throw new Error('ENOTFOUND')
  }

  const config = loadServerConfig({
    SITE_ORIGIN: 'https://nokiy.net',
    PLC_DIRECTORY_URL: 'https://plc.directory',
    BSKY_APPVIEW_URL: 'https://public.api.bsky.app',
  })

  const started = await startBskyOAuth({
    handle: '@Alice.Example.com',
    returnTo: '/posts/home-network',
    requestOrigin: 'https://nokiy.net',
    config,
    deps: { http: mockHttp, resolveTxtRecords },
  })
  assert.equal(parAttempts, 2)
  assert.equal(started.secureCookies, true)
  const authUrl = new URL(started.authorizeUrl)
  assert.equal(authUrl.origin, 'https://auth.alice.example')
  assert.equal(authUrl.searchParams.get('request_uri'), 'urn:ietf:params:oauth:request_uri:req-1')

  // Reject wrong state
  await assert.rejects(() => completeBskyOAuth({
    code: 'code-1',
    state: 'wrong-state',
    iss: 'https://auth.alice.example',
    tx: started.tx,
    config,
    deps: { http: mockHttp, resolveTxtRecords },
  }), /Invalid OAuth callback state/)

  // Reject wrong issuer
  await assert.rejects(() => completeBskyOAuth({
    code: 'code-1',
    state: started.tx.state,
    iss: 'https://evil.example',
    tx: started.tx,
    config,
    deps: { http: mockHttp, resolveTxtRecords },
  }), /OAuth issuer mismatch/)

  // Happy path succeeds with verified handle + displayName
  const completed = await completeBskyOAuth({
    code: 'code-1',
    state: started.tx.state,
    iss: 'https://auth.alice.example',
    tx: started.tx,
    config,
    deps: { http: mockHttp, resolveTxtRecords },
  })
  assert.equal(tokenAttempts, 2)
  assert.equal(completed.returnTo, '/posts/home-network')
  assert.deepEqual(completed.session, {
    did: aliceDid,
    handle: 'alice.example.com',
    displayName: 'Alice Example',
  })

  // Rogue AS claiming a DID whose PDS delegates to a different AS MUST be rejected!
  tokenSub = bobDid
  tokenAttempts = 0
  await assert.rejects(() => completeBskyOAuth({
    code: 'code-2',
    state: started.tx.state,
    iss: 'https://auth.alice.example',
    tx: started.tx,
    config,
    deps: { http: mockHttp, resolveTxtRecords },
  }), /not authoritative/)
})

test('startBskyOAuth defaults to https://bsky.social entryway without login_hint when handle is blank', async () => {
  let sawLoginHint = false
  const mockHttp = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === 'https://bsky.social/.well-known/oauth-authorization-server') {
      return new Response(JSON.stringify({
        issuer: 'https://bsky.social',
        authorization_endpoint: 'https://bsky.social/oauth/authorize',
        token_endpoint: 'https://bsky.social/oauth/token',
        pushed_authorization_request_endpoint: 'https://bsky.social/oauth/par',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url === 'https://bsky.social/oauth/par') {
      const bodyParams = new URLSearchParams(String(init?.body || ''))
      sawLoginHint = bodyParams.has('login_hint')
      assert.equal(bodyParams.get('scope'), 'atproto')
      return new Response(JSON.stringify({ request_uri: 'urn:ietf:params:oauth:request_uri:bsky-default' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  const config = loadServerConfig({ SITE_ORIGIN: 'https://nokiy.net' })
  const started = await startBskyOAuth({
    handle: '',
    returnTo: '/posts/home-network',
    requestOrigin: 'https://nokiy.net',
    config,
    deps: { http: mockHttp },
  })
  assert.equal(sawLoginHint, false)
  assert.equal(started.tx.issuer, 'https://bsky.social')
  assert.match(started.authorizeUrl, /^https:\/\/bsky\.social\/oauth\/authorize\?/)
})

test('syncThreadCommentsOnce preserves Bluesky-authenticated guestbook comments and deduplicates by bskyRef.uri', async () => {
  const repo = createMemoryRepository()
  const targetKey = buildPostTargetKey('unified-comments')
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
            likeCount: 5,
            record: { text: 'root' },
            author: { did: 'did:plc:main', handle: 'nokiy.net' },
          },
          replies: [
            {
              $type: 'app.bsky.feed.defs#threadViewPost',
              post: {
                uri: 'at://did:plc:alice/app.bsky.feed.post/linked1',
                cid: 'bafylinked1',
                likeCount: 2,
                record: { text: 'Cross-posted reply', createdAt: '2026-12-11T10:00:00.000Z' },
                author: { did: 'did:plc:alice', handle: 'alice.bsky.social', displayName: 'Alice' },
              },
            },
            {
              $type: 'app.bsky.feed.defs#threadViewPost',
              post: {
                uri: 'at://did:plc:bob/app.bsky.feed.post/ext1',
                cid: 'bafyext1',
                likeCount: 1,
                record: { text: 'External Bluesky reply', createdAt: '2026-12-11T10:05:00.000Z' },
                author: { did: 'did:plc:bob', handle: 'bob.bsky.social', displayName: 'Bob' },
              },
            },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url.includes('listRecords') && url.includes(encodeURIComponent(COMMENT_COLLECTION))) {
      return new Response(JSON.stringify({
        records: [
          {
            uri: 'at://did:plc:guestbook/net.nokiy.comment/site-bsky-only',
            cid: 'bafyreisitebsky100000000000',
            value: {
              $type: COMMENT_COLLECTION,
              schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
              subject: { kind: 'post', key: 'unified-comments' },
              author: {
                kind: 'bsky',
                did: 'did:plc:carol123456',
                handle: 'carol.bsky.social',
                name: 'Carol',
              },
              text: 'Signed in with Bluesky, stored in our Guestbook PDS!',
              createdAt: '2026-12-11T10:02:00.000Z',
            },
          },
          {
            uri: 'at://did:plc:guestbook/net.nokiy.comment/site-bsky-linked',
            cid: 'bafyreisitebskylinked000000',
            value: {
              $type: COMMENT_COLLECTION,
              schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
              subject: { kind: 'post', key: 'unified-comments' },
              author: {
                kind: 'bsky',
                did: 'did:plc:alice',
                handle: 'alice.bsky.social',
                name: 'Alice',
                bskyRef: {
                  uri: 'at://did:plc:alice/app.bsky.feed.post/linked1',
                  cid: 'bafyreilinked10000000000000',
                },
              },
              text: 'Cross-posted reply',
              createdAt: '2026-12-11T10:00:00.000Z',
            },
          },
          {
            uri: 'at://did:plc:guestbook/net.nokiy.comment/anon1',
            cid: 'bafyreianon100000000000000',
            value: {
              $type: COMMENT_COLLECTION,
              schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
              subject: { kind: 'post', key: 'unified-comments' },
              author: {
                kind: 'anonymous',
                name: 'Anonymous',
              },
              text: 'Hello anonymously',
              createdAt: '2026-12-11T10:06:00.000Z',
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
  // 2 guestbook bsky comments + 1 non-duplicate AppView comment = 3 bsky, 1 anonymous
  assert.deepEqual(syncRes, { bskyCount: 3, anonymousCount: 1 })

  const thread = await repo.getThread(targetKey, 'nokiy.net')
  assert.equal(thread.replyCount, 4)
  const uris = thread.comments.map(c => c.uri)
  assert.ok(uris.includes('at://did:plc:guestbook/net.nokiy.comment/site-bsky-only'))
  assert.ok(uris.includes('at://did:plc:guestbook/net.nokiy.comment/site-bsky-linked'))
  assert.ok(uris.includes('at://did:plc:bob/app.bsky.feed.post/ext1'))
  assert.ok(!uris.includes('at://did:plc:alice/app.bsky.feed.post/linked1'), 'AppView duplicate referenced by bskyRef.uri must be deduplicated')

  const carol = thread.comments.find(c => c.uri.endsWith('/site-bsky-only'))
  assert.equal(carol?.source, 'bsky')
  assert.equal(carol?.authorDid, 'did:plc:carol123456')
  assert.equal(carol?.authorHandle, 'carol.bsky.social')
  assert.equal(carol?.authorUrl, 'https://bsky.app/profile/carol.bsky.social')
})
