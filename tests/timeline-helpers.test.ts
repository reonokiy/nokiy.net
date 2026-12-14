/* eslint test/no-import-node-test: off -- Use Node test runner for unit tests. */
import type { TimelineItem } from '../shared/atproto'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  getTimelineItemYear,
  isSameTimelineYear,
  shouldShowTimelineKindIcon,
} from '../src/logics/timeline'

function makeNote(id: string, timestamp: string): TimelineItem {
  return {
    kind: 'note',
    id: `note:${id}`,
    timestamp,
    note: {
      rkey: id,
      cid: `cid-${id}`,
      path: `/notes/${id}`,
      contentMd: id,
      renderedHtml: `<p>${id}</p>`,
      excerpt: id,
      tags: [],
      media: [],
      createdAt: timestamp,
    },
  }
}

function makePost(id: string, timestamp: string): TimelineItem {
  return {
    kind: 'post',
    id: `post:${id}`,
    timestamp,
    post: {
      rkey: id,
      slug: id,
      cid: `cid-${id}`,
      path: `/posts/${id}`,
      title: id,
      lang: 'zh',
      type: 'blog',
      tags: [],
      publishedAt: timestamp,
    },
  }
}

function makePhoto(date: string, count = 1): TimelineItem {
  return {
    kind: 'photo',
    id: `photo-day:${date}`,
    timestamp: `${date}T00:00:00.000Z`,
    photos: {
      date,
      count,
      path: `/photos?date=${date}`,
      locations: [],
      cameras: [],
      tags: [],
      rkeys: [`photo-${date}`],
    },
  }
}

test('shouldShowTimelineKindIcon shows icon only for the first item of each consecutive type within a year', () => {
  const items: TimelineItem[] = [
    makeNote('n1', '2026-12-12T04:35:00.000Z'),
    makeNote('n2', '2026-12-12T04:33:20.000Z'),
    makePost('p1', '2026-12-10T08:00:00.000Z'),
    makePost('p2', '2026-12-09T08:00:00.000Z'),
    makePost('p3', '2026-05-20T00:00:00.000Z'),
    makeNote('n3', '2026-04-01T00:00:00.000Z'),
    makePost('p4', '2026-03-16T00:00:00.000Z'),
    makePost('p5', '2025-12-05T00:00:00.000Z'),
    makePhoto('2024-08-20', 1),
    makePhoto('2024-07-22', 3),
    makePhoto('2022-09-11', 1),
  ]

  assert.equal(getTimelineItemYear(items[0]!), 2026)
  assert.equal(getTimelineItemYear(items[7]!), 2025)
  assert.equal(getTimelineItemYear(items[8]!), 2024)
  assert.equal(isSameTimelineYear(items[0], items[1]), true)
  assert.equal(isSameTimelineYear(items[6], items[7]), false)
  assert.equal(isSameTimelineYear(items[0], undefined), false)

  const visibility = items.map((item, idx) => shouldShowTimelineKindIcon(item, items[idx - 1]))
  assert.deepEqual(visibility, [
    true, // 2026 note #1
    false, // 2026 note #2 (consecutive note)
    true, // 2026 post #1 (type changed)
    false, // 2026 post #2 (consecutive post)
    false, // 2026 post #3 (consecutive post)
    true, // 2026 note #3 (type changed back to note)
    true, // 2026 post #4 (type changed back to post)
    true, // 2025 post #5 (new year section starts fresh)
    true, // 2024 photo #1 (new year + type changed)
    false, // 2024 photo #2 (consecutive photo)
    true, // 2022 photo #3 (new year section starts fresh)
  ])
})
