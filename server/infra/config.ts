import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_BSKY_HANDLE, DEFAULT_MAIN_DID, DEFAULT_SITE_ORIGIN, normalizeTimeZone } from '../../shared/atproto'

export interface ServerConfig {
  port: number
  restatePort: number
  siteOrigin: string
  siteTimeZone: string
  mainDid: string
  bskyHandle: string
  pdsInternalUrl: string
  plcDirectoryUrl: string
  bskyAppViewUrl: string
  databaseUrl?: string
  restateIngressUrl?: string
  syncApiToken?: string
  mainIdentifier?: string
  mainAppPassword?: string
  guestbookDid?: string
  guestbookIdentifier?: string
  guestbookAppPassword?: string
  authSessionSecret?: string
  altchaHmacSecret?: string
  altchaMaxCounter: number
  allowUnverifiedAnonymousInDev: boolean
  pollIntervalMinutes: number
  commentCooldownSeconds: number
  outlineApiUrl?: string
  outlinePublicUrl?: string
  outlineCollection?: string
  outlineApiKey?: string
  outlineWebhookSecret?: string
  outlinePollIntervalMinutes: number
  telegramBotToken?: string
  telegramWebhookSecret?: string
  telegramChannelId?: string
  telegramChannelUsername?: string
  telegramApiBaseUrl: string
  telegramAlbumDebounceSeconds: number
  telegramCrosspostBsky: boolean
  oidcIssuer?: string
  oidcInternalUrl?: string
  oidcClientId?: string
  oidcClientSecret?: string
  oidcRedirectUri?: string
  oidcAllowedSubjects: string[]
  oidcAllowedEmails: string[]
  internalAdminPort: number
  syncInternalUrl?: string
  mediaCacheDir?: string
  mediaCacheMaxBytes: number
}

function parseIntEnv(
  value: string | undefined,
  fallback: number,
  options?: { min?: number, max?: number },
): number {
  if (!value?.trim())
    return fallback
  const parsed = Number.parseInt(value.trim(), 10)
  if (!Number.isFinite(parsed))
    return fallback
  if (options?.min !== undefined && parsed < options.min)
    return options.min
  if (options?.max !== undefined && parsed > options.max)
    return options.max
  return parsed
}

function trimTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '')
}

function parseOptionalUrlEnv(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimTrailingSlashes(trimmed) : undefined
}

function resolveMediaCacheDir(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  if (!trimmed)
    return join(tmpdir(), 'nokiy-media-cache')
  if (['none', 'off', 'false'].includes(trimmed.toLowerCase()))
    return undefined
  return trimmed
}

function parseCsvEnv(value: string | undefined, options?: { lowercase?: boolean }): string[] {
  if (!value?.trim())
    return []
  return value
    .split(',')
    .map(item => (options?.lowercase ? item.trim().toLowerCase() : item.trim()))
    .filter(Boolean)
}

export function loadServerConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  const outlineApiUrlRaw = env.OUTLINE_API_URL || env.NUXT_OUTLINE_BASE_URL || undefined
  const outlinePublicUrlRaw = env.OUTLINE_PUBLIC_URL || outlineApiUrlRaw || 'https://docs.nokiy.net'

  return {
    port: parseIntEnv(env.PORT, 3000, { min: 1, max: 65535 }),
    restatePort: parseIntEnv(env.RESTATE_PORT, 9080, { min: 1, max: 65535 }),
    siteOrigin: trimTrailingSlashes(env.SITE_ORIGIN || DEFAULT_SITE_ORIGIN),
    siteTimeZone: normalizeTimeZone(env.SITE_TIMEZONE),
    mainDid: env.ATPROTO_MAIN_DID || env.MAIN_DID || DEFAULT_MAIN_DID,
    bskyHandle: env.ATPROTO_BSKY_HANDLE || env.BSKY_HANDLE || DEFAULT_BSKY_HANDLE,
    pdsInternalUrl: trimTrailingSlashes(env.PDS_INTERNAL_URL || 'https://pds.nokiy.net'),
    plcDirectoryUrl: trimTrailingSlashes(env.PLC_DIRECTORY_URL || 'https://plc.directory'),
    bskyAppViewUrl: trimTrailingSlashes(env.BSKY_APPVIEW_URL || 'https://public.api.bsky.app'),
    databaseUrl: env.DATABASE_URL || undefined,
    restateIngressUrl: env.RESTATE_INGRESS_URL
      ? trimTrailingSlashes(env.RESTATE_INGRESS_URL)
      : undefined,
    syncApiToken: env.SYNC_API_TOKEN || undefined,
    mainIdentifier: env.ATPROTO_MAIN_IDENTIFIER || env.PDS_IDENTIFIER || undefined,
    mainAppPassword: env.ATPROTO_MAIN_APP_PASSWORD || env.PDS_APP_PASSWORD || undefined,
    guestbookDid: env.GUESTBOOK_DID || undefined,
    guestbookIdentifier: env.GUESTBOOK_IDENTIFIER || undefined,
    guestbookAppPassword: env.GUESTBOOK_APP_PASSWORD || undefined,
    authSessionSecret: env.AUTH_SESSION_SECRET || env.ALTCHA_HMAC_SECRET || undefined,
    altchaHmacSecret: env.ALTCHA_HMAC_SECRET || undefined,
    altchaMaxCounter: parseIntEnv(env.ALTCHA_MAX_COUNTER, 50_000, { min: 100, max: 5_000_000 }),
    allowUnverifiedAnonymousInDev: env.ALLOW_UNVERIFIED_ANONYMOUS_IN_DEV === 'true',
    pollIntervalMinutes: parseIntEnv(
      env.PDS_POLL_INTERVAL_MINUTES || env.POLL_INTERVAL_MINUTES,
      5,
      { min: 1, max: 1440 },
    ),
    commentCooldownSeconds: parseIntEnv(env.COMMENT_COOLDOWN_SECONDS, 60, { min: 5, max: 3600 }),
    outlineApiUrl: outlineApiUrlRaw ? trimTrailingSlashes(outlineApiUrlRaw) : undefined,
    outlinePublicUrl: outlinePublicUrlRaw ? trimTrailingSlashes(outlinePublicUrlRaw) : undefined,
    outlineCollection: env.OUTLINE_COLLECTION_ID || env.NUXT_OUTLINE_COLLECTION || undefined,
    outlineApiKey: env.OUTLINE_API_KEY || env.NUXT_OUTLINE_API_KEY || undefined,
    outlineWebhookSecret: env.OUTLINE_WEBHOOK_SIGNING_SECRET || env.NUXT_OUTLINE_WEBHOOK_SECRET || undefined,
    outlinePollIntervalMinutes: parseIntEnv(env.OUTLINE_POLL_INTERVAL_MINUTES, 15, { min: 1, max: 1440 }),
    telegramBotToken: env.TELEGRAM_BOT_TOKEN?.trim() || undefined,
    telegramWebhookSecret: env.TELEGRAM_WEBHOOK_SECRET?.trim() || undefined,
    telegramChannelId: env.TELEGRAM_CHANNEL_ID?.trim() || undefined,
    telegramChannelUsername: env.TELEGRAM_CHANNEL_USERNAME?.trim().replace(/^@/, '') || undefined,
    telegramApiBaseUrl: trimTrailingSlashes(env.TELEGRAM_API_BASE_URL || 'https://api.telegram.org'),
    telegramAlbumDebounceSeconds: parseIntEnv(env.TELEGRAM_ALBUM_DEBOUNCE_SECONDS, 3, { min: 1, max: 30 }),
    telegramCrosspostBsky: env.TELEGRAM_CROSSPOST_BSKY === 'true',
    oidcIssuer: parseOptionalUrlEnv(env.OIDC_ISSUER),
    oidcInternalUrl: parseOptionalUrlEnv(env.OIDC_INTERNAL_URL),
    oidcClientId: env.OIDC_CLIENT_ID?.trim() || undefined,
    oidcClientSecret: env.OIDC_CLIENT_SECRET?.trim() || undefined,
    oidcRedirectUri: env.OIDC_REDIRECT_URI?.trim() || undefined,
    oidcAllowedSubjects: parseCsvEnv(env.OIDC_ALLOWED_SUBJECTS),
    oidcAllowedEmails: parseCsvEnv(env.OIDC_ALLOWED_EMAILS, { lowercase: true }),
    internalAdminPort: parseIntEnv(env.INTERNAL_ADMIN_PORT, 9081, { min: 1, max: 65535 }),
    syncInternalUrl: parseOptionalUrlEnv(env.SYNC_INTERNAL_URL),
    mediaCacheDir: resolveMediaCacheDir(env.MEDIA_CACHE_DIR),
    mediaCacheMaxBytes: parseIntEnv(env.MEDIA_CACHE_MAX_BYTES, 64 * 1024 * 1024, { min: 1_048_576, max: 2_147_483_648 }),
  }
}
