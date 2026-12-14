import type { SiteRuntimeConfig } from '../../shared/atproto'
import type { RestateTriggerClient } from '../workflows/client'
import type { ServerConfig } from './config'
import type { ContentRepository } from './db/repository'
import type { MediaTranscodeCache } from './media/transcode-cache'
import type { PdsReader } from './pds/client'
import type { AltchaService, SlidingWindowRateLimiter } from './security'
import { randomBytes } from 'node:crypto'
import { createRestateIngressClient } from '../workflows/client'
import { loadServerConfig } from './config'
import { seedRepositoryFromWorkspace } from './db/local-seed'
import { createMemoryRepository } from './db/memory.repo'
import { createPgRepository } from './db/repository'
import { createDiskTranscodeCache } from './media/transcode-cache'
import { createPdsReader } from './pds/client'
import { createAltchaService, createSlidingWindowRateLimiter } from './security'

export interface NitroRuntimeContext {
  config: ServerConfig
  repo: ContentRepository
  pdsReader: PdsReader
  restateClient?: RestateTriggerClient
  altcha?: AltchaService
  runtimeConfig: SiteRuntimeConfig
  authSecret: string
  anonymousLimiter: SlidingWindowRateLimiter
  bskyCommentLimiter: SlidingWindowRateLimiter
  bskyAuthLimiter: SlidingWindowRateLimiter
  refreshLimiter: SlidingWindowRateLimiter
  mediaTranscodeCache: MediaTranscodeCache
  localStaticPhotoResolver?: (cid: string) => Promise<{ bytes: Uint8Array, contentType: string } | null>
}

let cachedContextPromise: Promise<NitroRuntimeContext> | undefined

async function initRuntimeContext(): Promise<NitroRuntimeContext> {
  const isDev = process.env.NODE_ENV !== 'production'
  const config = loadServerConfig({
    ...process.env,
    ...(isDev && !process.env.ALTCHA_HMAC_SECRET && process.env.ALLOW_UNVERIFIED_ANONYMOUS_IN_DEV === undefined
      ? { ALLOW_UNVERIFIED_ANONYMOUS_IN_DEV: 'true' }
      : {}),
  })

  let repo: ContentRepository
  let localStaticPhotoResolver: NitroRuntimeContext['localStaticPhotoResolver']

  if (config.databaseUrl) {
    repo = createPgRepository(config.databaseUrl)
  }
  else {
    repo = createMemoryRepository()
    const seeded = await seedRepositoryFromWorkspace(repo)
    localStaticPhotoResolver = seeded.blobResolver
  }

  const pdsReader = createPdsReader(config.pdsInternalUrl)
  const mediaTranscodeCache = createDiskTranscodeCache({
    dir: config.mediaCacheDir,
    maxBytes: config.mediaCacheMaxBytes,
  })
  const restateClient = config.restateIngressUrl
    ? createRestateIngressClient(config.restateIngressUrl)
    : undefined

  const altcha = config.altchaHmacSecret
    ? createAltchaService({
        hmacSecret: config.altchaHmacSecret,
        maxCounter: config.altchaMaxCounter,
      })
    : undefined

  const authSecret = config.authSessionSecret || (isDev ? randomBytes(32).toString('hex') : '')

  const runtimeConfig: SiteRuntimeConfig = {
    siteOrigin: config.siteOrigin,
    mainDid: config.mainDid,
    bskyHandle: config.bskyHandle,
    oauthEnabled: Boolean(authSecret),
    anonymousCommentsEnabled: Boolean(altcha || config.allowUnverifiedAnonymousInDev),
    altchaChallengeUrl: altcha ? '/api/altcha/challenge' : undefined,
  }

  return {
    config,
    repo,
    pdsReader,
    restateClient,
    altcha,
    runtimeConfig,
    authSecret,
    anonymousLimiter: createSlidingWindowRateLimiter({ maxRequests: 5, windowMs: 10 * 60_000 }),
    bskyCommentLimiter: createSlidingWindowRateLimiter({ maxRequests: 15, windowMs: 10 * 60_000 }),
    bskyAuthLimiter: createSlidingWindowRateLimiter({ maxRequests: 20, windowMs: 10 * 60_000 }),
    refreshLimiter: createSlidingWindowRateLimiter({ maxRequests: 20, windowMs: 60_000 }),
    mediaTranscodeCache,
    localStaticPhotoResolver,
  }
}

export function getRuntimeContext(): Promise<NitroRuntimeContext> {
  cachedContextPromise ??= initRuntimeContext().catch((err) => {
    cachedContextPromise = undefined
    throw err
  })
  return cachedContextPromise
}

export function parseStrictNonNegativeInt(raw: string | undefined): number | null | undefined {
  if (raw === undefined || raw === '')
    return undefined
  if (!/^\d+$/.test(raw))
    return null
  const value = Number.parseInt(raw, 10)
  return Number.isSafeInteger(value) ? value : null
}
