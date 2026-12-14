/**
 * Photo metadata helpers (re-exports production EXIF/placeholder utilities plus CLI sidecar reader).
 */
import { readFile } from 'node:fs/promises'

export {
  compressPhotoForDisplay,
  encodePhotoArchiveJxl,
  extractPhotoExif,
  generatePhotoPlaceholder,
} from './photo-processing'

export interface PhotoSidecar {
  slug?: string
  date?: string
  text?: string
  lang?: string
  tags?: string[]
}

export async function readPhotoSidecar(photoPath: string): Promise<PhotoSidecar> {
  const sidecarPath = photoPath.replace(/\.\w+$/, '.json')
  try {
    const raw = await readFile(sidecarPath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object')
      return {}
    return parsed as PhotoSidecar
  }
  catch {
    return {}
  }
}
