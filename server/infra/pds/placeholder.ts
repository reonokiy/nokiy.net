import type { DecodedJxlImage } from '../media/jxl'
import sharp from 'sharp'
import { createSharpFromDecoded, decodeJxlToSharpInput, isJxlBuffer } from '../media/jxl'

const PLACEHOLDER_MAX_EDGE = 32
const PLACEHOLDER_WEBP_QUALITY = 55

export async function generatePhotoPlaceholderFromDecoded(decoded: DecodedJxlImage): Promise<string> {
  const thumb = await createSharpFromDecoded(decoded)
    .resize(PLACEHOLDER_MAX_EDGE, PLACEHOLDER_MAX_EDGE, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: PLACEHOLDER_WEBP_QUALITY })
    .toBuffer()
  return `data:image/webp;base64,${thumb.toString('base64')}`
}

export async function generatePhotoPlaceholder(buffer: Buffer | Uint8Array): Promise<string> {
  if (isJxlBuffer(buffer)) {
    const decoded = await decodeJxlToSharpInput(buffer)
    return generatePhotoPlaceholderFromDecoded(decoded)
  }
  const thumb = await sharp(buffer)
    .rotate()
    .resize(PLACEHOLDER_MAX_EDGE, PLACEHOLDER_MAX_EDGE, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: PLACEHOLDER_WEBP_QUALITY })
    .toBuffer()
  return `data:image/webp;base64,${thumb.toString('base64')}`
}
