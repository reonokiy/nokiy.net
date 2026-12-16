<script setup lang="ts">
import type { PhotoItem } from '#shared/atproto'
import { getPhotoPlaceholderStyle, hasPhotoSourceLoaded } from './helpers'

const props = withDefaults(defineProps<{
  photos: PhotoItem[]
  currentIndex: number
  tone?: 'auto' | 'dark'
}>(), {
  tone: 'auto',
})

const emit = defineEmits<{
  select: [index: number]
}>()

const scrollContainerRef = ref<HTMLDivElement>()
const loadedRkeys = ref<Record<string, boolean>>({})
let resizeObserver: ResizeObserver | null = null
let scrollRafId: number | null = null

function markLoaded(rkey: string) {
  loadedRkeys.value[rkey] = true
}

function scheduleScrollToActiveThumbnail(instant = false) {
  if (!import.meta.client)
    return
  if (scrollRafId !== null)
    cancelAnimationFrame(scrollRafId)
  scrollRafId = requestAnimationFrame(() => {
    scrollRafId = null
    const container = scrollContainerRef.value
    if (!container)
      return
    const activeEl = container.children[props.currentIndex] as HTMLElement | undefined
    if (!activeEl)
      return

    const targetLeft = Math.max(0, activeEl.offsetLeft - container.clientWidth / 2 + activeEl.clientWidth / 2)
    if (instant) {
      container.scrollLeft = targetLeft
      return
    }
    container.scrollTo({
      left: targetLeft,
      behavior: 'smooth',
    })
  })
}

function onWheel(event: WheelEvent) {
  const container = scrollContainerRef.value
  if (!container)
    return
  event.preventDefault()
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
  container.scrollLeft += delta
}

watch(() => props.currentIndex, () => {
  scheduleScrollToActiveThumbnail(false)
})

watch(() => props.photos.length, () => {
  scheduleScrollToActiveThumbnail(true)
})

onMounted(() => {
  const container = scrollContainerRef.value
  if (!container)
    return

  container.addEventListener('wheel', onWheel, { passive: false })

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      scheduleScrollToActiveThumbnail(true)
    })
    resizeObserver.observe(container)
  }

  scheduleScrollToActiveThumbnail(true)
})

onUnmounted(() => {
  if (scrollRafId !== null) {
    cancelAnimationFrame(scrollRafId)
    scrollRafId = null
  }
  scrollContainerRef.value?.removeEventListener('wheel', onWheel)
  resizeObserver?.disconnect()
  resizeObserver = null
})
</script>

<template>
  <div
    class="filmstrip-container"
    :class="tone === 'dark' ? 'bg-[#050505] border-0 border-t border-solid border-white/10' : ''"
  >
    <div
      ref="scrollContainerRef"
      class="filmstrip-scroll relative overflow-x-auto flex items-center gap-2"
      :class="tone === 'dark' ? 'px-3 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:px-4' : 'py-1'"
    >
      <button
        v-for="(photo, idx) in photos"
        :key="photo.rkey"
        type="button"
        :aria-label="photo.caption || `Photo ${idx + 1}`"
        :aria-current="idx === currentIndex ? 'true' : undefined"
        class="filmstrip-thumb first:ml-auto last:mr-auto shrink-0 rounded-sm overflow-hidden relative transition-opacity duration-200 cursor-pointer border-0 p-0"
        :class="[
          tone === 'dark' ? 'w-10 h-10 sm:w-12 sm:h-12 bg-zinc-900' : 'w-10 h-10 sm:w-11 sm:h-11 bg-zinc-200/70 dark:bg-zinc-800/70',
          tone === 'dark'
            ? (idx === currentIndex ? 'ring-2 ring-white opacity-100' : 'ring-1 ring-white/20 opacity-50 hover:opacity-90')
            : (idx === currentIndex ? 'ring-2 ring-[var(--fg-deep)] opacity-100' : 'opacity-45 hover:opacity-85'),
        ]"
        @click="emit('select', idx)"
      >
        <div
          v-if="photo.placeholder && !loadedRkeys[photo.rkey] && !hasPhotoSourceLoaded(photo.url || photo.originalUrl, 400)"
          aria-hidden="true"
          class="absolute pointer-events-none"
          :style="getPhotoPlaceholderStyle(photo, { compact: true })"
        />
        <AdaptivePhoto
          v-if="photo.url || photo.originalUrl"
          :src="photo.url || photo.originalUrl"
          :blob-width="400"
          :lossless="false"
          :alt="photo.caption || photo.rkey"
          loading="lazy"
          decoding="async"
          img-class="photo-hdr-restrained no-preview absolute inset-0 w-full h-full object-cover m-0!"
          @load="markLoaded(photo.rkey)"
          @error="markLoaded(photo.rkey)"
        />
      </button>
    </div>
  </div>
</template>

<style scoped>
.filmstrip-thumb {
  content-visibility: auto;
  contain-intrinsic-size: 44px 44px;
}

.filmstrip-scroll {
  overscroll-behavior-x: contain;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.filmstrip-scroll::-webkit-scrollbar {
  display: none;
}
</style>
