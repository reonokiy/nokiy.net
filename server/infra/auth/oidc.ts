import type { H3Event } from 'h3'
import type { JsonWebKey } from 'node:crypto'
import type { AdminUser } from '../../../shared/atproto'
import type { ServerConfig } from '../config'
import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
} from 'node:crypto'
import {
  createError,
  deleteCookie,
  getCookie,
  getMethod,
  getRequestHeader,
  setCookie,
} from 'h3'
import { sanitizeExternalUrl } from '../security'
import {
  assertSafeAuthUrl,
  isLoopbackOrigin,
  sanitizeReturnTo,
} from './bsky-oauth'

export const OIDC_TX_COOKIE = 'nokiy_admin_tx'
export const ADMIN_SESSION_COOKIE = 'nokiy_admin_session'
export const OIDC_SCOPE = 'openid profile email'

const TX_TTL_SECONDS = 10 * 60
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60
const DISCOVERY_CACHE_TTL_MS = 5 * 60_000
const JWKS_CACHE_TTL_MS = 5 * 60_000
const CLOCK_SKEW_SECONDS = 30

export class OidcAuthError extends Error {
  statusCode: 401 | 403
  code: string

  constructor(statusCode: 401 | 403, code: string, message: string) {
    super(message)
    this.name = 'OidcAuthError'
    this.statusCode = statusCode
    this.code = code
  }
}

export interface OidcAuthTx {
  state: string
  nonce: string
  codeVerifier: string
  redirectUri: string
  issuer: string
  returnTo: string
  exp: number
}

interface SignedAdminSessionPayload extends AdminUser {
  exp: number
}

export interface OidcDiscoveryMetadata {
  issuer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  jwksUri: string
  userinfoEndpoint?: string
}

interface OidcJwk extends JsonWebKey {
  kid?: string
  use?: string
  alg?: string
  key_ops?: string[]
}

export interface OidcDependencies {
  http?: typeof fetch
  allowedOrigins?: string[]
  now?: number
}

interface DiscoveryCacheEntry {
  expiresAt: number
  value: OidcDiscoveryMetadata
}

interface JwksCacheEntry {
  expiresAt: number
  keys: OidcJwk[]
}

const discoveryCacheByHttp = new WeakMap<typeof fetch, Map<string, DiscoveryCacheEntry>>()
const jwksCacheByHttp = new WeakMap<typeof fetch, Map<string, JwksCacheEntry>>()
let globalCacheGeneration = 0
const generationByHttp = new WeakMap<typeof fetch, number>()

export function clearOidcDiscoveryCache(): void {
  globalCacheGeneration++
}

function getHttpScopedCaches(http: typeof fetch): {
  discovery: Map<string, DiscoveryCacheEntry>
  jwks: Map<string, JwksCacheEntry>
} {
  if (generationByHttp.get(http) !== globalCacheGeneration) {
    discoveryCacheByHttp.delete(http)
    jwksCacheByHttp.delete(http)
    generationByHttp.set(http, globalCacheGeneration)
  }

  let discovery = discoveryCacheByHttp.get(http)
  if (!discovery) {
    discovery = new Map()
    discoveryCacheByHttp.set(http, discovery)
  }

  let jwks = jwksCacheByHttp.get(http)
  if (!jwks) {
    jwks = new Map()
    jwksCacheByHttp.set(http, jwks)
  }

  return { discovery, jwks }
}

function deriveKey(secret: string, purpose: string): Buffer {
  return createHash('sha256').update(`${purpose}:${secret}`).digest()
}

function trimTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '')
}

function constantTimeEqualStrings(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8')
  const bBuf = Buffer.from(b, 'utf8')
  return aBuf.byteLength === bBuf.byteLength && timingSafeEqual(aBuf, bBuf)
}

function buildAllowedOrigins(config: ServerConfig, extra?: string[]): Set<string> {
  const set = new Set<string>()
  for (const candidate of [config.oidcIssuer, config.oidcInternalUrl, ...(extra ?? [])]) {
    if (!candidate)
      continue
    try {
      set.add(new URL(candidate).origin)
    }
    catch {}
  }
  return set
}

function rewriteEndpointBase(rawUrl: string, fromBaseUrl: string, targetBaseUrl: string): string {
  const parsed = new URL(rawUrl)
  const from = new URL(fromBaseUrl)
  if (parsed.origin !== from.origin)
    return rawUrl
  const fromPath = from.pathname === '/' ? '' : trimTrailingSlashes(from.pathname)
  const target = new URL(targetBaseUrl)
  const targetPath = target.pathname === '/' ? '' : trimTrailingSlashes(target.pathname)
  let suffixPath = parsed.pathname
  if (fromPath && (suffixPath === fromPath || suffixPath.startsWith(`${fromPath}/`)))
    suffixPath = suffixPath.slice(fromPath.length)
  const normalizedSuffix = suffixPath || (targetPath ? '' : '/')
  return `${target.origin}${targetPath}${normalizedSuffix}${parsed.search}`
}

function normalizeEmail(raw: unknown): string | undefined {
  if (typeof raw !== 'string')
    return undefined
  const trimmed = raw.trim()
  return trimmed ? trimmed.slice(0, 320) : undefined
}

function normalizeOptionalString(raw: unknown, maxLen = 256): string | undefined {
  if (typeof raw !== 'string')
    return undefined
  const trimmed = raw.trim()
  return trimmed ? trimmed.slice(0, maxLen) : undefined
}

let devFallbackSecret: string | undefined

export function resolveOidcSessionSecret(config: ServerConfig): string | undefined {
  const configured = config.authSessionSecret?.trim()
  if (configured)
    return configured
  if (process.env.NODE_ENV === 'production')
    return undefined
  devFallbackSecret ??= randomBytes(32).toString('hex')
  return devFallbackSecret
}

export function getOidcRequestOrigin(event: H3Event, fallbackOrigin: string): string {
  const host = getRequestHeader(event, 'x-forwarded-host')?.split(',')[0]?.trim()
    || getRequestHeader(event, 'host')?.trim()
  if (!host)
    return fallbackOrigin
  const forwardedProto = getRequestHeader(event, 'x-forwarded-proto')?.split(',')[0]?.trim()
  const isLocalHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)
  const proto = forwardedProto || (isLocalHost ? 'http' : (fallbackOrigin.startsWith('https://') ? 'https' : 'http'))
  return `${proto}://${host}`
}

export function isOidcConfigured(config: ServerConfig): boolean {
  if (!config.oidcIssuer || !config.oidcClientId || !resolveOidcSessionSecret(config))
    return false
  try {
    const parsed = new URL(config.oidcIssuer)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  }
  catch {
    return false
  }
}

export function isSecureOidcCookie(requestOrigin: string, configuredSiteOrigin: string): boolean {
  const normalizedReq = trimTrailingSlashes(requestOrigin.trim())
  const normalizedCfg = trimTrailingSlashes(configuredSiteOrigin.trim())
  const effectiveOrigin = isLoopbackOrigin(normalizedReq) ? normalizedReq : normalizedCfg
  return !isLoopbackOrigin(effectiveOrigin)
}

export function isAllowedAdminUser(user: AdminUser | null | undefined, config: ServerConfig): boolean {
  if (!user || typeof user.sub !== 'string' || !user.sub.trim())
    return false
  if (config.oidcAllowedSubjects.length === 0 && config.oidcAllowedEmails.length === 0)
    return false
  if (config.oidcAllowedSubjects.includes(user.sub))
    return true
  if (user.emailVerified === true && user.email) {
    const normalizedEmail = user.email.trim().toLowerCase()
    if (normalizedEmail && config.oidcAllowedEmails.includes(normalizedEmail))
      return true
  }
  return false
}

export function sealOidcTx(tx: OidcAuthTx, secret: string): string {
  const key = deriveKey(secret, 'nokiy-admin-tx-v1')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const plaintext = Buffer.from(JSON.stringify(tx), 'utf8')
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, encrypted]).toString('base64url')
}

export function unsealOidcTx(token: string | undefined, secret: string, now = Date.now()): OidcAuthTx | null {
  if (!token || !secret)
    return null
  try {
    const raw = Buffer.from(token, 'base64url')
    if (raw.byteLength < 29)
      return null
    const iv = raw.subarray(0, 12)
    const tag = raw.subarray(12, 28)
    const ciphertext = raw.subarray(28)
    const key = deriveKey(secret, 'nokiy-admin-tx-v1')
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
    const parsed = JSON.parse(decrypted) as Partial<OidcAuthTx> | null
    if (
      !parsed
      || typeof parsed.state !== 'string'
      || !parsed.state
      || typeof parsed.nonce !== 'string'
      || !parsed.nonce
      || typeof parsed.codeVerifier !== 'string'
      || !parsed.codeVerifier
      || typeof parsed.redirectUri !== 'string'
      || !parsed.redirectUri
      || typeof parsed.issuer !== 'string'
      || !parsed.issuer
      || typeof parsed.exp !== 'number'
      || !Number.isFinite(parsed.exp)
      || parsed.exp <= now
    ) {
      return null
    }
    return {
      state: parsed.state,
      nonce: parsed.nonce,
      codeVerifier: parsed.codeVerifier,
      redirectUri: parsed.redirectUri,
      issuer: parsed.issuer,
      returnTo: sanitizeReturnTo(parsed.returnTo),
      exp: parsed.exp,
    }
  }
  catch {
    return null
  }
}

export function signAdminSession(user: AdminUser, secret: string, now = Date.now()): string {
  const payload: SignedAdminSessionPayload = {
    sub: user.sub,
    ...(user.email ? { email: user.email } : {}),
    ...(typeof user.emailVerified === 'boolean' ? { emailVerified: user.emailVerified } : {}),
    ...(user.name ? { name: user.name } : {}),
    ...(user.preferredUsername ? { preferredUsername: user.preferredUsername } : {}),
    ...(user.picture ? { picture: user.picture } : {}),
    exp: now + SESSION_TTL_SECONDS * 1000,
  }
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const mac = createHmac('sha256', deriveKey(secret, 'nokiy-admin-session-v1'))
    .update(encoded)
    .digest('base64url')
  return `${encoded}.${mac}`
}

export function verifyAdminSession(token: string | undefined, secret: string, now = Date.now()): AdminUser | null {
  if (!token || !secret)
    return null
  const dot = token.indexOf('.')
  if (dot <= 0 || dot === token.length - 1)
    return null
  const encoded = token.slice(0, dot)
  const providedMac = token.slice(dot + 1)
  const expectedMac = createHmac('sha256', deriveKey(secret, 'nokiy-admin-session-v1'))
    .update(encoded)
    .digest('base64url')
  if (!constantTimeEqualStrings(providedMac, expectedMac))
    return null

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<SignedAdminSessionPayload> | null
    if (
      !parsed
      || typeof parsed.sub !== 'string'
      || !parsed.sub.trim()
      || typeof parsed.exp !== 'number'
      || !Number.isFinite(parsed.exp)
      || parsed.exp <= now
    ) {
      return null
    }
    const email = normalizeEmail(parsed.email)
    const name = normalizeOptionalString(parsed.name, 128)
    const preferredUsername = normalizeOptionalString(parsed.preferredUsername, 128)
    const picture = sanitizeExternalUrl(typeof parsed.picture === 'string' ? parsed.picture : undefined)
    return {
      sub: parsed.sub.trim(),
      ...(email ? { email } : {}),
      ...(typeof parsed.emailVerified === 'boolean' ? { emailVerified: parsed.emailVerified } : {}),
      ...(name ? { name } : {}),
      ...(preferredUsername ? { preferredUsername } : {}),
      ...(picture ? { picture } : {}),
    }
  }
  catch {
    return null
  }
}

export async function discoverOidcMetadata(
  config: ServerConfig,
  deps: OidcDependencies = {},
): Promise<OidcDiscoveryMetadata> {
  if (!config.oidcIssuer)
    throw new OidcAuthError(401, 'not_configured', 'OIDC issuer is not configured')

  const http = deps.http ?? fetch
  const now = deps.now ?? Date.now()
  const allowedOrigins = buildAllowedOrigins(config, deps.allowedOrigins)
  const issuerUrl = assertSafeAuthUrl(config.oidcIssuer, allowedOrigins)
  const discoveryBase = config.oidcInternalUrl || config.oidcIssuer
  const discoveryUrl = assertSafeAuthUrl(`${discoveryBase}/.well-known/openid-configuration`, allowedOrigins).toString()

  const { discovery } = getHttpScopedCaches(http)
  const cacheKey = `${config.oidcIssuer}|${discoveryUrl}`
  const cached = discovery.get(cacheKey)
  if (cached && cached.expiresAt > now)
    return cached.value

  const res = await http(discoveryUrl, { signal: AbortSignal.timeout(10_000) })
  if (!res.ok)
    throw new OidcAuthError(401, 'discovery_failed', `OIDC discovery failed (${res.status})`)

  const raw = await res.json() as {
    issuer?: string
    authorization_endpoint?: string
    token_endpoint?: string
    jwks_uri?: string
    userinfo_endpoint?: string
  }

  if (!raw.issuer || trimTrailingSlashes(raw.issuer) !== config.oidcIssuer)
    throw new OidcAuthError(401, 'issuer_mismatch', 'OIDC discovery issuer mismatch')
  if (!raw.authorization_endpoint || !raw.token_endpoint || !raw.jwks_uri)
    throw new OidcAuthError(401, 'discovery_incomplete', 'OIDC discovery metadata is incomplete')

  const internalBase = config.oidcInternalUrl
  const internalOrigin = internalBase ? new URL(internalBase).origin : undefined

  // Browser authorization redirect always targets the public oidcIssuer origin.
  let authorizationEndpoint = assertSafeAuthUrl(raw.authorization_endpoint, allowedOrigins).toString()
  if (internalBase && internalOrigin && new URL(authorizationEndpoint).origin === internalOrigin)
    authorizationEndpoint = rewriteEndpointBase(authorizationEndpoint, internalBase, config.oidcIssuer)
  if (new URL(authorizationEndpoint).origin !== issuerUrl.origin)
    throw new OidcAuthError(401, 'invalid_endpoint', 'OIDC authorization_endpoint must match configured issuer origin')

  const toInternalUrl = (endpoint: string) => {
    const validated = assertSafeAuthUrl(endpoint, allowedOrigins).toString()
    return internalBase ? rewriteEndpointBase(validated, config.oidcIssuer!, internalBase) : validated
  }

  const metadata: OidcDiscoveryMetadata = {
    issuer: config.oidcIssuer,
    authorizationEndpoint,
    tokenEndpoint: toInternalUrl(raw.token_endpoint),
    jwksUri: toInternalUrl(raw.jwks_uri),
    ...(raw.userinfo_endpoint ? { userinfoEndpoint: toInternalUrl(raw.userinfo_endpoint) } : {}),
  }

  discovery.set(cacheKey, {
    expiresAt: now + DISCOVERY_CACHE_TTL_MS,
    value: metadata,
  })
  return metadata
}

async function fetchJwksKeys(
  jwksUri: string,
  allowedOrigins: ReadonlySet<string>,
  http: typeof fetch,
  now: number,
  forceRefresh = false,
): Promise<OidcJwk[]> {
  const safeUrl = assertSafeAuthUrl(jwksUri, allowedOrigins).toString()
  const { jwks } = getHttpScopedCaches(http)
  const cached = !forceRefresh ? jwks.get(safeUrl) : undefined
  if (cached && cached.expiresAt > now)
    return cached.keys

  const res = await http(safeUrl, { signal: AbortSignal.timeout(10_000) })
  if (!res.ok)
    throw new OidcAuthError(401, 'jwks_failed', `Failed to fetch OIDC JWKS (${res.status})`)

  const body = await res.json() as { keys?: OidcJwk[] }
  if (!Array.isArray(body.keys))
    throw new OidcAuthError(401, 'invalid_jwks', 'OIDC JWKS response is missing keys array')

  jwks.set(safeUrl, {
    expiresAt: now + JWKS_CACHE_TTL_MS,
    keys: body.keys,
  })
  return body.keys
}

interface JwsVerifySpec {
  verifySignature: (signingInput: Buffer, key: ReturnType<typeof createPublicKey>, signature: Buffer) => boolean
  isKeyCompatible: (jwk: OidcJwk) => boolean
}

const JWS_ALG_SPECS: Record<string, JwsVerifySpec> = {
  RS256: {
    verifySignature: (input, key, sig) => verify('sha256', input, key, sig),
    isKeyCompatible: jwk => jwk.kty === 'RSA',
  },
  RS384: {
    verifySignature: (input, key, sig) => verify('sha384', input, key, sig),
    isKeyCompatible: jwk => jwk.kty === 'RSA',
  },
  RS512: {
    verifySignature: (input, key, sig) => verify('sha512', input, key, sig),
    isKeyCompatible: jwk => jwk.kty === 'RSA',
  },
  PS256: {
    verifySignature: (input, key, sig) => verify('sha256', input, {
      key,
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
    }, sig),
    isKeyCompatible: jwk => jwk.kty === 'RSA',
  },
  PS384: {
    verifySignature: (input, key, sig) => verify('sha384', input, {
      key,
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
    }, sig),
    isKeyCompatible: jwk => jwk.kty === 'RSA',
  },
  PS512: {
    verifySignature: (input, key, sig) => verify('sha512', input, {
      key,
      padding: constants.RSA_PKCS1_PSS_PADDING,
      saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
    }, sig),
    isKeyCompatible: jwk => jwk.kty === 'RSA',
  },
  ES256: {
    verifySignature: (input, key, sig) => sig.byteLength === 64
      && verify('sha256', input, { key, dsaEncoding: 'ieee-p1363' }, sig),
    isKeyCompatible: jwk => jwk.kty === 'EC' && jwk.crv === 'P-256',
  },
  ES384: {
    verifySignature: (input, key, sig) => sig.byteLength === 96
      && verify('sha384', input, { key, dsaEncoding: 'ieee-p1363' }, sig),
    isKeyCompatible: jwk => jwk.kty === 'EC' && jwk.crv === 'P-384',
  },
  ES512: {
    verifySignature: (input, key, sig) => sig.byteLength === 132
      && verify('sha512', input, { key, dsaEncoding: 'ieee-p1363' }, sig),
    isKeyCompatible: jwk => jwk.kty === 'EC' && jwk.crv === 'P-521',
  },
  EdDSA: {
    verifySignature: (input, key, sig) => verify(null, input, key, sig),
    isKeyCompatible: jwk => jwk.kty === 'OKP' && (jwk.crv === 'Ed25519' || jwk.crv === 'Ed448'),
  },
}

function selectCandidateJwks(keys: OidcJwk[], alg: string, kid: string | undefined, spec: JwsVerifySpec): OidcJwk[] {
  return keys.filter((jwk) => {
    if (jwk.use && jwk.use !== 'sig')
      return false
    if (Array.isArray(jwk.key_ops) && !jwk.key_ops.includes('verify'))
      return false
    if (jwk.alg && jwk.alg !== alg)
      return false
    if (kid && jwk.kid !== kid)
      return false
    return spec.isKeyCompatible(jwk)
  })
}

export interface VerifiedIdTokenClaims {
  sub: string
  iss: string
  aud: string | string[]
  nonce: string
  exp: number
  nbf?: number
  iat?: number
  email?: string
  email_verified?: boolean
  name?: string
  preferred_username?: string
  picture?: string
  [key: string]: unknown
}

export async function verifyOidcIdToken(params: {
  idToken: string
  expectedIssuer: string
  expectedClientId: string
  expectedNonce: string
  jwksUri: string
  allowedOrigins?: ReadonlySet<string>
  http?: typeof fetch
  now?: number
}): Promise<VerifiedIdTokenClaims> {
  const parts = params.idToken.split('.')
  if (parts.length !== 3 || !parts[0] || !parts[1])
    throw new OidcAuthError(401, 'invalid_token', 'Malformed ID token')

  const [headerB64, payloadB64, signatureB64] = parts

  let header: { alg?: unknown, kid?: unknown, crit?: unknown }
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: unknown
      kid?: unknown
      crit?: unknown
    }
  }
  catch {
    throw new OidcAuthError(401, 'invalid_token', 'Invalid ID token header')
  }

  if (!header || typeof header !== 'object')
    throw new OidcAuthError(401, 'invalid_token', 'Invalid ID token header')
  if (header.crit !== undefined)
    throw new OidcAuthError(401, 'invalid_token', 'Unsupported critical ID token header')

  const alg = typeof header.alg === 'string' ? header.alg : ''
  const spec = Object.hasOwn(JWS_ALG_SPECS, alg) ? JWS_ALG_SPECS[alg] : undefined
  if (!spec)
    throw new OidcAuthError(401, 'unsupported_alg', `Unsupported ID token algorithm: ${alg || 'unknown'}`)
  if (!signatureB64)
    throw new OidcAuthError(401, 'invalid_token', 'Malformed ID token')

  const kid = typeof header.kid === 'string' && header.kid.trim() ? header.kid.trim() : undefined
  const http = params.http ?? fetch
  const now = params.now ?? Date.now()
  const allowedOrigins = params.allowedOrigins ?? new Set<string>([
    new URL(params.expectedIssuer).origin,
    new URL(params.jwksUri).origin,
  ])

  let keys = await fetchJwksKeys(params.jwksUri, allowedOrigins, http, now, false)
  let candidates = selectCandidateJwks(keys, alg, kid, spec)
  if (candidates.length === 0 && kid) {
    // Handle key rotation by forcing a single JWKS refresh when kid is unknown.
    keys = await fetchJwksKeys(params.jwksUri, allowedOrigins, http, now, true)
    candidates = selectCandidateJwks(keys, alg, kid, spec)
  }
  if (candidates.length === 0)
    throw new OidcAuthError(401, 'invalid_signature', 'No matching JWK found for ID token')

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8')
  const signature = Buffer.from(signatureB64, 'base64url')

  let signatureValid = false
  for (const jwk of candidates) {
    try {
      const publicKey = createPublicKey({ key: jwk, format: 'jwk' })
      if (spec.verifySignature(signingInput, publicKey, signature)) {
        signatureValid = true
        break
      }
    }
    catch {
      // Try remaining candidate keys
    }
  }
  if (!signatureValid)
    throw new OidcAuthError(401, 'invalid_signature', 'ID token signature verification failed')

  let claims: Record<string, unknown>
  try {
    claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Record<string, unknown>
  }
  catch {
    throw new OidcAuthError(401, 'invalid_token', 'Invalid ID token claims')
  }

  if (!claims || typeof claims !== 'object')
    throw new OidcAuthError(401, 'invalid_token', 'Invalid ID token claims')

  const iss = typeof claims.iss === 'string' ? trimTrailingSlashes(claims.iss) : ''
  if (!iss || iss !== trimTrailingSlashes(params.expectedIssuer))
    throw new OidcAuthError(401, 'issuer_mismatch', 'ID token issuer mismatch')

  const audValid = typeof claims.aud === 'string'
    ? claims.aud === params.expectedClientId
    : Array.isArray(claims.aud) && claims.aud.includes(params.expectedClientId)
  if (!audValid)
    throw new OidcAuthError(401, 'audience_mismatch', 'ID token audience mismatch')

  if (claims.azp !== undefined && claims.azp !== params.expectedClientId)
    throw new OidcAuthError(401, 'audience_mismatch', 'ID token authorized party mismatch')

  const nowSec = Math.floor(now / 1000)
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp + CLOCK_SKEW_SECONDS <= nowSec)
    throw new OidcAuthError(401, 'token_expired', 'ID token has expired')

  if (claims.nbf !== undefined) {
    if (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf) || claims.nbf - CLOCK_SKEW_SECONDS > nowSec)
      throw new OidcAuthError(401, 'token_not_active', 'ID token is not valid yet')
  }

  if (claims.iat !== undefined && (typeof claims.iat !== 'number' || !Number.isFinite(claims.iat)))
    throw new OidcAuthError(401, 'invalid_token', 'ID token iat claim is invalid')

  if (typeof claims.nonce !== 'string' || !constantTimeEqualStrings(claims.nonce, params.expectedNonce))
    throw new OidcAuthError(401, 'nonce_mismatch', 'ID token nonce mismatch')

  const sub = typeof claims.sub === 'string' ? claims.sub.trim() : ''
  if (!sub)
    throw new OidcAuthError(401, 'invalid_token', 'ID token is missing sub claim')

  return {
    ...claims,
    sub,
    iss,
    aud: claims.aud as string | string[],
    nonce: claims.nonce,
    exp: claims.exp,
  }
}

export async function startOidcLogin(params: {
  returnTo?: string
  requestOrigin: string
  config: ServerConfig
  deps?: OidcDependencies
}): Promise<{ authorizeUrl: string, tx: OidcAuthTx, secureCookies: boolean }> {
  if (!isOidcConfigured(params.config))
    throw new OidcAuthError(401, 'not_configured', 'OIDC sign-in is not configured')

  const discovery = await discoverOidcMetadata(params.config, params.deps)
  const normalizedReq = trimTrailingSlashes(params.requestOrigin.trim())
  const normalizedCfg = trimTrailingSlashes(params.config.siteOrigin.trim())
  const effectiveOrigin = isLoopbackOrigin(normalizedReq) ? normalizedReq : normalizedCfg
  const redirectUri = params.config.oidcRedirectUri || `${effectiveOrigin}/api/auth/oidc/callback`
  const secureCookies = isSecureOidcCookie(params.requestOrigin, params.config.siteOrigin)

  const state = randomBytes(24).toString('base64url')
  const nonce = randomBytes(24).toString('base64url')
  const codeVerifier = randomBytes(32).toString('base64url')
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')

  const authorizeUrl = new URL(discovery.authorizationEndpoint)
  authorizeUrl.searchParams.set('response_type', 'code')
  authorizeUrl.searchParams.set('scope', OIDC_SCOPE)
  authorizeUrl.searchParams.set('client_id', params.config.oidcClientId!)
  authorizeUrl.searchParams.set('redirect_uri', redirectUri)
  authorizeUrl.searchParams.set('state', state)
  authorizeUrl.searchParams.set('nonce', nonce)
  authorizeUrl.searchParams.set('code_challenge', codeChallenge)
  authorizeUrl.searchParams.set('code_challenge_method', 'S256')

  const now = params.deps?.now ?? Date.now()
  return {
    authorizeUrl: authorizeUrl.toString(),
    tx: {
      state,
      nonce,
      codeVerifier,
      redirectUri,
      issuer: discovery.issuer,
      returnTo: sanitizeReturnTo(params.returnTo),
      exp: now + TX_TTL_SECONDS * 1000,
    },
    secureCookies,
  }
}

async function fetchUserInfoClaims(params: {
  userinfoEndpoint: string
  accessToken: string
  expectedSub: string
  allowedOrigins: ReadonlySet<string>
  http: typeof fetch
}): Promise<Record<string, unknown> | null> {
  try {
    const safeUrl = assertSafeAuthUrl(params.userinfoEndpoint, params.allowedOrigins).toString()
    const res = await params.http(safeUrl, {
      headers: { Authorization: `Bearer ${params.accessToken}` },
      signal: AbortSignal.timeout(8_000),
    })
    if (!res.ok)
      return null
    const data = await res.json() as Record<string, unknown>
    if (!data || typeof data !== 'object')
      return null
    if (typeof data.sub !== 'string' || data.sub.trim() !== params.expectedSub)
      throw new OidcAuthError(401, 'subject_mismatch', 'OIDC userinfo subject mismatch')
    return data
  }
  catch (err) {
    if (err instanceof OidcAuthError)
      throw err
    return null
  }
}

export async function completeOidcCallback(params: {
  code: string
  state: string
  iss?: string
  tx: OidcAuthTx
  config: ServerConfig
  deps?: OidcDependencies
}): Promise<{ user: AdminUser, returnTo: string }> {
  if (!isOidcConfigured(params.config))
    throw new OidcAuthError(401, 'not_configured', 'OIDC sign-in is not configured')
  if (!params.code || !params.state || !constantTimeEqualStrings(params.state, params.tx.state))
    throw new OidcAuthError(401, 'invalid_state', 'Invalid OIDC callback state')
  if (params.tx.issuer !== params.config.oidcIssuer)
    throw new OidcAuthError(401, 'issuer_mismatch', 'OIDC transaction issuer mismatch')
  if (params.iss && trimTrailingSlashes(params.iss) !== params.config.oidcIssuer)
    throw new OidcAuthError(401, 'issuer_mismatch', 'OIDC issuer mismatch')

  const deps = params.deps ?? {}
  const http = deps.http ?? fetch
  const now = deps.now ?? Date.now()
  const allowedOrigins = buildAllowedOrigins(params.config, deps.allowedOrigins)
  const discovery = await discoverOidcMetadata(params.config, deps)

  const tokenBody = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.tx.redirectUri,
    client_id: params.config.oidcClientId!,
    code_verifier: params.tx.codeVerifier,
  })
  if (params.config.oidcClientSecret)
    tokenBody.set('client_secret', params.config.oidcClientSecret)

  const tokenRes = await http(assertSafeAuthUrl(discovery.tokenEndpoint, allowedOrigins).toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': 'application/json',
    },
    body: tokenBody.toString(),
    signal: AbortSignal.timeout(15_000),
  })
  if (!tokenRes.ok) {
    const detail = await tokenRes.text().catch(() => '')
    throw new OidcAuthError(
      401,
      'token_exchange_failed',
      `OIDC token exchange failed (${tokenRes.status})${detail ? `: ${detail.slice(0, 120)}` : ''}`,
    )
  }

  const tokenData = await tokenRes.json() as {
    id_token?: string
    access_token?: string
  }
  if (!tokenData.id_token || typeof tokenData.id_token !== 'string')
    throw new OidcAuthError(401, 'missing_id_token', 'OIDC token response did not include an id_token')

  const claims = await verifyOidcIdToken({
    idToken: tokenData.id_token,
    expectedIssuer: params.config.oidcIssuer!,
    expectedClientId: params.config.oidcClientId!,
    expectedNonce: params.tx.nonce,
    jwksUri: discovery.jwksUri,
    allowedOrigins,
    http,
    now,
  })

  const idEmail = normalizeEmail(claims.email)
  let email = idEmail
  let emailVerified = idEmail && typeof claims.email_verified === 'boolean' ? claims.email_verified : undefined
  let name = normalizeOptionalString(claims.name, 128)
  let preferredUsername = normalizeOptionalString(claims.preferred_username, 128)
  let picture = sanitizeExternalUrl(typeof claims.picture === 'string' ? claims.picture : undefined)

  if (tokenData.access_token && discovery.userinfoEndpoint) {
    const userInfo = await fetchUserInfoClaims({
      userinfoEndpoint: discovery.userinfoEndpoint,
      accessToken: tokenData.access_token,
      expectedSub: claims.sub,
      allowedOrigins,
      http,
    })
    if (userInfo) {
      if (!email) {
        const uiEmail = normalizeEmail(userInfo.email)
        if (uiEmail) {
          email = uiEmail
          emailVerified = typeof userInfo.email_verified === 'boolean' ? userInfo.email_verified : undefined
        }
      }
      else if (emailVerified === undefined && typeof userInfo.email_verified === 'boolean') {
        const uiEmail = normalizeEmail(userInfo.email)
        if (uiEmail && uiEmail.toLowerCase() === email.toLowerCase())
          emailVerified = userInfo.email_verified
      }
      name ??= normalizeOptionalString(userInfo.name, 128)
      preferredUsername ??= normalizeOptionalString(userInfo.preferred_username, 128)
      picture ??= sanitizeExternalUrl(typeof userInfo.picture === 'string' ? userInfo.picture : undefined)
    }
  }

  const user: AdminUser = {
    sub: claims.sub,
    ...(email ? { email } : {}),
    ...(emailVerified !== undefined ? { emailVerified } : {}),
    ...(name ? { name } : {}),
    ...(preferredUsername ? { preferredUsername } : {}),
    ...(picture ? { picture } : {}),
  }

  if (!isAllowedAdminUser(user, params.config))
    throw new OidcAuthError(403, 'access_denied', 'This account is not allowed to sign in as admin')

  return {
    user,
    returnTo: sanitizeReturnTo(params.tx.returnTo),
  }
}

export function setOidcTxCookie(event: H3Event, tx: OidcAuthTx, secret: string, secure: boolean): void {
  setCookie(event, OIDC_TX_COOKIE, sealOidcTx(tx, secret), {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: TX_TTL_SECONDS,
  })
}

export function readAndClearOidcTxCookie(event: H3Event, secret: string, secure: boolean, now = Date.now()): OidcAuthTx | null {
  const raw = getCookie(event, OIDC_TX_COOKIE)
  deleteCookie(event, OIDC_TX_COOKIE, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
  })
  return unsealOidcTx(raw, secret, now)
}

export function setAdminSessionCookie(event: H3Event, user: AdminUser, secret: string, secure: boolean): void {
  setCookie(event, ADMIN_SESSION_COOKIE, signAdminSession(user, secret), {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  })
}

export function readAdminSession(event: H3Event, config: ServerConfig, now = Date.now()): AdminUser | null {
  const secret = resolveOidcSessionSecret(config)
  if (!isOidcConfigured(config) || !secret)
    return null
  const user = verifyAdminSession(getCookie(event, ADMIN_SESSION_COOKIE), secret, now)
  if (!user || !isAllowedAdminUser(user, config))
    return null
  return user
}

export function clearAdminSession(event: H3Event, config: ServerConfig, requestOrigin?: string): void {
  const secure = isSecureOidcCookie(
    requestOrigin ?? getOidcRequestOrigin(event, config.siteOrigin),
    config.siteOrigin,
  )
  const opts = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure,
    path: '/',
  }
  deleteCookie(event, ADMIN_SESSION_COOKIE, opts)
  deleteCookie(event, OIDC_TX_COOKIE, opts)
}

export function assertSameOriginCsrf(event: H3Event, config: ServerConfig): void {
  const method = getMethod(event).toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS')
    return

  const allowed = new Set<string>()
  let configuredOrigin = ''
  try {
    configuredOrigin = new URL(config.siteOrigin).origin
    allowed.add(configuredOrigin)
  }
  catch {}

  const requestOrigin = getOidcRequestOrigin(event, config.siteOrigin)
  try {
    const parsedReqOrigin = new URL(requestOrigin).origin
    if (isLoopbackOrigin(parsedReqOrigin) || (configuredOrigin && parsedReqOrigin === configuredOrigin))
      allowed.add(parsedReqOrigin)
  }
  catch {}

  const originHeader = getRequestHeader(event, 'origin')?.trim()
  if (originHeader) {
    let parsed: URL
    try {
      parsed = new URL(originHeader)
    }
    catch {
      throw createError({ statusCode: 403, statusMessage: 'Forbidden', message: 'Invalid Origin header' })
    }
    if (!allowed.has(parsed.origin))
      throw createError({ statusCode: 403, statusMessage: 'Forbidden', message: 'Cross-origin request rejected' })
    return
  }

  const refererHeader = getRequestHeader(event, 'referer')?.trim()
  if (refererHeader) {
    let parsed: URL
    try {
      parsed = new URL(refererHeader)
    }
    catch {
      throw createError({ statusCode: 403, statusMessage: 'Forbidden', message: 'Invalid Referer header' })
    }
    if (!allowed.has(parsed.origin))
      throw createError({ statusCode: 403, statusMessage: 'Forbidden', message: 'Cross-origin referer rejected' })
    return
  }

  throw createError({ statusCode: 403, statusMessage: 'Forbidden', message: 'Origin or Referer header required' })
}

export function requireAdminSession(event: H3Event, config: ServerConfig, now = Date.now()): AdminUser {
  const user = readAdminSession(event, config, now)
  if (!user)
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized', message: 'Admin authentication required' })
  assertSameOriginCsrf(event, config)
  return user
}
