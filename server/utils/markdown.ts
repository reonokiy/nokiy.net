import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'

/** Convert the rendered page, including Vue lists and galleries, to Markdown. */
export function toMarkdown(html: string, title?: string): string {
  const converter = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  })
  converter.use(gfm)
  converter.addRule('posterWall', {
    filter: node => node.classList.contains('poster-wall-enter'),
    replacement: (_, node) => {
      const posters = new Map(Array.from(node.querySelectorAll('img'), image => [image.getAttribute('src'), image.getAttribute('alt')]))
      return `\n\n${Array.from(posters, ([src, name]) => `- ![${name ?? ''}](${src})`).join('\n')}\n\n`
    },
  })
  converter.addRule('omitInterface', {
    filter: node => node.hasAttribute('data-markdown-ignore')
      || ['SCRIPT', 'STYLE', 'SVG', 'BUTTON'].includes(node.nodeName)
      || node.classList.contains('table-of-contents')
      || node.classList.contains('header-anchor'),
    replacement: () => '',
  })
  converter.addRule('mermaid', {
    filter: node => node.hasAttribute('data-mermaid'),
    replacement: (_, node) => `\n\n\`\`\`mermaid\n${decodeURIComponent((node as HTMLElement).getAttribute('data-mermaid')!)}\n\`\`\`\n\n`,
  })
  converter.addRule('math', {
    filter: node => node.classList.contains('katex-display') || node.classList.contains('katex'),
    replacement: (_, node) => {
      const element = node as HTMLElement
      const source = element.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? ''
      return element.classList.contains('katex-display') ? `\n\n$$\n${source}\n$$\n\n` : `$${source}$`
    },
  })
  converter.addRule('highlightedCode', {
    filter: node => node.nodeName === 'PRE' && !!node.querySelector('code'),
    replacement: (_, node) => {
      const element = node as HTMLElement
      const code = element.querySelector('code')!
      const language = element.getAttribute('data-language') ?? code.className.match(/language-(\S+)/)?.[1] ?? ''
      const source = code.textContent ?? ''
      const fence = '`'.repeat(Math.max(3, ...Array.from(source.matchAll(/`+/g), match => match[0].length + 1)))
      return `\n\n${fence}${language}\n${source.replace(/\n$/, '')}\n${fence}\n\n`
    },
  })
  const markdown = converter.turndown(html).trim()
  return `${title && !/^# /m.test(markdown) ? `# ${title}\n\n` : ''}${markdown}\n`
}
