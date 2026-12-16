/* eslint test/no-import-node-test: off -- Use Node's built-in test runner. */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import sharp from 'sharp'
import {
  createSharpFromDecoded,
  decodeJxlToSharpInput,
  encodeImageToJxl,
  isJpegBuffer,
  isJxlBuffer,
  transcodeImageBuffer,
} from '../server/infra/media/jxl'
import { negotiateImageFormat, parseFormatParam } from '../server/infra/media/negotiate'
import { BlobRequestValidationError, serveBlobRequest } from '../server/infra/media/serve-blob'
import { createDiskTranscodeCache } from '../server/infra/media/transcode-cache'

async function makeJpegFixture(width = 64, height = 48): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 44, g: 128, b: 192 } },
  })
    .jpeg({ quality: 90 })
    .toBuffer()
}

async function makePngFixture(width = 56, height = 40): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 4, background: { r: 210, g: 90, b: 70, alpha: 0.9 } },
  })
    .png()
    .toBuffer()
}

function attachExifOrientation6(jpeg: Buffer): Buffer {
  // Minimal APP1 Exif\0\0 (MM big-endian TIFF) carrying IFD0 Orientation=6 (Rotate 90 CW).
  const tiff = Buffer.from([
    0x4D,
    0x4D,
    0x00,
    0x2A,
    0x00,
    0x00,
    0x00,
    0x08,
    0x00,
    0x01,
    0x01,
    0x12,
    0x00,
    0x03,
    0x00,
    0x00,
    0x00,
    0x01,
    0x00,
    0x06,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
  ])
  const app1Payload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiff])
  const app1Length = Buffer.alloc(2)
  app1Length.writeUInt16BE(app1Payload.length + 2, 0)
  return Buffer.concat([
    jpeg.subarray(0, 2),
    Buffer.from([0xFF, 0xE1]),
    app1Length,
    app1Payload,
    jpeg.subarray(2),
  ])
}

test('isJxlBuffer and isJpegBuffer validate magic container and codestream signatures', () => {
  assert.equal(isJxlBuffer(Uint8Array.from([0xFF, 0x0A, 0x00, 0x10])), true)
  assert.equal(
    isJxlBuffer(Uint8Array.from([0x00, 0x00, 0x00, 0x0C, 0x4A, 0x58, 0x4C, 0x20, 0x0D, 0x0A, 0x87, 0x0A, 0x00])),
    true,
  )
  assert.equal(isJxlBuffer(Uint8Array.from([0xFF, 0xD8, 0xFF, 0xE0])), false)

  assert.equal(isJpegBuffer(Uint8Array.from([0xFF, 0xD8, 0xFF, 0xE1])), true)
  assert.equal(isJpegBuffer(Uint8Array.from([0x89, 0x50, 0x4E, 0x47])), false)
})

test('native Rust JXL encoder + @napi-rs/image round-trip JPEG, PNG (pixel-exact lossless), EXIF orientation, and real portrait photo', async () => {
  const jpeg = await makeJpegFixture(64, 48)
  const jxlFromJpeg = await encodeImageToJxl(jpeg, { effort: 5, progressive: true })
  assert.equal(isJxlBuffer(jxlFromJpeg), true)
  assert.deepEqual(
    Array.from(jxlFromJpeg.subarray(0, 8)),
    [0x00, 0x00, 0x00, 0x0C, 0x4A, 0x58, 0x4C, 0x20],
  )

  // Already-JXL input is returned verbatim without re-encoding
  const passthrough = await encodeImageToJxl(jxlFromJpeg)
  assert.deepEqual(passthrough, jxlFromJpeg)

  const decodedJpeg = await decodeJxlToSharpInput(jxlFromJpeg)
  assert.equal(decodedJpeg.width, 64)
  assert.equal(decodedJpeg.height, 48)

  // PNG pixel-exact lossless progressive JXL round-trip
  const png = await makePngFixture(56, 40)
  const jxlFromPng = await encodeImageToJxl(png, { effort: 5, progressive: true })
  assert.equal(isJxlBuffer(jxlFromPng), true)
  const decodedPng = await decodeJxlToSharpInput(jxlFromPng)
  assert.equal(decodedPng.width, 56)
  assert.equal(decodedPng.height, 40)

  const origRgba = await sharp(png).ensureAlpha().raw().toBuffer()
  const decodedRgba = await createSharpFromDecoded(decodedPng).ensureAlpha().raw().toBuffer()
  assert.equal(origRgba.equals(decodedRgba), true)

  // EXIF Orientation=6 JPEG preserves upright orientation inside JXL codestream FileHeader
  const orientedJpg = attachExifOrientation6(jpeg)
  const jxlOriented = await encodeImageToJxl(orientedJpg)
  const decodedOriented = await decodeJxlToSharpInput(jxlOriented)
  assert.equal(decodedOriented.width, 48)
  assert.equal(decodedOriented.height, 64)

  // Real repo portrait sample (DSC00075.jpg): smaller lossless JXL, upright decode, adaptive AVIF downscale
  const realPortrait = await readFile(resolve(process.cwd(), 'photos/DSC00075.jpg'))
  const realJxl = await encodeImageToJxl(realPortrait)
  assert.ok(realJxl.byteLength < realPortrait.byteLength)
  const decodedReal = await decodeJxlToSharpInput(realJxl)
  assert.equal(decodedReal.width, 3000)
  assert.equal(decodedReal.height, 4000)

  const realAvifThumb = await transcodeImageBuffer(realJxl, {
    sourceIsJxl: true,
    targetFormat: 'avif',
    width: 400,
  })
  assert.equal(realAvifThumb.contentType, 'image/avif')
  const thumbMeta = await sharp(Buffer.from(realAvifThumb.bytes)).metadata()
  assert.equal(thumbMeta.width, 400)
  assert.equal(thumbMeta.height, 533)
})

test('parseFormatParam and negotiateImageFormat follow RFC 9110 weights and tie-breakers', () => {
  assert.equal(parseFormatParam(undefined), 'auto')
  assert.equal(parseFormatParam('auto'), 'auto')
  assert.equal(parseFormatParam('JPG'), 'jpeg')
  assert.equal(parseFormatParam('jxl'), 'jxl')
  assert.equal(parseFormatParam('avif'), 'avif')
  assert.equal(parseFormatParam('webp'), 'webp')
  assert.equal(parseFormatParam('bmp'), null)

  assert.equal(
    negotiateImageFormat('text/html,image/jxl,image/avif,image/webp,*/*;q=0.8', { sourceIsJxl: true, hasResize: true }),
    'jxl',
  )
  assert.equal(
    negotiateImageFormat('image/avif,image/webp,image/png,*/*;q=0.8', { sourceIsJxl: true, hasResize: true }),
    'avif',
  )
  assert.equal(
    negotiateImageFormat('image/webp,*/*', { sourceIsJxl: true, hasResize: true }),
    'webp',
  )
  assert.equal(
    negotiateImageFormat('image/jpeg;q=0.9, image/avif;q=0.5', { sourceIsJxl: true, hasResize: false }),
    'jpeg',
  )
  assert.equal(
    negotiateImageFormat('image/jxl;q=0, image/avif;q=0.8', { sourceIsJxl: true, hasResize: false }),
    'avif',
  )
  assert.equal(
    negotiateImageFormat('*/*', { sourceIsJxl: true, hasResize: true }),
    'jpeg',
  )
  assert.equal(
    negotiateImageFormat(undefined, { sourceIsJxl: false, hasResize: true }),
    'webp',
  )
})

test('createDiskTranscodeCache handles HIT/MISS, persistence, single-flight dedup, and LRU eviction', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nokiy-media-cache-test-'))
  try {
    const cache = createDiskTranscodeCache({ dir, maxBytes: 12_000 })

    let computeCount = 0
    const payloadA = new Uint8Array(5000).fill(0x11)
    const concurrent = await Promise.all(
      Array.from({ length: 8 }, () =>
        cache.getOrCompute('key-a', 'avif', async () => {
          computeCount++
          await new Promise(resolve => setTimeout(resolve, 15))
          return { bytes: payloadA, contentType: 'image/avif' }
        })),
    )
    assert.equal(computeCount, 1)
    assert.equal(concurrent[0]!.bytes.byteLength, 5000)

    const hitA = await cache.getOrCompute('key-a', 'avif', async () => {
      throw new Error('should not recompute')
    })
    assert.equal(hitA.cacheStatus, 'HIT')
    assert.deepEqual(hitA.bytes, payloadA)

    // Write B (5000B -> total 10000B <= 12000B), touch A so B becomes LRU, then write C (5000B -> evicts B)
    const payloadB = new Uint8Array(5000).fill(0x22)
    const missB = await cache.getOrCompute('key-b', 'webp', async () => ({
      bytes: payloadB,
      contentType: 'image/webp',
    }))
    assert.equal(missB.cacheStatus, 'MISS')

    await cache.getOrCompute('key-a', 'avif', async () => {
      throw new Error('A should still be warm')
    })

    const payloadC = new Uint8Array(5000).fill(0x33)
    const missC = await cache.getOrCompute('key-c', 'jpg', async () => ({
      bytes: payloadC,
      contentType: 'image/jpeg',
    }))
    assert.equal(missC.cacheStatus, 'MISS')
    assert.ok(cache.stats().totalBytes <= 12_000)

    let bRecomputed = 0
    await cache.getOrCompute('key-b', 'webp', async () => {
      bRecomputed++
      return { bytes: payloadB, contentType: 'image/webp' }
    })
    assert.equal(bRecomputed, 1)

    // New cache instance pointing at the same disk directory reads persisted entries
    const reloaded = createDiskTranscodeCache({ dir, maxBytes: 12_000 })
    const warmC = await reloaded.getOrCompute('key-c', 'jpg', async () => {
      throw new Error('C should reload from disk')
    })
    assert.equal(warmC.cacheStatus, 'HIT')
    assert.deepEqual(warmC.bytes, payloadC)
  }
  finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('serveBlobRequest transcodes JXL adaptively with withoutEnlargement, explicit CDN keys, ETag 304, and Range passthrough', async () => {
  const jpeg = await makeJpegFixture(80, 60)
  const jxlBytes = await encodeImageToJxl(jpeg, { effort: 5, progressive: true })
  const cache = createDiskTranscodeCache({ maxBytes: 4 * 1024 * 1024 })
  const sourceKindMap = new Map()
  let fetchCount = 0

  const fetchJxl = async () => {
    fetchCount++
    return { bytes: jxlBytes, contentType: 'image/jxl' }
  }

  // 1. Explicit ?f=jxl without resize serves raw JXL without Vary header
  const rawJxlRes = await serveBlobRequest({
    cid: 'bafkreijxltest000000000001',
    method: 'GET',
    queryFormat: 'jxl',
    fetchRawBlob: fetchJxl,
    mediaTranscodeCache: cache,
    sourceKindMap,
  })
  assert.equal(rawJxlRes.statusCode, 200)
  assert.equal(rawJxlRes.headers['Content-Type'], 'image/jxl')
  assert.equal(rawJxlRes.headers['X-Media-Cache'], 'BYPASS')
  assert.equal(rawJxlRes.headers.Vary, undefined)

  // 2. Explicit ?w=400&f=avif transcodes without upscaling (80x60 stays 80x60), caches (MISS -> HIT), supports 304
  const firstAvif = await serveBlobRequest({
    cid: 'bafkreijxltest000000000001',
    method: 'GET',
    queryWidth: '400',
    queryFormat: 'avif',
    fetchRawBlob: fetchJxl,
    mediaTranscodeCache: cache,
    sourceKindMap,
  })
  assert.equal(firstAvif.statusCode, 200)
  assert.equal(firstAvif.headers['Content-Type'], 'image/avif')
  assert.equal(firstAvif.headers['X-Media-Cache'], 'MISS')
  assert.equal(firstAvif.headers.Vary, undefined)
  assert.equal(firstAvif.headers['Cache-Control'], 'public, max-age=31536000, s-maxage=31536000, immutable')
  assert.equal(firstAvif.headers['CDN-Cache-Control'], 'public, max-age=31536000, immutable')
  const firstAvifMeta = await sharp(firstAvif.body as Buffer).metadata()
  assert.equal(firstAvifMeta.width, 80)
  assert.equal(firstAvifMeta.height, 60)
  const fetchCountAfterMiss = fetchCount

  const secondAvif = await serveBlobRequest({
    cid: 'bafkreijxltest000000000001',
    method: 'GET',
    queryWidth: '400',
    queryFormat: 'avif',
    fetchRawBlob: fetchJxl,
    mediaTranscodeCache: cache,
    sourceKindMap,
  })
  assert.equal(secondAvif.statusCode, 200)
  assert.equal(secondAvif.headers['X-Media-Cache'], 'HIT')
  assert.equal(fetchCount, fetchCountAfterMiss)

  const notModified = await serveBlobRequest({
    cid: 'bafkreijxltest000000000001',
    method: 'GET',
    queryWidth: '400',
    queryFormat: 'avif',
    ifNoneMatch: firstAvif.headers.ETag,
    fetchRawBlob: fetchJxl,
    mediaTranscodeCache: cache,
    sourceKindMap,
  })
  assert.equal(notModified.statusCode, 304)
  assert.equal(notModified.body, '')

  // 3. Negotiated Accept without ?f= emits Vary: Accept
  const negotiatedWebp = await serveBlobRequest({
    cid: 'bafkreijxltest000000000001',
    method: 'GET',
    queryWidth: '400',
    acceptHeader: 'image/webp,*/*',
    fetchRawBlob: fetchJxl,
    mediaTranscodeCache: cache,
    sourceKindMap,
  })
  assert.equal(negotiatedWebp.statusCode, 200)
  assert.equal(negotiatedWebp.headers['Content-Type'], 'image/webp')
  assert.equal(negotiatedWebp.headers.Vary, 'Accept')

  // 4. Invalid format param rejects with 400
  await assert.rejects(
    () => serveBlobRequest({
      cid: 'bafkreijxltest000000000001',
      method: 'GET',
      queryFormat: 'tiff',
      fetchRawBlob: fetchJxl,
      mediaTranscodeCache: cache,
      sourceKindMap,
    }),
    err => err instanceof BlobRequestValidationError && err.statusCode === 400,
  )

  // 5. Non-raster blob bypasses transcode cache and honors Range
  const videoBytes = Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7])
  const videoRange = await serveBlobRequest({
    cid: 'bafkreivideotest0000000001',
    method: 'GET',
    rangeHeader: 'bytes=2-5',
    fetchRawBlob: async () => ({ bytes: videoBytes, contentType: 'video/mp4' }),
    mediaTranscodeCache: cache,
    sourceKindMap,
  })
  assert.equal(videoRange.statusCode, 206)
  assert.equal(videoRange.headers['Content-Range'], 'bytes 2-5/8')
  assert.deepEqual(videoRange.body, Buffer.from([2, 3, 4, 5]))
})

test('transcodeImageBuffer preserves Display-P3 ICC profile across AVIF, WebP, and JPEG outputs', async () => {
  const p3Jpeg = await sharp({
    create: { width: 64, height: 48, channels: 3, background: { r: 240, g: 32, b: 32 } },
  })
    .withIccProfile('p3')
    .jpeg({ quality: 92 })
    .toBuffer()

  const sourceMeta = await sharp(p3Jpeg).metadata()
  assert.ok(sourceMeta.icc && sourceMeta.icc.byteLength > 0, 'fixture must include Display-P3 ICC profile')

  for (const targetFormat of ['avif', 'webp', 'jpeg'] as const) {
    const transcoded = await transcodeImageBuffer(p3Jpeg, {
      sourceIsJxl: false,
      targetFormat,
      width: 400,
    })
    const outMeta = await sharp(Buffer.from(transcoded.bytes)).metadata()
    assert.equal(outMeta.icc?.byteLength, sourceMeta.icc.byteLength, `${targetFormat} output must preserve ICC profile`)
  }
})
