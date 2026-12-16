<script setup lang="ts">
import type { HistogramDataCompressed } from './histogram'
import { usePreferences } from '~/logics'
import {
  DARK_HISTOGRAM_PALETTE,
  drawHistogramToCanvas,
  LIGHT_HISTOGRAM_PALETTE,
  loadPhotoHistogram,
} from './histogram'

const props = withDefaults(defineProps<{
  src: string
  tone?: 'auto' | 'dark'
  heightClass?: string
  active?: boolean
}>(), {
  tone: 'auto',
  heightClass: 'h-24',
  active: true,
})

const { isDark } = usePreferences()
const effectiveDark = computed(() => props.tone === 'dark' || isDark.value)
const palette = computed(() => effectiveDark.value ? DARK_HISTOGRAM_PALETTE : LIGHT_HISTOGRAM_PALETTE)

const containerRef = ref<HTMLDivElement>()
const canvasRef = ref<HTMLCanvasElement>()
const histogramData = ref<HistogramDataCompressed | null>(null)
const isLoading = ref(true)
const hasError = ref(false)

let requestCounter = 0
let cancelAnimation: (() => void) | null = null
let resizeObserver: ResizeObserver | null = null

function cancelDraw() {
  cancelAnimation?.()
  cancelAnimation = null
}

function redraw(animate: boolean) {
  if (!canvasRef.value || !histogramData.value)
    return
  cancelDraw()
  cancelAnimation = drawHistogramToCanvas(canvasRef.value, histogramData.value, {
    palette: palette.value,
    animate,
  })
}

async function fetchHistogram(src: string) {
  const reqId = ++requestCounter
  cancelDraw()
  histogramData.value = null
  hasError.value = false

  if (!src) {
    isLoading.value = false
    hasError.value = true
    return
  }

  isLoading.value = true
  try {
    const data = await loadPhotoHistogram(src)
    if (reqId !== requestCounter)
      return
    histogramData.value = data
    isLoading.value = false
    await nextTick()
    if (reqId === requestCounter)
      redraw(true)
  }
  catch {
    if (reqId !== requestCounter)
      return
    hasError.value = true
    isLoading.value = false
  }
}

let loadedSrc: string | null = null

function maybeFetchHistogram(src = props.src) {
  if (!import.meta.client || !props.active)
    return
  if (loadedSrc === src && histogramData.value)
    return
  loadedSrc = src
  void fetchHistogram(src)
}

watch(() => props.src, (src) => {
  loadedSrc = null
  histogramData.value = null
  maybeFetchHistogram(src)
})

watch(() => props.active, (isActive) => {
  if (isActive)
    maybeFetchHistogram()
})

watch(effectiveDark, () => {
  if (histogramData.value)
    redraw(false)
})

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined' && containerRef.value) {
    resizeObserver = new ResizeObserver(() => {
      if (histogramData.value)
        redraw(false)
    })
    resizeObserver.observe(containerRef.value)
  }

  maybeFetchHistogram()
})

onUnmounted(() => {
  requestCounter += 1
  cancelDraw()
  resizeObserver?.disconnect()
  resizeObserver = null
})
</script>

<template>
  <div
    v-if="!hasError"
    ref="containerRef"
    class="relative w-full overflow-hidden rounded"
    :class="heightClass"
  >
    <div
      v-if="isLoading"
      aria-hidden="true"
      class="w-full h-full animate-pulse motion-reduce:animate-none"
      :class="effectiveDark ? 'bg-white/10' : 'bg-zinc-500/12'"
    />
    <canvas
      v-show="!isLoading && histogramData"
      ref="canvasRef"
      aria-label="Color histogram"
      class="block w-full h-full"
    />
  </div>
</template>
