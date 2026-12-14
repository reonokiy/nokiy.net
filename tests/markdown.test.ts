/* eslint test/no-import-node-test: off -- These server utilities use Node's built-in runner. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import matter from 'gray-matter'
import { negotiateContentType } from '../server/infra/markdown/accept'
import { markdownPage, markdownPhotoGallery, markdownPostList } from '../server/infra/markdown/page'
import { outlineMarkdown } from '../server/ingest/outline/markdown'
import { formatDate } from '../src/logics'

test('article dates do not change between server and browser timezones', () => {
  const previous = process.env.TZ
  try {
    for (const timezone of ['UTC', 'America/Los_Angeles', 'Asia/Tokyo']) {
      process.env.TZ = timezone
      assert.equal(formatDate('2026-01-01T00:00:00.000Z'), 'Jan 1')
    }
  }
  finally {
    if (previous === undefined)
      delete process.env.TZ
    else
      process.env.TZ = previous
  }
})

test('content negotiation preserves browser defaults and respects quality and exclusions', () => {
  const cases: [string | null, string | undefined][] = [
    [null, 'html'],
    ['*/*', 'html'],
    ['text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'html'],
    ['text/markdown', 'markdown'],
    ['text/markdown; charset=utf-8', 'markdown'],
    ['TEXT/MARKDOWN, text/html;q=0.5', 'markdown'],
    ['text/markdown;q=0.2, text/html;q=0.9', 'html'],
    ['text/markdown;q=0, */*', 'html'],
    ['text/html;q=0, */*', undefined],
    ['text/markdown;q=0.8, text/*;q=0.5', 'markdown'],
    ['application/json', undefined],
    ['text/markdown;q=invalid', undefined],
  ]
  for (const [accept, expected] of cases)
    assert.equal(negotiateContentType(accept), expected, String(accept))
})

test('repository Markdown preserves source, diagrams, math, footnotes and code without page metadata', async () => {
  for (const file of ['home-network', 'use-yubikey-in-wsl2', 'forward-1password-ssh-socket-to-wsl']) {
    const source = matter(await readFile(`seed/posts/${file}.md`, 'utf8'))
    const output = markdownPage({ path: `/posts/${file}`, title: source.data.title, body: source.content })
    const { data, content } = matter(output)
    assert.equal(content.trim(), `# ${source.data.title}\n\n${source.content.trim()}`)
    assert.equal(data.duration, undefined)
    assert.doesNotMatch(content, /May 20|Mar 16|Dec 5|6min|5min|3min|cd \.\./)
  }
})

test('navigation and parent relationships come from shared data and body links stay in place', () => {
  const title = 'Article: "quoted"\n中文'
  const { data, content } = matter(markdownPage({
    path: '/posts/example',
    title,
    body: 'Read [another article](/posts/other).',
    backLink: '/photos',
  }))
  assert.equal(data.title, title)
  assert.equal(data.url, 'https://nokiy.net/posts/example')
  assert.deepEqual(data.links, [
    { rel: 'navigation', label: 'Nokiy home', url: '/' },
    { rel: 'navigation', label: 'Blog', url: '/posts' },
    { rel: 'navigation', label: 'Notes', url: '/notes' },
    { rel: 'navigation', label: 'Photos', url: '/photos' },
    { rel: 'navigation', label: 'RSS', url: '/feed.xml' },
    { rel: 'up', label: 'Parent page', url: '/photos' },
  ])
  assert.match(content, /\[another article\]\(\/posts\/other\)/)
  assert.doesNotMatch(content, /Nokiy home|Parent page/)
  for (const page of [{ path: '/', noNav: false }, { path: '/missing', noNav: true }]) {
    assert.ok(!matter(markdownPage({ ...page, title: 'Page', body: '# Page' })).data.links.some((link: { rel: string }) => link.rel === 'up'))
  }
})

test('post lists and photo galleries render content data without dates, duration or UI labels', () => {
  const body = markdownPostList([
    { id: 'old', source: 'repo', path: '/posts/old', title: 'Old [post]', date: '2025-01-01', duration: '6min', lang: 'zh' },
    { id: 'new', source: 'outline', path: '/posts/new', title: 'New post', date: '2026-05-20', lang: 'zh' },
    { id: 'other', source: 'repo', path: '/other', title: 'Other', date: '2026-01-01', type: 'other' },
  ])
  assert.equal(body, '- [New post](/posts/new)\n- [Old \\[post\\]](/posts/old)')
  assert.doesNotMatch(body, /2026|2025|6min|中文/)
  assert.equal(markdownPhotoGallery([{ url: '/photo.jpg', text: 'A [photo]' }]), '![A \\[photo\\]](/photo.jpg)')
})

test('Outline source links and reference definitions are rewritten without changing prose or code', () => {
  const id = '22222222-2222-4222-8222-222222222222'
  const attachment = '33333333-3333-4333-8333-333333333333'
  const document = {
    id,
    urlId: 'Example',
    url: '/doc/example-Example',
    title: 'Example',
    collectionId: 'collection',
    updatedAt: '2026-01-01',
    text: `[self](/doc/example-Example#heading "Title")\n\n[ref][article]\n\n[article]: </doc/example-Example> "Reference"\n\n![photo](/api/attachments.redirect?id=${attachment})\n\n[private](/doc/private)\n\n[external](https://example.com/)\n\n\`[code](/doc/example-Example)\`\n\n\`\`\`md\n[self](/doc/example-Example)\n\`\`\`\n\n$x^2$`,
  }
  assert.equal(outlineMarkdown(document, [document], 'https://outline.example'), document.text
    .replace('[self](/doc/example-Example#heading "Title")', `[self](/posts/${id}#heading "Title")`)
    .replace('[article]: </doc/example-Example>', `[article]: </posts/${id}>`)
    .replace(`/api/attachments.redirect?id=${attachment}`, `/api/documents/${id}/attachments/${attachment}`)
    .replace('[private](/doc/private)', '[private](https://outline.example/doc/private)'))
  const nested = `[![self](/doc/example-Example)](/doc/example-Example)\n\n<https://outline.example/doc/example-Example>`
  assert.equal(outlineMarkdown({ ...document, text: nested }, [document], 'https://outline.example'), `[![self](/posts/${id})](/posts/${id})\n\n[https://outline.example/doc/example-Example](/posts/${id})`)
})
