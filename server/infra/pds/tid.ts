import { createHash } from 'node:crypto'

const TID_ALPHABET = '234567abcdefghijklmnopqrstuvwxyz'

export const ATPROTO_TID_REGEX = /^[2-7a-j][2-7a-z]{12}$/

export function isValidTid(value: string): boolean {
  return ATPROTO_TID_REGEX.test(value)
}

/**
 * Generates an AT Protocol spec-compliant 13-character base32-sortable TID
 * deterministically from timestamp + opaque content bytes so migrations remain
 * idempotent without exposing source filenames in `rkey`.
 */
export function generateDeterministicTid(
  timestampIso: string | undefined,
  seedBytes: Uint8Array | string,
): string {
  const parsedMs = timestampIso ? Date.parse(timestampIso) : Number.NaN
  const ms = Number.isFinite(parsedMs) && parsedMs > 0
    ? Math.floor(parsedMs)
    : Date.UTC(2024, 0, 1)

  const hash = createHash('sha256').update(seedBytes).digest()
  const subMsUs = BigInt(hash.readUInt16BE(0) % 1000)
  const clockId = BigInt(hash.readUInt16BE(2) & 0x3FF)
  const tidInt = ((BigInt(ms) * 1000n + subMsUs) << 10n) | clockId

  let out = ''
  for (let i = 12; i >= 0; i--)
    out += TID_ALPHABET[Number((tidInt >> BigInt(i * 5)) & 31n)]
  return out
}
