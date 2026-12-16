import type { Ref } from 'vue'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import { defineStore, storeToRefs } from 'pinia'
import { beginExclusiveTransition, canUseViewTransitions, startTypedViewTransition } from '~/logics/view-transition'

dayjs.extend(utc)

const usePreferencesStore = defineStore('preferences', () => {
  const isDark = useDark({ storageKey: 'vueuse-color-scheme' })
  const galleryView = useLocalStorage<'cover' | 'contain'>('nokiy-gallery-view', 'cover', { initOnMounted: true })
  return { isDark, galleryView }
})

export function usePreferences() {
  const preferences = storeToRefs(usePreferencesStore())
  return {
    ...preferences,
    toggleDark: (event: MouseEvent) => toggleDark(event, preferences.isDark),
  }
}

let themeTransitionSeq = 0
let activeThemeTransition: ViewTransition | null = null
let releaseThemeScope: (() => void) | null = null

function cleanupThemeTransition(seq?: number) {
  if (seq !== undefined && seq !== themeTransitionSeq)
    return
  activeThemeTransition = null
  const release = releaseThemeScope
  releaseThemeScope = null
  release?.()
  if (import.meta.client)
    document.documentElement.classList.remove('theme-transition')
}

function resolveClickOrigin(event: MouseEvent): { x: number, y: number } {
  if (event.clientX !== 0 || event.clientY !== 0)
    return { x: event.clientX, y: event.clientY }

  const target = event.currentTarget instanceof Element
    ? event.currentTarget
    : (event.target instanceof Element ? event.target : null)
  if (target) {
    const rect = target.getBoundingClientRect()
    if (rect.width > 0 || rect.height > 0)
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }

  return { x: window.innerWidth / 2, y: window.innerHeight / 2 }
}

/**
 * Credit to [@hooray](https://github.com/hooray)
 * @see https://github.com/vuejs/vitepress/pull/2347
 */
function toggleDark(event: MouseEvent, isDark: Ref<boolean>) {
  if (!canUseViewTransitions()) {
    isDark.value = !isDark.value
    return
  }

  const prev = activeThemeTransition
  if (prev) {
    try {
      prev.skipTransition()
    }
    catch {}
  }

  const seq = ++themeTransitionSeq
  const { x, y } = resolveClickOrigin(event)
  const viewportWidth = Math.max(
    window.innerWidth,
    document.documentElement.clientWidth,
    window.visualViewport?.width ?? 0,
  )
  // Cover iOS Safari's large viewport snapshot containing block behind expanded dynamic browser chrome.
  const viewportHeight = Math.max(
    window.innerHeight,
    document.documentElement.clientHeight,
    window.visualViewport?.height ?? 0,
    window.screen?.height ? Math.min(window.screen.height, window.innerHeight + 160) : window.innerHeight,
  )
  const endRadius = Math.hypot(
    Math.max(x, viewportWidth - x),
    Math.max(y, viewportHeight - y),
  )

  releaseThemeScope = beginExclusiveTransition('theme', () => {
    const current = activeThemeTransition
    activeThemeTransition = null
    try {
      current?.skipTransition()
    }
    catch {}
    document.documentElement.classList.remove('theme-transition')
  })

  document.documentElement.classList.add('theme-transition')

  let transition: ViewTransition
  try {
    transition = startTypedViewTransition(async () => {
      isDark.value = !isDark.value
      await nextTick()
    }, ['theme'])
  }
  catch {
    isDark.value = !isDark.value
    cleanupThemeTransition(seq)
    return
  }

  activeThemeTransition = transition

  transition.finished.catch(() => {}).finally(() => {
    cleanupThemeTransition(seq)
  })

  transition.ready
    .then(() => {
      if (seq !== themeTransitionSeq)
        return
      const clipPath = [
        `circle(0px at ${x}px ${y}px)`,
        `circle(${endRadius}px at ${x}px ${y}px)`,
      ]
      document.documentElement.animate(
        {
          clipPath: isDark.value
            ? [...clipPath].reverse()
            : clipPath,
        },
        {
          duration: 340,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'forwards',
          pseudoElement: isDark.value
            ? '::view-transition-old(root)'
            : '::view-transition-new(root)',
        },
      )
    })
    .catch(() => {})
}

export function formatDate(d: string | Date, onlyDate = true) {
  const date = dayjs.utc(d)
  if (onlyDate || date.year() === dayjs.utc().year())
    return date.format('MMM D')
  return date.format('MMM D, YYYY')
}
