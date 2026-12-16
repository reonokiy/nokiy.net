import type { CSSProperties } from 'vue'
import { readonly, ref, shallowRef } from 'vue'
import { normalizeSlug } from '#shared/atproto'

export type ViewTransitionDirection = 'forward' | 'back' | 'tab-left' | 'tab-right' | 'filter'

export type HeroTransitionName = 'vt-photo'

export type PersistentNavKind = 'subnav' | 'admin' | null

export type ViewTransitionScope = 'nav' | 'theme' | 'viewer'

export interface PhotoOrderEntry {
  rkey?: string | null
  slug?: string | null
}

export interface PendingScrollTarget {
  left?: number
  top?: number
  el?: string
}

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
const navTransitionActive = shallowRef(false)
const activeNoteThreadRkeys = new Set<string>()

let skipNextTransition = false
let skipNextTransitionHero = false
let hintedDirection: ViewTransitionDirection | null = null

let activeScope: { scope: ViewTransitionScope, cancel?: () => void } | null = null
let pendingTransitionScrollActive = false
let pendingTransitionScrollTarget: PendingScrollTarget | null = null

export function setNavTransitionActive(active: boolean) {
  if (navTransitionActive.value !== active)
    navTransitionActive.value = active
}

export function useNavTransitionActive() {
  return readonly(navTransitionActive)
}

let cachedVtTypesSupport: boolean | null = null

export function canUseViewTransitions(): boolean {
  if (!import.meta.client || typeof document.startViewTransition !== 'function')
    return false
  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function supportsViewTransitionTypes(): boolean {
  if (cachedVtTypesSupport !== null)
    return cachedVtTypesSupport
  if (!import.meta.client || typeof CSS === 'undefined' || typeof CSS.supports !== 'function') {
    cachedVtTypesSupport = false
    return false
  }
  cachedVtTypesSupport = CSS.supports('selector(:active-view-transition-type(nav))')
  return cachedVtTypesSupport
}

export function startTypedViewTransition(
  update: () => void | Promise<void>,
  types: string[],
): ViewTransition {
  const doc = document as Document & {
    startViewTransition: (
      arg: (() => void | Promise<void>) | { update: () => void | Promise<void>, types?: string[] },
    ) => ViewTransition
  }
  if (types.length > 0 && supportsViewTransitionTypes()) {
    try {
      return doc.startViewTransition({ update, types })
    }
    catch {
      // Fall back to Level 1 callback signature if the engine rejects object options.
    }
  }
  return doc.startViewTransition(update)
}

export function beginExclusiveTransition(scope: ViewTransitionScope, cancel?: () => void): () => void {
  const prev = activeScope
  const token = { scope, cancel }
  activeScope = token
  if (prev && prev !== token) {
    try {
      prev.cancel?.()
    }
    catch {}
  }
  return () => {
    if (activeScope === token)
      activeScope = null
  }
}

export function skipNextViewTransitionOnce() {
  skipNextTransition = true
}

export function consumeSkipNextViewTransition(): boolean {
  const value = skipNextTransition
  skipNextTransition = false
  return value
}

export function skipNextViewTransitionHeroOnce() {
  skipNextTransitionHero = true
}

export function consumeSkipNextViewTransitionHero(): boolean {
  const value = skipNextTransitionHero
  skipNextTransitionHero = false
  return value
}

export function hintNextNavigationDirection(dir: ViewTransitionDirection) {
  hintedDirection = dir
}

export function consumeHintedNavigationDirection(): ViewTransitionDirection | null {
  const value = hintedDirection
  hintedDirection = null
  return value
}

export function setActiveNoteThreadRkeys(rkeys: Iterable<string>) {
  activeNoteThreadRkeys.clear()
  for (const rkey of rkeys) {
    if (rkey)
      activeNoteThreadRkeys.add(rkey)
  }
}

export function clearActiveNoteThreadRkeys() {
  activeNoteThreadRkeys.clear()
}

export function isPairInActiveNoteThread(fromRkey: string, toRkey: string): boolean {
  return Boolean(fromRkey && toRkey && activeNoteThreadRkeys.has(fromRkey) && activeNoteThreadRkeys.has(toRkey))
}

export function setPendingTransitionScrollActive(active: boolean) {
  pendingTransitionScrollActive = active
  if (!active)
    pendingTransitionScrollTarget = null
}

export function isPendingTransitionScrollActive(): boolean {
  return pendingTransitionScrollActive
}

export function registerPendingTransitionScroll(target: PendingScrollTarget | null) {
  pendingTransitionScrollTarget = target
}

export function consumePendingTransitionScroll(): PendingScrollTarget | null {
  const target = pendingTransitionScrollTarget
  pendingTransitionScrollTarget = null
  return target
}

export function applyPendingScrollTarget(target: PendingScrollTarget | null) {
  if (!import.meta.client || !target)
    return

  if (target.el) {
    const id = target.el.startsWith('#') ? target.el.slice(1) : target.el
    const elem = document.getElementById(id)
    if (elem) {
      const rect = elem.getBoundingClientRect()
      const top = Math.max(0, window.scrollY + rect.top - (target.top ?? 0))
      window.scrollTo({ left: 0, top, behavior: 'instant' as ScrollBehavior })
      return
    }
  }

  window.scrollTo({
    left: target.left ?? 0,
    top: target.top ?? 0,
    behavior: 'instant' as ScrollBehavior,
  })
}

export function normalizeRoutePath(path: string): string {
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

export function isSectionTabPath(path: string): boolean {
  return normalizeRoutePath(path) in SECTION_ORDER
}

export function isAdminPhotoPath(path: string): boolean {
  const norm = normalizeRoutePath(path)
  return norm === '/admin/photos' || norm.startsWith('/admin/photos/')
}

export function isAdminPath(path: string): boolean {
  const norm = normalizeRoutePath(path)
  return norm === '/admin' || norm.startsWith('/admin/')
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

function resolvePersistentNav(fromNorm: string, toNorm: string): PersistentNavKind {
  if (fromNorm in SECTION_ORDER && toNorm in SECTION_ORDER)
    return 'subnav'
  if (isAdminPhotoPath(fromNorm) && isAdminPhotoPath(toNorm))
    return 'admin'
  return null
}

function matchesPhotoOrderEntry(entry: string | PhotoOrderEntry, segmentLower: string): boolean {
  if (typeof entry === 'string')
    return entry.toLowerCase() === segmentLower
  return Boolean(
    (entry.rkey && entry.rkey.toLowerCase() === segmentLower)
    || (entry.slug && entry.slug.toLowerCase() === segmentLower),
  )
}

export function resolveNavigationTransition(
  fromPath: string,
  toPath: string,
  isPopstateBack = false,
  photoOrder?: ReadonlyArray<string | PhotoOrderEntry>,
  options: {
    queryChanged?: boolean
    hintedDir?: ViewTransitionDirection | null
  } = {},
): { dir: ViewTransitionDirection, targetKey: string | null, persistentNav: PersistentNavKind } {
  const fromNorm = normalizeRoutePath(fromPath)
  const toNorm = normalizeRoutePath(toPath)
  const persistentNav = resolvePersistentNav(fromNorm, toNorm)

  if (fromNorm === toNorm && options.queryChanged) {
    return {
      dir: 'filter',
      targetKey: null,
      persistentNav,
    }
  }

  const fromOrder = SECTION_ORDER[fromNorm]
  const toOrder = SECTION_ORDER[toNorm]

  if (fromOrder !== undefined && toOrder !== undefined) {
    return {
      dir: toOrder >= fromOrder ? 'tab-right' : 'tab-left',
      targetKey: null,
      persistentNav,
    }
  }

  const fromAdmin = ADMIN_SECTION_ORDER[fromNorm]
  const toAdmin = ADMIN_SECTION_ORDER[toNorm]

  if (fromAdmin !== undefined && toAdmin !== undefined) {
    return {
      dir: toAdmin >= fromAdmin ? 'tab-right' : 'tab-left',
      targetKey: null,
      persistentNav,
    }
  }

  const fromDetail = extractDetailTransitionKey(fromNorm)
  const toDetail = extractDetailTransitionKey(toNorm)

  if (fromDetail?.startsWith('photo:') && toDetail?.startsWith('photo:') && fromDetail !== toDetail) {
    if (options.hintedDir === 'tab-left' || options.hintedDir === 'tab-right') {
      return {
        dir: options.hintedDir,
        targetKey: null,
        persistentNav: null,
      }
    }

    const fromSeg = fromDetail.slice('photo:'.length).toLowerCase()
    const toSeg = toDetail.slice('photo:'.length).toLowerCase()
    if (photoOrder?.length) {
      const fromIdx = photoOrder.findIndex(item => matchesPhotoOrderEntry(item, fromSeg))
      const toIdx = photoOrder.findIndex(item => matchesPhotoOrderEntry(item, toSeg))
      if (fromIdx >= 0 && toIdx >= 0) {
        return {
          dir: toIdx < fromIdx ? 'tab-left' : 'tab-right',
          targetKey: null,
          persistentNav: null,
        }
      }
    }
    return {
      dir: isPopstateBack ? 'tab-left' : 'tab-right',
      targetKey: null,
      persistentNav: null,
    }
  }

  if (fromDetail?.startsWith('admin-photo:') && toDetail?.startsWith('admin-photo:') && fromDetail !== toDetail) {
    return {
      dir: isPopstateBack ? 'tab-left' : 'tab-right',
      targetKey: null,
      persistentNav,
    }
  }

  if (fromAdmin !== undefined && toDetail?.startsWith('admin-photo:')) {
    if (fromNorm === '/admin/photos') {
      return {
        dir: 'forward',
        targetKey: toDetail,
        persistentNav,
      }
    }
    return {
      dir: 'tab-left',
      targetKey: null,
      persistentNav,
    }
  }

  if (fromDetail?.startsWith('admin-photo:') && toAdmin !== undefined) {
    if (toNorm === '/admin/photos') {
      return {
        dir: 'back',
        targetKey: fromDetail,
        persistentNav,
      }
    }
    return {
      dir: 'tab-right',
      targetKey: null,
      persistentNav,
    }
  }

  if (fromOrder !== undefined && toDetail) {
    // Only morph identical photo-to-photo elements; text/note layouts differ too much and cause ghosting.
    const canMorphPhoto = fromNorm === '/photos' && toDetail.startsWith('photo:')
    return {
      dir: 'forward',
      targetKey: canMorphPhoto ? toDetail : null,
      persistentNav: null,
    }
  }

  if (fromDetail && toOrder !== undefined) {
    const canMorphPhoto = toNorm === '/photos' && fromDetail.startsWith('photo:')
    return {
      dir: 'back',
      targetKey: canMorphPhoto ? fromDetail : null,
      persistentNav: null,
    }
  }

  // Exiting admin or standalone/error/content pages back to a top-level public section reads as back navigation.
  if (isAdminPath(fromNorm) && toOrder !== undefined) {
    return {
      dir: 'back',
      targetKey: null,
      persistentNav: null,
    }
  }

  if (fromOrder !== undefined && isAdminPath(toNorm)) {
    return {
      dir: 'forward',
      targetKey: null,
      persistentNav: null,
    }
  }

  if (fromOrder === undefined && !isAdminPath(fromNorm) && !fromDetail && toOrder !== undefined) {
    return {
      dir: 'back',
      targetKey: null,
      persistentNav: null,
    }
  }

  return {
    dir: isPopstateBack ? 'back' : 'forward',
    targetKey: null,
    persistentNav,
  }
}

export function matchesPhotoTransitionKey(
  activeKey: string | null,
  prefix: 'photo' | 'admin-photo',
  photo: { rkey?: string | null, slug?: string | null },
): boolean {
  if (!activeKey)
    return false
  const expectedPrefix = `${prefix}:`
  if (!activeKey.startsWith(expectedPrefix))
    return false
  const segment = activeKey.slice(expectedPrefix.length).toLowerCase()
  if (!segment)
    return false
  return Boolean(
    (photo.rkey && photo.rkey.toLowerCase() === segment)
    || (photo.slug && photo.slug.toLowerCase() === segment),
  )
}

export function useViewTransitionTarget() {
  function setTransitionTarget(key: string | null) {
    activeTransitionKey.value = key
  }

  function heroStyle(key: string, name: HeroTransitionName): CSSProperties | undefined {
    if (!activeTransitionKey.value || activeTransitionKey.value.toLowerCase() !== key.toLowerCase())
      return undefined
    return { viewTransitionName: name }
  }

  function isPhotoTarget(
    prefix: 'photo' | 'admin-photo',
    photo: { rkey?: string | null, slug?: string | null },
  ): boolean {
    return matchesPhotoTransitionKey(activeTransitionKey.value, prefix, photo)
  }

  function photoHeroStyle(
    prefix: 'photo' | 'admin-photo',
    photo: { rkey?: string | null, slug?: string | null },
    name: HeroTransitionName = 'vt-photo',
  ): CSSProperties | undefined {
    if (!isPhotoTarget(prefix, photo))
      return undefined
    return { viewTransitionName: name }
  }

  return {
    activeTransitionKey: readonly(activeTransitionKey),
    setTransitionTarget,
    heroStyle,
    isPhotoTarget,
    photoHeroStyle,
  }
}
