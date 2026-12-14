<script setup lang="ts">
import type { NoteItem } from '#shared/atproto'
import IconArrowUpRight from '~icons/ri/arrow-right-up-line'
import IconLink from '~icons/ri/link'

const props = defineProps<{
  card: NonNullable<NoteItem['linkCard']>
}>()

const MIN_DESKTOP_RATIO = 0.75
const MAX_DESKTOP_RATIO = 2.15
const MIN_MOBILE_RATIO = 1.2
const MAX_MOBILE_RATIO = 2.2
const MIN_THUMB_WIDTH = 88
const MAX_THUMB_FRACTION = 0.48

const cardRef = ref<HTMLAnchorElement | null>(null)
const thumbPhotoRef = ref<{ imgRef?: HTMLImageElement } | null>(null)
const naturalRatio = ref<number | null>(null)
const thumbWidthPx = ref<number | null>(null)

let resizeObserver: ResizeObserver | null = null
let lastObservedCardWidth = 0
let settleSteps = 0

const hostname = computed(() => {
  try {
    return new URL(props.card.url).hostname.replace(/^www\./, '')
  }
  catch {
    return props.card.url
  }
})

const thumbBoxStyle = computed(() => {
  const style: Record<string, string> = {}
  if (naturalRatio.value) {
    const mobileRatio = Math.min(Math.max(naturalRatio.value, MIN_MOBILE_RATIO), MAX_MOBILE_RATIO)
    style['--thumb-ratio'] = String(Number(mobileRatio.toFixed(3)))
  }
  if (thumbWidthPx.value)
    style['--thumb-w'] = `${thumbWidthPx.value}px`
  return style
})

function updateThumbWidth() {
  const card = cardRef.value
  const ratio = naturalRatio.value
  if (!card || !ratio)
    return
  const style = getComputedStyle(card)
  if (style.flexDirection !== 'row')
    return

  const cardWidth = card.clientWidth
  const paddingY = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom)
  const cardHeight = card.clientHeight - (Number.isFinite(paddingY) ? paddingY : 0)
  if (cardWidth <= 0 || cardHeight <= 0)
    return

  if (Math.abs(cardWidth - lastObservedCardWidth) >= 2) {
    lastObservedCardWidth = cardWidth
    settleSteps = 0
  }
  if (settleSteps >= 3)
    return

  const clampedRatio = Math.min(Math.max(ratio, MIN_DESKTOP_RATIO), MAX_DESKTOP_RATIO)
  const maxWidth = Math.round(cardWidth * MAX_THUMB_FRACTION)
  const nextWidth = Math.max(MIN_THUMB_WIDTH, Math.min(Math.round(cardHeight * clampedRatio), maxWidth))

  if (thumbWidthPx.value === null || Math.abs(nextWidth - thumbWidthPx.value) >= 2) {
    settleSteps += 1
    thumbWidthPx.value = nextWidth
  }
}

function handleImageLoad() {
  const img = thumbPhotoRef.value?.imgRef
  if (!img || !img.naturalWidth || !img.naturalHeight)
    return
  naturalRatio.value = img.naturalWidth / img.naturalHeight
  settleSteps = 0
  updateThumbWidth()
}

watch(() => props.card.thumbUrl, () => {
  naturalRatio.value = null
  thumbWidthPx.value = null
  settleSteps = 0
})

onMounted(() => {
  const img = thumbPhotoRef.value?.imgRef
  if (img?.complete && img.naturalWidth > 0)
    handleImageLoad()

  if (typeof ResizeObserver !== 'undefined' && cardRef.value) {
    resizeObserver = new ResizeObserver(() => {
      updateThumbWidth()
    })
    resizeObserver.observe(cardRef.value)
  }
})

onUnmounted(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
})
</script>

<template>
  <a
    ref="cardRef"
    :href="card.url"
    target="_blank"
    rel="noopener noreferrer"
    class="note-link-card group flex flex-col sm:flex-row sm:items-stretch sm:min-h-22 overflow-hidden rounded bg-zinc-500/[0.07] hover:bg-zinc-500/[0.12] no-underline! transition-colors"
  >
    <div class="min-w-0 flex-1 px-3.5 py-2.5 flex flex-col justify-center gap-1">
      <div class="flex items-center gap-1.5 text-xs text-[var(--fg)] op50">
        <IconLink class="inline-block w-[1em] h-[1em] shrink-0" aria-hidden="true" />
        <span class="truncate">{{ hostname }}</span>
        <IconArrowUpRight
          class="inline-block w-[1.05em] h-[1.05em] shrink-0 ml-auto op50 group-hover:op100 transition-opacity"
          aria-hidden="true"
        />
      </div>

      <div
        v-if="card.title"
        class="text-sm font-medium text-[var(--fg-deep)] leading-snug line-clamp-2"
      >
        {{ card.title }}
      </div>

      <p
        v-if="card.description"
        class="m-0! text-xs text-[var(--fg)] op65 leading-relaxed line-clamp-2"
      >
        {{ card.description }}
      </p>
    </div>

    <div
      v-if="card.thumbUrl"
      :style="thumbBoxStyle"
      class="note-link-card-thumb relative shrink-0 bg-zinc-500/[0.06] overflow-hidden max-h-52 sm:max-h-none sm:h-auto sm:w-[var(--thumb-w,12rem)]"
    >
      <AdaptivePhoto
        ref="thumbPhotoRef"
        :src="card.thumbUrl"
        :blob-width="800"
        :lossless="false"
        :alt="card.title || hostname"
        loading="lazy"
        decoding="async"
        img-class="no-preview block w-full h-full sm:absolute sm:inset-0 object-cover m-0!"
        @load="handleImageLoad"
      />
    </div>
  </a>
</template>

<style scoped>
.note-link-card-thumb {
  aspect-ratio: var(--thumb-ratio, 1.91);
}

@media (min-width: 640px) {
  .note-link-card-thumb {
    aspect-ratio: auto;
  }
}
</style>
