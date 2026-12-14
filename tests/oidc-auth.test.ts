/* eslint test/no-import-node-test: off -- Use Node's built-in test runner. */
import type { KeyObject } from 'node:crypto'
import type { ServerConfig } from '../server/infra/config'
import assert from 'node:assert/strict'
import { createHash, createHmac, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { IncomingMessage, ServerResponse } from 'node:http'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { createEvent } from 'h3'
import {
  ADMIN_SESSION_COOKIE,
  assertSameOriginCsrf,
  clearAdminSession,
  clearOidcDiscoveryCache,
  completeOidcCallback,
  isAllowedAdminUser,
  isOidcConfigured,
  isSecureOidcCookie,
  OIDC_TX_COOKIE,
  OidcAuthError,
  readAdminSession,
  requireAdminSession,
  sealOidcTx,
  setAdminSessionCookie,
  signAdminSession,
  startOidcLogin,
  unsealOidcTx,
  verifyAdminSession,
  verifyOidcIdToken,
} from '../server/infra/auth/oidc'
import { loadServerConfig } from '../server/infra/config'

const TEST_SECRET = 'test-oidc-session-secret-0123456789abcdef'
const TEST_ISSUER = 'https://id.nokiy.net'
const TEST_CLIENT_ID = 'nokiy-net-web'
const TEST_SUBJECT = '5502b5d2-dba7-47a6-996d-96547d9d8d4c'

function makeTestConfig(overrides: Record<string, string | undefined> = {}): ServerConfig {
  return loadServerConfig({
    SITE_ORIGIN: 'https://nokiy.net',
    AUTH_SESSION_SECRET: TEST_SECRET,
    OIDC_ISSUER: TEST_ISSUER,
    OIDC_CLIENT_ID: TEST_CLIENT_ID,
    OIDC_CLIENT_SECRET: 'test-client-secret',
    OIDC_ALLOWED_SUBJECTS: TEST_SUBJECT,
    ...overrides,
  })
}

function createSignedJwt(params: {
  header: Record<string, unknown>
  payload: Record<string, unknown>
  alg: 'RS256' | 'PS256' | 'ES256' | 'ES384' | 'EdDSA' | 'none' | 'HS256'
  privateKey?: KeyObject
  hmacSecret?: string
}): string {
  const encodedHeader = Buffer.from(JSON.stringify(params.header), 'utf8').toString('base64url')
  const encodedPayload = Buffer.from(JSON.stringify(params.payload), 'utf8').toString('base64url')
  const signingInput = `${encodedHeader}.${encodedPayload}`

  if (params.alg === 'none')
    return `${signingInput}.`
  if (params.alg === 'HS256') {
    const mac = createHmac('sha256', params.hmacSecret || 'hs-secret').update(signingInput).digest('base64url')
    return `${signingInput}.${mac}`
  }

  const inputBuf = Buffer.from(signingInput, 'utf8')
  let sig: Buffer
  if (params.alg === 'RS256') {
    sig = sign('sha256', inputBuf, params.privateKey!)
  }
  else if (params.alg === 'PS256') {
    sig = sign('sha256', inputBuf, {
      key: params.privateKey!,
      padding: 6, // RSA_PKCS1_PSS_PADDING
      saltLength: -1, // RSA_PSS_SALTLEN_DIGEST
    })
  }
  else if (params.alg === 'ES256') {
    sig = sign('sha256', inputBuf, { key: params.privateKey!, dsaEncoding: 'ieee-p1363' })
  }
  else if (params.alg === 'ES384') {
    sig = sign('sha384', inputBuf, { key: params.privateKey!, dsaEncoding: 'ieee-p1363' })
  }
  else {
    sig = sign(null, inputBuf, params.privateKey!)
  }

  return `${signingInput}.${sig.toString('base64url')}`
}

function createMockH3Event(options: {
  method?: string
  url?: string
  headers?: Record<string, string>
} = {}) {
  const req = new IncomingMessage(null as never)
  req.method = options.method || 'GET'
  req.url = options.url || '/api/photos/manage'
  req.headers = {
    host: 'nokiy.net',
    ...(options.headers ?? {}),
  }
  const res = new ServerResponse(req)
  return { event: createEvent(req, res), res }
}

test('loadServerConfig parses OIDC fields, trims trailing slashes, and defaults internalAdminPort', () => {
  const cfg = loadServerConfig({
    OIDC_ISSUER: 'https://id.nokiy.net///',
    OIDC_INTERNAL_URL: 'http://mock-oidc:3004/',
    OIDC_CLIENT_ID: ' client-1 ',
    OIDC_CLIENT_SECRET: ' secret-1 ',
    OIDC_REDIRECT_URI: 'https://nokiy.net/api/auth/oidc/callback',
    OIDC_ALLOWED_SUBJECTS: ' sub-a , sub-b ,, ',
    OIDC_ALLOWED_EMAILS: ' Admin@Nokiy.net , OTHER@Example.com ',
    SYNC_INTERNAL_URL: 'http://nokiy-net-sync:9081/',
  })

  assert.equal(cfg.oidcIssuer, 'https://id.nokiy.net')
  assert.equal(cfg.oidcInternalUrl, 'http://mock-oidc:3004')
  assert.equal(cfg.oidcClientId, 'client-1')
  assert.equal(cfg.oidcClientSecret, 'secret-1')
  assert.equal(cfg.oidcRedirectUri, 'https://nokiy.net/api/auth/oidc/callback')
  assert.deepEqual(cfg.oidcAllowedSubjects, ['sub-a', 'sub-b'])
  assert.deepEqual(cfg.oidcAllowedEmails, ['admin@nokiy.net', 'other@example.com'])
  assert.equal(cfg.internalAdminPort, 9081)
  assert.equal(cfg.syncInternalUrl, 'http://nokiy-net-sync:9081')

  const customPort = loadServerConfig({ INTERNAL_ADMIN_PORT: '9999' })
  assert.equal(customPort.internalAdminPort, 9999)
})

test('sealOidcTx / unsealOidcTx encrypts transaction cookie and rejects tampering or expiry', () => {
  const now = 1_750_000_000_000
  const tx = {
    state: 'oidc-state-abc',
    nonce: 'oidc-nonce-xyz',
    codeVerifier: 'secret-code-verifier-value',
    redirectUri: 'https://nokiy.net/api/auth/oidc/callback',
    issuer: TEST_ISSUER,
    returnTo: '/photos/dsc00069',
    exp: now + 60_000,
  }

  const sealed = sealOidcTx(tx, TEST_SECRET)
  assert.ok(!sealed.includes('secret-code-verifier-value'))
  assert.deepEqual(unsealOidcTx(sealed, TEST_SECRET, now + 1_000), tx)

  // Tampering fails GCM auth tag check (flip last byte of decoded token)
  const rawBuf = Buffer.from(sealed, 'base64url')
  rawBuf[rawBuf.byteLength - 1] ^= 0xFF
  const tampered = rawBuf.toString('base64url')
  assert.equal(unsealOidcTx(tampered, TEST_SECRET, now + 1_000), null)

  // Wrong secret fails
  assert.equal(unsealOidcTx(sealed, 'wrong-secret', now + 1_000), null)

  // Expired tx fails
  assert.equal(unsealOidcTx(sealed, TEST_SECRET, now + 60_001), null)
})

test('signAdminSession / verifyAdminSession validates HMAC signature, expiry, and claims', () => {
  const now = 1_750_000_000_000
  const token = signAdminSession({
    sub: TEST_SUBJECT,
    email: 'nokiy@nokiy.net',
    emailVerified: true,
    name: 'Nokiy',
    preferredUsername: 'nokiy',
  }, TEST_SECRET, now)

  const verified = verifyAdminSession(token, TEST_SECRET, now + 10_000)
  assert.deepEqual(verified, {
    sub: TEST_SUBJECT,
    email: 'nokiy@nokiy.net',
    emailVerified: true,
    name: 'Nokiy',
    preferredUsername: 'nokiy',
  })

  // Tampered payload rejected
  const [, mac] = token.split('.')
  const forgedPayload = Buffer.from(JSON.stringify({
    sub: 'attacker-sub',
    email: 'nokiy@nokiy.net',
    emailVerified: true,
    exp: now + 999_999,
  })).toString('base64url')
  assert.equal(verifyAdminSession(`${forgedPayload}.${mac}`, TEST_SECRET, now + 1_000), null)

  // Wrong secret rejected
  assert.equal(verifyAdminSession(token, 'wrong-secret', now + 1_000), null)

  // Expired session rejected (>7d)
  assert.equal(verifyAdminSession(token, TEST_SECRET, now + 8 * 24 * 60 * 60 * 1000), null)
})

test('verifyOidcIdToken verifies RS256, PS256, ES256, ES384, and EdDSA via JWKS and handles key rotation', async () => {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const ec256 = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const ec384 = generateKeyPairSync('ec', { namedCurve: 'P-384' })
  const ed = generateKeyPairSync('ed25519')

  const initialKeys = [
    { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'rsa-1', use: 'sig' },
    { ...ec256.publicKey.export({ format: 'jwk' }), kid: 'ec256-1', use: 'sig', alg: 'ES256' },
    { ...ec384.publicKey.export({ format: 'jwk' }), kid: 'ec384-1', use: 'sig', alg: 'ES384' },
  ]
  const rotatedKeys = [
    ...initialKeys,
    { ...ed.publicKey.export({ format: 'jwk' }), kid: 'ed-rotated', use: 'sig', alg: 'EdDSA' },
  ]

  let jwksFetches = 0
  const mockHttp = (async (input: RequestInfo | URL) => {
    assert.equal(String(input), `${TEST_ISSUER}/.well-known/jwks.json`)
    jwksFetches++
    const keys = jwksFetches === 1 ? initialKeys : rotatedKeys
    return new Response(JSON.stringify({ keys }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch

  const nowMs = 1_750_000_000_000
  const nowSec = Math.floor(nowMs / 1000)
  const basePayload = {
    iss: TEST_ISSUER,
    aud: TEST_CLIENT_ID,
    sub: TEST_SUBJECT,
    nonce: 'nonce-123',
    iat: nowSec,
    exp: nowSec + 300,
    nbf: nowSec - 10,
  }

  for (const [alg, kid, privateKey] of [
    ['RS256', 'rsa-1', rsa.privateKey],
    ['PS256', 'rsa-1', rsa.privateKey],
    ['ES256', 'ec256-1', ec256.privateKey],
    ['ES384', 'ec384-1', ec384.privateKey],
  ] as const) {
    const jwt = createSignedJwt({
      header: { alg, typ: 'JWT', kid },
      payload: basePayload,
      alg,
      privateKey,
    })
    const claims = await verifyOidcIdToken({
      idToken: jwt,
      expectedIssuer: TEST_ISSUER,
      expectedClientId: TEST_CLIENT_ID,
      expectedNonce: 'nonce-123',
      jwksUri: `${TEST_ISSUER}/.well-known/jwks.json`,
      http: mockHttp,
      now: nowMs,
    })
    assert.equal(claims.sub, TEST_SUBJECT)
  }
  assert.equal(jwksFetches, 1, 'JWKS response should be cached across verifications')

  // Unknown kid triggers a single JWKS refresh and succeeds with rotated EdDSA key
  const edJwt = createSignedJwt({
    header: { alg: 'EdDSA', typ: 'JWT', kid: 'ed-rotated' },
    payload: basePayload,
    alg: 'EdDSA',
    privateKey: ed.privateKey,
  })
  const edClaims = await verifyOidcIdToken({
    idToken: edJwt,
    expectedIssuer: TEST_ISSUER,
    expectedClientId: TEST_CLIENT_ID,
    expectedNonce: 'nonce-123',
    jwksUri: `${TEST_ISSUER}/.well-known/jwks.json`,
    http: mockHttp,
    now: nowMs,
  })
  assert.equal(edClaims.sub, TEST_SUBJECT)
  assert.equal(jwksFetches, 2)

  // Skew tolerance: within 30s passes, past 30s rejects
  const slightlyExpired = createSignedJwt({
    header: { alg: 'ES256', typ: 'JWT', kid: 'ec256-1' },
    payload: { ...basePayload, exp: nowSec - 10 },
    alg: 'ES256',
    privateKey: ec256.privateKey,
  })
  await verifyOidcIdToken({
    idToken: slightlyExpired,
    expectedIssuer: TEST_ISSUER,
    expectedClientId: TEST_CLIENT_ID,
    expectedNonce: 'nonce-123',
    jwksUri: `${TEST_ISSUER}/.well-known/jwks.json`,
    http: mockHttp,
    now: nowMs,
  })
})

test('verifyOidcIdToken rejects alg:none, HS256, invalid signatures, wrong iss/aud/nonce, and expired/not-active claims', async () => {
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const otherEc = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const mockHttp = (async () => new Response(JSON.stringify({
    keys: [{ ...ec.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'ES256' }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch

  const nowMs = 1_750_000_000_000
  const nowSec = Math.floor(nowMs / 1000)
  const validPayload = {
    iss: TEST_ISSUER,
    aud: TEST_CLIENT_ID,
    sub: TEST_SUBJECT,
    nonce: 'nonce-expected',
    exp: nowSec + 300,
  }

  // alg: none rejected
  const noneJwt = createSignedJwt({
    header: { alg: 'none', typ: 'JWT' },
    payload: validPayload,
    alg: 'none',
  })
  await assert.rejects(() => verifyOidcIdToken({
    idToken: noneJwt,
    expectedIssuer: TEST_ISSUER,
    expectedClientId: TEST_CLIENT_ID,
    expectedNonce: 'nonce-expected',
    jwksUri: `${TEST_ISSUER}/.well-known/jwks.json`,
    http: mockHttp,
    now: nowMs,
  }), /Unsupported ID token algorithm/)

  // alg: HS256 rejected
  const hsJwt = createSignedJwt({
    header: { alg: 'HS256', typ: 'JWT' },
    payload: validPayload,
    alg: 'HS256',
  })
  await assert.rejects(() => verifyOidcIdToken({
    idToken: hsJwt,
    expectedIssuer: TEST_ISSUER,
    expectedClientId: TEST_CLIENT_ID,
    expectedNonce: 'nonce-expected',
    jwksUri: `${TEST_ISSUER}/.well-known/jwks.json`,
    http: mockHttp,
    now: nowMs,
  }), /Unsupported ID token algorithm/)

  // Wrong signing key rejected
  const wrongKeyJwt = createSignedJwt({
    header: { alg: 'ES256', typ: 'JWT', kid: 'k1' },
    payload: validPayload,
    alg: 'ES256',
    privateKey: otherEc.privateKey,
  })
  await assert.rejects(() => verifyOidcIdToken({
    idToken: wrongKeyJwt,
    expectedIssuer: TEST_ISSUER,
    expectedClientId: TEST_CLIENT_ID,
    expectedNonce: 'nonce-expected',
    jwksUri: `${TEST_ISSUER}/.well-known/jwks.json`,
    http: mockHttp,
    now: nowMs,
  }), /signature verification failed/)

  // Wrong iss, aud, nonce, expired, future nbf all rejected
  const badCases: Array<[Record<string, unknown>, RegExp]> = [
    [{ ...validPayload, iss: 'https://evil.example' }, /issuer mismatch/],
    [{ ...validPayload, aud: 'other-client' }, /audience mismatch/],
    [{ ...validPayload, nonce: 'wrong-nonce' }, /nonce mismatch/],
    [{ ...validPayload, exp: nowSec - 31 }, /expired/],
    [{ ...validPayload, nbf: nowSec + 31 }, /not valid yet/],
  ]

  for (const [payload, errPattern] of badCases) {
    const token = createSignedJwt({
      header: { alg: 'ES256', typ: 'JWT', kid: 'k1' },
      payload,
      alg: 'ES256',
      privateKey: ec.privateKey,
    })
    await assert.rejects(() => verifyOidcIdToken({
      idToken: token,
      expectedIssuer: TEST_ISSUER,
      expectedClientId: TEST_CLIENT_ID,
      expectedNonce: 'nonce-expected',
      jwksUri: `${TEST_ISSUER}/.well-known/jwks.json`,
      http: mockHttp,
      now: nowMs,
    }), errPattern)
  }
})

test('startOidcLogin + completeOidcCallback enforces PKCE, internal URL routing, userinfo sub match, and fail-closed allowlist', async () => {
  clearOidcDiscoveryCache()
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  let discoveryCalls = 0
  let currentSub = TEST_SUBJECT
  let currentEmail = 'Nokiy@Nokiy.net'
  let currentEmailVerified: boolean | undefined = true
  let userinfoSubOverride: string | undefined

  let expectedNonce = ''
  const requests: string[] = []
  const mockHttp = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    requests.push(url)

    if (url === 'http://mock-oidc:3004/.well-known/openid-configuration') {
      discoveryCalls++
      return new Response(JSON.stringify({
        issuer: 'http://127.0.0.1:3004',
        authorization_endpoint: 'http://127.0.0.1:3004/authorize',
        token_endpoint: 'http://127.0.0.1:3004/api/oidc/token',
        userinfo_endpoint: 'http://127.0.0.1:3004/api/oidc/userinfo',
        jwks_uri: 'http://127.0.0.1:3004/.well-known/jwks.json',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }

    if (url === 'http://mock-oidc:3004/.well-known/jwks.json') {
      return new Response(JSON.stringify({
        keys: [{ ...ec.publicKey.export({ format: 'jwk' }), kid: 'mock-1', use: 'sig', alg: 'ES256' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }

    if (url === 'http://mock-oidc:3004/api/oidc/token') {
      const form = new URLSearchParams(String(init?.body || ''))
      assert.equal(form.get('grant_type'), 'authorization_code')
      assert.equal(form.get('client_id'), TEST_CLIENT_ID)
      assert.equal(form.get('client_secret'), 'test-client-secret')
      const verifier = form.get('code_verifier') || ''
      const expectedChallenge = createHash('sha256').update(verifier).digest('base64url')
      assert.ok(expectedChallenge.length > 20)

      const nowSec = Math.floor(Date.now() / 1000)
      const idToken = createSignedJwt({
        header: { alg: 'ES256', typ: 'JWT', kid: 'mock-1' },
        payload: {
          iss: 'http://127.0.0.1:3004',
          aud: TEST_CLIENT_ID,
          sub: currentSub,
          nonce: expectedNonce,
          email: currentEmail,
          ...(currentEmailVerified !== undefined ? { email_verified: currentEmailVerified } : {}),
          iat: nowSec,
          exp: nowSec + 300,
        },
        alg: 'ES256',
        privateKey: ec.privateKey,
      })
      return new Response(JSON.stringify({
        access_token: 'access-tok-1',
        token_type: 'Bearer',
        id_token: idToken,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }

    if (url === 'http://mock-oidc:3004/api/oidc/userinfo') {
      return new Response(JSON.stringify({
        sub: userinfoSubOverride ?? currentSub,
        name: 'Nokiy',
        preferred_username: 'nokiy',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }

    return new Response('not found', { status: 404 })
  }) as typeof fetch

  const config = makeTestConfig({
    SITE_ORIGIN: 'http://localhost:3000',
    OIDC_ISSUER: 'http://127.0.0.1:3004',
    OIDC_INTERNAL_URL: 'http://mock-oidc:3004',
    OIDC_REDIRECT_URI: 'http://127.0.0.1:3000/api/auth/oidc/callback',
  })

  const started = await startOidcLogin({
    returnTo: '/photos?tag=japan',
    requestOrigin: 'http://127.0.0.1:3000',
    config,
    deps: { http: mockHttp },
  })
  expectedNonce = started.tx.nonce
  assert.equal(started.secureCookies, false)

  const authUrl = new URL(started.authorizeUrl)
  assert.equal(authUrl.origin, 'http://127.0.0.1:3004', 'Browser redirect must go to public oidcIssuer origin')
  assert.equal(authUrl.searchParams.get('response_type'), 'code')
  assert.equal(authUrl.searchParams.get('scope'), 'openid profile email')
  assert.equal(authUrl.searchParams.get('client_id'), TEST_CLIENT_ID)
  assert.equal(authUrl.searchParams.get('redirect_uri'), 'http://127.0.0.1:3000/api/auth/oidc/callback')
  assert.equal(authUrl.searchParams.get('state'), started.tx.state)
  assert.equal(authUrl.searchParams.get('nonce'), started.tx.nonce)
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(
    authUrl.searchParams.get('code_challenge'),
    createHash('sha256').update(started.tx.codeVerifier).digest('base64url'),
  )

  const completed = await completeOidcCallback({
    code: 'code-1',
    state: started.tx.state,
    tx: started.tx,
    config,
    deps: { http: mockHttp },
  })
  assert.equal(completed.returnTo, '/photos?tag=japan')
  assert.equal(completed.user.sub, TEST_SUBJECT)
  assert.equal(completed.user.name, 'Nokiy')
  assert.equal(discoveryCalls, 1, 'Discovery should be cached across login and callback')
  assert.ok(requests.every(u => u.startsWith('http://mock-oidc:3004/')), 'All server calls must route via oidcInternalUrl')

  // Reject wrong state
  await assert.rejects(() => completeOidcCallback({
    code: 'code-1',
    state: 'tampered-state',
    tx: started.tx,
    config,
    deps: { http: mockHttp },
  }), /Invalid OIDC callback state/)

  // Reject userinfo subject mismatch
  userinfoSubOverride = 'different-subject'
  await assert.rejects(() => completeOidcCallback({
    code: 'code-1',
    state: started.tx.state,
    tx: started.tx,
    config,
    deps: { http: mockHttp },
  }), /userinfo subject mismatch/)
  userinfoSubOverride = undefined

  // Reject unauthorized subject / unverified email with OidcAuthError 403
  currentSub = 'rogue-subject'
  currentEmail = 'Nokiy@Nokiy.net'
  currentEmailVerified = false
  const emailOnlyConfig = makeTestConfig({
    SITE_ORIGIN: 'http://localhost:3000',
    OIDC_ISSUER: 'http://127.0.0.1:3004',
    OIDC_INTERNAL_URL: 'http://mock-oidc:3004',
    OIDC_ALLOWED_SUBJECTS: '',
    OIDC_ALLOWED_EMAILS: 'nokiy@nokiy.net',
  })
  await assert.rejects(
    () => completeOidcCallback({
      code: 'code-1',
      state: started.tx.state,
      tx: started.tx,
      config: emailOnlyConfig,
      deps: { http: mockHttp },
    }),
    err => err instanceof OidcAuthError && err.statusCode === 403 && err.code === 'access_denied',
  )
})

test('isAllowedAdminUser fails closed on empty allowlists and unverified emails', () => {
  const emptyAllowlist = makeTestConfig({
    OIDC_ALLOWED_SUBJECTS: '',
    OIDC_ALLOWED_EMAILS: '',
  })
  assert.equal(isAllowedAdminUser({
    sub: TEST_SUBJECT,
    email: 'nokiy@nokiy.net',
    emailVerified: true,
  }, emptyAllowlist), false)

  const emailAllowlist = makeTestConfig({
    OIDC_ALLOWED_SUBJECTS: '',
    OIDC_ALLOWED_EMAILS: 'Nokiy@Nokiy.net',
  })
  assert.equal(isAllowedAdminUser({
    sub: 'any-sub',
    email: 'nokiy@nokiy.net',
    emailVerified: false,
  }, emailAllowlist), false)
  assert.equal(isAllowedAdminUser({
    sub: 'any-sub',
    email: 'nokiy@nokiy.net',
  }, emailAllowlist), false)
  assert.equal(isAllowedAdminUser({
    sub: 'any-sub',
    email: 'NOKIY@nokiy.net',
    emailVerified: true,
  }, emailAllowlist), true)
})

test('requireAdminSession enforces 401 unauthenticated, allowlist re-check, 403 CSRF, and cookie Secure flags', () => {
  const config = makeTestConfig()

  assert.equal(isSecureOidcCookie('http://127.0.0.1:3000', 'https://nokiy.net'), false)
  assert.equal(isSecureOidcCookie('http://localhost:3000', 'https://nokiy.net'), false)
  assert.equal(isSecureOidcCookie('https://nokiy.net', 'https://nokiy.net'), true)

  // Missing session -> 401 even without Origin header
  const unauth = createMockH3Event({ method: 'POST' })
  assert.throws(
    () => requireAdminSession(unauth.event, config),
    (err: { statusCode?: number }) => err.statusCode === 401,
  )

  const sessionToken = signAdminSession({
    sub: TEST_SUBJECT,
    email: 'nokiy@nokiy.net',
    emailVerified: true,
    name: 'Nokiy',
  }, TEST_SECRET)
  const cookieHeader = `${ADMIN_SESSION_COOKIE}=${sessionToken}`

  // Authenticated GET without Origin/Referer succeeds
  const authGet = createMockH3Event({
    method: 'GET',
    headers: { cookie: cookieHeader },
  })
  assert.equal(requireAdminSession(authGet.event, config).sub, TEST_SUBJECT)

  // Authenticated POST without Origin or Referer -> 403 CSRF
  const missingOriginPost = createMockH3Event({
    method: 'POST',
    headers: { cookie: cookieHeader },
  })
  assert.throws(
    () => requireAdminSession(missingOriginPost.event, config),
    (err: { statusCode?: number }) => err.statusCode === 403,
  )

  // Authenticated POST with cross-site Origin -> 403 CSRF
  const evilOriginPost = createMockH3Event({
    method: 'POST',
    headers: {
      cookie: cookieHeader,
      origin: 'https://evil.example',
    },
  })
  assert.throws(
    () => requireAdminSession(evilOriginPost.event, config),
    (err: { statusCode?: number }) => err.statusCode === 403,
  )

  // Authenticated POST with Origin: null -> 403 CSRF
  const nullOriginPost = createMockH3Event({
    method: 'DELETE',
    headers: {
      cookie: cookieHeader,
      origin: 'null',
    },
  })
  assert.throws(
    () => requireAdminSession(nullOriginPost.event, config),
    (err: { statusCode?: number }) => err.statusCode === 403,
  )

  // Authenticated PATCH with matching Origin succeeds
  const validPatch = createMockH3Event({
    method: 'PATCH',
    headers: {
      cookie: cookieHeader,
      origin: 'https://nokiy.net',
    },
  })
  assert.equal(requireAdminSession(validPatch.event, config).sub, TEST_SUBJECT)

  // Authenticated POST with matching Referer (when Origin omitted) succeeds
  const validReferer = createMockH3Event({
    method: 'POST',
    headers: {
      cookie: cookieHeader,
      referer: 'https://nokiy.net/photos/dsc00069',
    },
  })
  assertSameOriginCsrf(validReferer.event, config)

  // Cookie signed for non-allowlisted user is rejected even with valid HMAC
  const rogueToken = signAdminSession({
    sub: 'rogue-user',
    email: 'rogue@example.com',
    emailVerified: true,
  }, TEST_SECRET)
  const rogueReq = createMockH3Event({
    method: 'GET',
    headers: { cookie: `${ADMIN_SESSION_COOKIE}=${rogueToken}` },
  })
  assert.equal(readAdminSession(rogueReq.event, config), null)
  assert.throws(
    () => requireAdminSession(rogueReq.event, config),
    (err: { statusCode?: number }) => err.statusCode === 401,
  )

  // Cookie set & clear sets expected Set-Cookie headers
  const cookieTarget = createMockH3Event({ method: 'GET' })
  setAdminSessionCookie(cookieTarget.event, { sub: TEST_SUBJECT }, TEST_SECRET, true)
  clearAdminSession(cookieTarget.event, config)
  const setCookieHeader = cookieTarget.res.getHeader('set-cookie')
  const renderedCookies = Array.isArray(setCookieHeader) ? setCookieHeader.join('\n') : String(setCookieHeader || '')
  assert.ok(renderedCookies.includes(`${ADMIN_SESSION_COOKIE}=`))
  assert.ok(renderedCookies.includes(`${OIDC_TX_COOKIE}=`))
  assert.ok(renderedCookies.includes('HttpOnly'))
  assert.ok(renderedCookies.includes('SameSite=Lax'))

  // Production fails closed when authSessionSecret is missing
  const prevNodeEnv = process.env.NODE_ENV
  try {
    process.env.NODE_ENV = 'production'
    const noSecretProd = makeTestConfig({
      AUTH_SESSION_SECRET: undefined,
      ALTCHA_HMAC_SECRET: undefined,
    })
    assert.equal(isOidcConfigured(noSecretProd), false)
    assert.equal(readAdminSession(authGet.event, noSecretProd), null)
  }
  finally {
    process.env.NODE_ENV = prevNodeEnv
  }
})

test('path-prefixed Dex issuer + oidcInternalUrl avoids double path prefix, supports dynamic loopback redirect_uri, and matches verified email allowlist', async () => {
  clearOidcDiscoveryCache()
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
  let expectedNonce = ''
  let currentSub = 'CiQ1NTAyYjVkMi1kYmE3LTQ3YTYtOTk2ZC05NjU0N2Q5ZDhkNGMSBWxvY2Fs'
  let currentEmail = 'nokiy@nokiy.net'
  const requests: string[] = []

  const dexHttp = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    requests.push(url)

    if (url === 'http://dex:5556/dex/.well-known/openid-configuration') {
      return new Response(JSON.stringify({
        issuer: 'http://127.0.0.1:5556/dex',
        authorization_endpoint: 'http://127.0.0.1:5556/dex/auth',
        token_endpoint: 'http://127.0.0.1:5556/dex/token',
        jwks_uri: 'http://127.0.0.1:5556/dex/keys',
        userinfo_endpoint: 'http://127.0.0.1:5556/dex/userinfo',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }

    if (url === 'http://dex:5556/dex/keys') {
      return new Response(JSON.stringify({
        keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'dex-key-1', use: 'sig', alg: 'RS256' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }

    if (url === 'http://dex:5556/dex/token') {
      const form = new URLSearchParams(String(init?.body || ''))
      assert.equal(form.get('grant_type'), 'authorization_code')
      assert.equal(form.get('client_id'), 'local-nokiy-net-web')
      assert.equal(form.get('client_secret'), 'local-nokiy-net-oidc-secret')
      const nowSec = Math.floor(Date.now() / 1000)
      const idToken = createSignedJwt({
        header: { alg: 'RS256', typ: 'JWT', kid: 'dex-key-1' },
        payload: {
          iss: 'http://127.0.0.1:5556/dex',
          aud: 'local-nokiy-net-web',
          sub: currentSub,
          nonce: expectedNonce,
          email: currentEmail,
          email_verified: true,
          name: 'nokiy',
          preferred_username: 'nokiy',
          iat: nowSec,
          exp: nowSec + 300,
        },
        alg: 'RS256',
        privateKey: rsa.privateKey,
      })
      return new Response(JSON.stringify({
        access_token: 'dex-access-token',
        token_type: 'Bearer',
        id_token: idToken,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }

    if (url === 'http://dex:5556/dex/userinfo') {
      return new Response(JSON.stringify({
        sub: currentSub,
        email: currentEmail,
        email_verified: true,
        name: 'nokiy',
        preferred_username: 'nokiy',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }

    return new Response(`unexpected url: ${url}`, { status: 404 })
  }) as typeof fetch

  const dexConfig = makeTestConfig({
    SITE_ORIGIN: 'http://localhost:3000',
    OIDC_ISSUER: 'http://127.0.0.1:5556/dex',
    OIDC_INTERNAL_URL: 'http://dex:5556/dex',
    OIDC_CLIENT_ID: 'local-nokiy-net-web',
    OIDC_CLIENT_SECRET: 'local-nokiy-net-oidc-secret',
    OIDC_REDIRECT_URI: undefined,
    OIDC_ALLOWED_SUBJECTS: '',
    OIDC_ALLOWED_EMAILS: 'nokiy@nokiy.net',
  })

  // Dynamic loopback redirect_uri follows localhost vs 127.0.0.1 when OIDC_REDIRECT_URI is unset
  const localhostLogin = await startOidcLogin({
    returnTo: '/photos',
    requestOrigin: 'http://localhost:3000',
    config: dexConfig,
    deps: { http: dexHttp },
  })
  const localhostAuthUrl = new URL(localhostLogin.authorizeUrl)
  assert.equal(localhostAuthUrl.origin, 'http://127.0.0.1:5556')
  assert.equal(localhostAuthUrl.pathname, '/dex/auth')
  assert.equal(localhostAuthUrl.searchParams.get('redirect_uri'), 'http://localhost:3000/api/auth/oidc/callback')

  const loopbackLogin = await startOidcLogin({
    returnTo: '/photos',
    requestOrigin: 'http://127.0.0.1:3000',
    config: dexConfig,
    deps: { http: dexHttp },
  })
  const loopbackAuthUrl = new URL(loopbackLogin.authorizeUrl)
  assert.equal(loopbackAuthUrl.searchParams.get('redirect_uri'), 'http://127.0.0.1:3000/api/auth/oidc/callback')
  expectedNonce = loopbackLogin.tx.nonce

  const completed = await completeOidcCallback({
    code: 'dex-code-1',
    state: loopbackLogin.tx.state,
    tx: loopbackLogin.tx,
    config: dexConfig,
    deps: { http: dexHttp },
  })
  assert.equal(completed.user.sub, currentSub)
  assert.equal(completed.user.email, 'nokiy@nokiy.net')
  assert.equal(completed.user.emailVerified, true)
  assert.equal(completed.user.name, 'nokiy')

  assert.ok(requests.includes('http://dex:5556/dex/.well-known/openid-configuration'))
  assert.ok(requests.includes('http://dex:5556/dex/token'))
  assert.ok(requests.includes('http://dex:5556/dex/keys'))
  assert.ok(requests.includes('http://dex:5556/dex/userinfo'))
  assert.ok(requests.every(u => u.startsWith('http://dex:5556/dex/') && !u.includes('/dex/dex/')))

  // Unlisted verified email rejects fail-closed with 403
  const guestLogin = await startOidcLogin({
    returnTo: '/photos',
    requestOrigin: 'http://127.0.0.1:3000',
    config: dexConfig,
    deps: { http: dexHttp },
  })
  expectedNonce = guestLogin.tx.nonce
  currentSub = 'CiQxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTESBWxvY2Fs'
  currentEmail = 'guest@nokiy.net'
  await assert.rejects(
    () => completeOidcCallback({
      code: 'dex-code-2',
      state: guestLogin.tx.state,
      tx: guestLogin.tx,
      config: dexConfig,
      deps: { http: dexHttp },
    }),
    err => err instanceof OidcAuthError && err.statusCode === 403 && err.code === 'access_denied',
  )
})

test('docker/dex-config.yaml configures local Dex password DB, loopback callbacks, and test accounts', () => {
  const rawYaml = readFileSync(resolve(process.cwd(), 'docker/dex-config.yaml'), 'utf8')
  assert.match(rawYaml, /^issuer:\s*http:\/\/127\.0\.0\.1:5556\/dex$/m)
  assert.match(rawYaml, /^enablePasswordDB:\s*true$/m)
  assert.match(rawYaml, /id:\s*local-nokiy-net-web/)
  assert.match(rawYaml, /http:\/\/127\.0\.0\.1:3000\/api\/auth\/oidc\/callback/)
  assert.match(rawYaml, /http:\/\/localhost:3000\/api\/auth\/oidc\/callback/)
  assert.match(rawYaml, /email:\s*["']?nokiy@nokiy\.net["']?/)
  assert.match(rawYaml, /email:\s*["']?guest@nokiy\.net["']?/)
})
