export interface SiteRuntimeConfig {
  siteOrigin: string
  mainDid: string
  bskyHandle: string
  oauthEnabled: boolean
  anonymousCommentsEnabled: boolean
  altchaChallengeUrl?: string
  oidcEnabled?: boolean
  oidcLabel?: string
}

export function isValidTargetKey(targetKey: string): boolean {
  return /^(?:post:[\w/-]+|photo:[\w.:-]+|note:[\w.:-]+)$/i.test(targetKey)
    && !targetKey.includes('..')
    && targetKey.length <= 200
}
