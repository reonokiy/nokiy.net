import type { NoteItem, TimelineItem } from '../../../shared/atproto'
import type { DocumentSummary } from '../../ingest/outline/core'
import { parentPagePath, siteNavigation } from '../../../shared/navigation'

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
  const content = !body
    ? `# ${page.title}`
    : body.startsWith('# ')
      ? body
      : `# ${page.title}\n\n${body}`
  return `${frontmatter}\n\n${content}\n`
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

export function markdownNoteList(notes: NoteItem[]): string {
  return notes
    .map((note) => {
      const label = markdownLabel(note.excerpt || note.rkey)
      const mediaLinks = note.media
        .filter(item => item.kind === 'image')
        .map(item => `![${markdownLabel(item.alt || note.rkey)}](${item.url})`)
        .join(' ')
      return mediaLinks ? `- [${label}](${note.path})\n\n  ${mediaLinks}` : `- [${label}](${note.path})`
    })
    .join('\n')
}

export function markdownNoteDetail(note: NoteItem): string {
  const sections: string[] = []
  if (note.contentMd.trim())
    sections.push(note.contentMd.trim())
  for (const media of note.media) {
    if (media.kind === 'image')
      sections.push(`![${markdownLabel(media.alt || note.rkey)}](${media.url})`)
    else
      sections.push(`[${markdownLabel(media.fileName || media.kind)}](${media.url})`)
  }
  return sections.join('\n\n')
}

export function markdownTimeline(items: TimelineItem[]): string {
  return items
    .map((item) => {
      if (item.kind === 'post')
        return `- [${markdownLabel(item.post.title)}](${item.post.path})`
      if (item.kind === 'photo') {
        const countLabel = item.photos.count === 1 ? 'Shared 1 photo' : `Shared ${item.photos.count} photos`
        const suffix = item.photos.locations.length ? ` — ${item.photos.locations.join(', ')}` : ''
        return `- [${markdownLabel(`${countLabel}${suffix}`)}](${item.photos.path})`
      }
      return `- [${markdownLabel(item.note.excerpt || item.note.rkey)}](${item.note.path})`
    })
    .join('\n')
}

function markdownLabel(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/[\\[\]]/g, '\\$&')
}
