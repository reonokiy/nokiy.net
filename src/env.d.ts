/// <reference types="vite/client" />
/// <reference types="unplugin-icons/types/vue" />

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
  const diagrams: Record<string, string>
  export default diagrams
}

declare module 'virtual:photo-meta' {
  const meta: Record<string, { width: number, height: number, placeholder: string }>
  export default meta
}
