import type { MarkdownIt as MarkdownItInstance, Token } from 'markdown-it'
import MarkdownIt from 'markdown-it'
import LinkAttributes from 'markdown-it-link-attributes'
import { isBilibiliShortUrl, parseVideoLink } from '../../../shared/atproto'
import { expandBilibiliShortUrl } from '../link-preview'
import { highlightOutlineCode } from './highlight'
import { applyRichLinksToExcerpt, applyRichLinksToTokens } from './rich-links'

export interface RenderNoteMarkdownOptions {
  fetchRichLinkMetadata?: boolean
  fetchImpl?: typeof fetch
  validatePublicUrl?: (url: string) => Promise<void>
}

export interface RenderedNoteMarkdown {
  html: string
  excerpt: string
}

const SPOILER_RE = /\|\|([^\n|]+)\|\|/g
const HASHTAG_RE = /(^|[\s(（【「『])#([\p{L}\p{N}_-]{1,64})(?![\p{L}\p{N}_-])/gu

function spoilerPlugin(md: MarkdownItInstance): void {
  md.core.ruler.after('inline', 'note_spoiler', (state) => {
    for (const blockToken of state.tokens) {
      if (blockToken.type !== 'inline' || !blockToken.children?.length)
        continue

      const nextChildren: typeof blockToken.children = []
      for (const child of blockToken.children) {
        if (child.type !== 'text' || !child.content.includes('||')) {
          nextChildren.push(child)
          continue
        }

        const matches = [...child.content.matchAll(SPOILER_RE)]
        if (matches.length === 0) {
          nextChildren.push(child)
          continue
        }

        let cursor = 0
        for (const match of matches) {
          const matchIndex = match.index ?? 0
          if (matchIndex > cursor) {
            const before = new state.Token('text', '', 0)
            before.content = child.content.slice(cursor, matchIndex)
            nextChildren.push(before)
          }

          const openToken = new state.Token('note_spoiler_open', 'span', 1)
          openToken.attrSet('class', 'note-spoiler')
          openToken.attrSet('tabindex', '0')
          openToken.attrSet('role', 'button')
          openToken.attrSet('aria-label', 'Reveal hidden text')
          nextChildren.push(openToken)

          const inner = new state.Token('text', '', 0)
          inner.content = match[1] ?? ''
          nextChildren.push(inner)

          nextChildren.push(new state.Token('note_spoiler_close', 'span', -1))
          cursor = matchIndex + match[0].length
        }

        if (cursor < child.content.length) {
          const after = new state.Token('text', '', 0)
          after.content = child.content.slice(cursor)
          nextChildren.push(after)
        }
      }

      blockToken.children = nextChildren
    }
  })
}

function hashtagPlugin(md: MarkdownItInstance): void {
  md.core.ruler.after('note_spoiler', 'note_hashtag', (state) => {
    for (const blockToken of state.tokens) {
      if (blockToken.type !== 'inline' || !blockToken.children?.length)
        continue

      const nextChildren: typeof blockToken.children = []
      let linkDepth = 0
      for (const child of blockToken.children) {
        if (child.type === 'link_open') {
          linkDepth++
          nextChildren.push(child)
          continue
        }
        if (child.type === 'link_close') {
          linkDepth = Math.max(0, linkDepth - 1)
          nextChildren.push(child)
          continue
        }
        if (linkDepth > 0 || child.type !== 'text' || !child.content.includes('#')) {
          nextChildren.push(child)
          continue
        }

        const matches = [...child.content.matchAll(HASHTAG_RE)]
        if (matches.length === 0) {
          nextChildren.push(child)
          continue
        }

        let cursor = 0
        for (const match of matches) {
          const prefix = match[1] ?? ''
          const rawTag = match[2] ?? ''
          // Skip numeric-only refs like #123
          if (!rawTag || !/\p{L}/u.test(rawTag))
            continue

          const matchIndex = match.index ?? 0
          const hashStart = matchIndex + prefix.length
          if (hashStart > cursor) {
            const before = new state.Token('text', '', 0)
            before.content = child.content.slice(cursor, hashStart)
            nextChildren.push(before)
          }

          const normalizedTag = rawTag.toLowerCase()
          const openToken = new state.Token('note_hashtag_open', 'a', 1)
          openToken.attrSet('href', `/notes?tag=${encodeURIComponent(normalizedTag)}`)
          openToken.attrSet('class', 'note-hashtag')
          openToken.attrSet('data-note-tag', normalizedTag)
          nextChildren.push(openToken)

          const inner = new state.Token('text', '', 0)
          inner.content = `#${rawTag}`
          nextChildren.push(inner)

          nextChildren.push(new state.Token('note_hashtag_close', 'a', -1))
          cursor = matchIndex + match[0].length
        }

        if (cursor < child.content.length) {
          const after = new state.Token('text', '', 0)
          after.content = child.content.slice(cursor)
          nextChildren.push(after)
        }
      }

      blockToken.children = nextChildren
    }
  })
}

export function extractNoteExcerpt(markdown: string, maxLength = 140): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\|\|([^|]+)\|\|/g, '[spoiler]')
    .replace(/^>\s?/gm, '')
    .replace(/[*_~]/g, '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!plain)
    return ''
  if (plain.length <= maxLength)
    return plain
  return `${plain.slice(0, maxLength - 1).trimEnd()}…`
}

function isSameBareUrl(text: string, href: string): boolean {
  const norm = (v: string) => v.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase()
  return norm(text) === norm(href)
}

async function expandBilibiliShortLinksInTokens(
  tokens: Token[],
  options: RenderNoteMarkdownOptions,
): Promise<Map<string, string>> {
  const rewritten = new Map<string, string>()
  const targets: Array<{ open: Token, textTokens: Token[], href: string, visibleText: string }> = []
  const uniqueShortUrls = new Set<string>()

  function collect(list: Token[]) {
    for (const token of list) {
      if (token.type === 'inline' && token.children?.length) {
        const children = token.children
        for (let i = 0; i < children.length; i++) {
          const open = children[i]!
          if (open.type !== 'link_open')
            continue
          const rawHref = open.attrGet('href')
          const href = typeof rawHref === 'string' ? rawHref.trim() : ''
          if (!href)
            continue

          const isShort = isBilibiliShortUrl(href)
          const directB23 = !isShort && /^https?:\/\/b23\.tv\//i.test(href) ? parseVideoLink(href) : null
          if (!isShort && !directB23)
            continue

          const textTokens: Token[] = []
          let onlyPlainText = true
          let visibleText = ''
          let closeIdx = -1
          for (let j = i + 1; j < children.length; j++) {
            const child = children[j]!
            if (child.type === 'link_close') {
              closeIdx = j
              break
            }
            if (child.type === 'text') {
              textTokens.push(child)
              visibleText += child.content
            }
            else {
              onlyPlainText = false
            }
          }
          if (closeIdx < 0)
            continue

          targets.push({ open, textTokens: onlyPlainText ? textTokens : [], href, visibleText })
          uniqueShortUrls.add(href)
          i = closeIdx
        }
      }
      else if (token.children?.length) {
        collect(token.children)
      }
    }
  }

  collect(tokens)
  if (uniqueShortUrls.size === 0)
    return rewritten

  await Promise.all([...uniqueShortUrls].map(async (href) => {
    const direct = parseVideoLink(href)
    if (direct?.provider === 'bilibili') {
      rewritten.set(href, direct.canonicalUrl)
      return
    }
    if (options.fetchRichLinkMetadata === false)
      return
    const expanded = await expandBilibiliShortUrl(href, {
      fetchImpl: options.fetchImpl,
      validatePublicUrl: options.validatePublicUrl,
    })
    if (expanded !== href)
      rewritten.set(href, expanded)
  }))

  for (const item of targets) {
    const canonical = rewritten.get(item.href)
    if (!canonical)
      continue
    item.open.attrSet('href', canonical)
    if (item.textTokens.length > 0 && isSameBareUrl(item.visibleText, item.href)) {
      item.textTokens[0]!.content = canonical
      for (let k = 1; k < item.textTokens.length; k++)
        item.textTokens[k]!.content = ''
    }
  }

  return rewritten
}

export async function renderNoteMarkdown(
  sourceMarkdown: string,
  options: RenderNoteMarkdownOptions = {},
): Promise<RenderedNoteMarkdown> {
  const trimmed = sourceMarkdown.trim()
  if (!trimmed)
    return { html: '', excerpt: '' }

  const md = new MarkdownIt({
    html: false,
    linkify: true,
    breaks: true,
    typographer: false,
  })
  md.use(spoilerPlugin)
  md.use(hashtagPlugin)
  md.use(LinkAttributes as unknown as (
    md: MarkdownItInstance,
    opts: { matcher: (link: string) => boolean, attrs: Record<string, string> },
  ) => void, {
    matcher: (link: string) => /^https?:\/\//.test(link),
    attrs: {
      target: '_blank',
      rel: 'noopener noreferrer nofollow',
    },
  })

  const tokens = md.parse(trimmed, {})
  const fences = new Map<(typeof tokens)[number], string>()
  for (const token of tokens) {
    if (token.type !== 'fence')
      continue
    const language = token.info.trim().split(/\s+/)[0]?.toLowerCase() || ''
    fences.set(token, await highlightOutlineCode(token.content, language))
  }
  md.renderer.rules.fence = (items, index) => fences.get(items[index]!) || ''

  const expandedShortLinks = await expandBilibiliShortLinksInTokens(tokens, options)

  const resolvedLinks = await applyRichLinksToTokens(md, tokens, {
    fetchMetadata: options.fetchRichLinkMetadata,
    fetchImpl: options.fetchImpl,
  })

  const html = md.renderer.render(tokens, md.options, {})
  let excerptSource = trimmed
  for (const [shortUrl, canonicalUrl] of expandedShortLinks)
    excerptSource = excerptSource.split(shortUrl).join(canonicalUrl)
  return {
    html,
    excerpt: extractNoteExcerpt(applyRichLinksToExcerpt(excerptSource, resolvedLinks)),
  }
}
