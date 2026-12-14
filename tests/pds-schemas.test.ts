/* eslint test/no-import-node-test: off -- Use Node's built-in test runner. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { z } from 'zod'
import {
  migrateV1CommentRecord,
  migrateV1NoteRecord,
  migrateV1PhotoRecord,
  migrateV1PostRecord,
} from '../scripts/migrate-pds-v2'
import { createPdsWriter } from '../server/infra/pds/client'
import {
  BSKY_POST_COLLECTION,
  COMMENT_COLLECTION,
  commentRecordCodec,
  CURRENT_PDS_SCHEMA_VERSION,
  defineVersionedRecordCodec,
  NOTE_COLLECTION,
  noteRecordCodec,
  PHOTO_COLLECTION,
  photoRecordCodec,
  POST_COLLECTION,
  postRecordCodec,
  validatePdsRecordForWrite,
} from '../shared/atproto'

const SAMPLE_BLOB = {
  $type: 'blob' as const,
  ref: { $link: 'bafkreiccs3offlrm27u7ne7f63u74kecabx2zh6uf62tplbupl64agsl3u' },
  mimeType: 'image/webp',
  size: 12345,
}

const SAMPLE_ORIG_BLOB = {
  $type: 'blob' as const,
  ref: { $link: 'bafkreigqchlonvhdlodpyw2n7g2qqezgl6kodoeaummeja55rqnjuvesga' },
  mimeType: 'image/jxl',
  size: 987654,
}

test('Zod v2 codecs accept valid structured records and reject malformed or unversioned records', () => {
  const post = postRecordCodec.parse({
    $type: POST_COLLECTION,
    schemaVersion: CURRENT_PDS_SCHEMA_VERSION,
    slug: 'home-network',
    title: 'Home Network',
    content: '# Hello',
    meta: {
      lang: 'zh',
      kind: 'blog',
      tags: ['homelab'],
      place: { name: 'Tokyo', url: 'https://example.com/tokyo' },
      hidden: false,
    },
    media: {
      ogImage: SAMPLE_BLOB,
      attachments: [{ name: 'diagram.png', blob: SAMPLE_BLOB }],
    },
    origin: {
      kind: 'outline',
      documentId: 'aaaaaaaa-1111-4222-8333-444444444444',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
    publishedAt: '2026-12-01T00:00:00.000Z',
  })
  assert.equal(post.schemaVersion, 2)
  assert.equal(post.origin.kind, 'outline')

  // Reject unversioned v1 flat post
  assert.equal(
    postRecordCodec.safeParse({
      $type: POST_COLLECTION,
      slug: 'legacy',
      title: 'Legacy',
      content: 'hi',
      publishedAt: '2026-12-01T00:00:00.000Z',
    }).success,
    false,
  )

  // Reject unsafe javascript: URL in post place
  assert.equal(
    postRecordCodec.safeParse({
      $type: POST_COLLECTION,
      schemaVersion: 2,
      slug: 'bad-url',
      title: 'Bad URL',
      content: 'hi',
      meta: { place: { name: 'XSS', url: 'javascript:alert(1)' } },
      origin: { kind: 'pds' },
      publishedAt: '2026-12-01T00:00:00.000Z',
    }).success,
    false,
  )

  // Photo v2: valid structured asset + capture
  const photo = photoRecordCodec.parse({
    $type: PHOTO_COLLECTION,
    schemaVersion: 2,
    slug: 'kyoto-dusk',
    caption: 'Dusk in Kyoto',
    tags: ['kyoto'],
    asset: {
      display: SAMPLE_BLOB,
      original: SAMPLE_ORIG_BLOB,
      dimensions: { width: 3000, height: 2000 },
      placeholder: 'data:image/webp;base64,AAAA',
    },
    capture: {
      takenAt: '2026-10-12T17:42:00.000Z',
      gear: { camera: 'Sony Alpha 6400', lens: 'Sony E 18-135mm f/3.5-5.6 OSS' },
      exposure: { focalLength: '35 mm', aperture: '2.8', shutter: '1/250', iso: 100 },
      location: { name: 'Kyoto, Japan' },
    },
    createdAt: '2026-10-12T18:00:00.000Z',
  })
  assert.equal(photo.capture?.gear?.camera, 'Sony Alpha 6400')
  assert.equal(photo.capture?.exposure?.iso, 100)

  // Reject invalid photo slug and invalid ISO
  assert.equal(
    photoRecordCodec.safeParse({
      $type: PHOTO_COLLECTION,
      schemaVersion: 2,
      slug: 'Bad_Slug!',
      asset: { display: SAMPLE_BLOB },
      createdAt: '2026-10-12T18:00:00.000Z',
    }).success,
    false,
  )
  assert.equal(
    photoRecordCodec.safeParse({
      $type: PHOTO_COLLECTION,
      schemaVersion: 2,
      asset: { display: SAMPLE_BLOB },
      capture: { exposure: { iso: -100 } },
      createdAt: '2026-10-12T18:00:00.000Z',
    }).success,
    false,
  )

  // Note v2: rejects empty note with no attachments
  assert.equal(
    noteRecordCodec.safeParse({
      $type: NOTE_COLLECTION,
      schemaVersion: 2,
      content: '   ',
      origin: { kind: 'pds' },
      createdAt: '2026-12-09T15:49:11.000Z',
    }).success,
    false,
  )

  // Note v2: accepts image-only note with empty content
  const mediaOnlyNote = noteRecordCodec.parse({
    $type: NOTE_COLLECTION,
    schemaVersion: 2,
    content: '',
    attachments: [{
      kind: 'image',
      blob: SAMPLE_BLOB,
      dimensions: { width: 800, height: 600 },
    }],
    origin: { kind: 'telegram', channelId: '-1002522711001', messageId: 726 },
    createdAt: '2026-12-06T14:56:00.000Z',
  })
  assert.equal(mediaOnlyNote.attachments?.length, 1)

  // Comment v2: discriminated union for subject and author
  const bskyComment = commentRecordCodec.parse({
    $type: COMMENT_COLLECTION,
    schemaVersion: 2,
    subject: { kind: 'note', key: 'tg-1002522711001-726' },
    author: {
      kind: 'bsky',
      did: 'did:plc:carol123456',
      handle: 'carol.bsky.social',
      name: 'Carol',
    },
    text: 'Nice!',
    createdAt: '2026-12-11T10:00:00.000Z',
  })
  assert.equal(bskyComment.author.kind, 'bsky')

  // Reject bsky comment missing required DID/handle
  assert.equal(
    commentRecordCodec.safeParse({
      $type: COMMENT_COLLECTION,
      schemaVersion: 2,
      subject: { kind: 'post', key: 'home-network' },
      author: { kind: 'bsky', name: 'Spoof' },
      text: 'Hello',
      createdAt: '2026-12-11T10:00:00.000Z',
    }).success,
    false,
  )
})

test('defineVersionedRecordCodec supports future schema versions via upcast hooks', () => {
  const v2Schema = z.object({
    $type: z.literal('net.nokiy.demo'),
    schemaVersion: z.literal(2),
    title: z.string().min(1),
  })
  const v3Schema = z.object({
    $type: z.literal('net.nokiy.demo'),
    schemaVersion: z.literal(3),
    headline: z.string().min(1),
    migratedFrom: z.number().optional(),
  })

  const demoCodec = defineVersionedRecordCodec({
    collection: 'net.nokiy.demo',
    currentVersion: 3,
    currentSchema: v3Schema,
    legacyVersions: {
      2: {
        schema: v2Schema,
        upcast: v2 => ({
          $type: 'net.nokiy.demo',
          schemaVersion: 3,
          headline: v2.title,
          migratedFrom: 2,
        }),
      },
    },
  })

  assert.deepEqual(demoCodec.supportedVersions, [2, 3])
  const upcasted = demoCodec.parse({
    $type: 'net.nokiy.demo',
    schemaVersion: 2,
    title: 'Hello v2',
  })
  assert.deepEqual(upcasted, {
    $type: 'net.nokiy.demo',
    schemaVersion: 3,
    headline: 'Hello v2',
    migratedFrom: 2,
  })

  assert.equal(demoCodec.safeParse({ $type: 'net.nokiy.demo', schemaVersion: 1, title: 'Old' }).success, false)
  assert.equal(demoCodec.safeParse({ $type: 'net.nokiy.demo', schemaVersion: 99, headline: 'Future' }).success, false)
})

test('validatePdsRecordForWrite and PdsWriter enforce Zod schemas on net.nokiy.* writes while passing Bluesky posts through', async () => {
  // Bluesky app.bsky.feed.post passes through untouched
  const bsky = { $type: BSKY_POST_COLLECTION, text: 'hello', createdAt: '2026-12-01T00:00:00.000Z' }
  assert.deepEqual(validatePdsRecordForWrite(BSKY_POST_COLLECTION, bsky), bsky)

  // Invalid net.nokiy.post throws before any HTTP request is made
  let fetchCalled = false
  const writer = createPdsWriter({
    pdsUrl: 'http://pds.test',
    identifier: 'nokiy.test',
    appPassword: 'secret',
    http: (async () => {
      fetchCalled = true
      return new Response('{}', { status: 200 })
    }) as typeof fetch,
  })

  await assert.rejects(
    () => writer.putRecord(POST_COLLECTION, 'broken', {
      $type: POST_COLLECTION,
      slug: 'broken',
      title: 'Missing schemaVersion',
      content: 'hi',
    }),
    /schemaVersion/i,
  )
  assert.equal(fetchCalled, false, 'PdsWriter must reject invalid records before hitting network')
})

test('v1-to-v2 PDS migration converters upgrade flat legacy records cleanly and are idempotent', () => {
  // 1. Flat v1 Outline post -> structured v2 PostRecord
  const postRes = migrateV1PostRecord({
    $type: POST_COLLECTION,
    slug: 'aaaaaaaa-1111-4222-8333-444444444444',
    title: 'Outline Post',
    content: '# Body',
    lang: 'zh',
    type: 'blog',
    duration: '3min',
    art: 'dots',
    place: 'Shanghai',
    placeLink: 'https://example.com/sh',
    tags: ['tech'],
    hidden: false,
    source: 'outline',
    outlineId: 'aaaaaaaa-1111-4222-8333-444444444444',
    outlineUpdatedAt: '2026-12-01T01:00:00.000Z',
    ogImage: SAMPLE_BLOB,
    blobs: [{ name: 'att-1', blob: SAMPLE_BLOB }],
    publishedAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T01:00:00.000Z',
  }, 'outline-aaaaaaaa-1111-4222-8333-444444444444')

  assert.equal(postRes.migrated, true)
  assert.equal(postRes.record.schemaVersion, 2)
  assert.equal(postRes.record.meta.place?.name, 'Shanghai')
  assert.equal(postRes.record.media?.attachments?.length, 1)
  assert.equal(postRes.record.origin.kind, 'outline')
  // Idempotent on second run
  const postAgain = migrateV1PostRecord(postRes.record)
  assert.equal(postAgain.migrated, false)

  // 2. Flat v1 photo -> structured v2 PhotoRecord
  const photoRes = migrateV1PhotoRecord({
    $type: PHOTO_COLLECTION,
    image: SAMPLE_BLOB,
    original: SAMPLE_ORIG_BLOB,
    caption: 'A yellow tire swing',
    takenAt: '2024-08-20T00:00:00.000Z',
    createdAt: '2024-08-20T00:00:00.000Z',
    aspectRatio: { width: 2048, height: 2731 },
    placeholder: 'data:image/webp;base64,UklGRrY=',
    exif: { camera: 'SONY ILCE-6400', shutter: '1/640', iso: 100 },
    location: { name: 'Tokyo' },
  })
  assert.equal(photoRes.migrated, true)
  assert.equal(photoRes.record.schemaVersion, 2)
  assert.equal(photoRes.record.asset.display.ref.$link, SAMPLE_BLOB.ref.$link)
  assert.deepEqual(photoRes.record.asset.dimensions, { width: 2048, height: 2731 })
  assert.equal(photoRes.record.capture?.gear?.camera, 'SONY ILCE-6400')
  assert.equal(photoRes.record.capture?.exposure?.iso, 100)
  assert.equal(photoRes.record.capture?.location?.name, 'Tokyo')
  assert.equal(migrateV1PhotoRecord(photoRes.record).migrated, false)

  // 3. Flat v1 Telegram note with media + reply + forward + legacy linkCard -> structured v2 NoteRecord (linkCard stripped!)
  const noteRes = migrateV1NoteRecord({
    $type: NOTE_COLLECTION,
    content: 'Forwarded message',
    excerpt: 'Forwarded message',
    lang: 'zh',
    tags: ['ai'],
    linkCard: {
      url: 'https://example.org',
      title: 'Should be stripped from PDS',
      thumb: SAMPLE_BLOB,
    },
    media: [{
      kind: 'image',
      blob: SAMPLE_BLOB,
      original: SAMPLE_ORIG_BLOB,
      width: 800,
      height: 600,
      placeholder: 'data:image/webp;base64,AAAA',
      fileUniqueId: 'uniq-1',
    }],
    replyTo: 'tg-1002522711001-726',
    source: 'telegram',
    sourceRef: {
      platform: 'telegram',
      channelId: '-1002522711001',
      channelUsername: 'kyiono',
      messageId: 728,
      url: 'https://t.me/kyiono/728',
      forwarded: true,
      forwardedFrom: 'HAT Channel',
      forwardedFromUrl: 'https://t.me/hatschannel/7558',
      replyToExcerpt: 'Parent quote',
    },
    hidden: false,
    createdAt: '2026-12-09T15:49:11.000Z',
    updatedAt: '2026-12-09T15:49:11.000Z',
  }, 'tg-1002522711001-728')
  assert.equal(noteRes.migrated, true)
  assert.equal(noteRes.record.schemaVersion, 2)
  assert.equal('linkCard' in noteRes.record, false, 'OG linkCard metadata must not be persisted in PDS')
  assert.deepEqual(noteRes.record.attachments?.[0]?.kind === 'image' && noteRes.record.attachments[0].dimensions, { width: 800, height: 600 })
  assert.deepEqual(noteRes.record.reply, { toRkey: 'tg-1002522711001-726', excerpt: 'Parent quote' })
  assert.deepEqual(noteRes.record.forward, { fromName: 'HAT Channel', fromUrl: 'https://t.me/hatschannel/7558' })
  assert.equal(noteRes.record.origin.kind, 'telegram')
  assert.equal(migrateV1NoteRecord(noteRes.record).migrated, false)

  // Early v2 record still carrying linkCard is also cleaned on migration
  const earlyV2WithLinkCard = migrateV1NoteRecord({
    ...noteRes.record,
    linkCard: { url: 'https://example.org', title: 'Old OG' },
  })
  assert.equal(earlyV2WithLinkCard.migrated, true)
  assert.equal('linkCard' in earlyV2WithLinkCard.record, false)

  // 4. Flat v1 comments (anonymous + Bluesky) -> structured v2 CommentRecord
  const anonRes = migrateV1CommentRecord({
    $type: COMMENT_COLLECTION,
    target: 'post:home-network',
    parentUri: 'at://did:plc:alice/app.bsky.feed.post/r1',
    authorName: 'Guest',
    authorUrl: 'https://nokiy.net',
    text: 'Great post',
    createdAt: '2026-12-10T10:10:00.000Z',
  })
  assert.equal(anonRes.migrated, true)
  assert.equal(anonRes.record.author.kind, 'anonymous')
  assert.deepEqual(anonRes.record.subject, { kind: 'post', key: 'home-network' })
  assert.equal(anonRes.record.replyTo, 'at://did:plc:alice/app.bsky.feed.post/r1')
  assert.equal(migrateV1CommentRecord(anonRes.record).migrated, false)

  const bskyRes = migrateV1CommentRecord({
    $type: COMMENT_COLLECTION,
    target: 'photo:3ldphoto1',
    authorDid: 'did:plc:carol123456',
    authorHandle: 'carol.bsky.social',
    authorName: 'Carol',
    bskyRef: { uri: 'at://did:plc:carol123456/app.bsky.feed.post/p1', cid: 'bafyreicarol00000000000000' },
    text: 'Love this photo',
    createdAt: '2026-12-10T10:15:00.000Z',
  })
  assert.equal(bskyRes.migrated, true)
  assert.equal(bskyRes.record.author.kind, 'bsky')
  assert.deepEqual(bskyRes.record.subject, { kind: 'photo', key: '3ldphoto1' })
  assert.equal(migrateV1CommentRecord(bskyRes.record).migrated, false)
})
