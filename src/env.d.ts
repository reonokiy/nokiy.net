/// <reference types="vite/client" />

declare module 'virtual:photo-meta' {
  const meta: Record<string, { width: number, height: number, placeholder: string }>
  export default meta
}

declare module 'virtual:watch-data' {
  import type { WatchRecord } from '../../watch/data'
  const data: Record<'movie' | 'drama' | 'anime', WatchRecord[]>
  export default data
}
