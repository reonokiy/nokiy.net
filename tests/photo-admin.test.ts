/* eslint test/no-import-node-test: off -- Use Node's built-in test runner. */
import type { ObjectContext } from '@restatedev/restate-sdk'
import type { AddressInfo } from 'node:net'
import type { PdsReader, PdsWriter } from '../server/infra/pds/client'
import type { BlobRef, PhotoRecord } from '../shared/atproto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as restate from '@restatedev/restate-sdk'
import sharp from 'sharp'
import { loadServerConfig } from '../server/infra/config'
import { createMemoryRepository } from '../server/infra/db/memory.repo'
import {
  getLensfunStats,
  normalizeCameraWithLensfun,
  normalizeLensWithLensfun,
  resolveCameraFromLensfun,
  searchLensfunCameras,
  searchLensfunLenses,
} from '../server/infra/gear/lensfun'
import { isJxlBuffer } from '../server/infra/media/jxl'
import { PdsHttpError } from '../server/infra/pds/client'
import { compressPhotoForDisplay, extractPhotoExif } from '../server/infra/pds/photo-processing'
import { ATPROTO_TID_REGEX, generateDeterministicTid, isValidTid } from '../server/infra/pds/tid'
import {
  createRestateIngressClient,
  getRestateErrorDetails,
  MAX_PHOTO_UPLOAD_BYTES,
  normalizePhotoMimeType,
  PhotoValidationError,
  RestateHttpError,
  sanitizePhotoMetadataPatch,
} from '../server/workflows/client'
import { createInternalMediaServer } from '../server/workflows/internal-media'
import { createPdsRepoSyncObject } from '../server/workflows/pds-repo-sync'
import { createPhotoAdminHandlers, createPhotoAdminObject } from '../server/workflows/photo-admin'
import {
  BSKY_POST_COLLECTION,
  buildPhotoTargetKey,
  getPhotoPath,
  isValidPhotoSlug,
  normalizePhotoSlug,
  PHOTO_COLLECTION,
} from '../shared/atproto'

interface StoredPdsRecord {
  uri: string
  cid: string
  rkey: string
  value: Record<string, unknown>
}

function createFakePdsStore(mainDid = 'did:plc:main') {
  const records = new Map<string, StoredPdsRecord>()
  const uploadedBlobs: Array<{ bytes: Uint8Array, mimeType: string, blob: BlobRef }> = []
  let seq = 0

  const keyFor = (collection: string, rkey: string) => `${collection}/${rkey}`

  const pdsReader: PdsReader = {
    baseUrl: 'http://pds.test',
    async getLatestCommit() {
      return { cid: `bafycommit${seq}`, rev: `rev-${seq}` }
    },
    async listAllRecords<T>(did: string, collection: string) {
      if (did !== mainDid)
        return []
      const out = []
      for (const rec of records.values()) {
        if (rec.uri.startsWith(`at://${did}/${collection}/`)) {
          out.push({
            uri: rec.uri,
            cid: rec.cid,
            rkey: rec.rkey,
            value: rec.value as T,
          })
        }
      }
      return out
    },
    async getRecord<T>(did: string, collection: string, rkey: string) {
      if (did !== mainDid)
        return null
      const rec = records.get(keyFor(collection, rkey))
      if (!rec)
        return null
      return {
        uri: rec.uri,
        cid: rec.cid,
        rkey: rec.rkey,
        value: rec.value as T,
      }
    },
    async getBlob() {
      throw new PdsHttpError('Not found', 404)
    },
  }

  const pdsWriter: PdsWriter = {
    ...pdsReader,
    async getSession() {
      return { did: mainDid, accessJwt: 'test-jwt' }
    },
    async uploadBlob(bytes: Uint8Array, mimeType: string) {
      seq++
      const blob: BlobRef = {
        $type: 'blob',
        ref: { $link: `bafkreitestblob${String(seq).padStart(16, '0')}` },
        mimeType,
        size: bytes.byteLength,
      }
      uploadedBlobs.push({ bytes, mimeType, blob })
      return blob
    },
    async createRecord(collection: string, record: Record<string, unknown>, rkey?: string) {
      seq++
      const actualRkey = rkey || `3ktest${String(seq).padStart(7, '0')}`
      const uri = `at://${mainDid}/${collection}/${actualRkey}`
      const cid = `bafyrec${String(seq).padStart(16, '0')}`
      records.set(keyFor(collection, actualRkey), { uri, cid, rkey: actualRkey, value: structuredClone(record) })
      return { uri, cid, rkey: actualRkey }
    },
    async putRecord(collection: string, rkey: string, record: Record<string, unknown>) {
      seq++
      const uri = `at://${mainDid}/${collection}/${rkey}`
      const cid = `bafyrec${String(seq).padStart(16, '0')}`
      records.set(keyFor(collection, rkey), { uri, cid, rkey, value: structuredClone(record) })
      return { uri, cid }
    },
    async deleteRecord(collection: string, rkey: string) {
      records.delete(keyFor(collection, rkey))
    },
    async applyWrites() {
      return []
    },
  }

  return {
    records,
    uploadedBlobs,
    pdsReader,
    pdsWriter,
    keyFor,
  }
}

function createMockObjectContext(key: string, nowMs = Date.UTC(2026, 11, 12, 10, 0, 0)) {
  const syncCalls: Array<{ key: string, force: boolean }> = []
  const ctx = {
    key,
    date: {
      now: async () => nowMs,
    },
    async run<T>(_name: string, fn: () => Promise<T> | T): Promise<T> {
      return await fn()
    },
    objectSendClient(_service: unknown, targetKey: string) {
      return {
        sync(payload: { force: boolean }) {
          syncCalls.push({ key: targetKey, force: payload.force })
        },
      }
    },
  }
  return {
    ctx: ctx as unknown as ObjectContext,
    syncCalls,
  }
}

async function createSampleJpegWithExif(): Promise<Buffer> {
  return sharp({
    create: {
      width: 120,
      height: 80,
      channels: 3,
      background: { r: 42, g: 120, b: 196 },
    },
  })
    .jpeg({ quality: 90 })
    .withExif({
      IFD0: {
        Make: 'Sony',
        Model: 'ILCE-7M4',
      },
      IFD2: {
        FNumber: '14/10',
        ExposureTime: '1/500',
        ISOSpeedRatings: '200',
        FocalLength: '35/1',
        LensModel: 'FE 35mm F1.4 GM',
        DateTimeOriginal: '2026:11:01 12:34:56',
      },
    })
    .toBuffer()
}

async function createSamplePng(): Promise<Buffer> {
  return sharp({
    create: {
      width: 90,
      height: 60,
      channels: 4,
      background: { r: 220, g: 80, b: 60, alpha: 1 },
    },
  })
    .png()
    .toBuffer()
}

test('photo-processing compresses display WebP <= 950KB and extracts EXIF from real JPEG/PNG fixtures', async () => {
  const jpeg = await createSampleJpegWithExif()
  const { exif, takenAt } = extractPhotoExif(jpeg)
  assert.equal(exif.camera, 'Sony Alpha 7 IV')
  assert.equal(exif.lens, 'FE 35mm F1.4 GM')
  assert.equal(exif.aperture, '1.4')
  assert.equal(exif.shutter, '1/500')
  assert.equal(exif.focalLength, '35 mm')
  assert.equal(exif.iso, 200)
  assert.equal(takenAt, '2026-11-01T12:34:56.000Z')

  const jpegDisplay = await compressPhotoForDisplay(jpeg)
  assert.ok(jpegDisplay.bytes.byteLength > 0 && jpegDisplay.bytes.byteLength <= 950_000)
  assert.equal(jpegDisplay.width, 120)
  assert.equal(jpegDisplay.height, 80)
  assert.match(jpegDisplay.placeholder, /^data:image\/webp;base64,/)

  const png = await createSamplePng()
  const pngExif = extractPhotoExif(png)
  assert.deepEqual(pngExif.exif, {})
  const pngDisplay = await compressPhotoForDisplay(png)
  assert.equal(pngDisplay.width, 90)
  assert.equal(pngDisplay.height, 60)
  assert.match(pngDisplay.placeholder, /^data:image\/webp;base64,/)

  const jxlSample = await import('../server/infra/pds/photo-processing').then(m => m.encodePhotoArchiveJxl(jpeg))
  assert.equal(isJxlBuffer(jxlSample), true)
  const jxlDisplay = await compressPhotoForDisplay(jxlSample)
  assert.equal(jxlDisplay.width, 120)
  assert.equal(jxlDisplay.height, 80)
  assert.match(jxlDisplay.placeholder, /^data:image\/webp;base64,/)
})

test('internal-media server enforces Bearer auth, 401/503/413/415, and processes PNG/JPEG uploads', async () => {
  const store = createFakePdsStore('did:plc:main')
  const config = loadServerConfig({
    SYNC_API_TOKEN: 'super-secret-internal-token',
    ATPROTO_MAIN_DID: 'did:plc:main',
  })

  const server = createInternalMediaServer({
    config,
    getMainWriter: () => store.pdsWriter,
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${address.port}`

  try {
    const healthRes = await fetch(`${baseUrl}/health`)
    assert.equal(healthRes.status, 200)
    assert.deepEqual(await healthRes.json(), { ok: true })

    const missingAuth = await fetch(`${baseUrl}/internal/photos/blobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: new Uint8Array([1, 2, 3]),
    })
    assert.equal(missingAuth.status, 401)

    const wrongAuth = await fetch(`${baseUrl}/internal/photos/blobs`, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer wrong-token',
        'Content-Type': 'image/png',
      },
      body: new Uint8Array([1, 2, 3]),
    })
    assert.equal(wrongAuth.status, 401)

    const badMime = await fetch(`${baseUrl}/internal/photos/blobs`, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer super-secret-internal-token',
        'Content-Type': 'image/svg+xml',
      },
      body: '<svg></svg>',
    })
    assert.equal(badMime.status, 415)

    const oversized = Buffer.alloc(MAX_PHOTO_UPLOAD_BYTES + 1024, 0xFF)
    const oversizedRes = await fetch(`${baseUrl}/internal/photos/blobs`, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer super-secret-internal-token',
        'Content-Type': 'image/jpeg',
      },
      body: oversized,
    })
    assert.equal(oversizedRes.status, 413)

    const chunkedOversized = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new Uint8Array(1024 * 1024)
        for (let i = 0; i < 26; i++)
          controller.enqueue(chunk)
        controller.close()
      },
    })
    const chunkedOversizedRes = await fetch(`${baseUrl}/internal/photos/blobs`, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer super-secret-internal-token',
        'Content-Type': 'image/jpeg',
      },
      body: chunkedOversized,
      duplex: 'half',
    } as RequestInit)
    assert.equal(chunkedOversizedRes.status, 413)

    const jpeg = await createSampleJpegWithExif()
    const jpegRes = await fetch(`${baseUrl}/internal/photos/blobs`, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer super-secret-internal-token',
        'Content-Type': 'image/jpeg',
      },
      body: new Uint8Array(jpeg),
    })
    assert.equal(jpegRes.status, 200)
    const jpegPayload = await jpegRes.json() as {
      image: BlobRef
      original: BlobRef
      width: number
      height: number
      placeholder: string
      exif: Record<string, unknown>
      takenAt?: string
    }
    assert.equal(jpegPayload.image.mimeType, 'image/webp')
    assert.equal(jpegPayload.original.mimeType, 'image/jxl')
    assert.equal(jpegPayload.width, 120)
    assert.equal(jpegPayload.height, 80)
    assert.match(jpegPayload.placeholder, /^data:image\/webp;base64,/)
    assert.equal(jpegPayload.exif.camera, 'Sony Alpha 7 IV')
    assert.equal(jpegPayload.takenAt, '2026-11-01T12:34:56.000Z')
    assert.equal(store.uploadedBlobs.length, 2)
    assert.equal(isJxlBuffer(store.uploadedBlobs.find(b => b.mimeType === 'image/jxl')!.bytes), true)

    const png = await createSamplePng()
    const pngRes = await fetch(`${baseUrl}/internal/photos/blobs`, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer super-secret-internal-token',
        'Content-Type': 'image/png',
      },
      body: new Uint8Array(png),
    })
    assert.equal(pngRes.status, 200)
    const pngPayload = await pngRes.json() as { image: BlobRef, original: BlobRef, width: number, height: number }
    assert.equal(pngPayload.image.mimeType, 'image/webp')
    assert.equal(pngPayload.original.mimeType, 'image/jxl')
    assert.equal(pngPayload.width, 90)
    assert.equal(pngPayload.height, 60)

    const { encodePhotoArchiveJxl } = await import('../server/infra/pds/photo-processing')
    const rawJxl = await encodePhotoArchiveJxl(jpeg)
    const jxlRes = await fetch(`${baseUrl}/internal/photos/blobs`, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer super-secret-internal-token',
        'Content-Type': 'image/jxl',
      },
      body: new Uint8Array(rawJxl),
    })
    assert.equal(jxlRes.status, 200)
    const jxlPayload = await jxlRes.json() as { image: BlobRef, original: BlobRef, width: number, height: number }
    assert.equal(jxlPayload.image.mimeType, 'image/webp')
    assert.equal(jxlPayload.original.mimeType, 'image/jxl')
    assert.equal(jxlPayload.original.size, rawJxl.byteLength)
    assert.equal(jxlPayload.width, 120)
    assert.equal(jxlPayload.height, 80)
  }
  finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }

  // Unconfigured syncApiToken fails closed with 503
  const unconfiguredServer = createInternalMediaServer({
    config: loadServerConfig({ ATPROTO_MAIN_DID: 'did:plc:main' }),
    getMainWriter: () => store.pdsWriter,
  })
  await new Promise<void>(resolve => unconfiguredServer.listen(0, '127.0.0.1', resolve))
  const unconfiguredAddr = unconfiguredServer.address() as AddressInfo
  try {
    const res = await fetch(`http://127.0.0.1:${unconfiguredAddr.port}/internal/photos/blobs`, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer anything',
        'Content-Type': 'image/png',
      },
      body: new Uint8Array([1, 2, 3]),
    })
    assert.equal(res.status, 503)
  }
  finally {
    await new Promise<void>(resolve => unconfiguredServer.close(() => resolve()))
  }
})

test('PhotoAdmin create, update (preserving blobs & clearing optional metadata), and delete', async () => {
  const repo = createMemoryRepository()
  const store = createFakePdsStore('did:plc:main')
  const config = loadServerConfig({
    ATPROTO_MAIN_DID: 'did:plc:main',
    PDS_INTERNAL_URL: 'http://pds.test',
  })
  const pdsRepoSync = createPdsRepoSyncObject({
    config,
    repo,
    pdsReader: store.pdsReader,
  })
  const handlers = createPhotoAdminHandlers({
    config,
    repo,
    pdsReader: store.pdsReader,
    getMainWriter: () => store.pdsWriter,
    pdsRepoSync,
  })
  const photoAdminObj = createPhotoAdminObject({
    config,
    repo,
    pdsReader: store.pdsReader,
    getMainWriter: () => store.pdsWriter,
    pdsRepoSync,
  })
  assert.equal(photoAdminObj.name, 'PhotoAdmin')

  const displayBlob: BlobRef = {
    $type: 'blob',
    ref: { $link: 'bafkreidisplay00000000000001' },
    mimeType: 'image/webp',
    size: 123_456,
  }
  const originalBlob: BlobRef = {
    $type: 'blob',
    ref: { $link: 'bafkreioriginal0000000000001' },
    mimeType: 'image/jpeg',
    size: 2_345_678,
  }

  // 1. Create photo with Bluesky crosspost
  const { ctx: createCtx, syncCalls: createSyncs } = createMockObjectContext('did:plc:main', Date.UTC(2026, 11, 12, 10, 0, 0))
  const created = await handlers.create(createCtx, {
    image: displayBlob,
    original: originalBlob,
    width: 1600,
    height: 1200,
    placeholder: 'data:image/webp;base64,AAAA',
    exif: {
      camera: 'Sony ILCE-7M4',
      lens: 'FE 35mm F1.4 GM',
      focalLength: '35 mm',
      aperture: '1.4',
      shutter: '1/500',
      iso: 200,
    },
    takenAt: '2026-11-01T12:34:56.000Z',
    caption: 'Shibuya Crossing',
    location: 'Tokyo, Japan',
    tags: ['tokyo', 'street', 'tokyo'],
    lang: 'en',
    crosspostBsky: true,
  })

  assert.equal(created.imageCid, displayBlob.ref.$link)
  assert.equal(created.originalCid, originalBlob.ref.$link)
  assert.equal(created.caption, 'Shibuya Crossing')
  assert.equal(created.location, 'Tokyo, Japan')
  assert.deepEqual(created.tags, ['tokyo', 'street'])
  assert.equal(created.lang, 'en')
  assert.equal(created.exif.iso, 200)
  assert.ok(created.bskyPostUri?.includes(BSKY_POST_COLLECTION))
  assert.equal(createSyncs.length, 1)
  assert.deepEqual(createSyncs[0], { key: 'did:plc:main', force: false })

  const pdsPhoto = store.records.get(store.keyFor(PHOTO_COLLECTION, created.rkey))?.value as unknown as PhotoRecord
  assert.ok(pdsPhoto)
  assert.equal(pdsPhoto.schemaVersion, 2)
  assert.equal(pdsPhoto.asset.display.ref.$link, displayBlob.ref.$link)
  assert.equal(pdsPhoto.asset.original?.ref.$link, originalBlob.ref.$link)
  assert.equal(pdsPhoto.capture?.gear?.camera, 'Sony ILCE-7M4')
  assert.equal(pdsPhoto.capture?.location?.name, 'Tokyo, Japan')
  assert.equal(pdsPhoto.createdAt, '2026-12-12T10:00:00.000Z')

  // 2. Partial update preserves blobs/aspect/placeholder/bskyPost/createdAt and overwrites tags
  const { ctx: updateCtx, syncCalls: updateSyncs } = createMockObjectContext('did:plc:main', Date.UTC(2026, 11, 12, 11, 0, 0))
  const updated = await handlers.update(updateCtx, {
    rkey: created.rkey,
    patch: {
      caption: 'Shibuya at Dusk',
      tags: ['night', 'japan'],
      iso: 400,
      aperture: '2.8',
    },
  })

  assert.equal(updated.caption, 'Shibuya at Dusk')
  assert.equal(updated.location, 'Tokyo, Japan')
  assert.deepEqual(updated.tags, ['night', 'japan'])
  assert.equal(updated.exif.iso, 400)
  assert.equal(updated.exif.aperture, '2.8')
  assert.equal(updated.exif.camera, 'Sony ILCE-7M4')
  assert.equal(updated.imageCid, displayBlob.ref.$link)
  assert.equal(updated.originalCid, originalBlob.ref.$link)
  assert.equal(updated.width, 1600)
  assert.equal(updated.height, 1200)
  assert.equal(updated.placeholder, 'data:image/webp;base64,AAAA')
  assert.equal(updated.bskyPostUri, created.bskyPostUri)
  assert.equal(updated.createdAt, created.createdAt)
  assert.equal(updateSyncs.length, 1)

  // 3. Clearing optional fields with empty string / iso === null deletes them in both PDS and DB
  const { ctx: clearCtx } = createMockObjectContext('did:plc:main', Date.UTC(2026, 11, 12, 12, 0, 0))
  const cleared = await handlers.update(clearCtx, {
    rkey: created.rkey,
    patch: {
      caption: '',
      location: '',
      takenAt: '',
      lang: '',
      camera: '',
      lens: '',
      focalLength: '',
      aperture: '',
      shutter: '',
      iso: null,
      tags: [],
    },
  })

  assert.equal(cleared.caption, undefined)
  assert.equal(cleared.location, undefined)
  assert.equal(cleared.takenAt, undefined)
  assert.equal(cleared.lang, undefined)
  assert.equal(cleared.camera, undefined)
  assert.equal(cleared.lens, undefined)
  assert.deepEqual(cleared.exif, {})
  assert.deepEqual(cleared.tags, [])
  assert.equal(cleared.imageCid, displayBlob.ref.$link)
  assert.equal(cleared.originalCid, originalBlob.ref.$link)
  assert.equal(cleared.bskyPostUri, created.bskyPostUri)
  assert.equal(cleared.createdAt, created.createdAt)

  const clearedPds = store.records.get(store.keyFor(PHOTO_COLLECTION, created.rkey))?.value as unknown as PhotoRecord
  assert.equal(clearedPds.schemaVersion, 2)
  assert.equal('caption' in clearedPds, false)
  assert.equal('lang' in clearedPds, false)
  assert.equal('capture' in clearedPds, false)
  assert.deepEqual(clearedPds.tags, [])
  assert.equal(clearedPds.asset.display.ref.$link, displayBlob.ref.$link)
  assert.equal(clearedPds.asset.original?.ref.$link, originalBlob.ref.$link)

  // 4. Updating missing photo throws 404 TerminalError
  await assert.rejects(
    () => handlers.update(clearCtx, { rkey: 'missing-rkey', patch: { caption: 'test' } }),
    (err: unknown) => err instanceof restate.TerminalError && err.code === 404,
  )

  // 5. Delete removes from PDS and repository
  const { ctx: delCtx, syncCalls: delSyncs } = createMockObjectContext('did:plc:main')
  const delRes = await handlers.delete(delCtx, { rkey: created.rkey })
  assert.deepEqual(delRes, { ok: true, deleted: true, rkey: created.rkey })
  assert.equal(store.records.has(store.keyFor(PHOTO_COLLECTION, created.rkey)), false)
  assert.equal(await repo.getPhotoByRkey(created.rkey), null)
  assert.equal(delSyncs.length, 1)

  // Deleting again when absent in both PDS and DB throws 404 TerminalError
  await assert.rejects(
    () => handlers.delete(delCtx, { rkey: created.rkey }),
    (err: unknown) => err instanceof restate.TerminalError && err.code === 404,
  )

  // Deleting when PDS record is already gone but DB still has stale row succeeds idempotently
  await repo.upsertPhoto({
    rkey: 'stale-db-photo',
    cid: 'bafystale',
    imageCid: 'bafkreistaleimage000000001',
    mimeType: 'image/webp',
    createdAt: '2026-12-12T10:00:00.000Z',
    exif: {},
    tags: [],
    rawJson: {},
  })
  const staleDelete = await handlers.delete(delCtx, { rkey: 'stale-db-photo' })
  assert.deepEqual(staleDelete, { ok: true, deleted: true, rkey: 'stale-db-photo' })
  assert.equal(await repo.getPhotoByRkey('stale-db-photo'), null)
})

test('memory repo deletePhotoByRkey removes photo and its thread state cleanly', async () => {
  const repo = createMemoryRepository()
  await repo.upsertPhoto({
    rkey: 'mem-photo-1',
    cid: 'bafymem1',
    imageCid: 'bafkreimemimage000000000001',
    mimeType: 'image/webp',
    createdAt: '2026-12-12T08:00:00.000Z',
    camera: 'Sony A7C',
    exif: { camera: 'Sony A7C' },
    tags: ['city'],
    rawJson: {},
  })
  await repo.upsertComment({
    uri: 'at://did:plc:guestbook/net.nokiy.comment/c1',
    cid: 'bafyc1',
    targetKey: buildPhotoTargetKey('mem-photo-1'),
    source: 'anonymous',
    authorName: 'Tester',
    text: 'Nice shot',
    likeCount: 0,
    createdAt: '2026-12-12T09:00:00.000Z',
  })

  assert.ok(await repo.getPhotoByRkey('mem-photo-1'))
  assert.equal((await repo.listPhotos()).total, 1)

  assert.equal(await repo.deletePhotoByRkey('mem-photo-1'), true)
  assert.equal(await repo.deletePhotoByRkey('mem-photo-1'), false)
  assert.equal(await repo.getPhotoByRkey('mem-photo-1'), null)
  assert.equal((await repo.listPhotos()).total, 0)
  assert.equal((await repo.getThread(buildPhotoTargetKey('mem-photo-1'))).replyCount, 0)
})

test('client helpers validate photo MIME, metadata patches, and Restate error mapping', async () => {
  assert.equal(normalizePhotoMimeType('image/JPG; charset=utf-8'), 'image/jpeg')
  assert.equal(normalizePhotoMimeType('application/octet-stream', 'IMG_0001.HEIC'), 'image/heic')
  assert.equal(normalizePhotoMimeType('application/octet-stream', 'photo.JXL'), 'image/jxl')
  assert.equal(normalizePhotoMimeType('image/svg+xml', 'vector.svg'), null)

  const patch = sanitizePhotoMetadataPatch({
    caption: '  Morning light  ',
    location: null,
    takenAt: '2026-12-12T08:30:00Z',
    tags: ['street', 'morning', 'street'],
    iso: 800,
    aperture: '',
  })
  assert.deepEqual(patch, {
    caption: 'Morning light',
    location: '',
    takenAt: '2026-12-12T08:30:00.000Z',
    tags: ['street', 'morning'],
    iso: 800,
    aperture: '',
  })

  assert.throws(
    () => sanitizePhotoMetadataPatch({ takenAt: 'not-a-date' }),
    err => err instanceof PhotoValidationError,
  )
  assert.throws(
    () => sanitizePhotoMetadataPatch({ iso: -100 }),
    err => err instanceof PhotoValidationError,
  )

  const calls: Array<{ url: string, headers: Record<string, string> }> = []
  const client = createRestateIngressClient('http://restate.test', (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> })
    if (String(input).endsWith('/update')) {
      return new Response(JSON.stringify({ code: 404, message: 'Photo not found' }), { status: 404 })
    }
    return new Response(JSON.stringify({ ok: true, deleted: true, rkey: 'abc' }), { status: 200 })
  }) as typeof fetch)

  await assert.rejects(
    () => client.updatePhoto('did:plc:main', { rkey: 'abc', patch: { caption: 'hi' } }),
    (err: unknown) => {
      if (!(err instanceof RestateHttpError))
        return false
      assert.deepEqual(getRestateErrorDetails(err, 'fallback'), { statusCode: 404, statusMessage: 'Photo not found' })
      return true
    },
  )

  const deleted = await client.deletePhoto('did:plc:main', { rkey: 'abc' })
  assert.deepEqual(deleted, { ok: true, deleted: true, rkey: 'abc' })
  assert.equal(calls[1]!.url, 'http://restate.test/PhotoAdmin/did%3Aplc%3Amain/delete')
})

test('generateDeterministicTid and photo slug helpers decouple URL slugs from internal rkeys', async () => {
  const bytesA = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
  const bytesB = new Uint8Array([8, 7, 6, 5, 4, 3, 2, 1])
  const tid1 = generateDeterministicTid('2024-08-20T09:15:30.000Z', bytesA)
  const tid2 = generateDeterministicTid('2024-08-20T09:15:30.000Z', bytesA)
  const tid3 = generateDeterministicTid('2024-08-20T09:15:30.000Z', bytesB)

  assert.equal(tid1, tid2)
  assert.notEqual(tid1, tid3)
  assert.match(tid1, ATPROTO_TID_REGEX)
  assert.equal(isValidTid(tid1), true)
  assert.equal(isValidTid('dsc02158'), false)

  assert.equal(normalizePhotoSlug(' /photos/My-Photo/ '), 'my-photo')
  assert.equal(isValidPhotoSlug('yellow-tire-swing'), true)
  assert.equal(isValidPhotoSlug('yellow_tire_swing'), false)
  assert.equal(isValidPhotoSlug('hello world'), false)
  assert.equal(isValidPhotoSlug('upload'), false)
  assert.equal(isValidPhotoSlug('manage'), false)
  assert.equal(isValidPhotoSlug('feed.xml'), false)
  assert.equal(getPhotoPath({ rkey: tid1 }), `/photos/${tid1}`)
  assert.equal(getPhotoPath({ rkey: tid1, slug: 'yellow-tire-swing' }), '/photos/yellow-tire-swing')

  const config = loadServerConfig({ mainDid: 'did:plc:main' })
  const repo = createMemoryRepository()
  const store = createFakePdsStore('did:plc:main')
  const pdsRepoSync = createPdsRepoSyncObject({
    config,
    repo,
    pdsReader: store.pdsReader,
  })
  const handlers = createPhotoAdminHandlers({
    config,
    repo,
    pdsReader: store.pdsReader,
    getMainWriter: () => store.pdsWriter,
    pdsRepoSync,
  })

  const blobA: BlobRef = {
    $type: 'blob',
    ref: { $link: 'bafkreislugimage00000000001' },
    mimeType: 'image/webp',
    size: 50_000,
  }
  const origA: BlobRef = {
    $type: 'blob',
    ref: { $link: 'bafkreislugorig000000000001' },
    mimeType: 'image/jxl',
    size: 120_000,
  }

  const { ctx: c1 } = createMockObjectContext('did:plc:main', Date.UTC(2026, 11, 12, 12, 0, 0))
  const first = await handlers.create(c1, {
    image: blobA,
    original: origA,
    slug: ' /photos/Tokyo-Crossing/ ',
    caption: 'Tokyo Crossing',
  })
  assert.equal(first.slug, 'tokyo-crossing')
  assert.equal((store.records.get(store.keyFor(PHOTO_COLLECTION, first.rkey))?.value as { slug?: string })?.slug, 'tokyo-crossing')

  await assert.rejects(
    () => handlers.create(c1, { image: blobA, slug: 'invalid slug!' }),
    err => err instanceof restate.TerminalError && err.code === 400,
  )
  await assert.rejects(
    () => handlers.create(c1, { image: blobA, slug: 'tokyo-crossing' }),
    err => err instanceof restate.TerminalError && err.code === 409,
  )

  const { ctx: c2 } = createMockObjectContext('did:plc:main', Date.UTC(2026, 11, 12, 12, 5, 0))
  const second = await handlers.create(c2, {
    image: blobA,
    original: origA,
    caption: 'Night Alley',
  })
  assert.equal(second.slug, undefined)

  await repo.upsertComment({
    uri: 'at://did:plc:guestbook/net.nokiy.comment/slug-thread-1',
    cid: 'bafyslugthread1',
    targetKey: buildPhotoTargetKey(second.rkey),
    source: 'anonymous',
    authorName: 'Commenter',
    text: 'Keep thread across slug edits',
    likeCount: 0,
    createdAt: '2026-12-12T12:06:00.000Z',
  })

  const withSlug = await handlers.update(c2, {
    rkey: second.rkey,
    patch: { slug: 'night-alley' },
  })
  assert.equal(withSlug.slug, 'night-alley')

  const renamed = await handlers.update(c2, {
    rkey: second.rkey,
    patch: { slug: 'shinjuku-alley' },
  })
  assert.equal(renamed.slug, 'shinjuku-alley')
  assert.equal(renamed.imageCid, blobA.ref.$link)
  assert.equal(renamed.originalCid, origA.ref.$link)
  assert.equal((await repo.getPhotoBySlugOrRkey('shinjuku-alley'))?.rkey, second.rkey)
  assert.equal((await repo.getPhotoBySlugOrRkey(second.rkey))?.slug, 'shinjuku-alley')
  assert.equal((await repo.getThread(buildPhotoTargetKey(second.rkey))).replyCount, 1)

  await assert.rejects(
    () => handlers.update(c2, { rkey: second.rkey, patch: { slug: 'tokyo-crossing' } }),
    err => err instanceof restate.TerminalError && err.code === 409,
  )

  const cleared = await handlers.update(c2, {
    rkey: second.rkey,
    patch: { slug: '' },
  })
  assert.equal(cleared.slug, undefined)
  assert.equal(await repo.getPhotoBySlug('shinjuku-alley'), null)
  assert.equal((await repo.getPhotoBySlugOrRkey(second.rkey))?.rkey, second.rkey)
  assert.equal((await repo.getThread(buildPhotoTargetKey(second.rkey))).replyCount, 1)
})

test('Lensfun database normalizes EXIF cameras/lenses and ranks lenses by compatible mount', () => {
  const stats = getLensfunStats()
  assert.ok(stats.cameras > 500)
  assert.ok(stats.lenses > 1000)

  assert.equal(normalizeCameraWithLensfun('SONY ILCE-6400'), 'Sony Alpha 6400')
  assert.equal(normalizeCameraWithLensfun('Sony ILCE-7M4'), 'Sony Alpha 7 IV')
  assert.equal(normalizeCameraWithLensfun('NIKON CORPORATION NIKON Z 6_2'), 'Nikon Z 6II')
  assert.equal(normalizeCameraWithLensfun('RICOH IMAGING COMPANY, LTD. RICOH GR IIIx'), 'Ricoh GR IIIx')
  assert.equal(normalizeCameraWithLensfun('Apple iPhone 16 Pro'), 'iPhone 16 Pro')

  const cam = resolveCameraFromLensfun('SONY ILCE-6400')
  assert.equal(cam?.mount, 'Sony E')

  // Lens normalization handles EXIF aperture syntax (F3.5-5.6 -> f/3.5-5.6)
  assert.equal(
    normalizeLensWithLensfun('E 18-135mm F3.5-5.6 OSS', 'Sony Alpha 6400'),
    'Sony E 18-135mm f/3.5-5.6 OSS',
  )

  const camSearch = searchLensfunCameras('ilce-6400', 5)
  assert.ok(camSearch.some(item => item.label === 'Sony Alpha 6400'))

  const lensSearch = searchLensfunLenses('18-50', { camera: 'Sony Alpha 6400', limit: 8 })
  assert.equal(lensSearch.resolvedMount, 'Sony E')
  assert.ok(lensSearch.results.length > 0)
  assert.equal(lensSearch.results[0]!.mount, 'Sony E')
  assert.equal(lensSearch.results[0]!.compatible, true)
})
