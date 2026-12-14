import type { OutlineDocument } from './core'
import MarkdownIt from 'markdown-it'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { outlineLinkRewriter } from './links'

/** Edit only parsed link destinations; all other source bytes remain unchanged. */
export function outlineMarkdown(document: OutlineDocument, documents: OutlineDocument[], baseUrl: string): string {
  const source = document.text || ''
  const { rewrite } = outlineLinkRewriter(document, documents, baseUrl)
  const parser = new MarkdownIt()
  const edits: { start: number, end: number, text: string }[] = []
  const tree = fromMarkdown(source)
  function visit(node: (typeof tree) | (typeof tree.children)[number]) {
    if ((node.type === 'link' || node.type === 'image' || node.type === 'definition') && node.position) {
      const target = rewrite(node.url)
      const start = node.position.start.offset!
      const raw = source.slice(start, node.position.end.offset)
      if (target !== node.url) {
        if (raw.startsWith('<') && raw.endsWith('>')) {
          edits.push({ start, end: node.position.end.offset!, text: `[${node.url}](${target})` })
        }
        else {
          const labelEnd = node.type === 'link' ? (node.children.at(-1)?.position?.end.offset ?? start) - start : 0
          const candidates = node.type === 'definition'
            ? [raw.match(/^\[[\s\S]*?\]:\s*/)?.[0].length ?? -1]
            : Array.from(raw.matchAll(/\]\(\s*/g)).filter(match => match.index! >= labelEnd).map(match => match.index! + match[0].length)
          for (const offset of candidates) {
            if (offset < 0)
              continue
            const destination = parser.helpers.parseLinkDestination(raw, offset, raw.length)
            if (!destination.ok || parser.utils.unescapeAll(destination.str) !== node.url)
              continue
            const angled = raw[offset] === '<'
            edits.push({
              start: start + offset,
              end: start + destination.pos,
              text: angled ? `<${target}>` : target,
            })
            break
          }
        }
      }
    }
    if ('children' in node) {
      for (const child of node.children)
        visit(child as (typeof tree.children)[number])
    }
  }
  visit(tree)
  return edits.sort((a, b) => b.start - a.start).reduce(
    (text, edit) => text.slice(0, edit.start) + edit.text + text.slice(edit.end),
    source,
  )
}
