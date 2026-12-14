import type { CSSProperties } from 'vue'
import { normalizeSlug } from '#shared/atproto'

export type ViewTransitionDirection = 'forward' | 'back' | 'tab-left' | 'tab-right'

export type HeroTransitionName = 'vt-photo'

const SECTION_ORDER: Record<string, number> = {
  '/': 0,
  '/posts': 1,
  '/notes': 2,
  '/photos': 3,
}

const ADMIN_SECTION_ORDER: Record<string, number> = {
  '/admin/photos': 0,
  '/admin/photos/upload': 1,
}

const activeTransitionKey = ref<string | null>(null)
let skipNextTransition = false

export function skipNextViewTransitionOnce() {
  skipNextTransition = true
}

export function consumeSkipNextViewTransition(): boolean {
  const value = skipNextTransition
  skipNextTransition = false
  return value
}

function normalizeRoutePath(path: string): string {
  const clean = path.split('#')[0]?.split('?')[0] || '/'
  return clean.replace(/\/+$/, '') || '/'
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  }
  catch {
    return value
  }
}

export function extractDetailTransitionKey(path: string): string | null {
  const normalized = normalizeRoutePath(path)
  if (normalized.startsWith('/admin/photos/') && normalized.length > '/admin/photos/'.length) {
    const segment = safeDecode(normalized.slice('/admin/photos/'.length))
    return segment && segment !== 'upload' ? `admin-photo:${segment}` : null
  }
  if (normalized.startsWith('/photos/') && normalized.length > '/photos/'.length)
    return `photo:${safeDecode(normalized.slice('/photos/'.length))}`
  if (normalized.startsWith('/notes/') && normalized.length > '/notes/'.length)
    return `note:${safeDecode(normalized.slice('/notes/'.length))}`
  if (normalized.startsWith('/posts/') && normalized.length > '/posts/'.length) {
    const slug = normalizeSlug(safeDecode(normalized.slice('/posts/'.length)))
    return slug ? `post:${slug}` : null
  }
  return null
}

export function resolveNavigationTransition(
  fromPath: string,
  toPath: string,
  isPopstateBack = false,
  photoOrder?: readonly string[],
): { dir: ViewTransitionDirection, targetKey: string | null } {
  const fromNorm = normalizeRoutePath(fromPath)
  const toNorm = normalizeRoutePath(toPath)

  const fromOrder = SECTION_ORDER[fromNorm]
  const toOrder = SECTION_ORDER[toNorm]

  if (fromOrder !== undefined && toOrder !== undefined) {
    return {
      dir: toOrder >= fromOrder ? 'tab-right' : 'tab-left',
      targetKey: null,
    }
  }

  const fromAdmin = ADMIN_SECTION_ORDER[fromNorm]
  const toAdmin = ADMIN_SECTION_ORDER[toNorm]

  if (fromAdmin !== undefined && toAdmin !== undefined) {
    return {
      dir: toAdmin >= fromAdmin ? 'tab-right' : 'tab-left',
      targetKey: null,
    }
  }

  const fromDetail = extractDetailTransitionKey(fromNorm)
  const toDetail = extractDetailTransitionKey(toNorm)

  if (fromDetail?.startsWith('photo:') && toDetail?.startsWith('photo:') && fromDetail !== toDetail) {
    const fromRkey = fromDetail.slice('photo:'.length).toLowerCase()
    const toRkey = toDetail.slice('photo:'.length).toLowerCase()
    if (photoOrder?.length) {
      const fromIdx = photoOrder.findIndex(item => item.toLowerCase() === fromRkey)
      const toIdx = photoOrder.findIndex(item => item.toLowerCase() === toRkey)
      if (fromIdx >= 0 && toIdx >= 0) {
        return {
          dir: toIdx < fromIdx ? 'tab-left' : 'tab-right',
          targetKey: null,
        }
      }
    }
    return {
      dir: isPopstateBack ? 'tab-left' : 'tab-right',
      targetKey: null,
    }
  }

  if (fromAdmin !== undefined && toDetail?.startsWith('admin-photo:')) {
    return {
      dir: 'forward',
      targetKey: fromNorm === '/admin/photos' ? toDetail : null,
    }
  }

  if (fromDetail?.startsWith('admin-photo:') && toAdmin !== undefined) {
    if (toNorm === '/admin/photos') {
      return {
        dir: 'back',
        targetKey: fromDetail,
      }
    }
    return {
      dir: 'tab-right',
      targetKey: null,
    }
  }

  if (fromOrder !== undefined && toDetail) {
    // Only morph identical photo-to-photo elements; text/note layouts differ too much and cause ghosting.
    const canMorphPhoto = fromNorm === '/photos' && toDetail.startsWith('photo:')
    return {
      dir: 'forward',
      targetKey: canMorphPhoto ? toDetail : null,
    }
  }

  if (fromDetail && toOrder !== undefined) {
    const canMorphPhoto = toNorm === '/photos' && fromDetail.startsWith('photo:')
    return {
      dir: 'back',
      targetKey: canMorphPhoto ? fromDetail : null,
    }
  }

  return {
    dir: isPopstateBack ? 'back' : 'forward',
    targetKey: null,
  }
}

export function useViewTransitionTarget() {
  function setTransitionTarget(key: string | null) {
    activeTransitionKey.value = key
  }

  function heroStyle(key: string, name: HeroTransitionName): CSSProperties | undefined {
    if (activeTransitionKey.value !== key)
      return undefined
    return { viewTransitionName: name }
  }

  return {
    activeTransitionKey: readonly(activeTransitionKey),
    setTransitionTarget,
    heroStyle,
  }
}
