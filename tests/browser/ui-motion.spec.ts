import type { Page } from '@playwright/test'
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
