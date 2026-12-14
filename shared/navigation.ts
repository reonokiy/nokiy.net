export const siteNavigation = {
  home: { label: 'Nokiy home', url: '/' },
  blog: { label: 'Blog', url: '/posts' },
  notes: { label: 'Notes', url: '/notes' },
  photos: { label: 'Photos', url: '/photos' },
  feed: { label: 'RSS', url: '/feed.xml' },
}

export function parentPagePath(path: string, backLink?: string): string {
  return backLink || path.split('/').slice(0, -1).join('/') || '/'
}
