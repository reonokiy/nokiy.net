import type { DocumentSummary } from './outline/core'
import { parentPagePath, siteNavigation } from '../../shared/navigation'

export interface MarkdownPage {
  path: string
  title: string
  body: string
  backLink?: string
  noNav?: boolean
}

export function markdownPage(page: MarkdownPage): string {
  const links = Object.values(siteNavigation).map(link => ({ rel: 'navigation', ...link }))
  if (page.path !== '/' && !page.noNav)
    links.push({ rel: 'up', label: 'Parent page', url: parentPagePath(page.path, page.backLink) })
  // JSON-quoted strings are YAML scalars and safely preserve punctuation and newlines.
  const frontmatter = [
    '---',
    `title: ${JSON.stringify(page.title)}`,
    `url: ${JSON.stringify(new URL(page.path, 'https://nokiy.net').href)}`,
    'links:',
    ...links.flatMap(link => [
      `  - rel: ${JSON.stringify(link.rel)}`,
      `    label: ${JSON.stringify(link.label)}`,
      `    url: ${JSON.stringify(link.url)}`,
    ]),
    '---',
  ].join('\n')
  const body = page.body.trim()
  const heading = body.startsWith('# ') ? '' : `# ${page.title}\n\n`
  return `${frontmatter}\n\n${heading}${body}\n`
}

export function markdownPostList(documents: DocumentSummary[]): string {
  return documents
    .filter(post => post.date && (post.type || 'blog').split('+').includes('blog'))
    .sort((a, b) => +new Date(b.date!) - +new Date(a.date!))
    .map(post => `- [${markdownLabel(post.title)}](${post.redirect || post.path})`)
    .join('\n')
}

export interface MarkdownPhoto {
  url: string
  text?: string
}

export function markdownPhotoGallery(photos: MarkdownPhoto[]): string {
  return photos.map(photo => `![${markdownLabel(photo.text || '')}](${photo.url})`).join('\n\n')
}

function markdownLabel(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/[\\[\]]/g, '\\$&')
}
