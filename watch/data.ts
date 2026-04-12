import raw from 'virtual:watch-data'

export type WatchType = 'movie' | 'drama' | 'anime'

export interface WatchRecord {
  name: string
  creator?: string
  poster?: string
}

export const watchData = raw as Record<WatchType, WatchRecord[]>

export default watchData
