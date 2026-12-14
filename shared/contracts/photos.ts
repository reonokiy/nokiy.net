import type { PhotoCaptureRecord } from '../schemas/photo'

export {
  isValidPhotoSlug,
  normalizePhotoSlug,
  PHOTO_COLLECTION,
  type PhotoAssetRecord,
  type PhotoCaptureRecord,
  type PhotoExposureRecord,
  type PhotoGearRecord,
  type PhotoRecord,
  type PhotoRecordV2,
} from '../schemas/photo'

export interface PhotoExif {
  camera?: string
  lens?: string
  focalLength?: string
  aperture?: string
  shutter?: string
  iso?: number
}

export function photoCaptureToExif(capture?: PhotoCaptureRecord): PhotoExif {
  if (!capture)
    return {}
  return {
    ...(capture.gear?.camera ? { camera: capture.gear.camera } : {}),
    ...(capture.gear?.lens ? { lens: capture.gear.lens } : {}),
    ...(capture.exposure?.focalLength ? { focalLength: capture.exposure.focalLength } : {}),
    ...(capture.exposure?.aperture ? { aperture: capture.exposure.aperture } : {}),
    ...(capture.exposure?.shutter ? { shutter: capture.exposure.shutter } : {}),
    ...(capture.exposure?.iso !== undefined ? { iso: capture.exposure.iso } : {}),
  }
}

export function buildPhotoCapture(input: {
  takenAt?: string
  exif?: PhotoExif
  location?: string
}): PhotoCaptureRecord | undefined {
  const gear = (input.exif?.camera || input.exif?.lens)
    ? {
        ...(input.exif.camera ? { camera: input.exif.camera } : {}),
        ...(input.exif.lens ? { lens: input.exif.lens } : {}),
      }
    : undefined
  const exposure = (
    input.exif?.focalLength
    || input.exif?.aperture
    || input.exif?.shutter
    || input.exif?.iso !== undefined
  )
    ? {
        ...(input.exif.focalLength ? { focalLength: input.exif.focalLength } : {}),
        ...(input.exif.aperture ? { aperture: input.exif.aperture } : {}),
        ...(input.exif.shutter ? { shutter: input.exif.shutter } : {}),
        ...(input.exif.iso !== undefined ? { iso: input.exif.iso } : {}),
      }
    : undefined
  const location = input.location?.trim() ? { name: input.location.trim() } : undefined

  if (!input.takenAt && !gear && !exposure && !location)
    return undefined

  return {
    ...(input.takenAt ? { takenAt: input.takenAt } : {}),
    ...(gear ? { gear } : {}),
    ...(exposure ? { exposure } : {}),
    ...(location ? { location } : {}),
  }
}

export interface PhotoItem {
  rkey: string
  slug?: string
  cid: string
  imageCid: string
  originalCid?: string
  url: string
  originalUrl?: string
  mimeType: string
  width?: number
  height?: number
  placeholder?: string
  caption?: string
  lang?: string
  takenAt?: string
  createdAt: string
  camera?: string
  lens?: string
  location?: string
  exif: PhotoExif
  tags: string[]
  bskyPostUri?: string
  bskyPostCid?: string
  commentCount?: number
}

export interface PhotoFacets {
  tags: Array<{ name: string, count: number }>
  cameras: Array<{ name: string, count: number }>
}

export function getPhotoPathSegment(photo: Pick<PhotoItem, 'rkey' | 'slug'>): string {
  return photo.slug || photo.rkey
}

export function getPhotoPath(photo: Pick<PhotoItem, 'rkey' | 'slug'>): string {
  return `/photos/${encodeURIComponent(getPhotoPathSegment(photo))}`
}

export function buildPhotoTargetKey(rkey: string): string {
  return `photo:${rkey.trim()}`
}
