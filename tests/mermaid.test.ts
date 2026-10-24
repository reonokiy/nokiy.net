/* eslint test/no-import-node-test: off -- Verify the build-time renderer without a browser. */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { renderMermaidSvg } from '../src/logics/mermaid'

test('Pele renders the existing Chinese topology without a DOM', async () => {
  const article = await readFile('content/posts/home-network.md', 'utf8')
  const source = article.match(/```mermaid\n([\s\S]*?)```/)![1]
  const svg = renderMermaidSvg(source)
  for (const label of ['户外运营商进线', '光猫', '弱电箱', '书房', '其他房间', '客厅', 'WAN VLAN 2', 'LAN VLAN 3'])
    assert.match(svg, new RegExp(label))
  assert.match(svg, /pele-flowchart/)
  assert.match(svg, /var\(--pele-fg/)
  assert.doesNotMatch(svg, /foreignObject|NaN|Infinity/)
  assert.equal(renderMermaidSvg(source), svg)
  assert.equal(typeof globalThis.document, 'undefined')
  assert.equal(typeof globalThis.window, 'undefined')
})

test('Pele also supports Chinese sequence diagrams', () => {
  const source = 'sequenceDiagram\n  Alice->>Bob: 你好\n  Bob-->>Alice: Hello'
  const svg = renderMermaidSvg(source)
  assert.match(svg, /pele-sequence/)
  assert.match(svg, /你好/)
})
