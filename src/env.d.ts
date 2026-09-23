/// <reference types="vite/client" />
/// <reference types="unplugin-icons/types/vue" />

declare module 'mermaid/dist/mermaid.esm.mjs' {
  export { default } from 'mermaid'
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue'

  const component: DefineComponent
  export default component
}

declare module 'turndown-plugin-gfm' {
  import type TurndownService from 'turndown'

  export const gfm: TurndownService.Plugin
}

declare module 'virtual:mermaid-diagrams' {
  const diagrams: Record<string, { light: string, dark: string }>
  export default diagrams
}

declare module 'virtual:photo-meta' {
  const meta: Record<string, { width: number, height: number, placeholder: string }>
  export default meta
}

declare module 'virtual:watch-data' {
  import type { WatchRecord } from '../../watch/data'

  const data: Record<'movie' | 'drama' | 'anime', WatchRecord[]>
  export default data
}
