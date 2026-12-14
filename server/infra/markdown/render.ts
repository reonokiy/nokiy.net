import type { MarkdownIt as MarkdownItInstance } from 'markdown-it'
import type { PostAttachmentRecord, TocItem } from '../../../shared/atproto'
import { katex } from '@mdit/plugin-katex'
import MarkdownIt from 'markdown-it'
import footnote from 'markdown-it-footnote'
import GitHubAlerts from 'markdown-it-github-alerts'
import LinkAttributes from 'markdown-it-link-attributes'
import { blobUrl } from '../../../shared/atproto'
import { renderMermaidSvg } from '../../../src/logics/mermaid'
import { highlightOutlineCode } from './highlight'
import { applyRichLinksToTokens } from './rich-links'

export interface RenderMarkdownOptions {
  blobs?: PostAttachmentRecord[]
  renderMermaid?: boolean
  fetchRichLinkMetadata?: boolean
  fetchImpl?: typeof fetch
}

export interface RenderedPostMarkdown {
  html: string
  toc: TocItem[]
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\'', '&#39;')
}

function rewriteBlobReferences(markdown: string, blobs?: PostAttachmentRecord[]): string {
  let output = markdown.replace(/pds:\/\/blob\/([a-z0-9]{20,128})/gi, (_, cid: string) => blobUrl(cid))
  if (!blobs?.length)
    return output

  for (const entry of blobs) {
    const cid = entry.blob?.ref?.$link
    if (!cid || !entry.name)
      continue
    const escapedName = entry.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    output = output.replace(new RegExp(`pds://blob/${escapedName}`, 'g'), blobUrl(cid))
  }
  return output
}

export async function renderPostMarkdown(
  sourceMarkdown: string,
  options: RenderMarkdownOptions = {},
): Promise<RenderedPostMarkdown> {
  const md = new MarkdownIt({
    html: true,
    linkify: true,
    typographer: false,
  })
  md.use(katex, { trust: false, throwOnError: false })
  md.use(footnote)
  md.use(GitHubAlerts)
  md.use(LinkAttributes as unknown as (
    md: MarkdownItInstance,
    opts: { matcher: (link: string) => boolean, attrs: Record<string, string> },
  ) => void, {
    matcher: (link: string) => /^https?:\/\//.test(link),
    attrs: {
      target: '_blank',
      rel: 'noopener noreferrer',
    },
  })

  // Strip build-time [[toc]] markers (TOC is rendered declaratively via TableOfContents component)
  const prepared = rewriteBlobReferences(sourceMarkdown, options.blobs)
    .replace(/^\s*\[\[toc\]\]\s*$/gim, '')

  const tokens = md.parse(prepared, {})
  const toc: TocItem[] = []
  const headingCounts = new Map<string, number>()
  const fences = new Map<(typeof tokens)[number], string>()

  for (const token of tokens) {
    if (token.type !== 'fence')
      continue
    const language = token.info.trim().split(/\s+/)[0]?.toLowerCase() || ''
    if (language === 'mermaid' && options.renderMermaid !== false) {
      const code = token.content.trim()
      try {
        const svg = renderMermaidSvg(code)
        fences.set(
          token,
          `<figure class="mermaid-figure" data-mermaid="${escapeHtml(encodeURIComponent(code))}"><div class="mermaid-render">${svg}</div></figure>`,
        )
        continue
      }
      catch {
        // Fall through to highlighted code fence if diagram syntax is invalid
      }
    }
    fences.set(token, await highlightOutlineCode(token.content, language))
  }

  md.renderer.rules.fence = (items, index) => fences.get(items[index]!) || ''

  const defaultHeadingOpen = md.renderer.rules.heading_open
  md.renderer.rules.heading_open = (items, index, opts, env, renderer) => {
    const token = items[index]!
    const opening = defaultHeadingOpen?.(items, index, opts, env, renderer)
      || renderer.renderToken(items, index, opts)
    if (token.tag === 'h1')
      return opening
    const id = String(token.attrGet('id') || '')
    return `${opening}<a class="header-anchor" href="#${escapeHtml(id)}" aria-hidden="true">#</a>`
  }

  function assignHeadings(items: typeof tokens) {
    for (let i = 0; i < items.length; i++) {
      const token = items[i]!
      if (token.type === 'heading_open') {
        const inline = items[i + 1]
        const text = inline?.children
          ?.filter(c => c.type === 'text' || c.type === 'code_inline')
          .map(c => c.content)
          .join('')
          || inline?.content
          || ''
        const base = text
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s-]/gu, '')
          .trim()
          .replace(/\s+/g, '-') || 'heading'
        const count = headingCounts.get(base) || 0
        headingCounts.set(base, count + 1)
        const id = `h-${base}${count ? `-${count}` : ''}`
        token.attrSet('id', id)
        const depth = Number(token.tag.slice(1))
        if (depth >= 2 && depth <= 4)
          toc.push({ id, text, depth })
      }
      if (token.children)
        assignHeadings(token.children)
    }
  }

  assignHeadings(tokens)
  await applyRichLinksToTokens(md, tokens, {
    fetchMetadata: options.fetchRichLinkMetadata,
    fetchImpl: options.fetchImpl,
  })
  const html = md.renderer.render(tokens, md.options, {})
  return { html, toc }
}
