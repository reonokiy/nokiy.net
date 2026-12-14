import type { PdsWriter } from './client'
import { DEFAULT_BSKY_HANDLE, DEFAULT_SITE_ORIGIN } from '../../../shared/atproto'
import { createPdsWriter } from './client'

export function guessImageMimeType(filePath: string): string {
  const lower = filePath.toLowerCase()
  if (lower.endsWith('.png'))
    return 'image/png'
  if (lower.endsWith('.webp'))
    return 'image/webp'
  if (lower.endsWith('.avif'))
    return 'image/avif'
  if (lower.endsWith('.jxl'))
    return 'image/jxl'
  if (lower.endsWith('.gif'))
    return 'image/gif'
  return 'image/jpeg'
}

export function createCliPdsWriter(env: NodeJS.ProcessEnv = process.env): PdsWriter {
  const pdsUrl = env.PDS_URL || 'https://pds.nokiy.net'
  const identifier = env.PDS_IDENTIFIER || DEFAULT_BSKY_HANDLE
  const appPassword = env.PDS_APP_PASSWORD
  if (!appPassword)
    throw new Error('PDS_APP_PASSWORD environment variable is required')
  return createPdsWriter({ pdsUrl, identifier, appPassword })
}

export async function triggerSiteSync(rev?: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const siteOrigin = (env.SITE_ORIGIN || DEFAULT_SITE_ORIGIN).replace(/\/+$/, '')
  const token = env.SYNC_API_TOKEN
  if (!token)
    return
  const res = await fetch(`${siteOrigin}/api/sync/repo`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ force: !rev, rev }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok)
    console.warn(`Sync trigger returned HTTP ${res.status}`)
  else
    process.stdout.write('Triggered nokiy.net Restate repo sync\n')
}

export async function syncLatestCommitToSite(writer: PdsWriter, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const { did } = await writer.getSession()
  const latest = await writer.getLatestCommit(did).catch(() => null)
  await triggerSiteSync(latest?.rev, env)
}
