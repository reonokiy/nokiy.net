import { expect, test } from '@playwright/test'
import { renderOutline } from '../../server/ingest/outline/render'

const id = '22222222-2222-4222-8222-222222222222'
const childId = '33333333-3333-4333-8333-333333333333'
const posts = [
  {
    rkey: `outline-${id}`,
    slug: id,
    path: `/posts/${id}`,
    title: 'Outline guide',
    lang: 'zh',
    type: 'blog',
    tags: [],
    hidden: false,
    source: 'outline' as const,
    outlineId: id,
    publishedAt: '2026-10-24T12:00:00Z',
    updatedAt: '2026-10-24T12:00:00Z',
  },
  {
    rkey: `outline-${childId}`,
    slug: childId,
    path: `/posts/${childId}`,
    title: 'Nested guide',
    lang: 'zh',
    type: 'blog',
    tags: [],
    hidden: false,
    source: 'outline' as const,
    outlineId: childId,
    publishedAt: '2026-10-23T12:00:00Z',
    updatedAt: '2026-10-23T12:00:00Z',
  },
  {
    rkey: 'home-network',
    slug: 'home-network',
    path: '/posts/home-network',
    title: 'Repository guide',
    lang: 'zh',
    type: 'blog',
    tags: [],
    hidden: false,
    source: 'pds' as const,
    publishedAt: '2024-10-24T00:00:00Z',
    updatedAt: '2024-10-24T00:00:00Z',
  },
]

test('Blog merges both sources by publication date and opens Outline articles', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/api/posts?*', route => route.fulfill({ json: { items: posts } }))
  await page.route(`**/api/posts/${id}`, route => route.fulfill({
    json: {
      ...posts[0],
      cid: 'bafyreitestoutline1',
      contentMd: '## Runtime heading\n\nRead directly from Outline.',
      renderedHtml: '<h2 id="h-heading">Runtime heading</h2><p>Read directly from Outline.</p>',
      toc: [{ id: 'h-heading', text: 'Runtime heading', depth: 2 }],
    },
  }))
  await page.goto('/')
  await page.waitForFunction(() => !!(document.querySelector('#__nuxt') as any)?.__vue_app__)
  await page.getByTitle('Blog', { exact: true }).click()
  await expect(page.getByRole('link', { name: /Outline guide/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /Repository guide/ })).toBeVisible()
  await expect(page.locator('a.item .title')).toHaveText(['Outline guide', 'Nested guide', 'Repository guide'])
  await expect(page.getByTitle('Docs', { exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: /Outline guide/ }).click()
  await expect(page).toHaveURL(new RegExp(`/posts/${id}$`))
  await expect(page.getByRole('heading', { name: 'Runtime heading' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Back to posts', exact: true })).toHaveAttribute('href', '/posts')
  expect(errors).toEqual([])
})

test('OAuth setup routes are no longer available', async ({ request }) => {
  expect([404, 405]).toContain((await request.post('/api/integrations/outline/connect')).status())
  expect((await request.get('/api/integrations/outline/status')).status()).toBe(404)
  expect((await request.get('/api/integrations/outline/callback?code=forged&state=forged')).status()).toBe(404)
})

test('old document paths redirect to the shared posts namespace', async ({ request }) => {
  for (const prefix of ['/posts/outline', '/docs']) {
    const response = await request.get(`${prefix}/${id}?from=old`, { maxRedirects: 0 })
    expect(response.status()).toBe(301)
    const location = new URL(response.headers().location)
    expect(location.pathname).toBe(`/posts/${id}`)
    expect(location.search).toBe('?from=old')
  }
  const article = await request.get('/posts/home-network')
  expect(article.status()).toBe(200)
  expect(await article.text()).toContain('<title>家庭内网的单线复用方案</title>')
  expect((await request.get('/posts/does-not-exist')).status()).toBe(404)
})

test('Outline and repository articles share desktop and mobile presentation', async ({ page }) => {
  await page.route('**/api/posts?*', route => route.fulfill({ json: { items: posts } }))
  const rendered = await renderOutline({
    id,
    title: 'Outline guide',
    urlId: 'test',
    url: '/doc/test',
    collectionId: 'blog',
    updatedAt: '2026-10-24T12:00:00Z',
    text: 'A paragraph with `inline code`.\n\n| First | Second |\n| --- | --- |\n| A | B |\n\n```ts\nconst answer = 42\n```\n\n```mermaid\nflowchart LR\n  A --> B\n```',
  }, [], 'https://docs.nokiy.net')
  await page.route(`**/api/posts/${id}`, route => route.fulfill({
    json: {
      ...posts[0],
      cid: 'bafyreitestoutline2',
      contentMd: '',
      renderedHtml: rendered.html,
      toc: rendered.toc,
      lang: 'zh',
    },
  }))
  const selectors = ['main h1', 'main .prose p', 'article > .prose', 'article p', 'article p code', 'article table', 'article .mermaid-figure', 'article .mermaid-render']
  async function presentation() {
    return Promise.all(selectors.map(selector => page.locator(selector).first().evaluate((element) => {
      const style = getComputedStyle(element)
      return {
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        lineHeight: style.lineHeight,
        color: style.color,
        maxWidth: style.maxWidth,
        marginTop: style.marginTop,
        marginBottom: style.marginBottom,
        padding: style.padding,
        borderRadius: style.borderRadius,
      }
    })))
  }
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/posts/home-network')
    await page.waitForFunction(() => !!(document.querySelector('#__nuxt') as any)?.__vue_app__)
    const repositoryStyles = await presentation()
    await page.getByRole('link', { name: 'Back to posts', exact: true }).click()
    await page.waitForURL('**/posts')
    await page.getByRole('link', { name: /Outline guide/ }).click()
    await expect(page.getByRole('heading', { name: 'Outline guide', exact: true })).toBeVisible()
    expect(await presentation()).toEqual(repositoryStyles)
    await expect(page.locator('article > .prose')).toHaveClass(/slide-enter-content/)
    await expect(page.getByRole('navigation', { name: 'Table of contents' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: '在 Outline 查看', exact: true })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Markdown', exact: true })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Back to posts', exact: true })).toHaveAttribute('href', '/posts')
    const keyword = page.locator('article pre.shiki span').filter({ hasText: /^const\s*$/ }).first()
    const before = await keyword.evaluate(element => getComputedStyle(element).color)
    await page.getByTitle('Toggle Color Scheme').click()
    await expect.poll(() => keyword.evaluate(element => getComputedStyle(element).color)).not.toBe(before)
    await page.getByTitle('Toggle Color Scheme').click()
  }
})
