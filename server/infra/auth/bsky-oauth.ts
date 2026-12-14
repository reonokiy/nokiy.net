import type { H3Event } from 'h3'
import type { JsonWebKey } from 'node:crypto'
import type { BskyViewerSession } from '../../../shared/atproto'
import type { ServerConfig } from '../config'
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  timingSafeEqual,
} from 'node:crypto'
import { resolveTxt } from 'node:dns/promises'
import { isIP } from 'node:net'
import { isValidDid } from '../../../shared/atproto'

export const BSKY_SESSION_COOKIE = 'nokiy_bsky_session'
export const BSKY_TX_COOKIE = 'nokiy_bsky_tx'
export const BSKY_OAUTH_SCOPE = 'atproto'
export const BSKY_DEFAULT_ISSUER = 'https://bsky.social'

const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60
const TX_TTL_SECONDS = 10 * 60

export interface BskyOAuthTx {
  state: string
  codeVerifier: string
  dpopPrivateJwk: JsonWebKey
  dpopPublicJwk: JsonWebKey
  clientId: string
  redirectUri: string
  issuer: string
  tokenEndpoint: string
  returnTo: string
  exp: number
}

interface SignedSessionPayload extends BskyViewerSession {
  exp: number
}

export interface BskyAuthDependencies {
  http?: typeof fetch
  resolveTxtRecords?: (hostname: string) => Promise<string[][]>
  allowedOrigins?: string[]
}

function deriveKey(secret: string, purpose: string): Buffer {
  return createHash('sha256').update(`${purpose}:${secret}`).digest()
}

export function sanitizeReturnTo(raw: string | null | undefined): string {
  if (!raw)
    return '/'
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\r') || trimmed.includes('\n'))
    return '/'
  return trimmed.slice(0, 512)
}

export function normalizeHandleInput(raw: string): string {
  const cleaned = raw.trim().replace(/^@/, '').toLowerCase()
  if (!cleaned || cleaned.length > 253)
    return ''
  if (isValidDid(cleaned))
    return cleaned
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(cleaned))
    return ''
  return cleaned
}

export function isLoopbackOrigin(origin: string): boolean {
  return /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(origin)
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    lower === 'localhost'
    || lower.endsWith('.localhost')
    || lower.endsWith('.local')
    || lower.endsWith('.internal')
  ) {
    return true
  }

  const ipVersion = isIP(lower)
  if (ipVersion === 4) {
    const parts = lower.split('.').map(n => Number.parseInt(n, 10))
    const a = parts[0] ?? 0
    const b = parts[1] ?? 0
    return (
      a === 0
      || a === 10
      || a === 127
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
    )
  }

  if (ipVersion === 6) {
    return (
      lower === '::1'
      || lower === '::'
      || lower.startsWith('fc')
      || lower.startsWith('fd')
      || lower.startsWith('fe80:')
      || lower.startsWith('::ffff:127.')
      || lower.startsWith('::ffff:10.')
      || lower.startsWith('::ffff:192.168.')
    )
  }

  return false
}

export function assertSafeAuthUrl(rawUrl: string, allowedOrigins: ReadonlySet<string>): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  }
  catch {
    throw new Error(`Invalid OAuth URL: ${rawUrl}`)
  }

  if (allowedOrigins.has(parsed.origin))
    return parsed

  if (parsed.protocol !== 'https:')
    throw new Error(`OAuth endpoint must use HTTPS: ${parsed.origin}`)

  if (isPrivateOrLocalHostname(parsed.hostname))
    throw new Error(`Blocked non-public OAuth host: ${parsed.hostname}`)

  return parsed
}

export function sealOAuthTx(tx: BskyOAuthTx, secret: string): string {
  const key = deriveKey(secret, 'nokiy-bsky-tx-v1')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const plaintext = Buffer.from(JSON.stringify(tx), 'utf8')
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, encrypted]).toString('base64url')
}

export function unsealOAuthTx(token: string | undefined, secret: string, now = Date.now()): BskyOAuthTx | null {
  if (!token)
    return null
  try {
    const raw = Buffer.from(token, 'base64url')
    if (raw.byteLength < 29)
      return null
    const iv = raw.subarray(0, 12)
    const tag = raw.subarray(12, 28)
    const ciphertext = raw.subarray(28)
    const key = deriveKey(secret, 'nokiy-bsky-tx-v1')
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
    const parsed = JSON.parse(decrypted) as Partial<BskyOAuthTx> | null
    if (
      !parsed
      || typeof parsed.state !== 'string'
      || typeof parsed.codeVerifier !== 'string'
      || typeof parsed.clientId !== 'string'
      || typeof parsed.redirectUri !== 'string'
      || typeof parsed.issuer !== 'string'
      || typeof parsed.tokenEndpoint !== 'string'
      || typeof parsed.exp !== 'number'
      || parsed.exp <= now
      || !parsed.dpopPrivateJwk
      || !parsed.dpopPublicJwk
    ) {
      return null
    }
    return {
      state: parsed.state,
      codeVerifier: parsed.codeVerifier,
      dpopPrivateJwk: parsed.dpopPrivateJwk,
      dpopPublicJwk: parsed.dpopPublicJwk,
      clientId: parsed.clientId,
      redirectUri: parsed.redirectUri,
      issuer: parsed.issuer,
      tokenEndpoint: parsed.tokenEndpoint,
      returnTo: sanitizeReturnTo(parsed.returnTo),
      exp: parsed.exp,
    }
  }
  catch {
    return null
  }
}

export function signBskySession(session: BskyViewerSession, secret: string, now = Date.now()): string {
  const payload: SignedSessionPayload = {
    did: session.did,
    handle: session.handle,
    ...(session.displayName ? { displayName: session.displayName } : {}),
    exp: now + SESSION_TTL_SECONDS * 1000,
  }
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const mac = createHmac('sha256', deriveKey(secret, 'nokiy-bsky-session-v1'))
    .update(encoded)
    .digest('base64url')
  return `${encoded}.${mac}`
}

export function verifyBskySession(token: string | undefined, secret: string, now = Date.now()): BskyViewerSession | null {
  if (!token)
    return null
  const dot = token.indexOf('.')
  if (dot <= 0 || dot === token.length - 1)
    return null
  const encoded = token.slice(0, dot)
  const providedMac = token.slice(dot + 1)
  const expectedMac = createHmac('sha256', deriveKey(secret, 'nokiy-bsky-session-v1'))
    .update(encoded)
    .digest('base64url')
  const providedBuf = Buffer.from(providedMac, 'utf8')
  const expectedBuf = Buffer.from(expectedMac, 'utf8')
  if (providedBuf.byteLength !== expectedBuf.byteLength || !timingSafeEqual(providedBuf, expectedBuf))
    return null

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<SignedSessionPayload> | null
    if (
      !parsed
      || typeof parsed.did !== 'string'
      || !isValidDid(parsed.did)
      || typeof parsed.handle !== 'string'
      || !parsed.handle.trim()
      || typeof parsed.exp !== 'number'
      || parsed.exp <= now
    ) {
      return null
    }
    return {
      did: parsed.did,
      handle: parsed.handle.trim().slice(0, 253),
      ...(typeof parsed.displayName === 'string' && parsed.displayName.trim()
        ? { displayName: parsed.displayName.trim().slice(0, 128) }
        : {}),
    }
  }
  catch {
    return null
  }
}

export function buildOAuthClientIdentity(requestOrigin: string, configuredSiteOrigin: string): {
  clientId: string
  redirectUri: string
  secureCookies: boolean
} {
  const normalizedReq = requestOrigin.trim().replace(/\/+$/, '')
  const normalizedCfg = configuredSiteOrigin.trim().replace(/\/+$/, '')
  const origin = isLoopbackOrigin(normalizedReq) ? normalizedReq : normalizedCfg

  if (isLoopbackOrigin(origin)) {
    const parsed = new URL(origin)
    const loopbackHost = parsed.hostname === 'localhost' ? '127.0.0.1' : parsed.hostname
    const portSuffix = parsed.port ? `:${parsed.port}` : ''
    const redirectUri = `http://${loopbackHost}${portSuffix}/oauth/callback`
    const params = new URLSearchParams({
      redirect_uri: redirectUri,
      scope: BSKY_OAUTH_SCOPE,
    })
    return {
      clientId: `http://localhost?${params.toString()}`,
      redirectUri,
      secureCookies: false,
    }
  }

  return {
    clientId: `${origin}/client-metadata.json`,
    redirectUri: `${origin}/oauth/callback`,
    secureCookies: origin.startsWith('https://'),
  }
}

export function createDpopProof(params: {
  method: string
  url: string
  privateJwk: JsonWebKey
  publicJwk: JsonWebKey
  nonce?: string
}): string {
  const parsedUrl = new URL(params.url)
  const htu = `${parsedUrl.origin}${parsedUrl.pathname}`
  const header = {
    alg: 'ES256',
    typ: 'dpop+jwt',
    jwk: {
      kty: params.publicJwk.kty,
      crv: params.publicJwk.crv,
      x: params.publicJwk.x,
      y: params.publicJwk.y,
    },
  }
  const payload: Record<string, unknown> = {
    jti: randomBytes(16).toString('base64url'),
    htm: params.method.toUpperCase(),
    htu,
    iat: Math.floor(Date.now() / 1000),
    ...(params.nonce ? { nonce: params.nonce } : {}),
  }

  const encodedHeader = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url')
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const signingInput = `${encodedHeader}.${encodedPayload}`
  const privateKey = createPrivateKey({ key: params.privateJwk, format: 'jwk' })
  const signature = sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url')

  return `${signingInput}.${signature}`
}

function buildAllowedOrigins(config: ServerConfig, extra?: string[]): Set<string> {
  const set = new Set<string>()
  for (const candidate of [config.pdsInternalUrl, config.plcDirectoryUrl, config.bskyAppViewUrl, ...(extra ?? [])]) {
    if (!candidate)
      continue
    try {
      set.add(new URL(candidate).origin)
    }
    catch {}
  }
  return set
}

async function resolveHandleToDid(
  handle: string,
  config: ServerConfig,
  allowedOrigins: ReadonlySet<string>,
  deps: BskyAuthDependencies,
): Promise<string | null> {
  if (isValidDid(handle))
    return handle

  const http = deps.http ?? fetch
  const dnsResolve = deps.resolveTxtRecords ?? resolveTxt

  try {
    const txtRows = await dnsResolve(`_atproto.${handle}`)
    for (const row of txtRows) {
      const joined = row.join('')
      if (joined.startsWith('did=')) {
        const did = joined.slice(4).trim()
        if (isValidDid(did))
          return did
      }
    }
  }
  catch {
    // Fall through to HTTP / AppView resolution
  }

  try {
    const wellKnownUrl = assertSafeAuthUrl(`https://${handle}/.well-known/atproto-did`, allowedOrigins)
    const res = await http(wellKnownUrl.toString(), { signal: AbortSignal.timeout(5_000) })
    if (res.ok) {
      const text = (await res.text()).trim()
      if (isValidDid(text))
        return text
    }
  }
  catch {}

  const resolverBases = [config.bskyAppViewUrl, config.pdsInternalUrl]
  for (const base of resolverBases) {
    if (!base)
      continue
    try {
      const url = assertSafeAuthUrl(
        `${base}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`,
        allowedOrigins,
      )
      const res = await http(url.toString(), { signal: AbortSignal.timeout(8_000) })
      if (!res.ok)
        continue
      const data = await res.json() as { did?: string }
      if (data.did && isValidDid(data.did))
        return data.did
    }
    catch {}
  }

  return null
}

interface ResolvedDidDocument {
  did: string
  pdsEndpoint: string
  claimedHandle?: string
}

async function resolveDidDocument(
  did: string,
  config: ServerConfig,
  allowedOrigins: ReadonlySet<string>,
  http: typeof fetch,
): Promise<ResolvedDidDocument> {
  let docUrl: URL
  if (did.startsWith('did:plc:')) {
    docUrl = assertSafeAuthUrl(`${config.plcDirectoryUrl}/${encodeURIComponent(did)}`, allowedOrigins)
  }
  else if (did.startsWith('did:web:')) {
    const hostPart = did.slice('did:web:'.length)
    const decodedHost = decodeURIComponent(hostPart)
    if (!decodedHost || decodedHost.includes('/') || decodedHost.includes(':'))
      throw new Error('Unsupported did:web format')
    docUrl = assertSafeAuthUrl(`https://${decodedHost}/.well-known/did.json`, allowedOrigins)
  }
  else {
    throw new Error(`Unsupported DID method: ${did}`)
  }

  const res = await http(docUrl.toString(), { signal: AbortSignal.timeout(10_000) })
  if (!res.ok)
    throw new Error(`Failed to resolve DID document (${res.status})`)

  const doc = await res.json() as {
    id?: string
    alsoKnownAs?: string[]
    service?: Array<{ id?: string, type?: string, serviceEndpoint?: string }>
  }
  if (doc.id !== did)
    throw new Error('DID document ID mismatch')

  const pdsService = doc.service?.find(
    s => s.type === 'AtprotoPersonalDataServer' || s.id === '#atproto_pds' || s.id?.endsWith('#atproto_pds'),
  )
  if (!pdsService?.serviceEndpoint)
    throw new Error('DID document does not declare an ATProto PDS endpoint')

  const pdsUrl = assertSafeAuthUrl(pdsService.serviceEndpoint, allowedOrigins)
  const atHandleUri = doc.alsoKnownAs?.find(uri => typeof uri === 'string' && uri.startsWith('at://'))
  const claimedHandle = atHandleUri ? normalizeHandleInput(atHandleUri.slice('at://'.length)) : undefined

  return {
    did,
    pdsEndpoint: pdsUrl.origin,
    ...(claimedHandle ? { claimedHandle } : {}),
  }
}

interface DiscoveredAuthServer {
  issuer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  parEndpoint: string
}

async function discoverProtectedResourceIssuers(
  pdsEndpoint: string,
  allowedOrigins: ReadonlySet<string>,
  http: typeof fetch,
): Promise<string[]> {
  const url = assertSafeAuthUrl(`${pdsEndpoint}/.well-known/oauth-protected-resource`, allowedOrigins)
  const res = await http(url.toString(), { signal: AbortSignal.timeout(10_000) })
  if (!res.ok)
    throw new Error(`PDS OAuth resource metadata unavailable (${res.status})`)

  const data = await res.json() as { authorization_servers?: string[] }
  if (!Array.isArray(data.authorization_servers) || !data.authorization_servers.length)
    throw new Error('PDS does not advertise any OAuth authorization server')

  return data.authorization_servers.map(s => assertSafeAuthUrl(s, allowedOrigins).origin)
}

async function discoverAuthServerByIssuer(
  rawIssuer: string,
  allowedOrigins: ReadonlySet<string>,
  http: typeof fetch,
): Promise<DiscoveredAuthServer> {
  const issuer = assertSafeAuthUrl(rawIssuer, allowedOrigins).origin
  const metaUrl = assertSafeAuthUrl(`${issuer}/.well-known/oauth-authorization-server`, allowedOrigins)
  const res = await http(metaUrl.toString(), { signal: AbortSignal.timeout(10_000) })
  if (!res.ok)
    throw new Error(`OAuth authorization server metadata unavailable (${res.status})`)

  const meta = await res.json() as {
    issuer?: string
    authorization_endpoint?: string
    token_endpoint?: string
    pushed_authorization_request_endpoint?: string
  }

  if (!meta.issuer || assertSafeAuthUrl(meta.issuer, allowedOrigins).origin !== issuer)
    throw new Error('OAuth authorization server issuer mismatch')
  if (!meta.authorization_endpoint || !meta.token_endpoint || !meta.pushed_authorization_request_endpoint)
    throw new Error('OAuth authorization server metadata is incomplete')

  return {
    issuer,
    authorizationEndpoint: assertSafeAuthUrl(meta.authorization_endpoint, allowedOrigins).toString(),
    tokenEndpoint: assertSafeAuthUrl(meta.token_endpoint, allowedOrigins).toString(),
    parEndpoint: assertSafeAuthUrl(meta.pushed_authorization_request_endpoint, allowedOrigins).toString(),
  }
}

async function discoverAuthServer(
  pdsEndpoint: string,
  allowedOrigins: ReadonlySet<string>,
  http: typeof fetch,
): Promise<DiscoveredAuthServer> {
  const issuers = await discoverProtectedResourceIssuers(pdsEndpoint, allowedOrigins, http)
  return discoverAuthServerByIssuer(issuers[0]!, allowedOrigins, http)
}

async function postWithDpop(params: {
  url: string
  body: URLSearchParams
  privateJwk: JsonWebKey
  publicJwk: JsonWebKey
  http: typeof fetch
}): Promise<Response> {
  let nonce: string | undefined

  for (let attempt = 0; attempt < 2; attempt++) {
    const proof = createDpopProof({
      method: 'POST',
      url: params.url,
      privateJwk: params.privateJwk,
      publicJwk: params.publicJwk,
      nonce,
    })

    const res = await params.http(params.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'DPoP': proof,
      },
      body: params.body.toString(),
      signal: AbortSignal.timeout(15_000),
    })

    const serverNonce = res.headers.get('dpop-nonce')?.trim()
    if (attempt === 0 && (res.status === 400 || res.status === 401) && serverNonce) {
      const cloned = res.clone()
      const errJson = await cloned.json().catch(() => null) as { error?: string } | null
      if (errJson?.error === 'use_dpop_nonce') {
        nonce = serverNonce
        continue
      }
    }

    return res
  }

  throw new Error('DPoP negotiation failed')
}

export async function startBskyOAuth(params: {
  handle?: string
  returnTo?: string
  requestOrigin: string
  config: ServerConfig
  deps?: BskyAuthDependencies
}): Promise<{ authorizeUrl: string, tx: BskyOAuthTx, secureCookies: boolean }> {
  const rawHandle = (params.handle ?? '').trim()
  const normalizedHandle = rawHandle ? normalizeHandleInput(rawHandle) : ''
  if (rawHandle && !normalizedHandle)
    throw new Error('Please enter a valid Bluesky handle (e.g. alice.bsky.social)')

  const deps = params.deps ?? {}
  const http = deps.http ?? fetch
  const allowedOrigins = buildAllowedOrigins(params.config, deps.allowedOrigins)

  let authServer: DiscoveredAuthServer
  if (normalizedHandle) {
    const did = await resolveHandleToDid(normalizedHandle, params.config, allowedOrigins, deps)
    if (!did)
      throw new Error(`Could not resolve Bluesky handle: ${normalizedHandle}`)

    const didDoc = await resolveDidDocument(did, params.config, allowedOrigins, http)
    authServer = await discoverAuthServer(didDoc.pdsEndpoint, allowedOrigins, http)
  }
  else {
    authServer = await discoverAuthServerByIssuer(BSKY_DEFAULT_ISSUER, allowedOrigins, http)
  }

  const { clientId, redirectUri, secureCookies } = buildOAuthClientIdentity(
    params.requestOrigin,
    params.config.siteOrigin,
  )

  const state = randomBytes(24).toString('base64url')
  const codeVerifier = randomBytes(32).toString('base64url')
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')

  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const dpopPrivateJwk = privateKey.export({ format: 'jwk' })
  const dpopPublicJwk = publicKey.export({ format: 'jwk' })

  const parBody = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: BSKY_OAUTH_SCOPE,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
    ...(normalizedHandle ? { login_hint: normalizedHandle } : {}),
  })

  const parRes = await postWithDpop({
    url: authServer.parEndpoint,
    body: parBody,
    privateJwk: dpopPrivateJwk,
    publicJwk: dpopPublicJwk,
    http,
  })
  if (!parRes.ok) {
    const detail = await parRes.text().catch(() => '')
    throw new Error(`Bluesky OAuth PAR failed (${parRes.status})${detail ? `: ${detail.slice(0, 120)}` : ''}`)
  }

  const parData = await parRes.json() as { request_uri?: string }
  if (!parData.request_uri)
    throw new Error('Bluesky OAuth PAR did not return a request_uri')

  const authorizeUrlObj = new URL(authServer.authorizationEndpoint)
  authorizeUrlObj.searchParams.set('client_id', clientId)
  authorizeUrlObj.searchParams.set('request_uri', parData.request_uri)

  return {
    authorizeUrl: authorizeUrlObj.toString(),
    tx: {
      state,
      codeVerifier,
      dpopPrivateJwk,
      dpopPublicJwk,
      clientId,
      redirectUri,
      issuer: authServer.issuer,
      tokenEndpoint: authServer.tokenEndpoint,
      returnTo: sanitizeReturnTo(params.returnTo),
      exp: Date.now() + TX_TTL_SECONDS * 1000,
    },
    secureCookies,
  }
}

async function fetchBestEffortDisplayName(
  did: string,
  config: ServerConfig,
  allowedOrigins: ReadonlySet<string>,
  http: typeof fetch,
): Promise<{ handle?: string, displayName?: string }> {
  try {
    const url = assertSafeAuthUrl(
      `${config.bskyAppViewUrl}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`,
      allowedOrigins,
    )
    const res = await http(url.toString(), { signal: AbortSignal.timeout(6_000) })
    if (!res.ok)
      return {}
    const data = await res.json() as { handle?: string, displayName?: string }
    return {
      handle: data.handle ? normalizeHandleInput(data.handle) || undefined : undefined,
      displayName: typeof data.displayName === 'string' && data.displayName.trim()
        ? data.displayName.trim().slice(0, 128)
        : undefined,
    }
  }
  catch {
    return {}
  }
}

export async function completeBskyOAuth(params: {
  code: string
  state: string
  iss?: string
  tx: BskyOAuthTx
  config: ServerConfig
  deps?: BskyAuthDependencies
}): Promise<{ session: BskyViewerSession, returnTo: string }> {
  if (!params.code || !params.state || params.state !== params.tx.state)
    throw new Error('Invalid OAuth callback state')
  if (params.iss && params.iss.replace(/\/+$/, '') !== params.tx.issuer)
    throw new Error('OAuth issuer mismatch')

  const deps = params.deps ?? {}
  const http = deps.http ?? fetch
  const allowedOrigins = buildAllowedOrigins(params.config, deps.allowedOrigins)

  const tokenBody = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.tx.redirectUri,
    client_id: params.tx.clientId,
    code_verifier: params.tx.codeVerifier,
  })

  const tokenRes = await postWithDpop({
    url: params.tx.tokenEndpoint,
    body: tokenBody,
    privateJwk: params.tx.dpopPrivateJwk,
    publicJwk: params.tx.dpopPublicJwk,
    http,
  })
  if (!tokenRes.ok) {
    const detail = await tokenRes.text().catch(() => '')
    throw new Error(`Bluesky token exchange failed (${tokenRes.status})${detail ? `: ${detail.slice(0, 120)}` : ''}`)
  }

  const tokenData = await tokenRes.json() as { sub?: string }
  const did = tokenData.sub?.trim()
  if (!did || !isValidDid(did))
    throw new Error('OAuth token response did not include a valid DID subject')

  const didDoc = await resolveDidDocument(did, params.config, allowedOrigins, http)
  const authorizedIssuers = await discoverProtectedResourceIssuers(didDoc.pdsEndpoint, allowedOrigins, http)
  if (!authorizedIssuers.includes(params.tx.issuer))
    throw new Error('OAuth authorization server is not authoritative for the returned DID')

  let verifiedHandle: string | undefined
  if (didDoc.claimedHandle) {
    const resolvedDid = await resolveHandleToDid(didDoc.claimedHandle, params.config, allowedOrigins, deps)
    if (resolvedDid === did)
      verifiedHandle = didDoc.claimedHandle
  }

  const profile = await fetchBestEffortDisplayName(did, params.config, allowedOrigins, http)
  const profileHandle = profile.handle && profile.handle !== 'handle.invalid' ? profile.handle : undefined
  const handle = verifiedHandle || profileHandle || did

  return {
    session: {
      did,
      handle,
      ...(profile.displayName ? { displayName: profile.displayName } : {}),
    },
    returnTo: sanitizeReturnTo(params.tx.returnTo),
  }
}

export function getRequestOrigin(event: H3Event, fallbackOrigin: string): string {
  const host = getRequestHeader(event, 'x-forwarded-host')?.split(',')[0]?.trim()
    || getRequestHeader(event, 'host')?.trim()
  if (!host)
    return fallbackOrigin
  const forwardedProto = getRequestHeader(event, 'x-forwarded-proto')?.split(',')[0]?.trim()
  const isLocalHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)
  const proto = forwardedProto || (isLocalHost ? 'http' : (fallbackOrigin.startsWith('https://') ? 'https' : 'http'))
  return `${proto}://${host}`
}

export function setBskyTxCookie(event: H3Event, tx: BskyOAuthTx, secret: string, secure: boolean): void {
  setCookie(event, BSKY_TX_COOKIE, sealOAuthTx(tx, secret), {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: TX_TTL_SECONDS,
  })
}

export function readAndClearBskyTxCookie(event: H3Event, secret: string, secure: boolean): BskyOAuthTx | null {
  const raw = getCookie(event, BSKY_TX_COOKIE)
  deleteCookie(event, BSKY_TX_COOKIE, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
  })
  return unsealOAuthTx(raw, secret)
}

export function setBskySessionCookie(event: H3Event, session: BskyViewerSession, secret: string, secure: boolean): void {
  setCookie(event, BSKY_SESSION_COOKIE, signBskySession(session, secret), {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  })
}

export function readBskySessionCookie(event: H3Event, secret: string): BskyViewerSession | null {
  return verifyBskySession(getCookie(event, BSKY_SESSION_COOKIE), secret)
}

export function clearBskySessionCookies(event: H3Event, secure: boolean): void {
  const opts = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure,
    path: '/',
  }
  deleteCookie(event, BSKY_SESSION_COOKIE, opts)
  deleteCookie(event, BSKY_TX_COOKIE, opts)
}
