import type { RouterConfig } from '@nuxt/schema'
import type { PendingScrollTarget } from '~/logics/view-transition'
import { isPendingTransitionScrollActive, registerPendingTransitionScroll } from '~/logics/view-transition'

function getHashElementScrollMarginTop(hash: string): number {
  const elem = document.getElementById(hash.slice(1))
  if (!elem)
    return 0
  return (Number.parseFloat(getComputedStyle(elem).scrollMarginTop) || 0)
    + (Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0)
}

function calculateTarget(
  to: { hash?: string },
  savedPosition: { left: number, top: number } | null,
): PendingScrollTarget {
  if (savedPosition)
    return { left: savedPosition.left, top: savedPosition.top }
  if (to.hash)
    return { el: to.hash, top: getHashElementScrollMarginTop(to.hash) }
  return { left: 0, top: 0 }
}

export default <RouterConfig>{
  scrollBehavior(to, from, savedPosition) {
    const nuxtApp = useNuxtApp()
    const router = useRouter()

    if (to.path.replace(/\/$/, '') === from.path.replace(/\/$/, '')) {
      if (from.hash && !to.hash)
        return savedPosition ?? { left: 0, top: 0 }
      if (to.hash) {
        return {
          el: to.hash,
          top: getHashElementScrollMarginTop(to.hash),
          behavior: 'auto',
        }
      }
      return false
    }

    if ((typeof to.meta.scrollToTop === 'function' ? to.meta.scrollToTop(to, from) : to.meta.scrollToTop) === false)
      return false

    const target = calculateTarget(to, savedPosition)

    if (from.matched.length === 0)
      return target

    // When a View Transition is in progress, defer scrolling to page:finish BEFORE the new snapshot is captured
    // so neither old nor new snapshots jump mid-transition on desktop or mobile Safari.
    if (isPendingTransitionScrollActive()) {
      registerPendingTransitionScroll(target)
      return false
    }

    return new Promise((resolve) => {
      const doScroll = () => {
        requestAnimationFrame(() => {
          if (router.currentRoute.value.fullPath !== to.fullPath) {
            resolve(false)
            return
          }
          resolve(target)
        })
      }

      nuxtApp.hooks.hookOnce('page:loading:end', () => {
        doScroll()
      })
    })
  },
}
