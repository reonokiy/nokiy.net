<script setup lang="ts">
import type { PhotoItem } from '#shared/atproto'
import type { LossyAdaptiveImageFormat } from './helpers'
import IconChat from '~icons/ri/chat-1-line'
import { getPhotoPath } from '#shared/atproto'
import { useImageFormatSupport } from '~/logics/image-support'
import { useViewTransitionTarget } from '~/logics/view-transition'
import {
  formatPhotoDate,
  getPhotoAspectStyle,
  getPhotoPlaceholderStyle,
  getPreferredPhotoUrl,
  hasPhotoSourceLoaded,
  isAdaptiveImagePath,
  prewarmPhotoUrl,
  resolveLossyImageFormat,
  shouldSkipPhotoPreload,
} from './helpers'

defineProps<{
  photos: PhotoItem[]
}>()

const { isPhotoTarget, photoHeroStyle } = useViewTransitionTarget()
const { supportsAvif, supportsWebp } = useImageFormatSupport()
const preferredLossyFormat = useState<LossyAdaptiveImageFormat | undefined>('adaptive-photo-lossy-format', () => undefined)
const loadedRkeys = ref<Record<string, boolean>>({})
const settledRkeys = ref<Record<string, boolean>>({})
const settleTimers = new Map<string, ReturnType<typeof setTimeout>>()

function markLoaded(rkey: string) {
  loadedRkeys.value[rkey] = true
  if (settledRkeys.value[rkey] || settleTimers.has(rkey))
    return
  if (!import.meta.client) {
    settledRkeys.value[rkey] = true
    return
  }
  settleTimers.set(rkey, setTimeout(() => {
    settleTimers.delete(rkey)
    settledRkeys.value[rkey] = true
  }, 220))
}

onUnmounted(() => {
  for (const timer of settleTimers.values())
    clearTimeout(timer)
  settleTimers.clear()
})

function prewarmPhotoHero(photo: PhotoItem) {
  if (!import.meta.client || shouldSkipPhotoPreload())
    return
  const rawSrc = photo.url || photo.originalUrl
  if (!rawSrc || !isAdaptiveImagePath(rawSrc))
    return
  const format = resolveLossyImageFormat({
    avif: supportsAvif.value,
    webp: supportsWebp.value,
  }) ?? preferredLossyFormat.value
  if (!format)
    return
  prewarmPhotoUrl(getPreferredPhotoUrl(rawSrc, { width: 1200, format }))
}
</script>

<template>
  <div class="photos block sm:columns-2 gap-4 max-w-prose mx-auto">
    <NuxtLink
      v-for="(photo, idx) in photos"
      :key="photo.rkey"
      :to="getPhotoPath(photo)"
      class="group block mb-4 break-inside-avoid relative isolate overflow-hidden rounded-sm bg-zinc-500/[0.06] no-underline! border-b-0! focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-500"
      :data-vt-hero="isPhotoTarget('photo', photo) ? 'vt-photo' : undefined"
      :style="[getPhotoAspectStyle(photo), photoHeroStyle('photo', photo, 'vt-photo')]"
      @pointerdown="prewarmPhotoHero(photo)"
      @pointerenter="prewarmPhotoHero(photo)"
      @focus="prewarmPhotoHero(photo)"
    >
      <div
        v-if="photo.placeholder && !settledRkeys[photo.rkey] && !hasPhotoSourceLoaded(photo.url || photo.originalUrl, 800)"
        aria-hidden="true"
        class="absolute z-0 pointer-events-none transition-opacity duration-200"
        :class="loadedRkeys[photo.rkey] ? 'opacity-0' : 'opacity-100'"
        :style="getPhotoPlaceholderStyle(photo)"
      />
      <AdaptivePhoto
        :src="photo.url || photo.originalUrl"
        :blob-width="800"
        :lossless="false"
        :alt="photo.caption || photo.rkey"
        :width="photo.width"
        :height="photo.height"
        :data-photo-index="idx"
        :loading="idx < 4 || isPhotoTarget('photo', photo) ? 'eager' : 'lazy'"
        decoding="async"
        img-class="photo-hdr-restrained block w-full h-full relative z-1 object-cover transition-transform duration-300 ease-out group-hover:scale-102"
        @load="markLoaded(photo.rkey)"
        @error="markLoaded(photo.rkey)"
      />
      <div
        v-if="photo.caption || formatPhotoDate(photo) || (photo.commentCount && photo.commentCount > 0)"
        class="absolute inset-x-0 bottom-0 p-2.5 bg-gradient-to-t from-black/70 via-black/30 to-transparent text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity duration-200 flex items-end justify-between gap-2 text-xs"
      >
        <div class="min-w-0">
          <div v-if="photo.caption" class="truncate font-medium">
            {{ photo.caption }}
          </div>
          <time
            v-if="formatPhotoDate(photo)"
            :datetime="photo.takenAt || photo.createdAt"
            class="block text-[11px] opacity-80 font-mono tabular-nums truncate"
          >
            {{ formatPhotoDate(photo) }}
          </time>
        </div>
        <span
          v-if="photo.commentCount && photo.commentCount > 0"
          class="inline-flex items-center gap-1 shrink-0 opacity-90 font-mono"
        >
          <IconChat class="inline-block w-[1.15em] h-[1.15em] align-text-bottom" aria-hidden="true" />
          {{ photo.commentCount }}
        </span>
      </div>
    </NuxtLink>
  </div>
</template>
