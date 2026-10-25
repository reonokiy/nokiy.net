import type { OutlineDocument } from './core'

export function outlineLinkRewriter(document: OutlineDocument, documents: OutlineDocument[], baseUrl: string) {
  const attachments = new Set<string>()
  const byPath = new Map(documents.map(item => [new URL(item.url, baseUrl).pathname, item]))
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
    return url.href
  }
  return { rewrite, attachments }
}
