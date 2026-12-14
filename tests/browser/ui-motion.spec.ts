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

  // Live theme toggle under throttled network.
  await page.getByTitle('Toggle Color Scheme').click()
  await page.waitForTimeout(450)
  expect(await readUnexpectedCls(page)).toBeLessThanOrEqual(0.01)
  expect(errors).toEqual([])

  await context.close()
})
