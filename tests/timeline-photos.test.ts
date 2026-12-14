/* eslint test/no-import-node-test: off -- Use Node test runner for repository unit tests. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMemoryRepository } from '../server/infra/db/memory.repo'
import { markdownTimeline } from '../server/infra/markdown/page'
import { listMixedTimeline } from '../server/infra/timeline'
import { isValidDateKey, normalizeTimeZone, toSiteDateKey } from '../shared/atproto'

test('date helpers validate calendar keys and resolve site timezone dates', () => {
  assert.equal(isValidDateKey('2026-12-12'), true)
  assert.equal(isValidDateKey('2024-02-29'), true)
  assert.equal(isValidDateKey('2026-02-31'), false)
  assert.equal(isValidDateKey('2026-13-01'), false)
  assert.equal(isValidDateKey('not-a-date'), false)

  assert.equal(normalizeTimeZone(''), 'Asia/Shanghai')
  assert.equal(normalizeTimeZone('Invalid/Zone'), 'Asia/Shanghai')
  assert.equal(normalizeTimeZone('UTC'), 'UTC')

  const utcLateEvening = '2026-12-11T16:30:00.000Z'
  assert.equal(toSiteDateKey(utcLateEvening, 'UTC'), '2026-12-11')
  assert.equal(toSiteDateKey(utcLateEvening, 'Asia/Shanghai'), '2026-12-12')
})

test('listMixedTimeline groups photos by upload day in site timezone and sorts by createdAt', async () => {
  const repo = createMemoryRepository()

  // Uploaded at 2026-12-12 00:30 +08:00 (2026-12-11T16:30:00Z), even though taken in 2020.
  await repo.upsertPhoto({
    rkey: 'archive-2020',
    cid: 'cid-archive-2020',
    imageCid: 'img-archive-2020',
    mimeType: 'image/webp',
    takenAt: '2020-05-01T10:00:00.000Z',
    createdAt: '2026-12-11T16:30:00.000Z',
    camera: 'RICOH GR III',
    location: 'Hangzhou',
    exif: {},
    tags: ['street'],
    rawJson: {},
  })

  // Same Asia/Shanghai upload day (2026-12-12 08:15 +08:00), newer timestamp within the day.
  await repo.upsertPhoto({
    rkey: 'morning-2026',
    cid: 'cid-morning-2026',
    imageCid: 'img-morning-2026',
    mimeType: 'image/webp',
    takenAt: '2026-12-12T00:10:00.000Z',
    createdAt: '2026-12-12T00:15:00.000Z',
    camera: 'SONY ILCE-6400',
    location: 'Shanghai',
    exif: {},
    tags: ['street', 'morning'],
    rawJson: {},
  })

  // Separate upload day (2026-12-11 23:00 +08:00 = 2026-12-11T15:00:00Z).
  await repo.upsertPhoto({
    rkey: 'night-2026',
    cid: 'cid-night-2026',
    imageCid: 'img-night-2026',
    mimeType: 'image/webp',
    takenAt: '2026-12-11T14:50:00.000Z',
    createdAt: '2026-12-11T15:00:00.000Z',
    camera: 'SONY ILCE-6400',
    exif: {},
    tags: ['night'],
    rawJson: {},
  })

  await repo.upsertPost({
    rkey: 'between-post',
    slug: 'between-post',
    cid: 'cid-post-1',
    title: 'Between Days Post',
    lang: 'en',
    type: 'blog',
    tags: [],
    contentMd: 'hello',
    renderedHtml: '<p>hello</p>',
    hidden: false,
    publishedAt: '2026-12-11T16:00:00.000Z',
    updatedAt: '2026-12-11T16:00:00.000Z',
  })

  const timeline = await listMixedTimeline(repo, { kind: 'all', timeZone: 'Asia/Shanghai' })
  assert.equal(timeline.total, 3)
  assert.equal(timeline.items.length, 3)

  // First item is 2026-12-12 photo batch (including the backdated 2020 photo by upload day).
  const dayOne = timeline.items[0]!
  assert.equal(dayOne.kind, 'photo')
  if (dayOne.kind === 'photo') {
    assert.equal(dayOne.id, 'photo-day:2026-12-12')
    assert.equal(dayOne.timestamp, '2026-12-12T00:15:00.000Z')
    assert.equal(dayOne.photos.date, '2026-12-12')
    assert.equal(dayOne.photos.count, 2)
    assert.equal(dayOne.photos.path, '/photos?date=2026-12-12')
    assert.deepEqual(dayOne.photos.rkeys, ['morning-2026', 'archive-2020'])
    assert.deepEqual(dayOne.photos.locations, ['Shanghai', 'Hangzhou'])
    assert.deepEqual(dayOne.photos.cameras, ['SONY ILCE-6400', 'RICOH GR III'])
    assert.deepEqual(dayOne.photos.tags, ['street', 'morning'])
  }

  // Second item is the post published between the two upload days.
  assert.equal(timeline.items[1]!.kind, 'post')
  assert.equal(timeline.items[1]!.id, 'post:between-post')

  // Third item is the single-photo day on 2026-12-11.
  const dayTwo = timeline.items[2]!
  assert.equal(dayTwo.kind, 'photo')
  if (dayTwo.kind === 'photo') {
    assert.equal(dayTwo.photos.date, '2026-12-11')
    assert.equal(dayTwo.photos.count, 1)
  }

  // Pagination slices without splitting grouped items.
  const pageTwo = await listMixedTimeline(repo, { kind: 'all', timeZone: 'Asia/Shanghai', limit: 2, offset: 1 })
  assert.equal(pageTwo.total, 3)
  assert.deepEqual(pageTwo.items.map(i => i.id), ['post:between-post', 'photo-day:2026-12-11'])

  // Markdown output renders text summary links instead of image embeds.
  const md = markdownTimeline(timeline.items)
  assert.match(md, /^- \[Shared 2 photos — Shanghai, Hangzhou\]\(\/photos\?date=2026-12-12\)$/m)
  assert.match(md, /^- \[Between Days Post\]\(\/posts\/between-post\)$/m)
  assert.match(md, /^- \[Shared 1 photo\]\(\/photos\?date=2026-12-11\)$/m)
  assert.doesNotMatch(md, /!\[/)

  // Repository date filter respects site timezone on createdAt.
  const shanghaiDay = await repo.listPhotos({ date: '2026-12-12', timeZone: 'Asia/Shanghai' })
  assert.equal(shanghaiDay.total, 2)
  assert.deepEqual(shanghaiDay.items.map(p => p.rkey), ['morning-2026', 'archive-2020'])

  const utcDay = await repo.listPhotos({ date: '2026-12-11', timeZone: 'UTC' })
  assert.equal(utcDay.total, 2)
  assert.deepEqual(utcDay.items.map(p => p.rkey), ['night-2026', 'archive-2020'])
})
