import type { AdaptiveImageFormat } from './negotiate'
import type { CachedMediaValue } from './transcode-cache'
import { Buffer } from 'node:buffer'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ChromaSubsampling, JsColorType, ResizeFilterType, Transformer } from '@napi-rs/image'
import sharp from 'sharp'
import { ADAPTIVE_IMAGE_MIME } from './negotiate'

const JXL_CONTAINER_SIGNATURE = [0x00, 0x00, 0x00, 0x0C, 0x4A, 0x58, 0x4C, 0x20, 0x0D, 0x0A, 0x87, 0x0A]
const MAX_JXL_CONCURRENCY = 2

export interface JxlEncodeOptions {
  effort?: number
  progressive?: boolean
}

export interface DecodedJxlImage {
  input: Buffer
  raw: {
    width: number
    height: number
    channels: 3 | 4
  }
  width: number
  height: number
}

interface NativeJxlAddon {
  encodeJpegLosslessJxl: (jpeg: Buffer) => Promise<Buffer>
  encodePixelsLosslessJxl: (
    pixels: Buffer,
    width: number,
    height: number,
    channels: number,
    effort?: number,
    progressive?: boolean,
  ) => Promise<Buffer>
}

interface PixelBuffer8 {
  pixels: Buffer
  width: number
  height: number
  channels: 3 | 4
}

let activeJxlJobs = 0
const waitQueue: Array<() => void> = []

async function withJxlSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeJxlJobs >= MAX_JXL_CONCURRENCY) {
    await new Promise<void>(resolve => waitQueue.push(resolve))
  }
  activeJxlJobs += 1
  try {
    return await fn()
  }
  finally {
    activeJxlJobs -= 1
    const next = waitQueue.shift()
    if (next)
      next()
  }
}

let cachedNativeAddon: NativeJxlAddon | undefined

function loadNativeJxlAddon(): NativeJxlAddon {
  if (cachedNativeAddon)
    return cachedNativeAddon

  const req = createRequire(import.meta.url)
  const candidates = [
    process.env.NOKIY_JXL_NATIVE_PATH,
    resolvePath(process.cwd(), 'native/jxl-encoder/nokiy-jxl-encoder.node'),
    fileURLToPath(new URL('../../../native/jxl-encoder/nokiy-jxl-encoder.node', import.meta.url)),
    fileURLToPath(new URL('../../native/jxl-encoder/nokiy-jxl-encoder.node', import.meta.url)),
  ].filter((p): p is string => Boolean(p))

  for (const candidate of candidates) {
    if (!existsSync(candidate))
      continue
    cachedNativeAddon = req(candidate) as NativeJxlAddon
    return cachedNativeAddon
  }

  throw new Error(
    `Native JXL encoder addon not found (checked: ${candidates.join(', ')}). Run "pnpm run build:native" first.`,
  )
}

/** Detect bare JXL codestream (`FF 0A`) or ISO BMFF JXL container. */
export function isJxlBuffer(bytes: Uint8Array | Buffer): boolean {
  if (bytes.byteLength >= 2 && bytes[0] === 0xFF && bytes[1] === 0x0A)
    return true
  if (bytes.byteLength < JXL_CONTAINER_SIGNATURE.length)
    return false
  for (let i = 0; i < JXL_CONTAINER_SIGNATURE.length; i++) {
    if (bytes[i] !== JXL_CONTAINER_SIGNATURE[i])
      return false
  }
  return true
}

/** Detect JPEG SOI + marker prefix (`FF D8 FF`). */
export function isJpegBuffer(bytes: Uint8Array | Buffer): boolean {
  return bytes.byteLength >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF
}

function normalize8BitPixels(raw: Buffer, width: number, height: number, colorType: JsColorType): PixelBuffer8 | null {
  const pixelCount = width * height
  if (colorType === JsColorType.Rgb8 && raw.byteLength === pixelCount * 3)
    return { pixels: raw, width, height, channels: 3 }
  if (colorType === JsColorType.Rgba8 && raw.byteLength === pixelCount * 4)
    return { pixels: raw, width, height, channels: 4 }
  if (colorType === JsColorType.L8 && raw.byteLength === pixelCount) {
    const out = Buffer.allocUnsafe(pixelCount * 3)
    for (let i = 0; i < pixelCount; i++) {
      const v = raw[i]!
      const j = i * 3
      out[j] = v
      out[j + 1] = v
      out[j + 2] = v
    }
    return { pixels: out, width, height, channels: 3 }
  }
  if (colorType === JsColorType.La8 && raw.byteLength === pixelCount * 2) {
    const out = Buffer.allocUnsafe(pixelCount * 4)
    for (let i = 0; i < pixelCount; i++) {
      const v = raw[i * 2]!
      const a = raw[i * 2 + 1]!
      const j = i * 4
      out[j] = v
      out[j + 1] = v
      out[j + 2] = v
      out[j + 3] = a
    }
    return { pixels: out, width, height, channels: 4 }
  }
  if (colorType === JsColorType.Rgb16 && raw.byteLength === pixelCount * 6) {
    const out = Buffer.allocUnsafe(pixelCount * 3)
    for (let i = 0; i < pixelCount * 3; i++)
      out[i] = raw.readUInt16LE(i * 2) >> 8
    return { pixels: out, width, height, channels: 3 }
  }
  if (colorType === JsColorType.Rgba16 && raw.byteLength === pixelCount * 8) {
    const out = Buffer.allocUnsafe(pixelCount * 4)
    for (let i = 0; i < pixelCount * 4; i++)
      out[i] = raw.readUInt16LE(i * 2) >> 8
    return { pixels: out, width, height, channels: 4 }
  }
  return null
}

async function extractUprightPixels(input: Buffer | Uint8Array): Promise<PixelBuffer8> {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input)
  try {
    const tr = isJxlBuffer(buf) ? new Transformer(buf) : new Transformer(buf).rotate()
    const meta = await tr.metadata()
    if (meta.width > 0 && meta.height > 0) {
      const raw = await tr.rawPixels()
      const normalized = normalize8BitPixels(raw, meta.width, meta.height, meta.colorType)
      if (normalized)
        return normalized
    }
  }
  catch {
    // Fallback to sharp for Linux HEIC/HEIF or exotic float formats.
  }

  const raw = await sharp(buf).rotate().toColorspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return {
    pixels: raw.data,
    width: raw.info.width,
    height: raw.info.height,
    channels: 4,
  }
}

/** Encode an image buffer into lossless progressive JPEG XL via the native Rust NAPI-RS addon. */
export async function encodeImageToJxl(
  input: Buffer | Uint8Array,
  options: JxlEncodeOptions = {},
): Promise<Uint8Array> {
  if (isJxlBuffer(input))
    return new Uint8Array(input)

  const effort = Math.max(1, Math.min(9, Math.round(options.effort ?? 7)))
  const progressive = options.progressive ?? true

  return withJxlSlot(async () => {
    const addon = loadNativeJxlAddon()
    if (isJpegBuffer(input)) {
      try {
        const jxl = await addon.encodeJpegLosslessJxl(Buffer.from(input))
        return new Uint8Array(jxl)
      }
      catch {
        // CMYK/unsupported JPEG scans and ICC-bearing EXIF-oriented JPEGs fall back to upright pixel-lossless JXL.
      }
    }

    const { pixels, width, height, channels } = await extractUprightPixels(input)
    const jxl = await addon.encodePixelsLosslessJxl(pixels, width, height, channels, effort, progressive)
    return new Uint8Array(jxl)
  })
}

/** Decode JPEG XL bytes into an upright raw RGB/RGBA buffer via `@napi-rs/image` (`jxl-rs`). */
export async function decodeJxlToSharpInput(jxlBytes: Buffer | Uint8Array): Promise<DecodedJxlImage> {
  if (!isJxlBuffer(jxlBytes))
    throw new Error('Invalid JPEG XL payload')

  return withJxlSlot(async () => {
    const buf = Buffer.isBuffer(jxlBytes) ? jxlBytes : Buffer.from(jxlBytes)
    const tr = new Transformer(buf)
    const meta = await tr.metadata()
    const raw = await tr.rawPixels()
    const normalized = normalize8BitPixels(raw, meta.width, meta.height, meta.colorType)
    if (!normalized)
      throw new Error(`Unsupported decoded JXL colorType: ${meta.colorType}`)

    return {
      input: normalized.pixels,
      raw: {
        width: normalized.width,
        height: normalized.height,
        channels: normalized.channels,
      },
      width: normalized.width,
      height: normalized.height,
    }
  })
}

/** Create a `sharp` pipeline for an already-upright decoded JXL image. */
export function createSharpFromDecoded(decoded: DecodedJxlImage): ReturnType<typeof sharp> {
  return decoded.raw
    ? sharp(decoded.input, { raw: decoded.raw })
    : sharp(decoded.input)
}

function getRasterQualityProfile(width?: number) {
  const compact = width !== undefined && width <= 800
  return {
    avifQuality: compact ? 64 : 74,
    sharpAvifQuality: compact ? 62 : 72,
    avifSpeed: compact ? 5 : 6,
    webpQuality: compact ? 82 : 88,
    jpegQuality: compact ? 84 : 90,
  }
}

async function encodeSharpTargetFallback(
  buf: Buffer,
  targetFormat: Exclude<AdaptiveImageFormat, 'jxl'>,
  width?: number,
): Promise<CachedMediaValue> {
  const profile = getRasterQualityProfile(width)
  let pipeline = sharp(buf).rotate().keepIccProfile()
  if (width)
    pipeline = pipeline.resize({ width, withoutEnlargement: true })
  if (targetFormat === 'avif') {
    const out = await pipeline.avif({ quality: profile.sharpAvifQuality, effort: 4 }).toBuffer()
    return { bytes: new Uint8Array(out), contentType: ADAPTIVE_IMAGE_MIME.avif }
  }
  if (targetFormat === 'webp') {
    const out = await pipeline.webp({ quality: profile.webpQuality }).toBuffer()
    return { bytes: new Uint8Array(out), contentType: ADAPTIVE_IMAGE_MIME.webp }
  }
  const out = await pipeline.jpeg({ quality: profile.jpegQuality, mozjpeg: true }).toBuffer()
  return { bytes: new Uint8Array(out), contentType: ADAPTIVE_IMAGE_MIME.jpeg }
}

async function hasEmbeddedIccProfile(buf: Buffer): Promise<boolean> {
  try {
    const meta = await sharp(buf).metadata()
    return Boolean(meta.icc && meta.icc.byteLength > 0)
  }
  catch {
    return false
  }
}

/** Resize and/or transcode a JXL or raster image using pure-Rust NAPI-RS codecs. */
export async function transcodeImageBuffer(
  bytes: Uint8Array,
  options: {
    sourceIsJxl: boolean
    targetFormat: AdaptiveImageFormat
    width?: number
  },
): Promise<CachedMediaValue> {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  const { sourceIsJxl, targetFormat, width } = options

  if (targetFormat === 'jxl') {
    if (!width) {
      if (sourceIsJxl)
        return { bytes, contentType: ADAPTIVE_IMAGE_MIME.jxl }
      const jxlOut = await encodeImageToJxl(buf, { effort: 5, progressive: true })
      return { bytes: jxlOut, contentType: ADAPTIVE_IMAGE_MIME.jxl }
    }

    return withJxlSlot(async () => {
      try {
        const tr = sourceIsJxl ? new Transformer(buf) : new Transformer(buf).rotate()
        const meta = await tr.metadata()
        if (sourceIsJxl && meta.width <= width)
          return { bytes, contentType: ADAPTIVE_IMAGE_MIME.jxl }
        if (!sourceIsJxl && meta.width <= width) {
          const addon = loadNativeJxlAddon()
          if (isJpegBuffer(buf)) {
            try {
              return { bytes: new Uint8Array(await addon.encodeJpegLosslessJxl(buf)), contentType: ADAPTIVE_IMAGE_MIME.jxl }
            }
            catch {
              // Fall back to upright pixel encoding below.
            }
          }
          const raw = await tr.rawPixels()
          const normalized = normalize8BitPixels(raw, meta.width, meta.height, meta.colorType)
          if (normalized) {
            const jxlOut = await addon.encodePixelsLosslessJxl(
              normalized.pixels,
              normalized.width,
              normalized.height,
              normalized.channels,
              5,
              true,
            )
            return { bytes: new Uint8Array(jxlOut), contentType: ADAPTIVE_IMAGE_MIME.jxl }
          }
        }

        if (meta.width > width)
          tr.resize(width, null, ResizeFilterType.Lanczos3)
        const outMeta = await tr.metadata()
        const raw = await tr.rawPixels()
        const normalized = normalize8BitPixels(raw, outMeta.width, outMeta.height, outMeta.colorType)
        if (normalized) {
          const addon = loadNativeJxlAddon()
          const jxlOut = await addon.encodePixelsLosslessJxl(
            normalized.pixels,
            normalized.width,
            normalized.height,
            normalized.channels,
            5,
            true,
          )
          return { bytes: new Uint8Array(jxlOut), contentType: ADAPTIVE_IMAGE_MIME.jxl }
        }
      }
      catch (err) {
        if (sourceIsJxl)
          throw err
      }

      // Non-JXL fallback (e.g. Linux HEIC/16-bit) via sharp raw pixels -> native Rust JXL.
      const raw = await sharp(buf)
        .rotate()
        .resize({ width, withoutEnlargement: true })
        .toColorspace('srgb')
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
      const addon = loadNativeJxlAddon()
      const jxlOut = await addon.encodePixelsLosslessJxl(
        raw.data,
        raw.info.width,
        raw.info.height,
        4,
        5,
        true,
      )
      return { bytes: new Uint8Array(jxlOut), contentType: ADAPTIVE_IMAGE_MIME.jxl }
    })
  }

  const runRasterTarget = async (): Promise<CachedMediaValue> => {
    // @napi-rs/image strips embedded ICC profiles (e.g. Display-P3 / wide-gamut);
    // preserve them via sharp.keepIccProfile() whenever a raster source carries one.
    if (!sourceIsJxl && await hasEmbeddedIccProfile(buf))
      return encodeSharpTargetFallback(buf, targetFormat, width)

    const profile = getRasterQualityProfile(width)
    try {
      const tr = sourceIsJxl ? new Transformer(buf) : new Transformer(buf).rotate()
      const meta = await tr.metadata()
      if (width && meta.width > width)
        tr.resize(width, null, ResizeFilterType.Lanczos3)

      if (targetFormat === 'avif') {
        const out = await tr.avif({
          quality: profile.avifQuality,
          speed: profile.avifSpeed,
          chromaSubsampling: ChromaSubsampling.Yuv420,
        })
        return { bytes: new Uint8Array(out), contentType: ADAPTIVE_IMAGE_MIME.avif }
      }
      if (targetFormat === 'webp') {
        const out = await tr.webp(profile.webpQuality)
        return { bytes: new Uint8Array(out), contentType: ADAPTIVE_IMAGE_MIME.webp }
      }
      const out = await tr.jpeg(profile.jpegQuality)
      return { bytes: new Uint8Array(out), contentType: ADAPTIVE_IMAGE_MIME.jpeg }
    }
    catch (err) {
      if (sourceIsJxl)
        throw err
      return encodeSharpTargetFallback(buf, targetFormat, width)
    }
  }

  return sourceIsJxl ? withJxlSlot(runRasterTarget) : runRasterTarget()
}
