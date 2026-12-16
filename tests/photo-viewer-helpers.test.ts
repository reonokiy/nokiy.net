/* eslint test/no-import-node-test: off -- Use Node test runner for unit tests. */
import type { PhotoItem } from '../shared/atproto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import sharp from 'sharp'
import { extractPhotoExif, generatePhotoPlaceholder } from '../server/infra/pds/photo-processing'
import {
  buildPhotoExifEntries,
  extractBlobFormatFromUrl,
  formatPhotoAperture,
  formatPhotoDimensions,
  formatPhotoFullDate,
  formatPhotoMegapixels,
  formatPhotoShutter,
  getPhotoAdaptiveSources,
  getPhotoPlaceholderStyle,
  getPhotoThumbnailUrl,
  getPreferredPhotoUrl,
  hasPhotoSourceLoaded,
  markPhotoSourceLoaded,
  withBlobImageParams,
} from '../src/components/photos/helpers'
import { calculateHistogramCompressed } from '../src/components/photos/histogram'
import {
  extractLensExposureHints,
  findExposureDialPosition,
  formatExposureForInput,
  formatExposureReadout,
  isExposurePresetActive,
  normalizeExposureValue,
  SHUTTER_PRESETS,
  stepExposurePreset,
} from '../src/logics/exposure-presets'
import { resolvePreferredImageFormat } from '../src/logics/image-support'

test('calculateHistogramCompressed computes 128-bin RGB and luminance distributions', () => {
  // Pixel 0: pure red (255, 0, 0) -> luma round(0.299 * 255) = 76 -> bin 38
  // Pixel 1: pure white (255, 255, 255) -> luma 255 -> bin 127
  // Pixel 2: pure black (0, 0, 0) -> luma 0 -> bin 0
  // Pixel 3: mid green (0, 200, 0) -> luma round(0.587 * 200) = 117 -> bin 58
  const data = new Uint8ClampedArray([
    255,
    0,
    0,
    255,
    255,
    255,
    255,
    255,
    0,
    0,
    0,
    255,
    0,
    200,
    0,
    255,
  ])

  const histogram = calculateHistogramCompressed({ data })
  assert.equal(histogram.red.length, 128)
  assert.equal(histogram.green.length, 128)
  assert.equal(histogram.blue.length, 128)
  assert.equal(histogram.gray.length, 128)

  // Red channel: 2 pixels at 0 (bin 0), 2 pixels at 255 (bin 127)
  assert.equal(histogram.red[0], 2)
  assert.equal(histogram.red[127], 2)

  // Green channel: 2 at 0 (bin 0), 1 at 200 (bin 100), 1 at 255 (bin 127)
  assert.equal(histogram.green[0], 2)
  assert.equal(histogram.green[100], 1)
  assert.equal(histogram.green[127], 1)

  // Blue channel: 3 at 0 (bin 0), 1 at 255 (bin 127)
  assert.equal(histogram.blue[0], 3)
  assert.equal(histogram.blue[127], 1)

  // Luminance bins: 0 -> bin 0, 76 -> bin 38, 117 -> bin 58, 255 -> bin 127
  assert.equal(histogram.gray[0], 1)
  assert.equal(histogram.gray[38], 1)
  assert.equal(histogram.gray[58], 1)
  assert.equal(histogram.gray[127], 1)

  // Empty buffer returns all-zero bins without throwing
  const empty = calculateHistogramCompressed({ data: new Uint8ClampedArray(0) })
  assert.equal(empty.red.reduce((acc, v) => acc + v, 0), 0)
  assert.equal(empty.gray.reduce((acc, v) => acc + v, 0), 0)
})

test('photo formatting helpers handle blob thumbnails, dates, EXIF, dimensions, and megapixels', () => {
  assert.equal(
    getPhotoThumbnailUrl({ url: '/api/blob/bafkreitest', originalUrl: '/api/blob/bafkreiorig' }),
    '/api/blob/bafkreitest?w=400&f=webp',
  )
  assert.equal(
    getPhotoThumbnailUrl({ url: '/api/blob/bafkreitest?w=1200', originalUrl: undefined }),
    '/api/blob/bafkreitest?w=400&f=webp',
  )
  assert.equal(
    getPhotoThumbnailUrl({ url: '/images/sample.jpg', originalUrl: '/images/orig.jpg' }),
    '/images/sample.jpg',
  )
  assert.equal(
    getPhotoThumbnailUrl({ url: '', originalUrl: '/api/blob/bafkreiorig' }),
    '/api/blob/bafkreiorig?w=400&f=webp',
  )

  assert.equal(
    withBlobImageParams('/api/blob/bafkreitest?w=1200', { width: 2400, format: 'avif' }),
    '/api/blob/bafkreitest?w=2400&f=avif',
  )
  assert.equal(
    withBlobImageParams('/api/blob/bafkreitest?w=1200', { width: null, format: 'jxl' }),
    '/api/blob/bafkreitest?f=jxl',
  )
  assert.equal(
    withBlobImageParams('https://cdn.example/img.jpg', { width: 400, format: 'webp' }),
    'https://cdn.example/img.jpg',
  )
  assert.deepEqual(
    getPhotoAdaptiveSources('/api/blob/bafkreitest?w=1200', 1200),
    {
      jxl: '/api/blob/bafkreitest?f=jxl',
      avif: '/api/blob/bafkreitest?w=1200&f=avif',
      webp: '/api/blob/bafkreitest?w=1200&f=webp',
      fallback: '/api/blob/bafkreitest?w=1200&f=jpeg',
    },
  )
  assert.deepEqual(
    getPhotoAdaptiveSources('/api/blob/bafkreitest?w=1200', 800, { lossless: false }),
    {
      avif: '/api/blob/bafkreitest?w=800&f=avif',
      webp: '/api/blob/bafkreitest?w=800&f=webp',
      fallback: '/api/blob/bafkreitest?w=800&f=jpeg',
    },
  )
  assert.equal(
    getPreferredPhotoUrl('/api/blob/bafkreitest?w=1200', { width: 1200, format: 'jxl' }),
    '/api/blob/bafkreitest?f=jxl',
  )
  assert.equal(
    getPreferredPhotoUrl('/api/blob/bafkreitest?w=1200', { width: 1200, format: 'avif' }),
    '/api/blob/bafkreitest?w=1200&f=avif',
  )
  assert.equal(
    getPreferredPhotoUrl('/images/sample.jpg', { width: 1200, format: 'jxl' }),
    '/images/sample.jpg',
  )
  assert.equal(resolvePreferredImageFormat({ jxl: true, avif: true, webp: true }), 'jxl')
  assert.equal(resolvePreferredImageFormat({ jxl: false, avif: true, webp: true }), 'avif')
  assert.equal(resolvePreferredImageFormat({ jxl: false, avif: false, webp: true }), 'webp')
  assert.equal(resolvePreferredImageFormat({ jxl: false, avif: false, webp: false }), 'jpeg')
  assert.equal(resolvePreferredImageFormat({ jxl: null, avif: null, webp: null }), undefined)
  assert.equal(extractBlobFormatFromUrl('/api/blob/bafkrei?w=1200&f=avif'), 'avif')
  assert.equal(extractBlobFormatFromUrl('/images/sample.jpg'), undefined)

  assert.equal(formatPhotoFullDate({ takenAt: '2024-07-22T10:00:00Z', createdAt: '2026-01-01T00:00:00Z' }), 'Jul 22, 2024')
  assert.equal(formatPhotoFullDate({ takenAt: undefined, createdAt: '2026-02-03T12:00:00Z' }), 'Feb 3, 2026')
  assert.equal(formatPhotoFullDate(null), undefined)

  assert.equal(formatPhotoAperture('2.8'), 'f/2.8')
  assert.equal(formatPhotoAperture('F/1.4'), 'f/1.4')
  assert.equal(formatPhotoAperture(''), undefined)

  assert.equal(formatPhotoShutter('1/3200'), '1/3200s')
  assert.equal(formatPhotoShutter('1/500s'), '1/500s')
  assert.equal(formatPhotoShutter('  '), undefined)

  assert.equal(formatPhotoDimensions(2048, 1365), '2048 × 1365')
  assert.equal(formatPhotoDimensions(0, 100), undefined)
  assert.equal(formatPhotoMegapixels(2048, 1365), '2.80 MP')
  assert.equal(formatPhotoMegapixels(undefined, 100), undefined)

  const samplePhoto: PhotoItem = {
    rkey: 'dsc02158',
    cid: 'cid1',
    imageCid: 'imgcid1',
    url: '/api/blob/imgcid1',
    mimeType: 'image/webp',
    width: 2048,
    height: 1365,
    createdAt: '2024-07-22T00:00:00.000Z',
    camera: 'SONY ILCE-6400',
    lens: 'SIGMA 56mm F1.4 DC DN',
    exif: {
      focalLength: '56mm',
      aperture: 'F/2.8',
      shutter: '1/3200',
      iso: 100,
    },
    tags: [],
  }

  assert.deepEqual(buildPhotoExifEntries(samplePhoto), [
    { label: 'Camera', value: 'SONY ILCE-6400' },
    { label: 'Lens', value: 'SIGMA 56mm F1.4 DC DN' },
    { label: 'Focal', value: '56mm' },
    { label: 'Aperture', value: 'f/2.8' },
    { label: 'Shutter', value: '1/3200s' },
    { label: 'ISO', value: '100' },
    { label: 'Size', value: '2048 × 1365' },
  ])
})

test('extractPhotoExif falls back to ApertureValue and FocalLengthIn35mmFilm when primary tags are absent', async () => {
  const directJpeg = await sharp({
    create: { width: 40, height: 30, channels: 3, background: { r: 100, g: 120, b: 140 } },
  })
    .jpeg()
    .withMetadata({
      exif: {
        IFD0: { Make: 'Sony', Model: 'ILCE-6400' },
        IFD2: { FNumber: '28/10', FocalLength: '56/1', ExposureTime: '1/125', ISOSpeedRatings: '100' },
      },
    })
    .toBuffer()

  const directExif = extractPhotoExif(directJpeg)
  assert.equal(directExif.exif.aperture, '2.8')
  assert.equal(directExif.exif.focalLength, '56 mm')

  const fallbackJpeg = await sharp({
    create: { width: 40, height: 30, channels: 3, background: { r: 100, g: 120, b: 140 } },
  })
    .jpeg()
    .withMetadata({
      exif: {
        IFD0: { Make: 'Sony', Model: 'ILCE-6400' },
        IFD2: { ApertureValue: '40/10', FocalLengthIn35mmFilm: '50', LensModel: '----' },
      },
    })
    .toBuffer()

  const fallbackExif = extractPhotoExif(fallbackJpeg)
  assert.equal(fallbackExif.exif.aperture, '4.00')
  assert.equal(fallbackExif.exif.focalLength, '50 mm')
  assert.equal(fallbackExif.exif.lens, undefined)
})

test('exposure presets normalize units, step standard stops, and parse lens hints', () => {
  assert.equal(formatExposureForInput('focal', '35 mm'), '35')
  assert.equal(normalizeExposureValue('focal', '35'), '35mm')
  assert.equal(normalizeExposureValue('focal', '56 mm'), '56mm')

  assert.equal(formatExposureForInput('aperture', 'f/1.8'), '1.8')
  assert.equal(normalizeExposureValue('aperture', 'f/2.8'), '2.8')
  assert.equal(normalizeExposureValue('aperture', '2.0'), '2')

  assert.equal(formatExposureForInput('shutter', '1/4000s'), '1/4000')
  assert.equal(normalizeExposureValue('shutter', '1/4000s'), '1/4000')
  assert.equal(normalizeExposureValue('shutter', '2'), '2s')
  assert.equal(normalizeExposureValue('shutter', '0.5s'), '0.5s')

  assert.equal(formatExposureForInput('iso', 'ISO 400'), '400')
  assert.equal(normalizeExposureValue('iso', 'ISO 1600'), '1600')

  const shutter4000 = SHUTTER_PRESETS.find(p => p.value === '1/4000')!
  assert.equal(isExposurePresetActive('shutter', '1/4000s', shutter4000), true)

  assert.equal(stepExposurePreset('focal', '35mm', 1), '40mm')
  assert.equal(stepExposurePreset('focal', '35mm', -1), '28mm')
  assert.equal(stepExposurePreset('aperture', '2.8', -1), '2.5')
  assert.equal(stepExposurePreset('iso', '100', 1), '125')
  assert.equal(stepExposurePreset('shutter', '1/250', -1), '1/500')

  assert.deepEqual(extractLensExposureHints('Sony FE 35mm f/1.8'), {
    focalMin: 35,
    focalMax: 35,
    maxAperture: 1.8,
  })
  assert.deepEqual(extractLensExposureHints('Sigma 24-70mm f/2.8 DG DN Art'), {
    focalMin: 24,
    focalMax: 70,
    maxAperture: 2.8,
  })

  assert.equal(formatExposureReadout('aperture', '1.8'), 'f/1.8')
  assert.equal(formatExposureReadout('shutter', '1/320'), '1/320s')
  assert.equal(formatExposureReadout('iso', '100'), 'ISO 100')
  // 1/320 sits logarithmically between 1/500 (idx 4) and 1/250 (idx 5)
  const pos320 = findExposureDialPosition('shutter', '1/320')
  assert.ok(pos320 > 4.4 && pos320 < 4.9, `expected 1/320 between 4 and 5, got ${pos320}`)
})

test('getPhotoPlaceholderStyle applies overscanned blur and rejects unsafe URLs', () => {
  const standard = getPhotoPlaceholderStyle({ placeholder: 'data:image/webp;base64,UklGRg==' })
  assert.equal(standard.inset, '-32px')
  assert.equal(standard.filter, 'blur(20px) saturate(1.1)')
  assert.equal(standard.backgroundSize, 'cover')
  assert.equal(standard.backgroundPosition, 'center')

  const compact = getPhotoPlaceholderStyle({ placeholder: 'data:image/webp;base64,UklGRg==' }, { compact: true })
  assert.equal(compact.inset, '-16px')
  assert.equal(compact.filter, 'blur(10px) saturate(1.1)')

  assert.deepEqual(getPhotoPlaceholderStyle({ placeholder: 'javascript:alert(1)' }), {})
  assert.deepEqual(getPhotoPlaceholderStyle({ placeholder: undefined }), {})
})

test('generatePhotoPlaceholder produces a bounded 32px max-edge WebP data URI', async () => {
  const tallImage = await sharp({
    create: { width: 120, height: 240, channels: 3, background: { r: 80, g: 140, b: 200 } },
  })
    .jpeg({ quality: 90 })
    .toBuffer()

  const dataUri = await generatePhotoPlaceholder(tallImage)
  assert.ok(dataUri.startsWith('data:image/webp;base64,'))
  const decoded = Buffer.from(dataUri.slice('data:image/webp;base64,'.length), 'base64')
  const meta = await sharp(decoded).metadata()
  assert.equal(meta.format, 'webp')
  assert.equal(meta.width, 16)
  assert.equal(meta.height, 32)
})

test('markPhotoSourceLoaded tracks loaded widths on client and stays false on SSR', () => {
  const src = '/api/blob/bafkreitestloaded123'
  // Node SSR has no window -> always returns false for hydration safety.
  markPhotoSourceLoaded(src, 800)
  assert.equal(hasPhotoSourceLoaded(src, 800), false)

  const originalWindow = (globalThis as { window?: unknown }).window
  try {
    ;(globalThis as { window?: unknown }).window = {}
    assert.equal(hasPhotoSourceLoaded(src, 800), false)
    markPhotoSourceLoaded(src, 800)
    assert.equal(hasPhotoSourceLoaded(src, 800), true)
    assert.equal(hasPhotoSourceLoaded(src, 1200), false)
    markPhotoSourceLoaded(src, 1200)
    assert.equal(hasPhotoSourceLoaded(src, 1200), true)
  }
  finally {
    if (originalWindow === undefined)
      delete (globalThis as { window?: unknown }).window
    else
      (globalThis as { window?: unknown }).window = originalWindow
  }
})
