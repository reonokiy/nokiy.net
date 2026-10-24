import { render } from 'pele'

export function renderMermaidSvg(code: string): string {
  // Stable prefixes keep prerendered diagrams consistent between server and client.
  let hash = 2166136261
  for (const character of code)
    hash = Math.imul(hash ^ character.charCodeAt(0), 16777619)

  return render(code, {
    fontFamily: 'Inter, "Noto Sans SC", sans-serif',
    idPrefix: `mermaid-${(hash >>> 0).toString(36)}`,
    autoDirection: false,
  }).svg
}
