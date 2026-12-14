import type { AdaptiveImageFormat } from '../../../shared/contracts/atproto'

export type { AdaptiveImageFormat } from '../../../shared/contracts/atproto'

export const ADAPTIVE_IMAGE_MIME: Record<AdaptiveImageFormat, string> = {
  jxl: 'image/jxl',
  avif: 'image/avif',
  webp: 'image/webp',
  jpeg: 'image/jpeg',
}

export const ADAPTIVE_IMAGE_EXT: Record<AdaptiveImageFormat, string> = {
  jxl: 'jxl',
  avif: 'avif',
  webp: 'webp',
  jpeg: 'jpg',
}

const MIME_TO_FORMAT: Record<string, AdaptiveImageFormat> = {
  'image/jxl': 'jxl',
  'image/avif': 'avif',
  'image/webp': 'webp',
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
}

const FORMAT_PRIORITY: Record<AdaptiveImageFormat, number> = {
  jxl: 4,
  avif: 3,
  webp: 2,
  jpeg: 1,
}

/** Parse optional `?f=` query param into a validated adaptive target format or `'auto'`. */
export function parseFormatParam(raw: unknown): AdaptiveImageFormat | 'auto' | null {
  if (raw === undefined || raw === null)
    return 'auto'
  if (typeof raw !== 'string')
    return null
  const normalized = raw.trim().toLowerCase()
  if (!normalized || normalized === 'auto')
    return 'auto'
  if (normalized === 'jpg' || normalized === 'jpeg')
    return 'jpeg'
  if (normalized === 'jxl' || normalized === 'avif' || normalized === 'webp')
    return normalized
  return null
}

/** Negotiate output format from HTTP `Accept` header using RFC 9110 `q` weights and `jxl > avif > webp > jpeg` tie-breaking. */
export function negotiateImageFormat(
  acceptHeader: string | undefined,
  options: { sourceIsJxl: boolean, hasResize: boolean },
): AdaptiveImageFormat {
  const bestByFormat = new Map<AdaptiveImageFormat, number>()

  if (acceptHeader) {
    for (const rawRange of acceptHeader.split(',')) {
      const parts = rawRange.split(';')
      const mediaType = parts[0]?.trim().toLowerCase()
      if (!mediaType)
        continue
      const format = MIME_TO_FORMAT[mediaType]
      if (!format)
        continue

      let q = 1
      let validQ = true
      for (const param of parts.slice(1)) {
        const [k, v] = param.split('=').map(s => s.trim().toLowerCase())
        if (k === 'q' && v !== undefined) {
          const parsed = Number.parseFloat(v)
          if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1) {
            validQ = false
            break
          }
          q = parsed
        }
      }
      if (!validQ || q <= 0)
        continue

      const prev = bestByFormat.get(format) ?? 0
      if (q > prev)
        bestByFormat.set(format, q)
    }
  }

  if (bestByFormat.size > 0) {
    let chosen: AdaptiveImageFormat | undefined
    let chosenQ = -1
    for (const [format, q] of bestByFormat) {
      if (
        q > chosenQ
        || (q === chosenQ && chosen !== undefined && FORMAT_PRIORITY[format] > FORMAT_PRIORITY[chosen])
      ) {
        chosen = format
        chosenQ = q
      }
    }
    if (chosen)
      return chosen
  }

  if (options.sourceIsJxl)
    return 'jpeg'
  return options.hasResize ? 'webp' : 'jpeg'
}
