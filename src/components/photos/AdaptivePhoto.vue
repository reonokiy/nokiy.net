<script setup lang="ts">
import type { CSSProperties } from 'vue'
import type { AdaptiveImageFormat } from '#shared/atproto'
import type { LossyAdaptiveImageFormat } from './helpers'
import { useImageFormatSupport } from '~/logics/image-support'
import { extractBlobFormatFromUrl, getPhotoAdaptiveSources, markPhotoSourceLoaded } from './helpers'

defineOptions({
  inheritAttrs: false,
})

const props = withDefaults(defineProps<{
  src?: string
  alt: string
  blobWidth?: number
  lossless?: boolean
  width?: number
  height?: number
  loading?: 'eager' | 'lazy'
  decoding?: 'sync' | 'async' | 'auto'
  fetchpriority?: 'high' | 'low' | 'auto'
  draggable?: boolean
  ariaHidden?: boolean
  dataPhotoIndex?: number
  dataPhotoLayer?: string
  imgClass?: string | string[] | Record<string, boolean>
  imgStyle?: CSSProperties
}>(), {
  lossless: true,
})

const emit = defineEmits<{
  load: [event: Event]
  error: [event: Event]
}>()

const imgRef = ref<HTMLImageElement>()
const sources = computed(() => getPhotoAdaptiveSources(props.src, props.blobWidth, { lossless: props.lossless }))
const isAdaptiveBlob = computed(() => Boolean(sources.value.jxl || sources.value.avif || sources.value.webp))
const { supportsJxl } = useImageFormatSupport()

const lastObservedFormat = useState<AdaptiveImageFormat | undefined>('adaptive-photo-format', () => undefined)
const lastObservedLossyFormat = useState<LossyAdaptiveImageFormat | undefined>('adaptive-photo-lossy-format', () => undefined)

function handleLoad(event: Event) {
  markPhotoSourceLoaded(props.src, props.blobWidth)
  const detected = extractBlobFormatFromUrl(imgRef.value?.currentSrc)
  if (detected) {
    if (props.lossless)
      lastObservedFormat.value = detected
    if (detected !== 'jxl')
      lastObservedLossyFormat.value = detected
  }
  emit('load', event)
}

function handleError(event: Event) {
  emit('error', event)
}

onMounted(() => {
  if (imgRef.value?.complete && imgRef.value.naturalWidth > 0)
    handleLoad(new Event('load'))
})

defineExpose({
  imgRef,
})
</script>

<template>
  <picture v-if="isAdaptiveBlob" class="contents">
    <source v-if="sources.jxl && supportsJxl !== false" :srcset="sources.jxl" type="image/jxl">
    <source v-if="(!sources.jxl || supportsJxl !== true) && sources.avif" :srcset="sources.avif" type="image/avif">
    <source v-if="(!sources.jxl || supportsJxl !== true) && sources.webp" :srcset="sources.webp" type="image/webp">
    <img
      ref="imgRef"
      :src="sources.jxl && supportsJxl === true ? sources.jxl : sources.fallback"
      :alt="alt"
      :aria-hidden="ariaHidden ? 'true' : undefined"
      :width="width"
      :height="height"
      :loading="loading"
      :decoding="decoding"
      :fetchpriority="fetchpriority"
      :draggable="draggable"
      :data-photo-index="dataPhotoIndex"
      :data-photo-layer="dataPhotoLayer"
      :class="imgClass"
      :style="imgStyle"
      @load="handleLoad"
      @error="handleError"
    >
  </picture>
  <img
    v-else
    ref="imgRef"
    :src="sources.fallback"
    :alt="alt"
    :aria-hidden="ariaHidden ? 'true' : undefined"
    :width="width"
    :height="height"
    :loading="loading"
    :decoding="decoding"
    :fetchpriority="fetchpriority"
    :draggable="draggable"
    :data-photo-index="dataPhotoIndex"
    :data-photo-layer="dataPhotoLayer"
    :class="imgClass"
    :style="imgStyle"
    @load="handleLoad"
    @error="handleError"
  >
</template>
