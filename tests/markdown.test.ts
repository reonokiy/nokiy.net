/* eslint test/no-import-node-test: off -- These server utilities use Node's built-in runner. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { negotiateContentType } from '../server/utils/accept'
import { toMarkdown } from '../server/utils/markdown'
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

test('Markdown contains rendered content, links, tables and safe code fences without UI chrome', () => {
  const markdown = toMarkdown(`
    <header data-markdown-ignore>Navigation</header>
    <main><h1>Example</h1><p>Read <a href="/posts">posts</a>.</p>
    <pre data-language="ts"><code>const html = '&lt;div&gt;';\n// \`\`\`</code></pre>
    <table><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>A</td><td>1</td></tr></tbody></table>
    <img src="/photo.jpg" alt="Photo">
    <div data-markdown-ignore>Footer</div></main>
  `)
  assert.match(markdown, /^# Example/)
  assert.match(markdown, /\[posts\]\(\/posts\)/)
  assert.match(markdown, /````ts\nconst html = '<div>';/)
  assert.match(markdown, /\| Name \| Value \|/)
  assert.match(markdown, /!\[Photo\]\(\/photo.jpg\)/)
  assert.doesNotMatch(markdown, /Navigation|Footer|<main>|<h1>/)
})

test('Markdown preserves Mermaid and math source instead of SVG and KaTeX markup', () => {
  const markdown = toMarkdown(`
    <figure data-mermaid="graph%20LR%0AA--%3EB"><svg><text>Diagram</text></svg></figure>
    <span class="katex-display"><span class="katex"><annotation encoding="application/x-tex">x^2</annotation></span></span>
  `, 'Diagrams')
  assert.match(markdown, /^# Diagrams/)
  assert.match(markdown, /```mermaid\ngraph LR\nA-->B\n```/)
  assert.match(markdown, /\$\$\nx\^2\n\$\$/)
  assert.doesNotMatch(markdown, /<svg|annotation|katex/)
})
