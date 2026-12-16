import type { NoteDetail, PhotoItem } from '#shared/atproto'
import type { RectLike } from '~/logics/lightbox-flip'
import type { PersistentNavKind, ViewTransitionDirection } from '~/logics/view-transition'
import { findCachedNoteDetail, prefetchCoreTabData, shouldSkipPrefetch } from '~/logics/cache'
import { emitArtDotsImpulse, resolveSpringEasing } from '~/logics/motion'
import {
  applyPendingScrollTarget,
  beginExclusiveTransition,
  canUseViewTransitions,
  consumeHintedNavigationDirection,
  consumePendingTransitionScroll,
  consumeSkipNextViewTransition,
  consumeSkipNextViewTransitionHero,
  extractDetailTransitionKey,
  isPairInActiveNoteThread,
  resolveNavigationTransition,
  setNavTransitionActive,
  setPendingTransitionScrollActive,
  startTypedViewTransition,
  useViewTransitionTarget,
} from '~/logics/view-transition'

interface PendingNavState {
  id: number
  pathChanged: boolean
  queryChanged: boolean
  dir: ViewTransitionDirection
  targetKey: string | null
  oldHeroRect: RectLike | null
  oldHeroDecoded: boolean
  pinHeader: boolean
  persistentNav: PersistentNavKind
}

function getViewportRect(el: Element): RectLike | null {
  const rect = el.getBoundingClientRect()
  if (rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight) {
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    }
  }
  return null
}

function hasDecodedImage(el: HTMLElement): boolean {
  const imgs = el.tagName === 'IMG' ? [el as HTMLImageElement] : Array.from(el.querySelectorAll('img'))
  return imgs.some(img => img.complete && img.naturalWidth > 0)
}

function canUseGpuPhotoTransform(oldRect: RectLike | null, newRect: RectLike | null): boolean {
  if (!oldRect || !newRect || oldRect.width <= 0 || oldRect.height <= 0 || newRect.width <= 0 || newRect.height <= 0)
    return false
  const oldRatio = oldRect.width / oldRect.height
  const newRatio = newRect.width / newRect.height
  return Math.abs(oldRatio - newRatio) / Math.max(oldRatio, newRatio) < 0.04
}

function findHeroElement(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-vt-hero="vt-photo"]')
}

function waitForHeroElementImage(el: HTMLElement, timeoutMs = 80): Promise<void> {
  const img = el.tagName === 'IMG' ? el as HTMLImageElement : el.querySelector('img')
  if (!img)
    return Promise.resolve()
  if (img.complete && img.naturalWidth > 0)
    return Promise.resolve()

  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      if (settled)
        return
      settled = true
      if (timer)
        clearTimeout(timer)
      img.removeEventListener('load', finish)
      img.removeEventListener('error', finish)
      resolve()
    }
    timer = setTimeout(finish, timeoutMs)
    img.addEventListener('load', finish, { once: true })
    img.addEventListener('error', finish, { once: true })
  })
}

export default defineNuxtPlugin((nuxtApp) => {
  const router = useRouter()
  const { setTransitionTarget } = useViewTransitionTarget()

  let isPopstate = false
  let hasUAVisualTransition = false
  let navId = 0
  let activeNavId = 0
  let activeNavDir: ViewTransitionDirection | null = null
  let pendingNav: PendingNavState | null = null
  let activeTransition: ViewTransition | null = null
  let activeTargetKey: string | null = null
  let activeOldHeroRect: RectLike | null = null
  let activeOldHeroDecoded = false
  let activeNewHeroRect: RectLike | null = null
  let activePhotoAnim: Animation | null = null
  let finishTransition: (() => void) | null = null
  let abortTransition: ((reason?: unknown) => void) | null = null
  let pendingQueryFinish: (() => void) | null = null
  let releaseScope: (() => void) | null = null

  function cleanupRootClasses() {
    const root = document.documentElement
    root.classList.remove('vt-nav')
    delete root.dataset.vtDir
    delete root.dataset.vtPinHeader
    delete root.dataset.vtPinNav
    delete root.dataset.vtPhotoGpu
    setNavTransitionActive(false)
    setTransitionTarget(null)
    activeTargetKey = null
    activeNavDir = null
    activeOldHeroRect = null
    activeOldHeroDecoded = false
    activeNewHeroRect = null
    try {
      activePhotoAnim?.cancel()
    }
    catch {}
    activePhotoAnim = null
  }

  function resetLifecycle() {
    setPendingTransitionScrollActive(false)
    pendingNav = null
    activeTransition = null
    finishTransition = null
    abortTransition = null
    pendingQueryFinish = null
    const release = releaseScope
    releaseScope = null
    release?.()
  }

  function cleanup() {
    cleanupRootClasses()
    resetLifecycle()
  }

  function abortActiveTransition() {
    const current = activeTransition
    const abort = abortTransition
    activeTransition = null
    finishTransition = null
    abortTransition = null
    pendingQueryFinish = null
    setPendingTransitionScrollActive(false)
    consumePendingTransitionScroll()
    try {
      abort?.()
    }
    catch {}
    try {
      current?.skipTransition()
    }
    catch {}
  }

  function isInSameNoteThread(fromPath: string, toPath: string): boolean {
    const fromKey = extractDetailTransitionKey(fromPath)
    const toKey = extractDetailTransitionKey(toPath)
    if (!fromKey?.startsWith('note:') || !toKey?.startsWith('note:') || fromKey === toKey)
      return false

    const fromRkey = fromKey.slice('note:'.length)
    const toRkey = toKey.slice('note:'.length)

    if (isPairInActiveNoteThread(fromRkey, toRkey))
      return true

    const fromDetail = (nuxtApp.payload.data[`note:${fromRkey}`] as NoteDetail | undefined)
      ?? findCachedNoteDetail(fromRkey, nuxtApp)?.detail
    if (fromDetail && Array.isArray(fromDetail.ancestors)) {
      if (fromDetail.ancestors.some(item => item.rkey === toRkey) || fromDetail.replies?.some(item => item.rkey === toRkey))
        return true
    }

    const toDetail = (nuxtApp.payload.data[`note:${toRkey}`] as NoteDetail | undefined)
      ?? findCachedNoteDetail(toRkey, nuxtApp)?.detail
    if (toDetail && Array.isArray(toDetail.ancestors)) {
      if (toDetail.ancestors.some(item => item.rkey === fromRkey) || toDetail.replies?.some(item => item.rkey === fromRkey))
        return true
    }

    return false
  }

  onNuxtReady(() => {
    if (shouldSkipPrefetch())
      return

    const currentPath = router.currentRoute.value.path
    const routeTargets = currentPath.startsWith('/admin')
      ? ['/admin/photos', '/admin/photos/upload', '/admin/photos/_']
      : ['/', '/posts', '/notes', '/photos', '/posts/_', '/notes/_', '/photos/_']

    const scheduleCoreDataPrefetch = () => {
      if (currentPath.startsWith('/admin') || currentPath.startsWith('/oauth'))
        return
      const startPrefetch = () => {
        void prefetchCoreTabData(nuxtApp, router.currentRoute.value.path)
      }
      window.setTimeout(() => {
        if (typeof window.requestIdleCallback === 'function')
          window.requestIdleCallback(startPrefetch, { timeout: 2500 })
        else
          startPrefetch()
      }, 400)
    }

    const preloadCoreRoutes = () => {
      for (const path of routeTargets) {
        if (path === currentPath)
          continue
        void preloadRouteComponents(path, router).catch(() => {})
      }
      scheduleCoreDataPrefetch()
    }

    if (typeof window.requestIdleCallback === 'function')
      window.requestIdleCallback(preloadCoreRoutes, { timeout: 1500 })
    else
      window.setTimeout(preloadCoreRoutes, 200)
  })

  window.addEventListener('popstate', (event) => {
    isPopstate = true
    const uaVisual = Boolean((event as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition)
    hasUAVisualTransition = uaVisual
    if (uaVisual) {
      abortActiveTransition()
      cleanup()
    }
  })

  router.beforeEach(async (to, from) => {
    const wasPopstate = isPopstate
    const wasUAVisual = hasUAVisualTransition
    isPopstate = false
    hasUAVisualTransition = false

    const skipAll = consumeSkipNextViewTransition()
    const skipHero = consumeSkipNextViewTransitionHero()
    const hintedDir = consumeHintedNavigationDirection()

    if (from.matched.length === 0)
      return

    const root = document.documentElement
    const pathChanged = to.path !== from.path
    const queryChanged = !pathChanged && to.fullPath.split('#')[0] !== from.fullPath.split('#')[0]

    if (pathChanged)
      root.classList.add('no-sliding')

    // Respect Safari swipe-back / UA visual transitions and explicit skip flags without touching transition DOM state.
    if (skipAll || wasUAVisual || (!pathChanged && !queryChanged)) {
      pendingNav = null
      abortActiveTransition()
      cleanup()
      return
    }

    // Switching focus between notes in the same thread updates smoothly in-place without flashing the page.
    if (pathChanged && isInSameNoteThread(from.path, to.path)) {
      pendingNav = null
      abortActiveTransition()
      cleanup()
      return
    }

    if (!canUseViewTransitions()) {
      pendingNav = null
      return
    }

    const galleryPayload = nuxtApp.payload.data['photos-gallery'] as { items?: PhotoItem[] } | undefined
    const photoOrder = Array.isArray(galleryPayload?.items)
      ? galleryPayload.items.map(item => ({ rkey: item.rkey, slug: item.slug }))
      : undefined

    const resolved = resolveNavigationTransition(from.path, to.path, wasPopstate, photoOrder, {
      queryChanged,
      hintedDir,
    })

    let targetKey = skipHero ? null : resolved.targetKey
    const atTop = window.scrollY <= 2
    const pinHeader = atTop && !wasPopstate
    const persistentNav = atTop && !wasPopstate ? resolved.persistentNav : null

    // Replace any previously active transition cleanly before applying new root attributes.
    abortActiveTransition()
    cleanupRootClasses()

    navId += 1
    const currentId = navId
    releaseScope = beginExclusiveTransition('nav', () => {
      abortActiveTransition()
      cleanupRootClasses()
      pendingNav = null
    })

    root.classList.add('vt-nav')
    root.dataset.vtDir = resolved.dir
    if (pinHeader)
      root.dataset.vtPinHeader = '1'
    if (persistentNav)
      root.dataset.vtPinNav = persistentNav

    let oldHeroRect: RectLike | null = null
    let oldHeroDecoded = false
    setTransitionTarget(targetKey)
    if (targetKey) {
      await nextTick()
      const oldHero = findHeroElement()
      oldHeroRect = oldHero ? getViewportRect(oldHero) : null
      oldHeroDecoded = Boolean(oldHero && hasDecodedImage(oldHero))
      if (oldHero && !oldHeroRect) {
        targetKey = null
        setTransitionTarget(null)
        await nextTick()
      }
    }

    // Guard against a newer navigation superseding this one during nextTick.
    if (navId !== currentId)
      return

    pendingNav = {
      id: currentId,
      pathChanged,
      queryChanged,
      dir: resolved.dir,
      targetKey,
      oldHeroRect,
      oldHeroDecoded,
      pinHeader,
      persistentNav,
    }
  })

  router.beforeResolve(async (to) => {
    const nav = pendingNav
    pendingNav = null
    if (!nav || to.matched.length === 0 || !canUseViewTransitions())
      return

    finishTransition?.()
    setPendingTransitionScrollActive(nav.pathChanged)

    const updateDone = new Promise<void>((resolve, reject) => {
      finishTransition = () => {
        finishTransition = null
        abortTransition = null
        resolve()
      }
      abortTransition = (reason) => {
        finishTransition = null
        abortTransition = null
        reject(reason)
      }
    })

    let changeRoute!: () => void
    const readyToCommit = new Promise<void>((resolve) => {
      changeRoute = resolve
    })

    const update = () => {
      changeRoute()
      return updateDone
    }

    let transition: ViewTransition
    try {
      transition = startTypedViewTransition(update, ['nav', `nav-${nav.dir}`])
    }
    catch {
      setPendingTransitionScrollActive(false)
      cleanup()
      return
    }

    activeTransition = transition
    activeNavId = nav.id
    activeNavDir = nav.dir
    activeTargetKey = nav.targetKey
    activeOldHeroRect = nav.oldHeroRect
    activeOldHeroDecoded = nav.oldHeroDecoded
    activeNewHeroRect = null
    setNavTransitionActive(true)

    if (nav.queryChanged) {
      const done = finishTransition
      pendingQueryFinish = () => {
        pendingQueryFinish = null
        done?.()
      }
    }

    transition.ready.then(() => {
      if (activeNavId !== nav.id)
        return
      const oldRect = activeOldHeroRect
      const newRect = activeNewHeroRect
      const gpuMode = document.documentElement.dataset.vtPhotoGpu
      if ((gpuMode === 'new' || gpuMode === 'old') && oldRect && newRect) {
        const sx = oldRect.width / newRect.width
        const sy = oldRect.height / newRect.height
        try {
          activePhotoAnim = document.documentElement.animate(
            [
              { transform: `translate3d(${oldRect.left.toFixed(2)}px, ${oldRect.top.toFixed(2)}px, 0) scale(${sx.toFixed(5)}, ${sy.toFixed(5)})` },
              { transform: `translate3d(${newRect.left.toFixed(2)}px, ${newRect.top.toFixed(2)}px, 0) scale(1, 1)` },
            ],
            {
              duration: 320,
              easing: resolveSpringEasing('settle'),
              pseudoElement: '::view-transition-group(vt-photo)',
            },
          )
        }
        catch {}
      }
    }).catch(() => {})
    transition.finished.catch(() => {}).finally(() => {
      if (activeNavId === nav.id && navId === nav.id) {
        const dir = activeNavDir
        cleanup()
        if (dir === 'tab-right' || dir === 'forward')
          emitArtDotsImpulse({ windX: -22 })
        else if (dir === 'tab-left' || dir === 'back')
          emitArtDotsImpulse({ windX: 22 })
      }
    })

    await nuxtApp.callHook('page:view-transition:start', transition)
    return readyToCommit
  })

  router.afterEach((_to, _from, failure) => {
    if (failure) {
      pendingNav = null
      abortActiveTransition()
      cleanup()
      return
    }

    if (pendingQueryFinish) {
      const finish = pendingQueryFinish
      pendingQueryFinish = null
      void nextTick().then(() => nextTick()).then(() => {
        finish()
      })
    }
  })

  nuxtApp.hook('page:finish', async () => {
    isPopstate = false
    hasUAVisualTransition = false

    const finish = finishTransition
    if (finish) {
      const pendingScroll = consumePendingTransitionScroll()
      setPendingTransitionScrollActive(false)
      if (pendingScroll)
        applyPendingScrollTarget(pendingScroll)

      await nextTick()

      if (activeTargetKey) {
        const newHero = findHeroElement()
        const newRect = newHero ? getViewportRect(newHero) : null
        if (newHero && !newRect) {
          setTransitionTarget(null)
          activeTargetKey = null
          await nextTick()
        }
        else if (newHero && newRect) {
          if (canUseGpuPhotoTransform(activeOldHeroRect, newRect)) {
            activeNewHeroRect = newRect
            if (hasDecodedImage(newHero))
              document.documentElement.dataset.vtPhotoGpu = 'new'
            else if (activeOldHeroDecoded)
              document.documentElement.dataset.vtPhotoGpu = 'old'
            else
              document.documentElement.dataset.vtPhotoGpu = 'new'
          }
          else if (activeNavDir === 'back') {
            await waitForHeroElementImage(newHero, 24)
          }
        }
      }

      finish()
      return
    }

    const pendingScroll = consumePendingTransitionScroll()
    setPendingTransitionScrollActive(false)
    if (pendingScroll)
      applyPendingScrollTarget(pendingScroll)

    if (activeNavId !== navId)
      cleanup()
  })

  router.onError(() => {
    isPopstate = false
    hasUAVisualTransition = false
    abortActiveTransition()
    cleanup()
  })

  nuxtApp.hook('app:error', () => {
    abortActiveTransition()
    cleanup()
  })

  nuxtApp.hook('vue:error', () => {
    abortActiveTransition()
    cleanup()
  })
})
