import { expect, test } from '@playwright/test'

const pages = ['/', '/posts', '/notes', '/photos', '/posts/home-network']
for (const path of pages) {
  test(`hydrates ${path} without browser errors`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error' || /hydration|failed to resolve component/i.test(message.text()))
        errors.push(message.text())
    })
    const response = await page.goto(path)
    expect(response?.status()).toBe(200)
    await expect(page.locator('article')).toBeVisible()
    // Hydration and onMounted animations run after the document arrives.
    await page.waitForFunction(() => !!(document.querySelector('#__nuxt') as any)?.__vue_app__)
    await page.waitForTimeout(600)
    expect(errors).toEqual([])
    if (path === '/') {
      await expect(page.locator('.mixed-timeline')).toBeVisible()
      expect(await page.locator('.mixed-timeline a.item').count()).toBeGreaterThan(0)
    }
    if (path === '/posts/home-network') {
      await expect(page.locator('.mermaid-render svg')).toContainText('户外运营商进线')
      await expect(page.locator('.mermaid-render foreignObject')).toHaveCount(0)
    }
    if (path === '/photos')
      expect(await page.locator('article img').count()).toBe(8)
    if (path === '/posts/home-network')
      await expect(page.locator('.mermaid-figure svg')).toHaveCount(1)
  })
}

test('client navigation, theme and image preview work', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => !!(document.querySelector('#__nuxt') as any)?.__vue_app__)
  await page.getByTitle('Blog', { exact: true }).click()
  await expect(page).toHaveURL(/\/posts$/)
  await expect(page.getByRole('link', { name: /用纯神经网络实现/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Show Hidden' })).toHaveCount(0)
  await page.getByTitle('Toggle Color Scheme').click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.getByTitle('Photos', { exact: true }).click()
  await expect(page).toHaveURL(/\/photos$/)
  await page.locator('article a').first().click()
  await expect(page).toHaveURL(/\/photos\/[^/]+$/)
  await page.locator('article .photos.cursor-zoom-in').click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`navigation icons render without CSS masks in ${colorScheme} mode`, async ({ browser }) => {
    const context = await browser.newContext({ colorScheme, javaScriptEnabled: false })
    const page = await context.newPage()
    await page.goto('/')
    // Navigation must remain visible in the server-rendered document, even
    // where data-URL masks are blocked or unsupported.
    await page.evaluate(() => {
      const style = document.createElement('style')
      style.textContent = '* { mask: none !important; -webkit-mask: none !important; }'
      document.head.append(style)
    })
    await page.locator('html').evaluate((el, dark) => el.classList.toggle('dark', dark), colorScheme === 'dark')
    for (const title of ['Blog', 'Photos', 'GitHub', 'RSS', 'Toggle Color Scheme']) {
      const icon = page.locator(`nav [title="${title}"] svg:visible`)
      await expect(icon).toHaveCount(1)
      await expect(icon).toBeVisible()
      expect(await icon.locator('path').count()).toBeGreaterThan(0)
      const bounds = await icon.boundingBox()
      expect(bounds?.width).toBeGreaterThan(12)
      expect(bounds?.height).toBeGreaterThan(12)
    }
    await page.setViewportSize({ width: 390, height: 844 })
    for (const title of ['Blog', 'Photos', 'Toggle Color Scheme'])
      await expect(page.locator(`nav [title="${title}"] svg:visible`)).toBeInViewport()
    await context.close()
  })
}

test('mobile sub-nav stays on one scrollable line and long forwarded note names stay within bounds', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 844 })
  const longNote = {
    rkey: 'long-forwarded-mobile',
    cid: 'bafyreilongforwarded1',
    path: '/notes/long-forwarded-mobile',
    contentMd: '让我们想象一下你司架构是 NGINX v1.23.0 作为边缘节点。',
    renderedHtml: '<p>让我们想象一下你司架构是 NGINX v1.23.0 作为边缘节点，后面挂着 PHP-FPM 7.3 的源站。</p>',
    excerpt: '让我们想象一下你司架构是 NGINX v1.23.0 作为边缘节点。',
    lang: 'zh',
    tags: [],
    media: [],
    externalUrl: 'https://t.me/example/123',
    forwarded: true,
    forwardedFrom: 'Manjusaka 的碎碎念 (以及摇曳露营 S4 2027 放送决定与超长频道名测试)',
    forwardedFromUrl: 'https://t.me/manjusaka_example/42',
    hidden: false,
    createdAt: '2026-10-21T12:00:00Z',
    updatedAt: '2026-10-21T12:00:00Z',
    ancestors: [],
    replies: [],
  }
  await page.route('**/api/notes?*', route => route.fulfill({ json: { items: [longNote], total: 1 } }))
  await page.route('**/api/notes/long-forwarded-mobile', route => route.fulfill({ json: longNote }))
  await page.route('**/api/comments?*', route => route.fulfill({ json: { comments: [], likeCount: 0 } }))

  await page.goto('/')
  await page.waitForFunction(() => !!(document.querySelector('#__nuxt') as any)?.__vue_app__)

  const sectionNav = page.locator('nav[aria-label="Section navigation"]')
  await expect(sectionNav).toBeVisible()
  const navMetrics = await sectionNav.evaluate((nav) => {
    const links = Array.from(nav.querySelectorAll('a'))
    const tops = links.map(link => Math.round(link.getBoundingClientRect().top))
    return {
      count: links.length,
      tops,
      scrollWidth: nav.scrollWidth,
      clientWidth: nav.clientWidth,
      overflowX: getComputedStyle(nav).overflowX,
    }
  })
  expect(navMetrics.count).toBe(4)
  expect(Math.max(...navMetrics.tops) - Math.min(...navMetrics.tops)).toBeLessThanOrEqual(2)
  expect(navMetrics.overflowX).toBe('auto')
  expect(navMetrics.scrollWidth).toBeGreaterThan(navMetrics.clientWidth)

  await page.goto('/photos')
  await page.waitForFunction(() => !!(document.querySelector('#__nuxt') as any)?.__vue_app__)
  const photosVisibility = await sectionNav.evaluate((nav) => {
    const navRect = nav.getBoundingClientRect()
    const activeRect = nav.querySelector('a[aria-current="page"]')!.getBoundingClientRect()
    return {
      navLeft: navRect.left,
      navRight: navRect.right,
      activeLeft: activeRect.left,
      activeRight: activeRect.right,
    }
  })
  expect(photosVisibility.activeLeft).toBeGreaterThanOrEqual(photosVisibility.navLeft - 1)
  expect(photosVisibility.activeRight).toBeLessThanOrEqual(photosVisibility.navRight + 1)

  await sectionNav.getByRole('link', { name: 'Notes', exact: true }).click()
  await expect(page).toHaveURL(/\/notes$/)
  await expect(page.locator('.note-card .note-body')).toBeVisible()
  await expect(page.locator('.vt-sub-nav a[href*="feed.xml"]')).toHaveCount(0)

  const notesSubNav = await page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="Section navigation"]')!
    const links = Array.from(nav.querySelectorAll('a'))
    return links.map(link => Math.round(link.getBoundingClientRect().top))
  })
  expect(Math.max(...notesSubNav) - Math.min(...notesSubNav)).toBeLessThanOrEqual(2)

  async function assertNoteFitsColumn(checkThreadRow: boolean) {
    const noteBounds = await page.evaluate((withRow) => {
      const article = document.querySelector('article')!.getBoundingClientRect()
      const row = withRow ? document.querySelector('.note-thread-row')!.getBoundingClientRect() : null
      const body = document.querySelector('.note-card .note-body')!.getBoundingClientRect()
      const external = document.querySelector('.note-card a[aria-label="View on Telegram"]')!.getBoundingClientRect()
      const badge = document.querySelector('.note-card a[href="https://t.me/manjusaka_example/42"]')!.closest('span')!.getBoundingClientRect()
      return {
        viewportWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        articleRight: article.right,
        rowRight: row?.right ?? null,
        bodyRight: body.right,
        badgeRight: badge.right,
        badgeTop: badge.top,
        badgeBottom: badge.bottom,
        externalLeft: external.left,
        externalRight: external.right,
        externalTop: external.top,
        externalBottom: external.bottom,
      }
    }, checkThreadRow)

    expect(noteBounds.docScrollWidth).toBeLessThanOrEqual(noteBounds.viewportWidth)
    if (noteBounds.rowRight !== null)
      expect(noteBounds.rowRight).toBeLessThanOrEqual(noteBounds.articleRight + 1)
    expect(noteBounds.bodyRight).toBeLessThanOrEqual(noteBounds.articleRight + 1)
    expect(noteBounds.badgeRight).toBeLessThanOrEqual(noteBounds.articleRight + 1)
    expect(noteBounds.externalRight).toBeLessThanOrEqual(noteBounds.articleRight + 1)
    expect(noteBounds.externalLeft).toBeGreaterThanOrEqual(noteBounds.badgeRight - 1)
    const badgeMidY = (noteBounds.badgeTop + noteBounds.badgeBottom) / 2
    const externalMidY = (noteBounds.externalTop + noteBounds.externalBottom) / 2
    expect(Math.abs(badgeMidY - externalMidY)).toBeLessThanOrEqual(4)
  }

  await assertNoteFitsColumn(false)

  await page.locator('.note-card .note-body').click()
  await expect(page).toHaveURL(/\/notes\/long-forwarded-mobile$/)
  await expect(page.locator('.note-thread-row .note-body')).toBeVisible()
  await assertNoteFitsColumn(true)

  const footerMetrics = await page.evaluate(() => {
    const footer = document.querySelector('footer.copyright')!
    const [license, credit] = Array.from(footer.querySelectorAll('span'))
    const lr = license.getBoundingClientRect()
    const cr = credit.getBoundingClientRect()
    return {
      licenseHeight: lr.height,
      creditHeight: cr.height,
      creditBelowLicense: cr.top >= lr.bottom - 1,
      alignedLeft: Math.abs(lr.left - cr.left) <= 1,
    }
  })
  expect(footerMetrics.licenseHeight).toBeLessThan(28)
  expect(footerMetrics.creditHeight).toBeLessThan(28)
  expect(footerMetrics.creditBelowLicense).toBe(true)
  expect(footerMetrics.alignedLeft).toBe(true)
})
