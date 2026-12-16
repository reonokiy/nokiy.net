/* eslint test/no-import-node-test: off -- Use Node test runner for unit tests. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  computeLightboxFlipKeyframes,
  isValidRectInViewport,
} from '../src/logics/lightbox-flip'
import {
  beginExclusiveTransition,
  clearActiveNoteThreadRkeys,
  consumeHintedNavigationDirection,
  consumeSkipNextViewTransition,
  consumeSkipNextViewTransitionHero,
  extractDetailTransitionKey,
  hintNextNavigationDirection,
  isPairInActiveNoteThread,
  matchesPhotoTransitionKey,
  resolveNavigationTransition,
  setActiveNoteThreadRkeys,
  setNavTransitionActive,
  skipNextViewTransitionHeroOnce,
  skipNextViewTransitionOnce,
  useNavTransitionActive,
} from '../src/logics/view-transition'

test('resolveNavigationTransition keeps AdminNav pinned across all /admin/photos* routes', () => {
  assert.deepEqual(
    resolveNavigationTransition('/admin/photos', '/admin/photos/3labc'),
    { dir: 'forward', targetKey: 'admin-photo:3labc', persistentNav: 'admin' },
  )
  assert.deepEqual(
    resolveNavigationTransition('/admin/photos/3labc', '/admin/photos'),
    { dir: 'back', targetKey: 'admin-photo:3labc', persistentNav: 'admin' },
  )
  assert.deepEqual(
    resolveNavigationTransition('/admin/photos', '/admin/photos/upload'),
    { dir: 'tab-right', targetKey: null, persistentNav: 'admin' },
  )
  assert.deepEqual(
    resolveNavigationTransition('/admin/photos/upload', '/admin/photos'),
    { dir: 'tab-left', targetKey: null, persistentNav: 'admin' },
  )
  assert.deepEqual(
    resolveNavigationTransition('/admin/photos/3labc', '/admin/photos/upload'),
    { dir: 'tab-right', targetKey: null, persistentNav: 'admin' },
  )
  assert.deepEqual(
    resolveNavigationTransition('/admin/photos/upload', '/admin/photos/3labc'),
    { dir: 'tab-left', targetKey: null, persistentNav: 'admin' },
  )
})

test('resolveNavigationTransition resolves photo Previous/Next direction using both slugs and rkeys', () => {
  const order = [
    { rkey: '3lfirst', slug: 'tokyo-morning' },
    { rkey: '3lsecond', slug: 'kyoto-rain' },
    { rkey: '3lthird' },
  ]

  // Next (slug -> slug)
  assert.deepEqual(
    resolveNavigationTransition('/photos/tokyo-morning', '/photos/kyoto-rain', false, order),
    { dir: 'tab-right', targetKey: null, persistentNav: null },
  )
  // Previous (slug -> slug)
  assert.deepEqual(
    resolveNavigationTransition('/photos/kyoto-rain', '/photos/tokyo-morning', false, order),
    { dir: 'tab-left', targetKey: null, persistentNav: null },
  )
  // Previous (rkey -> slug)
  assert.deepEqual(
    resolveNavigationTransition('/photos/3lthird', '/photos/kyoto-rain', false, order),
    { dir: 'tab-left', targetKey: null, persistentNav: null },
  )
  // Explicit direction hint wins even when photoOrder is empty (cold landing on detail page)
  assert.deepEqual(
    resolveNavigationTransition('/photos/kyoto-rain', '/photos/tokyo-morning', false, undefined, { hintedDir: 'tab-left' }),
    { dir: 'tab-left', targetKey: null, persistentNav: null },
  )
})

test('resolveNavigationTransition handles cross-section back links and same-path query filter transitions', () => {
  // Returning from admin or error/standalone pages to public tabs reads as back
  assert.deepEqual(
    resolveNavigationTransition('/admin/photos', '/photos'),
    { dir: 'back', targetKey: null, persistentNav: null },
  )
  assert.deepEqual(
    resolveNavigationTransition('/oauth/error', '/'),
    { dir: 'back', targetKey: null, persistentNav: null },
  )
  assert.deepEqual(
    resolveNavigationTransition('/some-standalone-page', '/'),
    { dir: 'back', targetKey: null, persistentNav: null },
  )
  // Entering admin from public tabs reads as forward
  assert.deepEqual(
    resolveNavigationTransition('/photos', '/admin/photos'),
    { dir: 'forward', targetKey: null, persistentNav: null },
  )
  // Same-path query filter changes trigger filter crossfade while keeping SubNav pinned
  assert.deepEqual(
    resolveNavigationTransition('/photos', '/photos', false, undefined, { queryChanged: true }),
    { dir: 'filter', targetKey: null, persistentNav: 'subnav' },
  )
  assert.deepEqual(
    resolveNavigationTransition('/notes', '/notes', false, undefined, { queryChanged: true }),
    { dir: 'filter', targetKey: null, persistentNav: 'subnav' },
  )
  assert.deepEqual(
    resolveNavigationTransition('/admin/photos', '/admin/photos', false, undefined, { queryChanged: true }),
    { dir: 'filter', targetKey: null, persistentNav: 'admin' },
  )
})

test('matchesPhotoTransitionKey matches both rkey and slug case-insensitively', () => {
  const photo = { rkey: '3LAbC123', slug: 'shinjuku-dusk' }

  assert.equal(matchesPhotoTransitionKey('photo:shinjuku-dusk', 'photo', photo), true)
  assert.equal(matchesPhotoTransitionKey('photo:SHINJUKU-DUSK', 'photo', photo), true)
  assert.equal(matchesPhotoTransitionKey('photo:3labc123', 'photo', photo), true)
  assert.equal(matchesPhotoTransitionKey('admin-photo:3labc123', 'photo', photo), false)
  assert.equal(matchesPhotoTransitionKey('admin-photo:3labc123', 'admin-photo', photo), true)
  assert.equal(matchesPhotoTransitionKey(null, 'photo', photo), false)
  assert.equal(extractDetailTransitionKey('/photos/shinjuku-dusk'), 'photo:shinjuku-dusk')
})

test('one-shot flags, thread tracking, and exclusive scope coordination behave cleanly', () => {
  skipNextViewTransitionOnce()
  assert.equal(consumeSkipNextViewTransition(), true)
  assert.equal(consumeSkipNextViewTransition(), false)

  skipNextViewTransitionHeroOnce()
  assert.equal(consumeSkipNextViewTransitionHero(), true)
  assert.equal(consumeSkipNextViewTransitionHero(), false)

  hintNextNavigationDirection('tab-left')
  assert.equal(consumeHintedNavigationDirection(), 'tab-left')
  assert.equal(consumeHintedNavigationDirection(), null)

  setActiveNoteThreadRkeys(['a', 'b', 'c'])
  assert.equal(isPairInActiveNoteThread('a', 'c'), true)
  assert.equal(isPairInActiveNoteThread('a', 'z'), false)
  clearActiveNoteThreadRkeys()
  assert.equal(isPairInActiveNoteThread('a', 'c'), false)

  let navCancelled = 0
  const releaseNav = beginExclusiveTransition('nav', () => {
    navCancelled += 1
  })
  const releaseTheme = beginExclusiveTransition('theme')
  assert.equal(navCancelled, 1)
  releaseNav()
  releaseTheme()

  const navActive = useNavTransitionActive()
  assert.equal(navActive.value, false)
  setNavTransitionActive(true)
  assert.equal(navActive.value, true)
  setNavTransitionActive(false)
  assert.equal(navActive.value, false)
})

test('computeLightboxFlipKeyframes computes pure GPU transform for matching aspect ratios and cover-crop clipPath for cropped thumbnails', () => {
  const sameAspect = computeLightboxFlipKeyframes(
    { left: 20, top: 100, width: 180, height: 120 },
    { left: 15, top: 200, width: 360, height: 240 },
  )
  assert.ok(sameAspect)
  assert.equal(sameAspect.isCropped, false)
  assert.equal(sameAspect.fromClipPath, undefined)
  assert.match(sameAspect.fromTransform, /^translate3d\(-85\.00px, -160\.00px, 0\) scale\(0\.50000, 0\.50000\)$/)
  assert.equal(sameAspect.toTransform, 'translate3d(0.00px, 0.00px, 0) scale(1, 1)')

  // Square 150x150 object-cover tile -> 360x240 landscape lightbox frame
  const cropped = computeLightboxFlipKeyframes(
    { left: 10, top: 50, width: 150, height: 150 },
    { left: 15, top: 200, width: 360, height: 240 },
    { startOffset: { x: 0, y: 72 } },
  )
  assert.ok(cropped)
  assert.equal(cropped.isCropped, true)
  assert.match(cropped.fromTransform, /scale\(0\.62500\)$/)
  assert.equal(cropped.toTransform, 'translate3d(0.00px, 72.00px, 0) scale(1, 1)')
  assert.equal(cropped.fromClipPath, 'inset(0.00px 60.00px round 3.20px)')
  assert.equal(cropped.toClipPath, 'inset(0px 0px round 2px)')

  assert.equal(isValidRectInViewport({ left: 0, top: 10, width: 100, height: 100 }, 390, 844), true)
  assert.equal(isValidRectInViewport({ left: 0, top: -120, width: 100, height: 100 }, 390, 844), false)
  assert.equal(isValidRectInViewport({ left: 0, top: 900, width: 100, height: 100 }, 390, 844), false)
})
