import type { Challenge, Payload } from 'altcha-lib'
import { createHash } from 'node:crypto'
import { CappedMap, createChallenge, randomInt, verifySolution } from 'altcha-lib'
import { deriveKey as deriveShaKey } from 'altcha-lib/algorithms/sha'

export interface AltchaVerifyResult {
  verified: boolean
  challengeNonce?: string
  error?: string
}

export interface AltchaService {
  createChallenge: () => Promise<Challenge>
  verifyPayload: (rawPayload: string | Payload) => Promise<AltchaVerifyResult>
}

function parseAltchaPayload(raw: string | Payload): Payload | null {
  if (typeof raw === 'object' && raw !== null)
    return raw
  if (typeof raw !== 'string' || !raw.trim())
    return null
  try {
    const trimmed = raw.trim()
    const json = trimmed.startsWith('{')
      ? trimmed
      : Buffer.from(trimmed, 'base64').toString('utf8')
    const parsed = JSON.parse(json) as Partial<Payload> | null
    if (
      parsed
      && typeof parsed === 'object'
      && parsed.challenge
      && typeof parsed.challenge === 'object'
      && parsed.solution
      && typeof parsed.solution === 'object'
    ) {
      return parsed as Payload
    }
    return null
  }
  catch {
    return null
  }
}

export function createAltchaService(options: {
  hmacSecret: string
  maxCounter?: number
  ttlSeconds?: number
}): AltchaService {
  const hmacSignatureSecret = options.hmacSecret
  const hmacKeySignatureSecret = createHash('sha256')
    .update(`altcha-key:${options.hmacSecret}`)
    .digest('hex')
  const maxCounter = Math.max(1000, options.maxCounter ?? 30_000)
  const ttlSeconds = Math.max(60, options.ttlSeconds ?? 300)
  const usedNonces = new CappedMap<string, boolean>({ maxSize: 10_000 })

  return {
    async createChallenge() {
      const counter = randomInt(Math.floor(maxCounter * 0.15), maxCounter)
      return createChallenge({
        algorithm: 'SHA-256',
        cost: 1,
        counter,
        deriveKey: deriveShaKey,
        expiresAt: Math.floor(Date.now() / 1000) + ttlSeconds,
        hmacSignatureSecret,
        hmacKeySignatureSecret,
      })
    },

    async verifyPayload(rawPayload: string | Payload): Promise<AltchaVerifyResult> {
      const payload = parseAltchaPayload(rawPayload)
      if (!payload)
        return { verified: false, error: 'Invalid verification payload' }

      const nonce = payload.challenge?.parameters?.nonce
      if (typeof nonce !== 'string' || !nonce.trim())
        return { verified: false, error: 'Missing verification challenge nonce' }

      if (usedNonces.get(nonce))
        return { verified: false, error: 'Verification challenge already used, please retry' }

      const result = await verifySolution({
        challenge: payload.challenge,
        solution: payload.solution,
        deriveKey: deriveShaKey,
        hmacSignatureSecret,
        hmacKeySignatureSecret,
      })

      if (result.expired)
        return { verified: false, error: 'Verification expired, please try again' }
      if (!result.verified)
        return { verified: false, error: 'Verification failed, please try again' }

      usedNonces.set(nonce, true)
      return { verified: true, challengeNonce: nonce }
    },
  }
}
