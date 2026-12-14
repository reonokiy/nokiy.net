import { consumeSkipNextViewTransition, resolveNavigationTransition, useViewTransitionTarget } from '~/logics/view-transition'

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
    delete root.dataset.vtAdminBoundary
    setTransitionTarget(null)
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

    if (consumeSkipNextViewTransition()) {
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
    const root = document.documentElement
    root.classList.add('no-sliding', 'vt-nav')
    root.dataset.vtDir = dir
    if (from.path.startsWith('/admin') !== to.path.startsWith('/admin'))
      root.dataset.vtAdminBoundary = '1'
    else
      delete root.dataset.vtAdminBoundary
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
