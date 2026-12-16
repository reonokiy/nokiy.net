import type { CSSProperties } from 'vue'
import type { AdaptiveImageFormat, PhotoItem } from '#shared/atproto'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'

dayjs.extend(utc)

export interface PhotoExifEntry {
  label: string
  value: string
}

function isSafePlaceholderUrl(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.startsWith('data:image/')
    || trimmed.startsWith('/')
    || trimmed.startsWith('https://')
    || trimmed.startsWith('http://')
}

export interface PhotoPlaceholderStyleOptions {
  /** Use smaller blur radius and overscan for compact thumbnails (e.g. filmstrip). */
  compact?: boolean
}

export function getPhotoPlaceholderStyle(
  photo: Pick<PhotoItem, 'placeholder'>,
  options: PhotoPlaceholderStyleOptions = {},
): CSSProperties {
  if (!photo.placeholder || !isSafePlaceholderUrl(photo.placeholder))
    return {}
  const escaped = photo.placeholder.replace(/"/g, '%22')
  const overscan = options.compact ? '-16px' : '-32px'
  const blurRadius = options.compact ? '10px' : '20px'
  return {
    inset: overscan,
    backgroundImage: `url("${escaped}")`,
    backgroundSize: 'cover',
    backgroundPosition: 'center',
    filter: `blur(${blurRadius}) saturate(1.1)`,
  }
}

export function getPhotoAspectStyle(photo: Pick<PhotoItem, 'width' | 'height'>): CSSProperties {
  if (!photo.width || !photo.height || photo.width <= 0 || photo.height <= 0)
    return {}
  return { aspectRatio: `${photo.width} / ${photo.height}` }
}

export interface AdaptivePhotoSources {
  jxl?: string
  avif?: string
  webp?: string
  fallback: string
}

export type LossyAdaptiveImageFormat = Exclude<AdaptiveImageFormat, 'jxl'>

export function isAdaptiveImagePath(url?: string): boolean {
  if (!url)
    return false
  return url.startsWith('/api/blob/') || url.startsWith('/api/link-preview/thumb/')
}

export function resolveLossyImageFormat(
  support: Partial<{ avif: boolean | null, webp: boolean | null }>,
): LossyAdaptiveImageFormat | undefined {
  if (support.avif === true)
    return 'avif'
  if (support.avif === false && support.webp === true)
    return 'webp'
  if (support.avif === false && support.webp === false)
    return 'jpeg'
  return undefined
}

export function shouldSkipPhotoPreload(): boolean {
  if (typeof navigator === 'undefined')
    return true
  const connection = (navigator as Navigator & {
    connection?: { saveData?: boolean, effectiveType?: string }
  }).connection
  if (!connection)
    return false
  return Boolean(connection.saveData)
    || connection.effectiveType === '2g'
    || connection.effectiveType === 'slow-2g'
}

const MAX_PREWARMED_PHOTO_URLS = 200
const prewarmedPhotoUrls = new Set<string>()
const MAX_LOADED_PHOTO_SOURCES = 400
const loadedPhotoSources = new Set<string>()

function buildLoadedPhotoKey(src: string, width?: number): string {
  return width ? `${src}::w=${width}` : src
}

export function markPhotoSourceLoaded(src?: string, width?: number): void {
  if (!src || typeof window === 'undefined')
    return
  const key = buildLoadedPhotoKey(src, width)
  if (loadedPhotoSources.has(key))
    return
  if (loadedPhotoSources.size >= MAX_LOADED_PHOTO_SOURCES) {
    const oldest = loadedPhotoSources.values().next().value
    if (oldest)
      loadedPhotoSources.delete(oldest)
  }
  loadedPhotoSources.add(key)
}

export function hasPhotoSourceLoaded(src?: string, width?: number): boolean {
  if (!src || typeof window === 'undefined' || loadedPhotoSources.size === 0)
    return false
  return loadedPhotoSources.has(buildLoadedPhotoKey(src, width))
}

export function prewarmPhotoUrl(url: string): boolean {
  if (!url || typeof window === 'undefined' || typeof Image === 'undefined')
    return false
  if (prewarmedPhotoUrls.has(url))
    return false
  if (prewarmedPhotoUrls.size >= MAX_PREWARMED_PHOTO_URLS) {
    const oldest = prewarmedPhotoUrls.values().next().value
    if (oldest)
      prewarmedPhotoUrls.delete(oldest)
  }
  prewarmedPhotoUrls.add(url)
  const img = new Image()
  img.decoding = 'async'
  img.src = url
  return true
}

export function waitForAnyImageReady(
  candidates: Array<HTMLImageElement | undefined>,
  timeoutMs = 120,
): Promise<void> {
  if (typeof window === 'undefined')
    return Promise.resolve()
  const targets = candidates.filter((el): el is HTMLImageElement => Boolean(el))
  if (!targets.length || targets.some(el => el.complete && el.naturalWidth > 0))
    return Promise.resolve()
  return new Promise((resolve) => {
    let settled = false
    let errorCount = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanups: Array<() => void> = []
    const finish = () => {
      if (settled)
        return
      settled = true
      if (timer)
        clearTimeout(timer)
      for (const cleanup of cleanups)
        cleanup()
      resolve()
    }
    const onTargetError = () => {
      errorCount += 1
      if (errorCount >= targets.length)
        finish()
    }
    timer = setTimeout(finish, timeoutMs)
    for (const el of targets) {
      el.addEventListener('load', finish, { once: true })
      el.addEventListener('error', onTargetError, { once: true })
      cleanups.push(() => {
        el.removeEventListener('load', finish)
        el.removeEventListener('error', onTargetError)
      })
    }
  })
}

export function withBlobImageParams(
  url: string,
  options: { width?: number | null, format?: AdaptiveImageFormat },
): string {
  if (!url || !isAdaptiveImagePath(url))
    return url

  const queryIndex = url.indexOf('?')
  const basePath = queryIndex >= 0 ? url.slice(0, queryIndex) : url
  const params = new URLSearchParams(queryIndex >= 0 ? url.slice(queryIndex + 1) : '')

  if (options.width === null)
    params.delete('w')
  else if (typeof options.width === 'number')
    params.set('w', String(options.width))
  if (options.format !== undefined)
    params.set('f', options.format)

  const qs = params.toString()
  return qs ? `${basePath}?${qs}` : basePath
}

export interface PhotoAdaptiveSourceOptions {
  /** Include full-resolution lossless JXL `<source>` (standalone photo viewing only). Defaults to `true`. */
  lossless?: boolean
}

export function getPhotoAdaptiveSources(
  url: string | undefined,
  width?: number,
  options: PhotoAdaptiveSourceOptions = {},
): AdaptivePhotoSources {
  if (!url)
    return { fallback: '' }
  if (!isAdaptiveImagePath(url))
    return { fallback: url }

  const includeLosslessJxl = options.lossless ?? true

  return {
    ...(includeLosslessJxl ? { jxl: withBlobImageParams(url, { width: null, format: 'jxl' }) } : {}),
    avif: withBlobImageParams(url, { width, format: 'avif' }),
    webp: withBlobImageParams(url, { width, format: 'webp' }),
    fallback: withBlobImageParams(url, { width, format: 'jpeg' }),
  }
}

export function getPreferredPhotoUrl(
  url: string | undefined,
  options: { width?: number, format?: AdaptiveImageFormat } = {},
): string {
  if (!url)
    return ''
  if (!isAdaptiveImagePath(url))
    return url
  if (options.format === 'jxl')
    return withBlobImageParams(url, { width: null, format: 'jxl' })
  return withBlobImageParams(url, { width: options.width, format: options.format })
}

export function extractBlobFormatFromUrl(url?: string): AdaptiveImageFormat | undefined {
  if (!url)
    return undefined
  const match = url.match(/[?&]f=(jxl|avif|webp|jpeg)(?:&|$)/i)
  return match ? match[1]!.toLowerCase() as AdaptiveImageFormat : undefined
}

export function getPhotoThumbnailUrl(photo: Pick<PhotoItem, 'url' | 'originalUrl'>): string {
  const candidate = photo.url || photo.originalUrl || ''
  if (candidate.startsWith('/api/blob/'))
    return withBlobImageParams(candidate, { width: 400, format: 'webp' })
  return candidate
}

export function formatPhotoDate(photo?: Pick<PhotoItem, 'takenAt' | 'createdAt'> | null): string | undefined {
  const raw = photo?.takenAt || photo?.createdAt
  if (!raw)
    return undefined
  const parsed = dayjs.utc(raw)
  return parsed.isValid() ? parsed.format('YYYY-MM-DD') : undefined
}

export function formatPhotoFullDate(photo?: Pick<PhotoItem, 'takenAt' | 'createdAt'> | null): string | undefined {
  const raw = photo?.takenAt || photo?.createdAt
  if (!raw)
    return undefined
  const parsed = dayjs.utc(raw)
  return parsed.isValid() ? parsed.format('MMM D, YYYY') : undefined
}

export function formatPhotoAperture(raw?: string): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed)
    return undefined
  const clean = trimmed.replace(/^f\//i, '')
  return clean ? `f/${clean}` : undefined
}

export function formatPhotoShutter(raw?: string): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed)
    return undefined
  return /s$/i.test(trimmed) ? trimmed : `${trimmed}s`
}

export function formatPhotoDimensions(width?: number, height?: number): string | undefined {
  if (!width || !height || width <= 0 || height <= 0)
    return undefined
  return `${width} × ${height}`
}

export function formatPhotoMegapixels(width?: number, height?: number): string | undefined {
  if (!width || !height || width <= 0 || height <= 0)
    return undefined
  return `${((width * height) / 1_000_000).toFixed(2)} MP`
}

export function buildPhotoExifEntries(photo?: PhotoItem | null): PhotoExifEntry[] {
  if (!photo)
    return []

  const list: PhotoExifEntry[] = []
  if (photo.camera)
    list.push({ label: 'Camera', value: photo.camera })
  if (photo.lens)
    list.push({ label: 'Lens', value: photo.lens })
  if (photo.exif.focalLength)
    list.push({ label: 'Focal', value: String(photo.exif.focalLength) })
  const aperture = formatPhotoAperture(photo.exif.aperture != null ? String(photo.exif.aperture) : undefined)
  if (aperture)
    list.push({ label: 'Aperture', value: aperture })
  const shutter = formatPhotoShutter(photo.exif.shutter != null ? String(photo.exif.shutter) : undefined)
  if (shutter)
    list.push({ label: 'Shutter', value: shutter })
  if (photo.exif.iso != null)
    list.push({ label: 'ISO', value: String(photo.exif.iso) })
  const dimensions = formatPhotoDimensions(photo.width, photo.height)
  if (dimensions)
    list.push({ label: 'Size', value: dimensions })
  return list
}
