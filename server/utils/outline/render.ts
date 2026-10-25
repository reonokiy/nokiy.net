import type { OutlineDocument } from './core'
import { katex } from '@mdit/plugin-katex'
import MarkdownIt from 'markdown-it'
import { renderMermaidSvg } from '../../../src/logics/mermaid'
import { highlightOutlineCode } from './highlight'

export async function renderOutline(document: OutlineDocument, documents: OutlineDocument[], baseUrl: string) {
  const markdown = new MarkdownIt({ html: false, linkify: true }).use(katex, { trust: false, throwOnError: false })
  const attachments = new Set<string>()
  const toc: { id: string, text: string, depth: number }[] = []
  const headings = new Map<string, number>()
  const tokens = markdown.parse(document.text || '', {})
  const byPath = new Map(documents.map(item => [new URL(item.url, baseUrl).pathname, item]))
  const fences = new Map<(typeof tokens)[number], string>()
  for (const token of tokens) {
    if (token.type !== 'fence')
      continue
    const language = token.info.trim().split(/\s+/)[0].toLowerCase()
    if (language === 'mermaid') {
      try {
        fences.set(token, `<figure class="mermaid-figure"><div class="mermaid-render">${renderMermaidSvg(token.content.trim())}</div></figure>`)
        continue
      }
      catch {
        // Preserve the source when a diagram cannot be rendered.
      }
    }
    fences.set(token, await highlightOutlineCode(token.content, language))
  }
  markdown.renderer.rules.fence = (items, index) => fences.get(items[index]) || ''
  const headingOpen = markdown.renderer.rules.heading_open
  markdown.renderer.rules.heading_open = (items, index, options, env, renderer) => {
    const token = items[index]
    const opening = headingOpen?.(items, index, options, env, renderer) || renderer.renderToken(items, index, options)
    return token.tag === 'h1' ? opening : `${opening}<a href="#${markdown.utils.escapeHtml(String(token.attrGet('id') || ''))}">`
  }
  markdown.renderer.rules.heading_close = (items, index, options, _env, renderer) =>
    `${items[index].tag === 'h1' ? '' : '</a>'}${renderer.renderToken(items, index, options)}`

  function rewrite(value: string): string {
    if (value.startsWith('#'))
      return value
    let url: URL
    try {
      url = new URL(value, baseUrl)
    }
    catch {
      return value
    }
    if (url.origin !== baseUrl)
      return value
    const target = byPath.get(url.pathname)
    if (target)
      return `/posts/${target.id}${url.hash}`
    if (url.pathname === '/api/attachments.redirect') {
      const id = url.searchParams.get('id') || ''
      if (/^[a-f\d-]{36}$/i.test(id)) {
        attachments.add(id)
        return `/api/documents/${document.id}/attachments/${id}`
      }
    }
    // Relative Outline links must not accidentally point at the website's root.
    return url.href
  }

  function visit(items: typeof tokens) {
    for (let index = 0; index < items.length; index++) {
      const token = items[index]
      if (token.type === 'heading_open') {
        const inline = items[index + 1]
        const text = inline?.children?.filter(item => item.type === 'text' || item.type === 'code_inline').map(item => item.content).join('') || inline?.content || ''
        const slug = text.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-') || 'heading'
        const count = headings.get(slug) || 0
        headings.set(slug, count + 1)
        const id = `h-${slug}${count ? `-${count}` : ''}`
        token.attrSet('id', id)
        const depth = Number(token.tag.slice(1))
        if (depth >= 2 && depth <= 4)
          toc.push({ id, text, depth })
      }
      for (const attribute of ['href', 'src']) {
        const value = token.attrGet(attribute)
        if (value)
          token.attrSet(attribute, rewrite(String(value)))
      }
      if (token.type === 'link_open')
        token.attrSet('rel', 'noopener noreferrer')
      if (token.children)
        visit(token.children)
    }
  }
  visit(tokens)
  return { html: markdown.renderer.render(tokens, markdown.options, {}), toc, attachments: [...attachments] }
}
