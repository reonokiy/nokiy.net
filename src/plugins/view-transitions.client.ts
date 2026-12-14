import type { NoteDetail } from '#shared/atproto'
import { consumeSkipNextViewTransition, extractDetailTransitionKey, resolveNavigationTransition, useViewTransitionTarget } from '~/logics/view-transition'

export default defineNuxtPlugin((nuxtApp) => {
  const router = useRouter()
  const { setTransitionTarget } = useViewTransitionTarget()

  let isPopstate = false
  let navId = 0
  let transitionOwnerNavId = 0

  function cleanup() {
    const root = document.documentElement
    root.classList.remove('vt-nav')
    delete root.dataset.vtDir
    setTransitionTarget(null)
  }

  function isInSameNoteThread(fromKey: string | null, toKey: string | null): boolean {
    if (!fromKey?.startsWith('note:') || !toKey?.startsWith('note:') || fromKey === toKey)
      return false
    const fromRkey = fromKey.slice('note:'.length)
    const toRkey = toKey.slice('note:'.length)
    const fromDetail = nuxtApp.payload.data[`note:${fromRkey}`] as NoteDetail | undefined
    if (fromDetail && Array.isArray(fromDetail.ancestors)) {
      if (fromDetail.ancestors.some(item => item.rkey === toRkey) || fromDetail.replies?.some(item => item.rkey === toRkey))
        return true
    }
    const toDetail = nuxtApp.payload.data[`note:${toRkey}`] as NoteDetail | undefined
    if (toDetail && Array.isArray(toDetail.ancestors)) {
      if (toDetail.ancestors.some(item => item.rkey === fromRkey) || toDetail.replies?.some(item => item.rkey === fromRkey))
        return true
    }
    return false
  }

  onNuxtReady(() => {
    const connection = (navigator as Navigator & {
      connection?: { saveData?: boolean }
    }).connection
    if (connection?.saveData)
      return

    const currentPath = router.currentRoute.value.path
    const routeTargets = currentPath.startsWith('/admin')
      ? ['/admin/photos', '/admin/photos/upload', '/admin/photos/_']
      : ['/', '/posts', '/notes', '/photos', '/posts/_', '/notes/_', '/photos/_']

    const preloadCoreRoutes = () => {
      for (const path of routeTargets) {
        if (path === currentPath)
          continue
        void preloadRouteComponents(path, router).catch(() => {})
      }
    }

    if (typeof window.requestIdleCallback === 'function')
      window.requestIdleCallback(preloadCoreRoutes, { timeout: 1500 })
    else
      window.setTimeout(preloadCoreRoutes, 200)
  })

  window.addEventListener('popstate', (event) => {
    isPopstate = true
    if ((event as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition)
      cleanup()
  })

  router.beforeEach(async (to, from) => {
    const wasPopstate = isPopstate
    isPopstate = false
    const root = document.documentElement

    if (to.path !== from.path)
      root.classList.add('no-sliding')

    if (consumeSkipNextViewTransition()) {
      to.meta.viewTransition = false
      cleanup()
      return
    }

    // Switching focus between notes in the same thread should update smoothly in-place without flashing the whole page.
    const fromKey = extractDetailTransitionKey(from.path)
    const toKey = extractDetailTransitionKey(to.path)
    if (isInSameNoteThread(fromKey, toKey)) {
      to.meta.viewTransition = false
      cleanup()
      return
    }

    if (to.meta.viewTransition === false)
      delete to.meta.viewTransition

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (to.path === from.path || !document.startViewTransition || reducedMotion)
      return

    navId += 1
    const galleryPayload = nuxtApp.payload.data['photos-gallery'] as { items?: Array<{ rkey?: string }> } | undefined
    const photoOrder = Array.isArray(galleryPayload?.items)
      ? galleryPayload.items.map(item => item.rkey).filter((r): r is string => Boolean(r))
      : undefined
    const { dir, targetKey } = resolveNavigationTransition(from.path, to.path, wasPopstate, photoOrder)
    root.classList.add('vt-nav')
    root.dataset.vtDir = dir
    setTransitionTarget(targetKey)

    if (targetKey)
      await nextTick()
  })

  nuxtApp.hook('page:view-transition:start', (transition) => {
    const ownerId = navId
    transitionOwnerNavId = ownerId
    transition.finished.catch(() => {}).finally(() => {
      if (navId === ownerId)
        cleanup()
    })
  })

  nuxtApp.hook('page:finish', () => {
    isPopstate = false
    if (transitionOwnerNavId !== navId)
      cleanup()
  })

  router.onError(() => {
    isPopstate = false
    cleanup()
  })
})
