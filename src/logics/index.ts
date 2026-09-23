import type { Ref } from 'vue'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import { defineStore, storeToRefs } from 'pinia'

dayjs.extend(utc)

const usePreferencesStore = defineStore('preferences', () => {
  const isDark = useDark({ storageKey: 'vueuse-color-scheme' })
  const englishOnly = useLocalStorage('nokiy-english-only', false, { initOnMounted: true })
  const showHidden = useLocalStorage('nokiy-show-hidden', false, { initOnMounted: true })
  const galleryView = useLocalStorage<'cover' | 'contain'>('nokiy-gallery-view', 'cover', { initOnMounted: true })
  return { isDark, englishOnly, showHidden, galleryView }
})

export function usePreferences() {
  const preferences = storeToRefs(usePreferencesStore())
  return {
    ...preferences,
    toggleDark: (event: MouseEvent) => toggleDark(event, preferences.isDark),
  }
}

/**
 * Credit to [@hooray](https://github.com/hooray)
 * @see https://github.com/vuejs/vitepress/pull/2347
 */
function toggleDark(event: MouseEvent, isDark: Ref<boolean>) {
  // @ts-expect-error experimental API
  const isAppearanceTransition = document.startViewTransition
    && !window.matchMedia('(prefers-reduced-motion: reduce)').matches

  if (!isAppearanceTransition) {
    isDark.value = !isDark.value
    return
  }

  const x = event.clientX
  const y = event.clientY
  const endRadius = Math.hypot(
    Math.max(x, innerWidth - x),
    Math.max(y, innerHeight - y),
  )
  const transition = document.startViewTransition(async () => {
    isDark.value = !isDark.value
    await nextTick()
  })
  transition.ready
    .then(() => {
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
          duration: 400,
          easing: 'ease-out',
          fill: 'forwards',
          pseudoElement: isDark.value
            ? '::view-transition-old(root)'
            : '::view-transition-new(root)',
        },
      )
    })
}

export function formatDate(d: string | Date, onlyDate = true) {
  const date = dayjs.utc(d)
  if (onlyDate || date.year() === dayjs.utc().year())
    return date.format('MMM D')
  return date.format('MMM D, YYYY')
}
