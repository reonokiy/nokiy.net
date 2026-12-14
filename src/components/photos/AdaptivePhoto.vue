<script setup lang="ts">
import type { CSSProperties } from 'vue'
import { useImageFormatSupport } from '~/logics/image-support'
import { extractBlobFormatFromUrl, getPhotoAdaptiveSources } from './helpers'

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
  draggable?: boolean
  dataPhotoIndex?: number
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

const lastObservedFormat = useState<'jxl' | 'avif' | 'webp' | 'jpeg' | undefined>('adaptive-photo-format', () => undefined)

function handleLoad(event: Event) {
  if (props.lossless) {
    const detected = extractBlobFormatFromUrl(imgRef.value?.currentSrc)
    if (detected)
      lastObservedFormat.value = detected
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
      :width="width"
      :height="height"
      :loading="loading"
      :decoding="decoding"
      :draggable="draggable"
      :data-photo-index="dataPhotoIndex"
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
    :width="width"
    :height="height"
    :loading="loading"
    :decoding="decoding"
    :draggable="draggable"
    :data-photo-index="dataPhotoIndex"
    :class="imgClass"
    :style="imgStyle"
    @load="handleLoad"
    @error="handleError"
  >
</template>
