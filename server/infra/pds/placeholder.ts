import type { DecodedJxlImage } from '../media/jxl'
import sharp from 'sharp'
import { createSharpFromDecoded, decodeJxlToSharpInput, isJxlBuffer } from '../media/jxl'

export async function generatePhotoPlaceholderFromDecoded(decoded: DecodedJxlImage): Promise<string> {
  const thumb = await createSharpFromDecoded(decoded).resize(20).webp({ quality: 20 }).toBuffer()
  return `data:image/webp;base64,${thumb.toString('base64')}`
}

export async function generatePhotoPlaceholder(buffer: Buffer | Uint8Array): Promise<string> {
  if (isJxlBuffer(buffer)) {
    const decoded = await decodeJxlToSharpInput(buffer)
    return generatePhotoPlaceholderFromDecoded(decoded)
  }
  const thumb = await sharp(buffer).rotate().resize(20).webp({ quality: 20 }).toBuffer()
  return `data:image/webp;base64,${thumb.toString('base64')}`
}
