/* eslint test/no-import-node-test: off -- Exercise the real local Workers HTTP server. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import fg from 'fast-glob'
import matter from 'gray-matter'

const base = process.env.SSR_TEST_URL
const options = { skip: !base }

test('every page returns SSR content and its own metadata under concurrent requests', options, async () => {
  const files = (await fg('content/**/*.md')).filter(file => !file.includes('['))
  await Promise.all(files.map(async (file) => {
    const path = file.slice('content'.length, -3).replace(/\/index$/, '') || '/'
    const response = await fetch(new URL(path, base), { headers: { Accept: 'text/html' } })
    const html = await response.text()
    assert.equal(response.status, 200, path)
    assert.match(response.headers.get('content-type')!, /text\/html/)
    assert.equal(response.headers.get('vary'), 'Accept')
    assert.match(html, /<article[\s>]/, path)
    assert.doesNotMatch(html, /<!--app-html-->/, path)
    assert.doesNotMatch(html, /<link[^>]+rel="prefetch"/, path)
    assert.equal((html.match(/<title>/g) ?? []).length, 1, path)
    const { data } = matter(await readFile(file, 'utf8'))
    if (data.title)
      assert.ok(html.includes(`<title>${data.title}</title>`), path)
    if (path === '/photos')
      assert.match(html, /<img[^>]+api\/blob\/[^>]+>/)
    if (path === '/posts/home-network')
      assert.match(html, /<svg[^>]+pele-flowchart/)
  }))
})

test('Markdown, HEAD, negotiation, redirects, 404s and static assets work in Workers', options, async () => {
  for (const path of ['/', '/posts', '/photos', '/posts/home-network']) {
    const response = await fetch(new URL(path, base), { headers: { Accept: 'text/markdown' } })
    const markdown = await response.text()
    assert.equal(response.status, 200, path)
    assert.match(response.headers.get('content-type')!, /text\/markdown/)
    assert.equal(response.headers.get('vary'), 'Accept')
    const { data, content } = matter(markdown)
    assert.equal(data.url, `https://nokiy.net${path}`)
    assert.ok(data.links.some((link: { rel: string, url: string }) => link.rel === 'navigation' && link.url === '/posts'), path)
    if (path !== '/')
      assert.ok(data.links.some((link: { rel: string, url: string }) => link.rel === 'up'), path)
    assert.match(content.trimStart(), /^# /, path)
    assert.doesNotMatch(markdown, /<!doctype|<script|<nav|data-markdown-ignore/i, path)
    assert.doesNotMatch(content, /May 20|6min|cd \.\./, path)
    if (path === '/posts/home-network') {
      assert.match(markdown, /```mermaid\n/)
      const source = matter(await readFile('seed/posts/home-network.md', 'utf8'))
      assert.equal(content.trim(), `# ${source.data.title}\n\n${source.content.trim()}`)
    }

    if (path === '/photos') {
      assert.equal((markdown.match(/!\[/g) || []).length, 8)
      const image = content.match(/!\[[^\]]*\]\(([^)]+)\)/)?.[1]
      assert.ok(image)
      const photo = await fetch(new URL(image, base), { method: 'HEAD' })
      assert.equal(photo.status, 200)
      assert.match(photo.headers.get('content-type')!, /image\/(?:webp|jpeg)/)
    }
  }

  for (const accept of ['text/html', 'text/markdown']) {
    const response = await fetch(new URL('/does-not-exist', base), { headers: { Accept: accept } })
    assert.equal(response.status, 404)
    assert.match(await response.text(), /404/)
    const head = await fetch(new URL('/posts/home-network', base), { method: 'HEAD', headers: { Accept: accept } })
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('content-type')?.replace(/;\s*/g, ';'), `${accept};charset=utf-8`)
    assert.equal(await head.text(), '')
  }

  const redirect = await fetch(new URL('/blog?from=test', base), { redirect: 'manual' })
  assert.equal(redirect.status, 301)
  assert.equal(new URL(redirect.headers.get('location')!).pathname, '/posts')
  assert.equal(new URL(redirect.headers.get('location')!).search, '?from=test')
  assert.equal((await fetch(new URL('/', base), { headers: { Accept: 'application/json' } })).status, 406)
  assert.equal((await fetch(new URL('/', base), { method: 'POST' })).status, 405)
  assert.equal((await fetch(new URL('/assets/missing.js', base))).status, 404)
  for (const path of ['/favicon.svg', '/feed.xml', '/sitemap.xml'])
    assert.equal((await fetch(new URL(path, base))).status, 200, path)
})

test('Matrix discovery preserves JSON and cross-origin discovery', options, async () => {
  for (const path of ['/.well-known/matrix/client', '/.well-known/matrix/server']) {
    for (const accept of ['application/json', 'text/markdown']) {
      const response = await fetch(new URL(path, base), { headers: { Accept: accept, Origin: 'https://app.element.io' } })
      assert.equal(response.status, 200)
      assert.match(response.headers.get('content-type')!, /application\/json/)
      assert.equal(response.headers.get('access-control-allow-origin'), '*')
      const document = await response.json()
      assert.ok(document['m.homeserver'] || document['m.server'])
    }
  }
})

test('removed pages are absent from routes, feed and sitemap', options, async () => {
  const paths = ['/watch', '/posts/leetcode/3389', '/posts/algorithm/carpool-home', '/posts/neural-wasm-vm', '/posts/codex-apply-patch-internals']
  for (const path of paths) {
    for (const accept of ['text/html', 'text/markdown'])
      assert.equal((await fetch(new URL(path, base), { headers: { Accept: accept } })).status, 404, path)
  }
  for (const path of ['/', '/posts', '/feed.xml', '/sitemap.xml']) {
    const response = await fetch(new URL(path, base))
    assert.equal(response.status, 200)
    const body = await response.text()
    for (const removed of paths)
      assert.ok(!body.includes(removed), `${path} contains ${removed}`)
    assert.ok(!body.includes('Show Hidden'))
  }
})
