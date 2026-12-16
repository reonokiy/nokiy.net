import type { PhotoExif } from '../../../shared/atproto'
import ExifReader from 'exifreader'
import sharp from 'sharp'
import { normalizeCameraWithLensfun, normalizeLensWithLensfun } from '../gear/lensfun'
import { createSharpFromDecoded, decodeJxlToSharpInput, encodeImageToJxl, isJxlBuffer } from '../media/jxl'
import { generatePhotoPlaceholder, generatePhotoPlaceholderFromDecoded } from './placeholder'

export { generatePhotoPlaceholder } from './placeholder'

export const MAX_DISPLAY_BYTES = 950_000

export interface CompressedDisplayPhoto {
  bytes: Uint8Array
  width: number
  height: number
  placeholder: string
}

export async function encodePhotoArchiveJxl(buffer: Buffer | Uint8Array): Promise<Uint8Array> {
  return encodeImageToJxl(buffer)
}

export async function compressPhotoForDisplay(buffer: Buffer | Uint8Array): Promise<CompressedDisplayPhoto> {
  const jxlDecoded = isJxlBuffer(buffer) ? await decodeJxlToSharpInput(buffer) : null
  const createOrientedSharp = () => jxlDecoded
    ? createSharpFromDecoded(jxlDecoded)
    : sharp(buffer).rotate()

  const [meta, placeholder] = await Promise.all([
    jxlDecoded
      ? Promise.resolve({ width: jxlDecoded.width, height: jxlDecoded.height })
      : createOrientedSharp().metadata(),
    jxlDecoded
      ? generatePhotoPlaceholderFromDecoded(jxlDecoded)
      : generatePhotoPlaceholder(buffer),
  ])

  for (const width of [2048, 1600, 1200]) {
    for (const quality of [86, 78, 70, 60]) {
      const out = await createOrientedSharp()
        .keepIccProfile()
        .resize({ width, withoutEnlargement: true })
        .webp({ quality })
        .toBuffer({ resolveWithObject: true })
      if (out.data.byteLength <= MAX_DISPLAY_BYTES) {
        return {
          bytes: new Uint8Array(out.data),
          width: out.info.width,
          height: out.info.height,
          placeholder,
        }
      }
    }
  }

  const fallback = await createOrientedSharp()
    .keepIccProfile()
    .resize({ width: 1024, withoutEnlargement: true })
    .webp({ quality: 55 })
    .toBuffer({ resolveWithObject: true })

  return {
    bytes: new Uint8Array(fallback.data),
    width: fallback.info.width || meta.width || 1024,
    height: fallback.info.height || meta.height || 1024,
    placeholder,
  }
}

function parseExifGpsCoord(
  coordTag: { description?: unknown, value?: unknown } | undefined,
  refTag: { description?: unknown, value?: unknown } | undefined,
  negativeRefs: readonly string[],
): number | undefined {
  if (!coordTag)
    return undefined
  const descNum = typeof coordTag.description === 'number'
    ? coordTag.description
    : Number.parseFloat(String(coordTag.description ?? ''))
  if (!Number.isFinite(descNum))
    return undefined
  const refStr = String(refTag?.description ?? refTag?.value ?? '').trim().toUpperCase()
  const isNegative = negativeRefs.some(prefix => refStr.startsWith(prefix))
  return isNegative ? -Math.abs(descNum) : Math.abs(descNum)
}

export function extractPhotoExif(buffer: Buffer | Uint8Array): {
  exif: PhotoExif
  takenAt?: string
  gps?: { lat: number, lng: number }
} {
  let tags: ExifReader.Tags
  try {
    tags = ExifReader.load(buffer)
  }
  catch {
    return { exif: {} }
  }

  const exif: PhotoExif = {}
  const make = tags.Make?.description?.trim()
  const model = tags.Model?.description?.trim()
  if (model) {
    const combined = make && !model.toLowerCase().startsWith(make.toLowerCase())
      ? `${make} ${model}`
      : model
    exif.camera = normalizeCameraWithLensfun(combined) ?? combined
  }

  const lensRaw = tags.LensModel?.description?.trim()
  if (lensRaw && !/^-+$/.test(lensRaw))
    exif.lens = normalizeLensWithLensfun(lensRaw, exif.camera) ?? lensRaw

  const focalRaw = tags.FocalLength?.description?.trim()
    || tags.FocalLengthIn35mmFilm?.description?.trim()
  if (focalRaw && !/^-+$/.test(focalRaw)) {
    const parsedFocal = Number.parseFloat(focalRaw)
    if (!Number.isFinite(parsedFocal) || parsedFocal > 0)
      exif.focalLength = /^\d+(?:\.\d+)?$/.test(focalRaw) ? `${focalRaw}mm` : focalRaw
  }

  const apertureRaw = (tags.FNumber?.description?.trim() || tags.ApertureValue?.description?.trim())
    ?.replace(/^f\//i, '')
    .trim()
  if (apertureRaw && !/^-+$/.test(apertureRaw)) {
    const parsedAperture = Number.parseFloat(apertureRaw)
    if (!Number.isFinite(parsedAperture) || parsedAperture > 0)
      exif.aperture = apertureRaw
  }
  if (tags.ExposureTime?.description?.trim())
    exif.shutter = tags.ExposureTime.description.trim()

  const isoVal = tags.ISOSpeedRatings?.value
  const iso = typeof isoVal === 'number'
    ? isoVal
    : Array.isArray(isoVal)
      ? Number(isoVal[0])
      : undefined
  if (iso && Number.isFinite(iso))
    exif.iso = iso

  let takenAt: string | undefined
  const rawDate = tags.DateTimeOriginal?.description || tags.DateTime?.description
  if (rawDate) {
    const normalized = rawDate.trim().replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3').replace(' ', 'T')
    const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)
    const parsed = new Date(hasZone ? normalized : `${normalized}Z`)
    if (!Number.isNaN(parsed.getTime()))
      takenAt = parsed.toISOString()
  }

  const lat = parseExifGpsCoord(tags.GPSLatitude, tags.GPSLatitudeRef, ['S'])
  const lng = parseExifGpsCoord(tags.GPSLongitude, tags.GPSLongitudeRef, ['W'])
  const gps = lat !== undefined && lng !== undefined && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
    ? { lat, lng }
    : undefined

  return { exif, takenAt, ...(gps ? { gps } : {}) }
}
