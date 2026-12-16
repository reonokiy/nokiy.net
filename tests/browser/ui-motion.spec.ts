import type { Page } from '@playwright/test'
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'

interface ClsEntry {
  value: number
  hadRecentInput: boolean
}

async function installClsObserver(page: Page) {
  await page.addInitScript(() => {
    const win = window as unknown as { __clsEntries?: ClsEntry[] }
    win.__clsEntries = []
    if (typeof PerformanceObserver === 'undefined')
      return
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as Array<PerformanceEntry & { value?: number, hadRecentInput?: boolean }>) {
          win.__clsEntries?.push({
            value: entry.value ?? 0,
            hadRecentInput: Boolean(entry.hadRecentInput),
          })
        }
      })
      observer.observe({ type: 'layout-shift', buffered: true })
    }
    catch {}
  })
}

async function readUnexpectedCls(page: Page): Promise<number> {
  return page.evaluate(() => {
    const win = window as unknown as { __clsEntries?: ClsEntry[] }
    return (win.__clsEntries ?? [])
      .filter(entry => !entry.hadRecentInput)
      .reduce((sum, entry) => sum + entry.value, 0)
  })
}

async function resetCls(page: Page) {
  await page.evaluate(() => {
    const win = window as unknown as { __clsEntries?: ClsEntry[] }
    win.__clsEntries = []
  })
}

for (const colorScheme of ['dark', 'light'] as const) {
  test(`multi-route navigation and in-thread note focus stay flicker-free with near-zero CLS in ${colorScheme} mode`, async ({ browser }) => {
    const context = await browser.newContext({
      colorScheme,
      viewport: { width: 1280, height: 860 },
    })
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', err => errors.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error' || /hydration|failed to resolve component/i.test(msg.text()))
        errors.push(msg.text())
    })

    await installClsObserver(page)

    // Mock a realistic multi-note thread with a tall image ancestor so we verify thread navigation & CLS deterministically.
    const svgImage = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="900"><rect width="800" height="900" fill="#27272a"/><text x="400" y="450" text-anchor="middle" fill="#a1a1aa" font-size="32" font-family="sans-serif">Comic Preview 800x900</text></svg>',
    )}`
    const parentNote = {
      rkey: 'thread-parent',
      cid: 'bafyreiparent1',
      path: '/notes/thread-parent',
      contentMd: '',
      renderedHtml: '',
      excerpt: '',
      lang: 'zh',
      tags: [],
      media: [{
        kind: 'image',
        cid: 'bafkreicomic1',
        url: svgImage,
        originalUrl: svgImage,
        mimeType: 'image/svg+xml',
        width: 800,
        height: 900,
        placeholder: svgImage,
        alt: 'Comic panel',
      }],
      forwarded: true,
      forwardedFrom: 'rvalue的生草日常',
      externalUrl: 'https://t.me/nokiy/101',
      commentCount: 0,
      createdAt: '2026-12-06T09:00:00.000Z',
    }
    const childNote = {
      rkey: 'thread-child',
      cid: 'bafyreichild1',
      path: '/notes/thread-child',
      contentMd: 'Gemini 被 GPT 感染了',
      renderedHtml: '<p>Gemini 被 GPT 感染了</p>',
      excerpt: 'Gemini 被 GPT 感染了',
      lang: 'zh',
      tags: [],
      media: [],
      forwarded: false,
      replyTo: 'thread-parent',
      replyToNote: {
        rkey: 'thread-parent',
        path: '/notes/thread-parent',
        excerpt: '',
        hasMedia: true,
      },
      externalUrl: 'https://t.me/nokiy/102',
      commentCount: 0,
      createdAt: '2026-12-06T12:00:00.000Z',
    }

    await page.route('**/api/notes/thread-child', async (route) => {
      await new Promise(resolve => setTimeout(resolve, 120))
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...childNote, ancestors: [parentNote], replies: [] }),
      })
    })
    await page.route('**/api/notes/thread-parent', async (route) => {
      await new Promise(resolve => setTimeout(resolve, 120))
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...parentNote, ancestors: [], replies: [childNote] }),
      })
    })
    await page.route('**/api/notes?*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [childNote, parentNote], total: 2 }),
      })
    })
    await page.route('**/api/comments*', async (route) => {
      await new Promise(resolve => setTimeout(resolve, 140))
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ targetKey: 'note:thread-child', comments: [], totalCount: 0, likeCount: 0 }),
      })
    })

    await page.goto('/posts')
    await page.waitForFunction(() => !!(document.querySelector('#__nuxt') as any)?.__vue_app__)
    await page.waitForTimeout(250)

    // Tab switches across section nav must keep SubNav stationary and avoid CLS.
    await resetCls(page)
    await page.locator('nav[aria-label="Section navigation"] a', { hasText: 'Photos' }).click()
    await expect(page).toHaveURL(/\/photos$/)
    await page.waitForTimeout(300)
    await page.locator('nav[aria-label="Section navigation"] a', { hasText: 'Notes' }).click()
    await expect(page).toHaveURL(/\/notes$/)
    await expect(page.getByText('Gemini 被 GPT 感染了')).toBeVisible()
    await page.waitForTimeout(300)
    expect(await readUnexpectedCls(page)).toBeLessThanOrEqual(0.01)

    // Navigate from /notes to reply note detail -> ancestor should resolve without vertical jump.
    await resetCls(page)
    await page.getByText('Gemini 被 GPT 感染了').click()
    await expect(page).toHaveURL(/\/notes\/thread-child$/)
    await expect(page.locator('[aria-current="true"]')).toContainText('Gemini 被 GPT 感染了')
    await expect(page.locator('img[alt="Comic panel"]')).toBeVisible()
    await page.waitForTimeout(350)
    expect(await readUnexpectedCls(page)).toBeLessThanOrEqual(0.01)

    // Clicking between notes inside the same thread must NOT trigger a full-page View Transition.
    const triggeredVtInThread = await page.evaluate(async () => {
      let sawVtNav = false
      const observer = new MutationObserver(() => {
        if (document.documentElement.classList.contains('vt-nav'))
          sawVtNav = true
      })
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
      const parentCard = document.querySelectorAll('.note-thread-row .note-card')[0] as HTMLElement | undefined
      parentCard?.click()
      await new Promise(resolve => setTimeout(resolve, 350))
      observer.disconnect()
      return sawVtNav
    })
    expect(triggeredVtInThread).toBe(false)
    await expect(page).toHaveURL(/\/notes\/thread-parent$/)
    expect(await readUnexpectedCls(page)).toBeLessThanOrEqual(0.01)

    // Verify no forbidden floating box styles exist in rendered CSS rules.
    const hasFloatingCardClass = await page.evaluate(() => Boolean(document.querySelector('.card-surface')))
    expect(hasFloatingCardClass).toBe(false)
    expect(errors).toEqual([])
    await context.close()
  })
}

test('photo gallery and photo detail remain layout-stable under throttled slow network', async ({ browser }) => {
  test.setTimeout(60_000)
  const context = await browser.newContext({
    colorScheme: 'dark',
    viewport: { width: 1280, height: 860 },
  })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  const errors: string[] = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error' || /hydration|failed to resolve component/i.test(msg.text()))
      errors.push(msg.text())
  })

  await installClsObserver(page)
  // Emulate Slow 4G latency & bandwidth.
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 250,
    downloadThroughput: (1600 * 1024) / 8,
    uploadThroughput: (500 * 1024) / 8,
  })

  await page.goto('/photos')
  await page.waitForFunction(() => !!(document.querySelector('#__nuxt') as any)?.__vue_app__)
  await expect(page.locator('article .photos a').first()).toBeVisible()
  await page.waitForTimeout(400)
  expect(await readUnexpectedCls(page)).toBeLessThanOrEqual(0.01)

  await resetCls(page)
  await page.locator('article .photos a').first().click()
  await expect(page).toHaveURL(/\/photos\/[^/]+$/)
  await expect(page.locator('article .photos.cursor-zoom-in')).toBeVisible()
  await page.waitForTimeout(700)
  expect(await readUnexpectedCls(page)).toBeLessThanOrEqual(0.01)

  // Live theme toggle under throttled network (including rapid double-click to ensure zero AbortError).
  await page.getByTitle('Toggle Color Scheme').click()
  await page.waitForTimeout(80)
  await page.getByTitle('Toggle Color Scheme').click()
  await page.waitForTimeout(450)
  expect(await readUnexpectedCls(page)).toBeLessThanOrEqual(0.01)
  expect(errors).toEqual([])

  await context.close()
})

test('mobile viewport navigation, scrolled clicks, filter transitions, note lightbox, and photo prev/next stay clean', async ({ browser }) => {
  test.setTimeout(60_000)
  const context = await browser.newContext({
    colorScheme: 'dark',
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error' || /hydration|failed to resolve component/i.test(msg.text()))
      errors.push(msg.text())
  })

  await installClsObserver(page)

  const makeSvg = (label: string, fill: string) =>
    `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="${fill}"/><text x="400" y="300" text-anchor="middle" fill="#e4e4e7" font-size="36" font-family="sans-serif">${label}</text></svg>`,
    )}`

  const photoItems = Array.from({ length: 8 }, (_, idx) => ({
    rkey: `3lphoto00${idx + 1}`,
    slug: `slug-photo-${idx + 1}`,
    cid: `bafkreiphoto${idx + 1}`,
    imageCid: `bafkreiimg${idx + 1}`,
    url: makeSvg(`Photo ${idx + 1}`, idx % 2 === 0 ? '#18181b' : '#27272a'),
    originalUrl: makeSvg(`Photo ${idx + 1}`, idx % 2 === 0 ? '#18181b' : '#27272a'),
    mimeType: 'image/svg+xml',
    width: 800,
    height: 600,
    placeholder: makeSvg(`Placeholder ${idx + 1}`, '#09090b'),
    caption: `Caption ${idx + 1}`,
    createdAt: `2026-12-0${idx + 1}T10:00:00.000Z`,
    exif: {},
    tags: idx % 2 === 0 ? ['street'] : ['night'],
    commentCount: 0,
  }))

  const noteItems = [
    {
      rkey: 'mobile-note-1',
      cid: 'bafyreimob1',
      path: '/notes/mobile-note-1',
      contentMd: 'Photo note #street',
      renderedHtml: '<p>Photo note <a class="note-hashtag" data-note-tag="street" href="/notes?tag=street">#street</a></p>',
      excerpt: 'Photo note #street',
      lang: 'en',
      tags: ['street'],
      media: [{
        kind: 'image',
        cid: 'bafkreimobimg1',
        url: makeSvg('Note Image 1', '#1f2937'),
        originalUrl: makeSvg('Note Image 1', '#1f2937'),
        mimeType: 'image/svg+xml',
        width: 800,
        height: 600,
        placeholder: makeSvg('Note Placeholder 1', '#111827'),
        alt: 'Note Image 1',
      }],
      forwarded: false,
      commentCount: 0,
      createdAt: '2026-12-10T10:00:00.000Z',
    },
    {
      rkey: 'mobile-note-video',
      cid: 'bafyreimob2',
      path: '/notes/mobile-note-video',
      contentMd: 'Check https://www.bilibili.com/video/BV1xx411c7mD',
      renderedHtml: '<p>Check <a href="https://www.bilibili.com/video/BV1xx411c7mD">https://www.bilibili.com/video/BV1xx411c7mD</a></p>',
      excerpt: 'Check https://www.bilibili.com/video/BV1xx411c7mD',
      lang: 'en',
      tags: [],
      media: [],
      linkCard: {
        url: 'https://www.bilibili.com/video/BV1xx411c7mD',
        title: 'Bilibili Preview Test',
        description: 'UP Tester · 3:05',
        thumbUrl: makeSvg('Bili Thumb', '#0f172a'),
      },
      forwarded: false,
      commentCount: 0,
      createdAt: '2026-12-09T10:00:00.000Z',
    },
  ]

  await page.route('**/api/photos?*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: photoItems, total: photoItems.length, timeZone: 'UTC' }),
    })
  })
  for (const item of photoItems) {
    await page.route(`**/api/photos/${item.slug}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(item),
      })
    })
  }
  await page.route('**/api/notes/mobile-note-1', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ...noteItems[0], ancestors: [], replies: [] }),
    })
  })
  await page.route('**/api/notes/mobile-note-video', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ...noteItems[1], ancestors: [], replies: [] }),
    })
  })
  await page.route('https://player.bilibili.com/**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html><body style="margin:0;background:#000"></body></html>',
    })
  })
  await page.route('**/api/notes?*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: noteItems, total: noteItems.length }),
    })
  })
  await page.route('**/api/comments*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ targetKey: 'photo:3lphoto001', comments: [], totalCount: 0, likeCount: 0 }),
    })
  })

  await page.goto('/posts')
  await page.waitForFunction(() => !!(document.querySelector('#__nuxt') as any)?.__vue_app__)
  await page.locator('nav[aria-label="Section navigation"] a', { hasText: 'Photos' }).click()
  await expect(page).toHaveURL(/\/photos$/)
  await expect(page.locator('article .photos a').first()).toBeVisible()

  // Scroll down to photo #6 on mobile, click into slugged detail, and verify Previous uses tab-left direction.
  await resetCls(page)
  const sixthPhoto = page.locator('article .photos a').nth(5)
  await sixthPhoto.scrollIntoViewIfNeeded()
  await sixthPhoto.click()
  await expect(page).toHaveURL(/\/photos\/slug-photo-6$/)
  await page.waitForTimeout(350)

  // Open PhotoViewer on mobile, verify tapping the image keeps it open, tapping outside closes it, and swiping up closes it.
  await page.locator('article .photos.cursor-zoom-in').click()
  await expect(page.locator('[role="dialog"]')).toBeVisible()
  await page.waitForTimeout(420)
  await page.locator('[role="dialog"] .viewer-photo-frame').click()
  await expect(page.locator('[role="dialog"]')).toBeVisible()
  // Touch tap outside the image on the dark backdrop closes PhotoViewer.
  await page.locator('[role="dialog"]').evaluate((dialog) => {
    dialog.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, pointerType: 'touch', clientX: 24, clientY: 100 }))
    dialog.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, pointerType: 'touch', clientX: 24, clientY: 100 }))
  })
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
  await page.waitForTimeout(420)

  // Re-open PhotoViewer and verify vertical swipe-up closes it.
  await page.locator('article .photos.cursor-zoom-in').click()
  await expect(page.locator('[role="dialog"]')).toBeVisible()
  await page.waitForTimeout(420)
  await page.locator('[role="dialog"]').evaluate((dialog) => {
    dialog.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 2, pointerType: 'touch', clientX: 195, clientY: 420 }))
    dialog.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 2, pointerType: 'touch', clientX: 195, clientY: 350 }))
    dialog.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 2, pointerType: 'touch', clientX: 195, clientY: 280 }))
    dialog.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 2, pointerType: 'touch', clientX: 195, clientY: 280 }))
  })
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
  await page.waitForTimeout(420)

  // Verify any rendered comment composer inputs stay >= 16px on mobile to prevent iOS Safari focus auto-zoom.
  const commentFontSizes = await page.evaluate(() =>
    Array.from(document.querySelectorAll('textarea[aria-label="Comment"], input[aria-label="Name"], input[aria-label="Website"], input[aria-label="Bluesky handle"]'))
      .map(el => Number.parseFloat(getComputedStyle(el).fontSize)),
  )
  for (const size of commentFontSizes)
    expect(size).toBeGreaterThanOrEqual(16)

  // Scroll to Previous/Next controls and verify Previous sets data-vt-dir="tab-left" for slugged photos.
  await page.evaluate(() => window.scrollTo(0, 260))
  await page.waitForTimeout(200)
  await page.evaluate(() => {
    const win = window as unknown as { __vtDirs?: string[], __vtDirObs?: MutationObserver }
    win.__vtDirs = []
    win.__vtDirObs?.disconnect()
    win.__vtDirObs = new MutationObserver(() => {
      if (document.documentElement.dataset.vtDir)
        win.__vtDirs?.push(document.documentElement.dataset.vtDir)
    })
    win.__vtDirObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-vt-dir'] })
  })
  await page.locator('a', { hasText: 'Previous' }).click()
  await expect(page).toHaveURL(/\/photos\/slug-photo-5$/)
  await page.waitForFunction(() => !document.documentElement.classList.contains('vt-nav'), undefined, { timeout: 2000 })
  const observedPrevDirs = await page.evaluate(() => {
    const win = window as unknown as { __vtDirs?: string[], __vtDirObs?: MutationObserver }
    win.__vtDirObs?.disconnect()
    return win.__vtDirs ?? []
  })
  expect(observedPrevDirs).toContain('tab-left')

  // Verify same-path tag filter triggers filter View Transition on /notes and NoteMediaGrid lightbox opens/closes cleanly.
  await page.locator('header a[title="Notes"]').click()
  await expect(page).toHaveURL(/\/notes$/)
  await expect(page.locator('img[alt="Note Image 1"]')).toBeVisible()
  await page.waitForFunction(() => !document.documentElement.classList.contains('vt-nav'), undefined, { timeout: 2000 })

  // Open and close NoteMediaGrid lightbox with View Transition using real touch/click input.
  await page.evaluate(() => {
    const win = window as unknown as { __sawViewer?: boolean, __vtViewerObs?: MutationObserver }
    win.__sawViewer = false
    win.__vtViewerObs?.disconnect()
    win.__vtViewerObs = new MutationObserver(() => {
      if (document.documentElement.classList.contains('vt-viewer'))
        win.__sawViewer = true
    })
    win.__vtViewerObs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  })
  await page.locator('img[alt="Note Image 1"]').click()
  await expect(page.locator('[role="dialog"]')).toBeVisible()
  await page.waitForFunction(() => !document.documentElement.classList.contains('vt-viewer'), undefined, { timeout: 2000 })
  const sawNoteViewerVt = await page.evaluate(() => {
    const win = window as unknown as { __sawViewer?: boolean, __vtViewerObs?: MutationObserver }
    win.__vtViewerObs?.disconnect()
    return Boolean(win.__sawViewer)
  })
  expect(sawNoteViewerVt).toBe(true)
  // Touch tap outside the image frame closes NoteMediaGrid lightbox.
  await page.locator('[role="dialog"]').evaluate((dialog) => {
    const t = new Touch({ identifier: 1, target: dialog, clientX: 24, clientY: 100 })
    dialog.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] }))
    dialog.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [t] }))
  })
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
  await page.waitForFunction(() => !document.documentElement.classList.contains('vt-viewer'), undefined, { timeout: 2000 })

  // Re-open NoteMediaGrid lightbox and verify swipe-up closes it even for single-image notes.
  await page.locator('img[alt="Note Image 1"]').click()
  await expect(page.locator('[role="dialog"]')).toBeVisible()
  await page.waitForFunction(() => !document.documentElement.classList.contains('vt-viewer'), undefined, { timeout: 2000 })
  await page.locator('[role="dialog"]').evaluate((dialog) => {
    const t1 = new Touch({ identifier: 2, target: dialog, clientX: 195, clientY: 420 })
    const t2 = new Touch({ identifier: 2, target: dialog, clientX: 195, clientY: 340 })
    const t3 = new Touch({ identifier: 2, target: dialog, clientX: 195, clientY: 270 })
    dialog.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t1], targetTouches: [t1], changedTouches: [t1] }))
    dialog.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: [t2], targetTouches: [t2], changedTouches: [t2] }))
    dialog.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: [t3], targetTouches: [t3], changedTouches: [t3] }))
    dialog.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [t3] }))
  })
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
  await page.waitForFunction(() => !document.documentElement.classList.contains('vt-viewer'), undefined, { timeout: 2000 })

  // Verify Bilibili video preview card renders thumbnail + play button and swaps in-place to embed iframe without navigating.
  const biliCard = page.locator('[data-video-provider="bilibili"]')
  await expect(biliCard).toBeVisible()
  await expect(biliCard.locator('iframe')).toHaveCount(0)
  await biliCard.locator('button[aria-label^="Play Bilibili video"]').click()
  await expect(biliCard.locator('iframe[src*="player.bilibili.com/player.html"]')).toBeVisible()
  await expect(page).toHaveURL(/\/notes$/)

  // Clicking hashtag on /notes triggers same-path filter View Transition.
  await page.evaluate(() => {
    const win = window as unknown as { __vtDirs?: string[], __vtDirObs?: MutationObserver }
    win.__vtDirs = []
    win.__vtDirObs?.disconnect()
    win.__vtDirObs = new MutationObserver(() => {
      if (document.documentElement.dataset.vtDir)
        win.__vtDirs?.push(document.documentElement.dataset.vtDir)
    })
    win.__vtDirObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-vt-dir'] })
  })
  await page.locator('a.note-hashtag[data-note-tag="street"]').click()
  await expect(page).toHaveURL(/\/notes\?tag=street$/)
  await page.waitForFunction(() => !document.documentElement.classList.contains('vt-nav'), undefined, { timeout: 2000 })
  const observedFilterDirs = await page.evaluate(() => {
    const win = window as unknown as { __vtDirs?: string[], __vtDirObs?: MutationObserver }
    win.__vtDirObs?.disconnect()
    return win.__vtDirs ?? []
  })
  expect(observedFilterDirs).toContain('filter')

  const leakedClasses = await page.evaluate(() => ({
    vtNav: document.documentElement.classList.contains('vt-nav'),
    vtViewer: document.documentElement.classList.contains('vt-viewer'),
    themeTransition: document.documentElement.classList.contains('theme-transition'),
  }))
  expect(leakedClasses).toEqual({ vtNav: false, vtViewer: false, themeTransition: false })

  // Simulate Safari swipe-back popstate with hasUAVisualTransition=true on same-path query back:
  // must NOT add vt-nav during the swipe and must NOT block the NEXT normal navigation's View Transition!
  const swipeCheck = await page.evaluate(async () => {
    let sawVtNavOnSwipe = false
    const observer = new MutationObserver(() => {
      if (document.documentElement.classList.contains('vt-nav'))
        sawVtNavOnSwipe = true
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    const syntheticPop = new PopStateEvent('popstate', { state: window.history.state })
    Object.defineProperty(syntheticPop, 'hasUAVisualTransition', { value: true })
    window.history.replaceState(window.history.state, '', '/notes')
    window.dispatchEvent(syntheticPop)
    await new Promise(resolve => setTimeout(resolve, 180))
    observer.disconnect()
    return sawVtNavOnSwipe
  })
  expect(swipeCheck).toBe(false)

  // Reset CLS after synthetic PopStateEvent (synthetic events don't carry browser hadRecentInput),
  // then verify a real tab click still triggers a View Transition cleanly and stays layout-stable.
  await resetCls(page)
  await page.evaluate(() => {
    const win = window as unknown as { __sawVt?: boolean, __vtObs?: MutationObserver }
    win.__sawVt = false
    win.__vtObs?.disconnect()
    win.__vtObs = new MutationObserver(() => {
      if (document.documentElement.classList.contains('vt-nav'))
        win.__sawVt = true
    })
    win.__vtObs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  })
  await page.locator('nav[aria-label="Section navigation"] a', { hasText: 'Posts' }).click()
  await expect(page).toHaveURL(/\/posts$/)
  await page.waitForFunction(() => !document.documentElement.classList.contains('vt-nav'), undefined, { timeout: 2000 })
  const sawVtAfterSwipe = await page.evaluate(() => {
    const win = window as unknown as { __sawVt?: boolean, __vtObs?: MutationObserver }
    win.__vtObs?.disconnect()
    return Boolean(win.__sawVt)
  })
  expect(sawVtAfterSwipe).toBe(true)

  // Verify theme toggle works cleanly on mobile viewport without errors or CLS.
  await page.getByTitle('Toggle Color Scheme').click()
  await page.waitForTimeout(450)
  expect(await readUnexpectedCls(page)).toBeLessThanOrEqual(0.01)
  expect(errors).toEqual([])

  await context.close()
})

test('HTTP cache headers, immutable fonts, JSON/HTML ETags + 304, and auth/admin no-store policies', async ({ request }) => {
  // Static hashed fonts must be served with 1-year immutable caching.
  const fontFile = readdirSync(resolve(process.cwd(), 'public/assets/fonts')).find(name => name.endsWith('.woff2'))
  expect(fontFile).toBeTruthy()
  const fontRes = await request.get(`/assets/fonts/${fontFile}`)
  expect(fontRes.status()).toBe(200)
  expect(fontRes.headers()['cache-control']).toBe('public, max-age=31536000, immutable')

  // Service Worker script must never be stale-cached; manifest & icons carry explicit headers.
  const swRes = await request.get('/sw.js')
  expect(swRes.status()).toBe(200)
  expect(swRes.headers()['cache-control']).toBe('no-cache, no-store, must-revalidate')
  expect(swRes.headers()['service-worker-allowed']).toBe('/')

  const manifestRes = await request.get('/manifest.webmanifest')
  expect(manifestRes.status()).toBe(200)
  expect(manifestRes.headers()['cache-control']).toBe('public, max-age=3600')
  expect(manifestRes.headers()['content-type']).toContain('application/manifest+json')
  const manifest = await manifestRes.json()
  expect(manifest.name).toBe('Nokiy')
  expect(manifest.display).toBe('standalone')
  expect(manifest.start_url).toBe('/')
  expect(Array.isArray(manifest.icons) && manifest.icons.length >= 2).toBe(true)

  const iconRes = await request.get('/og-icon.png')
  expect(iconRes.status()).toBe(200)
  expect(iconRes.headers()['cache-control']).toBe('public, max-age=86400, stale-while-revalidate=604800')

  // Public HTML emits deterministic weak ETag, returns 304 on match, and tolerates unrelated cookies for bfcache.
  const homeRes = await request.get('/', { headers: { accept: 'text/html' } })
  expect(homeRes.status()).toBe(200)
  expect(homeRes.headers()['cache-control']).toBe('public, max-age=0, must-revalidate')
  const homeEtag = homeRes.headers().etag
  expect(homeEtag).toMatch(/^W\/"[\w-]{16}"$/)

  const home304 = await request.get('/', {
    headers: { 'accept': 'text/html', 'if-none-match': homeEtag! },
  })
  expect(home304.status()).toBe(304)
  expect((await home304.body()).byteLength).toBe(0)

  const homeWithUnrelatedCookie = await request.get('/', {
    headers: { accept: 'text/html', cookie: 'theme=dark; _cf_bm=unrelated' },
  })
  expect(homeWithUnrelatedCookie.status()).toBe(200)
  expect(homeWithUnrelatedCookie.headers()['cache-control']).toBe('public, max-age=0, must-revalidate')

  // Auth cookies and /admin routes MUST remain strictly private, no-store without ETag leakage.
  const homeWithAuthCookie = await request.get('/', {
    headers: { accept: 'text/html', cookie: 'nokiy_admin_session=fake-token' },
  })
  expect(homeWithAuthCookie.status()).toBe(200)
  expect(homeWithAuthCookie.headers()['cache-control']).toBe('private, no-store')
  expect(homeWithAuthCookie.headers().etag).toBeUndefined()

  const adminRes = await request.get('/admin', { headers: { accept: 'text/html' } })
  expect(adminRes.status()).toBe(200)
  expect(adminRes.headers()['cache-control']).toBe('private, no-store')
  expect(adminRes.headers()['x-robots-tag']).toBe('noindex, nofollow')
  expect(adminRes.headers().etag).toBeUndefined()

  // Public read-only JSON endpoints emit weak ETag and short-circuit matching If-None-Match to 304 with empty body.
  for (const endpoint of [
    '/api/timeline?kind=all&limit=30&offset=0',
    '/api/posts?type=blog',
    '/api/notes?limit=30&offset=0',
    '/api/photos?limit=200',
    '/api/config',
  ]) {
    const res200 = await request.get(endpoint)
    expect(res200.status()).toBe(200)
    expect(res200.headers()['cache-control']).toContain('public, max-age=')
    const etag = res200.headers().etag
    expect(etag).toMatch(/^W\/"[\w-]{16}"$/)

    const res304 = await request.get(endpoint, {
      headers: { 'if-none-match': etag! },
    })
    expect(res304.status()).toBe(304)
    expect((await res304.body()).byteLength).toBe(0)
  }
})

test('PWA manifest, dynamic theme-color (theme toggle + dark lightbox), and SW registration/admin bypass work end-to-end', async ({ browser }) => {
  test.setTimeout(60_000)
  const context = await browser.newContext({
    colorScheme: 'light',
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    serviceWorkers: 'allow',
  })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error' || /hydration|failed to resolve component/i.test(msg.text()))
      errors.push(msg.text())
  })

  await page.goto('/photos')
  await page.waitForFunction(() => !!(document.querySelector('#__nuxt') as any)?.__vue_app__)

  // Verify PWA meta tags, manifest link, and pre-paint dynamic theme-color meta precedence.
  const headState = await page.evaluate(() => {
    const viewport = document.querySelector('meta[name="viewport"]')?.getAttribute('content') || ''
    const manifestHref = document.querySelector('link[rel="manifest"]')?.getAttribute('href') || ''
    const themeMetas = Array.from(document.querySelectorAll('meta[name="theme-color"]'))
    const dynamicMeta = document.querySelector('meta[name="theme-color"][data-dynamic-theme-color]')
    return {
      viewport,
      manifestHref,
      isDynamicFirst: themeMetas[0] === dynamicMeta,
      dynamicColor: dynamicMeta?.getAttribute('content') || '',
    }
  })
  expect(headState.viewport).toContain('viewport-fit=cover')
  expect(headState.manifestHref).toBe('/manifest.webmanifest')
  expect(headState.isDynamicFirst).toBe(true)
  expect(headState.dynamicColor).toBe('#ffffff')

  // Toggling theme updates dynamic theme-color live (#ffffff -> #050505 -> #ffffff).
  await page.getByTitle('Toggle Color Scheme').click()
  await expect.poll(() =>
    page.evaluate(() => document.querySelector('meta[name="theme-color"][data-dynamic-theme-color]')?.getAttribute('content')),
  ).toBe('#050505')
  await page.getByTitle('Toggle Color Scheme').click()
  await expect.poll(() =>
    page.evaluate(() => document.querySelector('meta[name="theme-color"][data-dynamic-theme-color]')?.getAttribute('content')),
  ).toBe('#ffffff')

  // Opening fullscreen PhotoViewer in light mode flips theme-color to #050505 and closing restores #ffffff.
  await expect(page.locator('article .photos a').first()).toBeVisible()
  await page.locator('article .photos a').first().click()
  await expect(page).toHaveURL(/\/photos\/[^/]+$/)
  await expect(page.locator('article .photos.cursor-zoom-in')).toBeVisible()
  await page.locator('article .photos.cursor-zoom-in').click()
  await expect(page.locator('[role="dialog"][aria-modal="true"]')).toBeVisible()
  await expect.poll(() =>
    page.evaluate(() => document.querySelector('meta[name="theme-color"][data-dynamic-theme-color]')?.getAttribute('content')),
  ).toBe('#050505')
  await page.keyboard.press('Escape')
  await expect(page.locator('[role="dialog"][aria-modal="true"]')).toHaveCount(0)
  await expect.poll(() =>
    page.evaluate(() => document.querySelector('meta[name="theme-color"][data-dynamic-theme-color]')?.getAttribute('content')),
  ).toBe('#ffffff')

  // Wait for Service Worker registration & controller claim.
  await page.waitForFunction(
    () => Boolean(navigator.serviceWorker.controller),
    undefined,
    { timeout: 10_000 },
  )

  // Trigger a controlled public API fetch and a sensitive auth/comments fetch, then inspect Cache Storage.
  await page.evaluate(async () => {
    await fetch('/api/config')
    await fetch('/api/photos?limit=200')
    await fetch('/api/auth/admin/session')
    await fetch('/api/comments?target=post:home-network')
  })

  await expect.poll(async () => page.evaluate(async () => {
    const apiCache = await caches.open('nokiy-api-v1')
    const keys = (await apiCache.keys()).map(req => new URL(req.url).pathname)
    return keys
  })).toEqual(expect.arrayContaining(['/api/config', '/api/photos']))

  // Trigger nokiy:sw-invalidate and verify /api/photos is evicted while /api/config stays cached.
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('nokiy:sw-invalidate', {
      detail: { prefixes: ['/api/photos'] },
    }))
  })
  await expect.poll(async () => page.evaluate(async () => {
    const apiCache = await caches.open('nokiy-api-v1')
    const keys = (await apiCache.keys()).map(req => new URL(req.url).pathname)
    return {
      hasPhotos: keys.some(path => path.startsWith('/api/photos')),
      hasConfig: keys.includes('/api/config'),
    }
  })).toEqual({ hasPhotos: false, hasConfig: true })

  // Navigate to /admin and verify NO /admin, /api/auth, or /api/comments entries ever enter any SW cache.
  await page.goto('/admin')
  await page.waitForFunction(() => !!(document.querySelector('#__nuxt') as any)?.__vue_app__)
  const cachedSensitivePaths = await page.evaluate(async () => {
    const names = await caches.keys()
    const bad: string[] = []
    for (const name of names) {
      const cache = await caches.open(name)
      const keys = await cache.keys()
      for (const req of keys) {
        const pathname = new URL(req.url).pathname
        if (
          pathname.startsWith('/admin')
          || pathname.startsWith('/oauth')
          || pathname.startsWith('/api/auth')
          || pathname.startsWith('/api/admin')
          || pathname.startsWith('/api/comments')
        ) {
          bad.push(`${name}:${pathname}`)
        }
      }
    }
    return bad
  })
  expect(cachedSensitivePaths).toEqual([])
  expect(errors).toEqual([])
  await context.close()
})

test('4-tab idle data prewarm enables instant zero-refetch tab switching with zero hydration errors and CLS <= 0.01', async ({ browser }) => {
  test.setTimeout(60_000)
  const context = await browser.newContext({
    colorScheme: 'dark',
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    serviceWorkers: 'block',
  })
  const page = await context.newPage()
  const errors: string[] = []
  const apiRequests: string[] = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error' || /hydration|failed to resolve component/i.test(msg.text()))
      errors.push(msg.text())
  })
  page.on('request', (req) => {
    const pathname = new URL(req.url()).pathname
    if (pathname.startsWith('/api/'))
      apiRequests.push(pathname)
  })

  await installClsObserver(page)
  await page.goto('/')
  await page.waitForFunction(() => !!(document.querySelector('#__nuxt') as any)?.__vue_app__)

  // Wait for idle 4-tab prewarm to populate missing core tabs in payload + localStorage.
  await expect.poll(() =>
    page.evaluate(() => ({
      posts: Boolean(localStorage.getItem('nokiy:cache:v1:posts-list:blog')),
      notes: Boolean(localStorage.getItem('nokiy:cache:v1:notes:all')),
      photos: Boolean(localStorage.getItem('nokiy:cache:v1:photos-gallery')),
    })), { timeout: 10_000 }).toEqual({ posts: true, notes: true, photos: true })

  // Clear tracked request list and CLS, then switch across all 4 tabs; zero list API refetches or skeletons should appear.
  apiRequests.length = 0
  await resetCls(page)
  const sectionNav = page.locator('nav[aria-label="Section navigation"]')
  for (const [label, pattern] of [
    ['Posts', /\/posts$/],
    ['Notes', /\/notes$/],
    ['Photos', /\/photos$/],
    ['All', /\/$/],
  ] as const) {
    await sectionNav.getByRole('link', { name: label, exact: true }).click()
    await expect(page).toHaveURL(pattern)
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
    await page.waitForTimeout(220)
  }

  const listRefetches = apiRequests.filter(path =>
    ['/api/timeline', '/api/posts', '/api/notes', '/api/photos'].includes(path),
  )
  expect(listRefetches).toEqual([])
  expect(await readUnexpectedCls(page)).toBeLessThanOrEqual(0.01)
  expect(errors).toEqual([])
  await context.close()
})

test('progressive photo preview underlayer stays crisp across /photos -> /photos/[rkey] -> PhotoViewer on mobile Slow 4G', async ({ browser }) => {
  test.setTimeout(60_000)
  const context = await browser.newContext({
    colorScheme: 'dark',
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    serviceWorkers: 'block',
  })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  const errors: string[] = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error' || /hydration|failed to resolve component/i.test(msg.text()))
      errors.push(msg.text())
  })

  await installClsObserver(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 250,
    downloadThroughput: (1600 * 1024) / 8,
    uploadThroughput: (500 * 1024) / 8,
  })

  await page.goto('/photos')
  await page.waitForFunction(() => !!(document.querySelector('#__nuxt') as any)?.__vue_app__)
  const firstTile = page.locator('article .photos a').first()
  await expect(firstTile).toBeVisible()
  // Wait for grid thumbnail (w=800, lossy) to finish loading in memory cache.
  await expect.poll(() =>
    firstTile.locator('img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), { timeout: 15_000 }).toBe(true)

  const gridImgInfo = await firstTile.locator('img').evaluate((img: HTMLImageElement) => ({
    src: img.currentSrc || img.src,
  }))
  expect(gridImgInfo.src).toContain('w=800')
  expect(gridImgInfo.src).not.toContain('f=jxl')

  // Tap into photo detail and verify progressive 3-layer stack:
  // Layer 1 (800px cached preview, no jxl) renders immediately during the zoom, then
  // Layer 2 (1200px lossy hero, no jxl) mounts once the route View Transition finishes.
  await resetCls(page)
  await firstTile.click()
  await expect(page).toHaveURL(/\/photos\/[^/]+$/)
  await expect(page.locator('article .photos.cursor-zoom-in')).toBeVisible()
  await expect(page.locator('img[data-photo-layer="hero"]')).toBeAttached({ timeout: 5_000 })

  const detailLayers = await page.evaluate(() => {
    const previewImg = document.querySelector<HTMLImageElement>('img[data-photo-layer="preview"]')
    const heroImg = document.querySelector<HTMLImageElement>('img[data-photo-layer="hero"]')
    const previewSources = Array.from(previewImg?.closest('picture')?.querySelectorAll('source') ?? []).map(s => s.getAttribute('type'))
    const heroSources = Array.from(heroImg?.closest('picture')?.querySelectorAll('source') ?? []).map(s => s.getAttribute('type'))
    return {
      previewSrc: previewImg?.currentSrc || previewImg?.getAttribute('src') || '',
      heroSrc: heroImg?.currentSrc || heroImg?.getAttribute('src') || '',
      previewHasJxl: previewSources.includes('image/jxl'),
      heroHasJxl: heroSources.includes('image/jxl'),
    }
  })
  expect(detailLayers.previewSrc).toContain('w=800')
  expect(detailLayers.previewHasJxl).toBe(false)
  expect(detailLayers.heroSrc).toContain('w=1200')
  expect(detailLayers.heroHasJxl).toBe(false)

  // Wait for 1200px hero to finish decoding, then open fullscreen PhotoViewer and verify:
  // Layer 1 (1200px cached preview, no jxl) renders immediately during GPU FLIP zoom, then
  // Layer 2 (2400px / lossless image/jxl source preserved) mounts once the zoom settles.
  await expect.poll(() =>
    page.locator('img[data-photo-layer="hero"]').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), { timeout: 15_000 }).toBe(true)

  await page.locator('article .photos.cursor-zoom-in').click()
  await expect(page.locator('[role="dialog"][aria-modal="true"]')).toBeVisible()
  await expect(page.locator('[role="dialog"][aria-modal="true"] img[data-photo-layer="full"]')).toBeAttached({ timeout: 5_000 })
  const viewerLayers = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"][aria-modal="true"]')
    const previewImg = dialog?.querySelector<HTMLImageElement>('img[data-photo-layer="preview"]')
    const fullImg = dialog?.querySelector<HTMLImageElement>('img[data-photo-layer="full"]')
    const previewSources = Array.from(previewImg?.closest('picture')?.querySelectorAll('source') ?? []).map(s => s.getAttribute('type'))
    const fullSources = Array.from(fullImg?.closest('picture')?.querySelectorAll('source') ?? []).map(s => ({
      type: s.getAttribute('type'),
      srcset: s.getAttribute('srcset') || '',
    }))
    return {
      previewSrc: previewImg?.currentSrc || previewImg?.getAttribute('src') || '',
      previewHasJxl: previewSources.includes('image/jxl'),
      fullSrc: fullImg?.currentSrc || fullImg?.getAttribute('src') || '',
      fullHasJxlSource: fullSources.some(s => s.type === 'image/jxl' && s.srcset.includes('f=jxl')),
      fullHas2400AvifOrWebp: fullSources.some(s => (s.type === 'image/avif' || s.type === 'image/webp') && s.srcset.includes('w=2400')),
    }
  })
  expect(viewerLayers.previewSrc).toContain('w=1200')
  expect(viewerLayers.previewHasJxl).toBe(false)
  expect(viewerLayers.fullHasJxlSource || viewerLayers.fullHas2400AvifOrWebp).toBe(true)
  expect(viewerLayers.fullSrc).toMatch(/f=jxl|w=2400/)

  await page.keyboard.press('Escape')
  await expect(page.locator('[role="dialog"][aria-modal="true"]')).toHaveCount(0)
  expect(await readUnexpectedCls(page)).toBeLessThanOrEqual(0.01)
  expect(errors).toEqual([])
  await context.close()
})
