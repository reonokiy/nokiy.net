import { createHash, timingSafeEqual } from 'node:crypto'

export function hashEmailForAvatar(email?: string): string | undefined {
  const normalized = email?.trim().toLowerCase()
  if (!normalized || !normalized.includes('@'))
    return undefined
  return createHash('sha256').update(normalized).digest('hex')
}

export function sanitizeExternalUrl(raw?: string): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed || trimmed.length > 2048)
    return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      return undefined
    return parsed.href
  }
  catch {
    return undefined
  }
}

export function verifySecretToken(provided: string | undefined, expected: string | undefined): boolean {
  if (!provided || !expected)
    return false
  const trimmed = provided.trim()
  if (!trimmed)
    return false
  const providedDigest = createHash('sha256').update(trimmed).digest()
  const expectedDigest = createHash('sha256').update(expected).digest()
  return timingSafeEqual(providedDigest, expectedDigest)
}

export function verifyBearerToken(authHeader: string | undefined, expectedToken: string | undefined): boolean {
  if (!expectedToken || !authHeader)
    return false
  const trimmed = authHeader.trim()
  if (!trimmed.toLowerCase().startsWith('bearer '))
    return false
  return verifySecretToken(trimmed.slice(7), expectedToken)
}

export function extractClientIp(headers: Headers): string {
  const cfIp = headers.get('cf-connecting-ip')?.trim()
  if (cfIp)
    return cfIp
  const xff = headers.get('x-forwarded-for')
  if (xff) {
    const first = xff.split(',')[0]?.trim()
    if (first)
      return first
  }
  return headers.get('x-real-ip')?.trim() || 'unknown'
}
