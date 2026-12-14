import type { NoteItem } from './notes'
import type { PostSummary } from './posts'

export type TimelineKind = 'post' | 'photo' | 'note'

export interface TimelinePhotoGroup {
  date: string
  count: number
  path: string
  locations: string[]
  cameras: string[]
  tags: string[]
  rkeys: string[]
}

export type TimelineItem
  = | { kind: 'post', id: string, timestamp: string, post: PostSummary }
    | { kind: 'photo', id: string, timestamp: string, photos: TimelinePhotoGroup }
    | { kind: 'note', id: string, timestamp: string, note: NoteItem }

export interface TimelineResponse {
  items: TimelineItem[]
  total: number
}
