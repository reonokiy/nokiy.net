/* eslint test/no-import-node-test: off -- Verify the build-time renderer without a browser. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { renderMermaidPairOnServer } from '../src/logics/mermaid.server'

test('Mermaid build output retains visible node labels in both themes', async () => {
  const article = await readFile('content/posts/home-network.md', 'utf8')
  const source = article.match(/```mermaid\n([\s\S]*?)```/)![1]
  const pair = await renderMermaidPairOnServer(source)
  for (const svg of Object.values(pair)) {
    assert.match(svg, /户外运营商进线/)
    assert.match(svg, /光猫/)
    // JSDOM cannot lay out foreignObject HTML labels; use native SVG text.
    assert.doesNotMatch(svg, /foreignObject/)
  }
})
