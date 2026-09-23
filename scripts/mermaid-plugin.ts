import type { Plugin } from 'vite'
import fg from 'fast-glob'
import fs from 'fs-extra'
import MarkdownIt from 'markdown-it'
import { renderMermaidPairOnServer } from '../src/logics/mermaid.server'

// DOM emulation stays in the Node build process, never in a Worker request.
export function MermaidPlugin(): Plugin {
  const id = 'virtual:mermaid-diagrams'
  let diagrams: Promise<string> | undefined

  async function loadDiagrams() {
    const result: Record<string, { light: string, dark: string }> = {}
    const parser = new MarkdownIt()
    for (const file of await fg('content/**/*.md')) {
      const tokens = parser.parse(await fs.readFile(file, 'utf8'), {})
      for (const token of tokens) {
        if (token.type === 'fence' && token.info.trim() === 'mermaid') {
          const code = token.content.trim()
          result[code] ??= await renderMermaidPairOnServer(code)
        }
      }
    }
    return `export default ${JSON.stringify(result)}`
  }

  return {
    name: 'mermaid-diagrams',
    resolveId(source) {
      if (source === id)
        return `\0${id}`
    },
    load(source) {
      if (source === `\0${id}`)
        return diagrams ??= loadDiagrams()
    },
    hotUpdate({ file, modules }) {
      if (!file.endsWith('.md'))
        return
      diagrams = undefined
      const module = this.environment.moduleGraph.getModuleById(`\0${id}`)
      if (module)
        return [...modules, module]
    },
  }
}
