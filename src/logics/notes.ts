export const NOTE_INTERACTIVE_SELECTOR = 'a, button, input, textarea, select, summary, video, audio, [role="button"], [role="link"]'

export interface NoteBodyClickContext {
  standalone?: boolean
  path?: string
  defaultPrevented: boolean
  button: number
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  isInteractiveTarget: boolean
  hasSelectedText: boolean
}

export type NoteBodyClickAction = 'none' | 'navigate' | 'open-tab'

export function resolveNoteBodyClickAction(ctx: NoteBodyClickContext): NoteBodyClickAction {
  if (ctx.standalone || !ctx.path || ctx.defaultPrevented || ctx.isInteractiveTarget)
    return 'none'

  if (ctx.button === 1)
    return 'open-tab'

  if (ctx.button !== 0 || ctx.hasSelectedText)
    return 'none'

  if (ctx.metaKey || ctx.ctrlKey)
    return 'open-tab'

  if (ctx.shiftKey || ctx.altKey)
    return 'none'

  return 'navigate'
}
