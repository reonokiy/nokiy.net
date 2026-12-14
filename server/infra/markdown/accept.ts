/** Prefer HTML by default; Markdown must be explicitly requested. */
export function negotiateContentType(accept: string | null): 'html' | 'markdown' | undefined {
  if (!accept?.trim())
    return 'html'

  const ranges = accept.toLowerCase().split(',').map((range) => {
    const [type, ...parameters] = range.trim().split(';')
    const quality = parameters.map(p => p.trim()).find(p => p.startsWith('q='))
    const q = quality ? Number(quality.slice(2)) : 1
    return { type: type.trim(), q: Number.isFinite(q) && q >= 0 && q <= 1 ? q : 0 }
  })

  function quality(type: string) {
    for (const pattern of [type, 'text/*', '*/*']) {
      const matches = ranges.filter(range => range.type === pattern)
      if (matches.length)
        return Math.max(...matches.map(range => range.q))
    }
    return 0
  }

  const html = quality('text/html')
  const markdown = ranges.some(range => range.type === 'text/markdown') ? quality('text/markdown') : 0
  if (markdown > 0 && markdown >= html)
    return 'markdown'
  if (html > 0)
    return 'html'
}
