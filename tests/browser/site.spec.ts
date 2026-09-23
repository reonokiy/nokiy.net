import { expect, test } from '@playwright/test'

const pages = ['/', '/posts', '/photos', '/watch', '/posts/home-network', '/posts/leetcode/3389', '/posts/neural-wasm-vm', '/posts/codex-apply-patch-internals']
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
      await expect(page.locator('article .i-carbon-at')).toBeEmpty()
      expect(await page.locator('article .i-carbon-at').evaluate(el => getComputedStyle(el).maskImage)).not.toBe('none')
    }
    if (path === '/posts/home-network') {
      await expect(page.locator('.mermaid-variant-light svg')).toContainText('户外运营商进线')
      await expect(page.locator('.mermaid-variant-light foreignObject')).toHaveCount(0)
    }
    if (path === '/photos')
      expect(await page.locator('article img').count()).toBe(8)
    if (path === '/watch')
      expect(await page.locator('article img').count()).toBeGreaterThan(20)
    if (path === '/posts/home-network')
      await expect(page.locator('.mermaid-figure svg')).toHaveCount(2)
    if (path === '/posts/leetcode/3389') {
      expect(await page.locator('.katex').count()).toBeGreaterThan(0)
      await expect(page.locator('pre.shiki')).toHaveCount(1)
    }
  })
}

test('client navigation, post filters, theme and image preview work', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'writing', exact: true }).click()
  await expect(page).toHaveURL(/\/posts$/)
  await expect(page.getByRole('link', { name: /用纯神经网络实现/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Show Hidden' }).click()
  await expect(page.getByRole('link', { name: /用纯神经网络实现/ })).toHaveCount(1)
  await page.getByTitle('Toggle Color Scheme').click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.getByTitle('Photos', { exact: true }).click()
  await expect(page).toHaveURL(/\/photos$/)
  await page.locator('article img').first().click()
  await expect(page.locator('img[object-contain]')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('img[object-contain]')).toHaveCount(0)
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
    for (const title of ['Blog', 'Photos', 'Watch', 'GitHub', 'RSS', 'Toggle Color Scheme']) {
      const icon = page.locator(`nav [title="${title}"] svg:visible`)
      await expect(icon).toHaveCount(1)
      await expect(icon).toBeVisible()
      expect(await icon.locator('path').count()).toBeGreaterThan(0)
      const bounds = await icon.boundingBox()
      expect(bounds?.width).toBeGreaterThan(12)
      expect(bounds?.height).toBeGreaterThan(12)
    }
    await page.setViewportSize({ width: 390, height: 844 })
    for (const title of ['Blog', 'Photos', 'Watch', 'Toggle Color Scheme'])
      await expect(page.locator(`nav [title="${title}"] svg:visible`)).toBeInViewport()
    await context.close()
  })
}
