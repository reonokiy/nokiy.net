<script setup lang="ts">
import type { ComponentPublicInstance, CSSProperties } from 'vue'
import type { NoteMediaItem } from '#shared/atproto'
import type { RectLike, RunningFlipAnimation } from '~/logics/lightbox-flip'
import IconPrev from '~icons/ri/arrow-left-s-line'
import IconNext from '~icons/ri/arrow-right-s-line'
import IconAttachment from '~icons/ri/attachment-2'
import IconClose from '~icons/ri/close-line'
import { getPhotoPlaceholderStyle, hasPhotoSourceLoaded, withBlobImageParams } from '~/components/photos/helpers'
import { isValidRectInViewport, prefersReducedMotion, runLightboxCloseFlip, runLightboxOpenFlip } from '~/logics/lightbox-flip'
import { computeDismissVisual, resolveSpringEasing, shouldCommitSwipe } from '~/logics/motion'
import { acquireDarkOverlay } from '~/logics/overlay-state'
import { beginExclusiveTransition } from '~/logics/view-transition'

const props = withDefaults(defineProps<{
  media: NoteMediaItem[]
  eager?: boolean
}>(), {
  eager: false,
})

const SINGLE_IMAGE_MAX_HEIGHT_PX = 448

const images = computed(() => props.media.filter(item => item.kind === 'image'))
const videos = computed(() => props.media.filter(item => item.kind === 'video'))
const audios = computed(() => props.media.filter(item => item.kind === 'audio'))
const files = computed(() => props.media.filter(item => item.kind === 'file'))

const lightboxIndex = ref<number | null>(null)
const lightboxLoaded = ref(false)
const lightboxUpgradeReady = shallowRef(false)
const lightboxSlideDir = ref<'next' | 'prev'>('next')
const lightboxVtState = ref<'idle' | 'opening' | 'closing'>('idle')
const loadedCids = ref<Record<string, boolean>>({})
const settledCids = ref<Record<string, boolean>>({})
const lightboxBackdropRef = ref<HTMLDivElement>()
const lightboxStageRef = ref<HTMLDivElement>()
const lightboxFrameRef = ref<HTMLDivElement>()
const lightboxControlsRef = ref<HTMLDivElement>()
const lightboxPhotoRef = ref<{ imgRef?: HTMLImageElement }>()
const thumbEls = new Map<number, HTMLElement>()
const cidSettleTimers = new Map<string, ReturnType<typeof setTimeout>>()

let lightboxVtSeq = 0
let activeLightboxFlip: RunningFlipAnimation | null = null
let hiddenThumbEl: HTMLElement | null = null
let releaseLightboxScope: (() => void) | null = null
let releaseLightboxOverlay: (() => void) | null = null
let previousBodyOverflow = ''
let hasScrollLock = false
let lightboxDragX = 0
let lightboxDragY = 0
let lightboxDragRafId: number | null = null
let touchStartX = 0
let touchStartY = 0
let lastTouchX = 0
let lastTouchY = 0
let lastTouchTime = 0
let touchVelocityX = 0
let touchVelocityY = 0
let trackingSwipe = false
let touchSwipeAxis: 'none' | 'x' | 'y' = 'none'
let touchStartOnBackdrop = false
let suppressNextLightboxClick = false

function setThumbRef(idx: number, el: Element | ComponentPublicInstance | null) {
  if (el instanceof HTMLElement)
    thumbEls.set(idx, el)
  else
    thumbEls.delete(idx)
}

function getThumbRectIfVisible(idx: number): RectLike | null {
  const el = thumbEls.get(idx)
  if (!el || !el.isConnected)
    return null
  const rect = el.getBoundingClientRect()
  return isValidRectInViewport(rect) ? rect : null
}

function setHiddenThumb(el: HTMLElement | null) {
  if (hiddenThumbEl && hiddenThumbEl !== el)
    hiddenThumbEl.style.visibility = ''
  hiddenThumbEl = el
  if (hiddenThumbEl)
    hiddenThumbEl.style.visibility = 'hidden'
}

function markLoaded(cid: string) {
  loadedCids.value[cid] = true
  if (settledCids.value[cid] || cidSettleTimers.has(cid))
    return
  if (!import.meta.client) {
    settledCids.value[cid] = true
    return
  }
  cidSettleTimers.set(cid, setTimeout(() => {
    cidSettleTimers.delete(cid)
    settledCids.value[cid] = true
  }, 220))
}

function lockBodyScroll() {
  if (!import.meta.client || hasScrollLock)
    return
  previousBodyOverflow = document.body.style.overflow
  document.body.style.overflow = 'hidden'
  hasScrollLock = true
}

function unlockBodyScroll() {
  if (!import.meta.client || !hasScrollLock)
    return
  document.body.style.overflow = previousBodyOverflow
  hasScrollLock = false
}

function getSingleImageBoxStyle(item: NoteMediaItem): CSSProperties | undefined {
  if (!item.width || !item.height || item.width <= 0 || item.height <= 0)
    return undefined
  const cappedWidth = Math.min(item.width, Math.round(SINGLE_IMAGE_MAX_HEIGHT_PX * (item.width / item.height)))
  return {
    aspectRatio: `${item.width} / ${item.height}`,
    width: `min(100%, ${cappedWidth}px)`,
  }
}

const activeLightbox = computed(() =>
  lightboxIndex.value !== null ? images.value[lightboxIndex.value] ?? null : null,
)

const lightboxPreviewSrc = computed<string | undefined>(() => {
  const idx = lightboxIndex.value
  if (idx === null || !import.meta.client)
    return undefined
  const thumbImg = thumbEls.get(idx)?.querySelector('img') as HTMLImageElement | null
  if (thumbImg?.complete && thumbImg.naturalWidth > 0)
    return thumbImg.currentSrc || thumbImg.src || undefined
  return undefined
})

const isLightboxTransitioning = computed(() => lightboxVtState.value !== 'idle')
const lightboxDialogTransitionName = computed(() => (isLightboxTransitioning.value ? '' : 'fade'))
const lightboxPhotoTransitionName = computed(() =>
  isLightboxTransitioning.value ? '' : (lightboxSlideDir.value === 'prev' ? 'note-lightbox-prev' : 'note-lightbox-next'),
)
const shouldRenderLightboxFull = computed(() =>
  lightboxUpgradeReady.value || !lightboxPreviewSrc.value,
)

const lightboxFrameStyle = computed<CSSProperties | undefined>(() => {
  const item = activeLightbox.value
  if (!item?.width || !item?.height || item.width <= 0 || item.height <= 0)
    return undefined
  const ratio = item.width / item.height
  return {
    aspectRatio: `${item.width} / ${item.height}`,
    width: `min(100cqw, calc(100cqh * ${ratio.toFixed(6)}))`,
  }
})

function syncLightboxLoaded() {
  const img = lightboxPhotoRef.value?.imgRef
  lightboxLoaded.value = Boolean(img?.complete && img.naturalWidth > 0)
}

function cleanupLightboxTransition(seq?: number) {
  if (seq !== undefined && seq !== lightboxVtSeq)
    return
  activeLightboxFlip = null
  lightboxVtState.value = 'idle'
  const release = releaseLightboxScope
  releaseLightboxScope = null
  release?.()
  if (import.meta.client) {
    const root = document.documentElement
    root.classList.remove('vt-viewer')
    delete root.dataset.vtViewer
  }
}

async function interruptLightboxTransition() {
  lightboxVtSeq += 1
  const current = activeLightboxFlip
  activeLightboxFlip = null
  current?.cancel()
  cleanupLightboxTransition()
}

async function openLightbox(idx: number) {
  if (lightboxVtState.value === 'opening')
    return
  if (lightboxVtState.value === 'closing')
    await interruptLightboxTransition()
  if (lightboxIndex.value !== null)
    return

  if (!import.meta.client || prefersReducedMotion()) {
    lightboxUpgradeReady.value = true
    lightboxIndex.value = idx
    return
  }

  const seq = ++lightboxVtSeq
  const sourceEl = thumbEls.get(idx) ?? null
  const sourceRect = getThumbRectIfVisible(idx)
  releaseLightboxScope = beginExclusiveTransition('viewer', () => {
    void interruptLightboxTransition()
  })
  lightboxVtState.value = 'opening'
  lightboxUpgradeReady.value = false
  if (sourceRect && sourceEl)
    setHiddenThumb(sourceEl)
  const root = document.documentElement
  root.classList.add('vt-viewer')
  root.dataset.vtViewer = 'open'

  lightboxIndex.value = idx
  await nextTick()
  if (seq !== lightboxVtSeq)
    return

  try {
    const frameEl = lightboxFrameRef.value
    if (frameEl) {
      const anim = runLightboxOpenFlip({
        frameEl,
        backdropEl: lightboxBackdropRef.value,
        controlsEl: lightboxControlsRef.value,
        sourceRect,
      })
      activeLightboxFlip = anim
      await anim.finished
    }
  }
  finally {
    if (seq === lightboxVtSeq && lightboxIndex.value !== null) {
      lightboxUpgradeReady.value = true
      lockBodyScroll()
    }
    cleanupLightboxTransition(seq)
  }
}

async function closeLightbox() {
  if (lightboxVtState.value === 'closing')
    return
  if (lightboxVtState.value === 'opening')
    await interruptLightboxTransition()
  if (lightboxIndex.value === null)
    return

  const currentIdx = lightboxIndex.value

  if (!import.meta.client || prefersReducedMotion()) {
    setHiddenThumb(null)
    lightboxUpgradeReady.value = false
    lightboxIndex.value = null
    return
  }

  const seq = ++lightboxVtSeq
  const sourceEl = thumbEls.get(currentIdx) ?? null
  const sourceRect = getThumbRectIfVisible(currentIdx)
  if (sourceRect && sourceEl)
    setHiddenThumb(sourceEl)
  else
    setHiddenThumb(null)

  releaseLightboxScope = beginExclusiveTransition('viewer', () => {
    void interruptLightboxTransition()
  })
  lightboxVtState.value = 'closing'
  const root = document.documentElement
  root.classList.add('vt-viewer')
  root.dataset.vtViewer = 'close'

  const dismiss = lightboxDragY !== 0 ? computeDismissVisual(lightboxDragY) : null
  const startOffset = { x: lightboxDragX, y: lightboxDragY }
  const startScale = dismiss ? dismiss.scale : 1
  const startBackdropOpacity = dismiss ? dismiss.backdropOpacity : 1
  const startControlsOpacity = dismiss ? dismiss.controlsOpacity : 1
  if (lightboxDragX !== 0 || lightboxDragY !== 0)
    resetLightboxDrag(false)

  try {
    const frameEl = lightboxFrameRef.value
    if (frameEl) {
      const anim = runLightboxCloseFlip({
        frameEl,
        backdropEl: lightboxBackdropRef.value,
        controlsEl: lightboxControlsRef.value,
        sourceRect,
        startOffset,
        startScale,
        startBackdropOpacity,
        startControlsOpacity,
      })
      activeLightboxFlip = anim
      await anim.finished
    }
  }
  finally {
    setHiddenThumb(null)
    if (seq === lightboxVtSeq) {
      lightboxUpgradeReady.value = false
      lightboxIndex.value = null
    }
    cleanupLightboxTransition(seq)
  }
}

function stepLightbox(delta: number) {
  if (lightboxIndex.value === null || images.value.length <= 1)
    return
  lightboxSlideDir.value = delta < 0 ? 'prev' : 'next'
  const nextIdx = (lightboxIndex.value + delta + images.value.length) % images.value.length
  lightboxIndex.value = nextIdx
  const nextThumb = thumbEls.get(nextIdx) ?? null
  setHiddenThumb(nextThumb && getThumbRectIfVisible(nextIdx) ? nextThumb : null)
}

function applyLightboxDragVisual(x: number, y: number, animate: boolean) {
  const dismiss = y !== 0 ? computeDismissVisual(y) : null
  const scale = dismiss ? dismiss.scale : 1
  const springEasing = resolveSpringEasing('settle')
  const stage = lightboxStageRef.value
  if (stage) {
    stage.style.transition = animate ? `transform 320ms ${springEasing}` : 'none'
    stage.style.transform = x === 0 && y === 0 && scale === 1
      ? ''
      : `translate3d(${x}px, ${y}px, 0) scale(${scale.toFixed(5)})`
  }
  const backdrop = lightboxBackdropRef.value
  if (backdrop) {
    backdrop.style.transition = animate ? 'opacity 240ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
    backdrop.style.opacity = dismiss ? dismiss.backdropOpacity.toFixed(3) : ''
  }
  const controls = lightboxControlsRef.value
  if (controls) {
    controls.style.transition = animate ? 'opacity 220ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
    controls.style.opacity = dismiss ? dismiss.controlsOpacity.toFixed(3) : ''
  }
}

function cancelLightboxDragRaf() {
  if (lightboxDragRafId !== null) {
    cancelAnimationFrame(lightboxDragRafId)
    lightboxDragRafId = null
  }
}

function scheduleLightboxDragVisual() {
  if (lightboxDragRafId !== null)
    return
  lightboxDragRafId = requestAnimationFrame(() => {
    lightboxDragRafId = null
    applyLightboxDragVisual(lightboxDragX, lightboxDragY, false)
  })
}

function resetLightboxDrag(animate = false) {
  cancelLightboxDragRaf()
  lightboxDragX = 0
  lightboxDragY = 0
  applyLightboxDragVisual(0, 0, animate)
}

function onLightboxBackdropClick(event: MouseEvent) {
  if (suppressNextLightboxClick) {
    suppressNextLightboxClick = false
    return
  }
  if (event.target instanceof Element && event.target.closest('.note-lightbox-frame, button, a'))
    return
  void closeLightbox()
}

function onLightboxTouchStart(event: TouchEvent) {
  if (event.touches.length !== 1)
    return
  if (event.target instanceof Element && event.target.closest('button, a'))
    return
  touchStartX = event.touches[0]!.clientX
  touchStartY = event.touches[0]!.clientY
  lastTouchX = touchStartX
  lastTouchY = touchStartY
  lastTouchTime = performance.now()
  touchVelocityX = 0
  touchVelocityY = 0
  trackingSwipe = true
  touchSwipeAxis = 'none'
  touchStartOnBackdrop = !(event.target instanceof Element && event.target.closest('.note-lightbox-frame'))
}

function onLightboxTouchMove(event: TouchEvent) {
  if (!trackingSwipe || event.touches.length !== 1)
    return
  const touch = event.touches[0]!
  const now = performance.now()
  const dt = now - lastTouchTime
  if (dt > 0) {
    touchVelocityX = touchVelocityX * 0.35 + ((touch.clientX - lastTouchX) / dt) * 0.65
    touchVelocityY = touchVelocityY * 0.35 + ((touch.clientY - lastTouchY) / dt) * 0.65
    lastTouchX = touch.clientX
    lastTouchY = touch.clientY
    lastTouchTime = now
  }

  const dx = touch.clientX - touchStartX
  const dy = touch.clientY - touchStartY
  if (touchSwipeAxis === 'none' && Math.hypot(dx, dy) > 10) {
    if (Math.abs(dy) > Math.abs(dx) * 1.15)
      touchSwipeAxis = 'y'
    else if (Math.abs(dx) > Math.abs(dy) * 1.15)
      touchSwipeAxis = 'x'
  }
  if (touchSwipeAxis === 'y') {
    lightboxDragX = dx * 0.45
    lightboxDragY = dy
    scheduleLightboxDragVisual()
  }
  else if (touchSwipeAxis === 'x' && images.value.length > 1) {
    lightboxDragX = dx
    lightboxDragY = 0
    scheduleLightboxDragVisual()
  }
}

function onLightboxTouchEnd(event: TouchEvent) {
  if (!trackingSwipe)
    return
  trackingSwipe = false
  const axis = touchSwipeAxis
  const wasBackdropTap = touchStartOnBackdrop
  touchSwipeAxis = 'none'
  touchStartOnBackdrop = false

  const touch = event.changedTouches[0]
  if (!touch) {
    resetLightboxDrag(true)
    return
  }
  const dx = touch.clientX - touchStartX
  const dy = touch.clientY - touchStartY
  const staleVelocity = performance.now() - lastTouchTime > 120
  const vx = staleVelocity ? 0 : touchVelocityX
  const vy = staleVelocity ? 0 : touchVelocityY

  if (
    axis === 'y'
    && Math.abs(dy) > Math.abs(dx) * 1.1
    && shouldCommitSwipe(dy, vy, { distanceThreshold: 64, velocityThreshold: 0.48, minFlickDistance: 22 })
  ) {
    suppressNextLightboxClick = true
    cancelLightboxDragRaf()
    void closeLightbox()
  }
  else if (
    axis === 'x'
    && images.value.length > 1
    && Math.abs(dx) > Math.abs(dy) * 1.2
    && shouldCommitSwipe(dx, vx, { distanceThreshold: 56, velocityThreshold: 0.45, minFlickDistance: 20 })
  ) {
    resetLightboxDrag(false)
    stepLightbox(dx > 0 ? -1 : 1)
  }
  else if (wasBackdropTap && Math.hypot(dx, dy) < 12) {
    suppressNextLightboxClick = true
    resetLightboxDrag(false)
    event.preventDefault()
    void closeLightbox()
  }
  else {
    resetLightboxDrag(true)
  }
}

function onLightboxTouchCancel() {
  trackingSwipe = false
  touchSwipeAxis = 'none'
  touchStartOnBackdrop = false
  resetLightboxDrag(true)
}

function videoPosterUrl(url?: string): string | undefined {
  if (!url)
    return undefined
  return withBlobImageParams(url, { width: 800, format: 'webp' })
}

function imagePlaceholderStyle(item: NoteMediaItem) {
  return getPhotoPlaceholderStyle(item)
}

watch(lightboxIndex, (idx) => {
  if (!import.meta.client)
    return
  if (idx !== null) {
    if (!releaseLightboxOverlay)
      releaseLightboxOverlay = acquireDarkOverlay()
    if (!isLightboxTransitioning.value)
      lockBodyScroll()
    syncLightboxLoaded()
  }
  else {
    setHiddenThumb(null)
    releaseLightboxOverlay?.()
    releaseLightboxOverlay = null
    unlockBodyScroll()
    resetLightboxDrag(false)
    trackingSwipe = false
    touchSwipeAxis = 'none'
    touchStartOnBackdrop = false
    suppressNextLightboxClick = false
  }
}, { flush: 'post' })

onMounted(() => {
  const onKeydown = (event: KeyboardEvent) => {
    if (lightboxIndex.value === null)
      return
    if (event.key === 'Escape')
      void closeLightbox()
    else if (event.key === 'ArrowRight')
      stepLightbox(1)
    else if (event.key === 'ArrowLeft')
      stepLightbox(-1)
  }
  window.addEventListener('keydown', onKeydown)
  onUnmounted(() => {
    window.removeEventListener('keydown', onKeydown)
    activeLightboxFlip?.cancel()
    activeLightboxFlip = null
    setHiddenThumb(null)
    releaseLightboxOverlay?.()
    releaseLightboxOverlay = null
    cancelLightboxDragRaf()
    for (const timer of cidSettleTimers.values())
      clearTimeout(timer)
    cidSettleTimers.clear()
    unlockBodyScroll()
    cleanupLightboxTransition()
  })
})
</script>

<template>
  <div class="space-y-2.5">
    <!-- Images Grid -->
    <div
      v-if="images.length === 1"
      :ref="el => setThumbRef(0, el)"
      class="photos relative isolate block max-w-full overflow-hidden rounded-sm bg-zinc-500/[0.06] align-top cursor-zoom-in"
      :style="getSingleImageBoxStyle(images[0]!)"
      @click.stop.prevent="openLightbox(0)"
    >
      <div
        v-if="images[0]!.placeholder && !settledCids[images[0]!.cid] && !hasPhotoSourceLoaded(images[0]!.url, 1200)"
        aria-hidden="true"
        class="absolute z-0 pointer-events-none transition-opacity duration-200"
        :class="loadedCids[images[0]!.cid] ? 'opacity-0' : 'opacity-100'"
        :style="imagePlaceholderStyle(images[0]!)"
      />
      <AdaptivePhoto
        :src="images[0]!.url"
        :blob-width="1200"
        :lossless="false"
        :alt="images[0]!.alt || 'Note image'"
        :width="images[0]!.width"
        :height="images[0]!.height"
        :loading="eager ? 'eager' : 'lazy'"
        :decoding="eager ? 'sync' : 'async'"
        :img-class="getSingleImageBoxStyle(images[0]!)
          ? 'photo-hdr-restrained no-preview relative z-1 block w-full! h-full! object-cover m-0!'
          : 'photo-hdr-restrained no-preview relative z-1 block w-auto! h-auto! max-w-full max-h-112 m-0!'"
        @load="markLoaded(images[0]!.cid)"
        @error="markLoaded(images[0]!.cid)"
      />
    </div>

    <div
      v-else-if="images.length > 1"
      class="grid gap-1.5"
      :class="images.length === 2 || images.length === 4 ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3'"
    >
      <button
        v-for="(img, idx) in images"
        :key="img.cid"
        :ref="el => setThumbRef(idx, el)"
        type="button"
        class="photos group relative isolate overflow-hidden rounded-sm bg-zinc-500/[0.06] aspect-square p-0 border-0 cursor-zoom-in"
        @click.stop.prevent="openLightbox(idx)"
      >
        <div
          v-if="img.placeholder && !settledCids[img.cid] && !hasPhotoSourceLoaded(img.url, images.length <= 2 ? 1200 : 800)"
          aria-hidden="true"
          class="absolute z-0 pointer-events-none transition-opacity duration-200"
          :class="loadedCids[img.cid] ? 'opacity-0' : 'opacity-100'"
          :style="imagePlaceholderStyle(img)"
        />
        <AdaptivePhoto
          :src="img.url"
          :blob-width="images.length <= 2 ? 1200 : 800"
          :lossless="false"
          :alt="img.alt || `Image ${idx + 1}`"
          :width="img.width"
          :height="img.height"
          :loading="eager ? 'eager' : 'lazy'"
          :decoding="eager ? 'sync' : 'async'"
          img-class="photo-hdr-restrained no-preview relative z-1 block w-full h-full object-cover m-0!"
          @load="markLoaded(img.cid)"
          @error="markLoaded(img.cid)"
        />
      </button>
    </div>

    <!-- Video Players -->
    <div v-for="vid in videos" :key="vid.cid" class="overflow-hidden rounded-sm bg-black">
      <video
        controls
        playsinline
        preload="metadata"
        :poster="videoPosterUrl(vid.thumbUrl)"
        :src="vid.url"
        class="block w-full max-h-112 m-0!"
      />
    </div>

    <!-- Audio Players -->
    <div v-for="aud in audios" :key="aud.cid" class="pt-1">
      <div v-if="aud.fileName" class="text-xs op55 mb-1 truncate">
        {{ aud.fileName }}
      </div>
      <audio
        controls
        preload="metadata"
        :src="aud.url"
        class="w-full h-9"
      />
    </div>

    <!-- File Downloads -->
    <div v-if="files.length" class="flex flex-wrap gap-2 pt-0.5">
      <a
        v-for="file in files"
        :key="file.cid"
        :href="file.url"
        target="_blank"
        rel="noopener noreferrer"
        class="note-file-pill inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm border border-zinc-200/80 dark:border-zinc-800/80 hover:border-zinc-400 dark:hover:border-zinc-600 text-xs text-[var(--fg)] no-underline! transition-colors"
      >
        <IconAttachment class="inline-block w-[1.1em] h-[1.1em] op65" aria-hidden="true" />
        <span>{{ file.fileName || 'attachment' }}</span>
      </a>
    </div>

    <!-- Lightbox Modal -->
    <Teleport to="body">
      <Transition :name="lightboxDialogTransitionName" :css="!isLightboxTransitioning">
        <div
          v-if="activeLightbox"
          role="dialog"
          aria-modal="true"
          :aria-label="activeLightbox.alt || 'Image preview'"
          class="fixed inset-0 z-120 text-white select-none flex items-center justify-center p-4 sm:p-10 overflow-hidden touch-none cursor-pointer"
          @click="onLightboxBackdropClick"
          @touchstart.passive="onLightboxTouchStart"
          @touchmove.passive="onLightboxTouchMove"
          @touchend="onLightboxTouchEnd"
          @touchcancel="onLightboxTouchCancel"
        >
          <div
            ref="lightboxBackdropRef"
            aria-hidden="true"
            class="fixed inset-0 bg-[#050505] pointer-events-none"
          />
          <div
            ref="lightboxStageRef"
            class="note-lightbox-stage relative z-1 w-full h-full flex items-center justify-center pointer-events-none"
          >
            <Transition
              :name="lightboxPhotoTransitionName"
              :css="!isLightboxTransitioning"
              @before-enter="syncLightboxLoaded"
            >
              <div
                ref="lightboxFrameRef"
                :key="activeLightbox.cid"
                class="note-lightbox-frame relative isolate overflow-hidden rounded-sm flex items-center justify-center pointer-events-auto cursor-default"
                :class="lightboxFrameStyle ? '' : 'max-w-full max-h-full'"
                :style="lightboxFrameStyle"
              >
                <div
                  v-if="activeLightbox.placeholder && !lightboxPreviewSrc"
                  aria-hidden="true"
                  class="absolute z-0 pointer-events-none transition-opacity duration-200"
                  :class="lightboxLoaded ? 'opacity-0' : 'opacity-100'"
                  :style="imagePlaceholderStyle(activeLightbox)"
                />
                <img
                  v-if="lightboxPreviewSrc"
                  v-show="!lightboxLoaded"
                  :src="lightboxPreviewSrc"
                  alt=""
                  aria-hidden="true"
                  class="no-preview absolute inset-0 z-0 block w-full h-full object-contain m-0! pointer-events-none"
                >
                <AdaptivePhoto
                  v-if="shouldRenderLightboxFull"
                  ref="lightboxPhotoRef"
                  :src="activeLightbox.originalUrl || activeLightbox.url"
                  :blob-width="2400"
                  :lossless="false"
                  :alt="activeLightbox.alt || 'Image preview'"
                  :width="activeLightbox.width"
                  :height="activeLightbox.height"
                  decoding="async"
                  :img-class="[
                    lightboxFrameStyle
                      ? 'photo-hdr-bloom no-preview relative z-1 block w-full h-full object-contain m-0!'
                      : 'photo-hdr-bloom no-preview relative z-1 block max-w-full max-h-[88vh] w-auto! h-auto! object-contain m-0!',
                    lightboxPreviewSrc ? '' : 'transition-opacity duration-150',
                    lightboxLoaded || (!activeLightbox.placeholder && !lightboxPreviewSrc) ? 'opacity-100' : 'opacity-0',
                  ].join(' ')"
                  @load="lightboxLoaded = true"
                  @error="lightboxLoaded = true"
                />
              </div>
            </Transition>
          </div>

          <div
            ref="lightboxControlsRef"
            class="fixed inset-0 z-30 pointer-events-none"
          >
            <button
              type="button"
              aria-label="Close lightbox"
              class="fixed top-4 right-4 w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center border-0 cursor-pointer pointer-events-auto transition-colors duration-150"
              @click="closeLightbox"
            >
              <IconClose class="w-5 h-5" aria-hidden="true" />
            </button>

            <button
              v-if="images.length > 1"
              type="button"
              aria-label="Previous image"
              class="fixed left-3 sm:left-6 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center border-0 cursor-pointer pointer-events-auto transition-colors duration-150"
              @click="stepLightbox(-1)"
            >
              <IconPrev class="w-5 h-5" aria-hidden="true" />
            </button>

            <button
              v-if="images.length > 1"
              type="button"
              aria-label="Next image"
              class="fixed right-3 sm:right-6 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center border-0 cursor-pointer pointer-events-auto transition-colors duration-150"
              @click="stepLightbox(1)"
            >
              <IconNext class="w-5 h-5" aria-hidden="true" />
            </button>

            <div
              v-if="images.length > 1 && lightboxIndex !== null"
              class="fixed right-5 bottom-[max(1rem,env(safe-area-inset-bottom))] text-xs font-mono tabular-nums text-white/65 pointer-events-none"
            >
              {{ lightboxIndex + 1 }} / {{ images.length }}
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.note-lightbox-stage {
  container-type: size;
}

.note-lightbox-next-leave-active,
.note-lightbox-prev-leave-active {
  position: absolute;
  z-index: 1;
  transition:
    opacity 0.19s var(--ease-out-expo),
    transform 0.22s var(--ease-out-expo);
}

.note-lightbox-next-enter-active,
.note-lightbox-prev-enter-active {
  position: relative;
  z-index: 2;
  transition:
    opacity 0.22s var(--ease-out-expo),
    transform 0.3s var(--ease-spring);
}

.note-lightbox-next-leave-to {
  opacity: 0;
  transform: translate3d(-40px, 0, 0) scale(0.97);
}

.note-lightbox-next-enter-from {
  opacity: 0;
  transform: translate3d(44px, 0, 0);
}

.note-lightbox-prev-leave-to {
  opacity: 0;
  transform: translate3d(40px, 0, 0) scale(0.97);
}

.note-lightbox-prev-enter-from {
  opacity: 0;
  transform: translate3d(-44px, 0, 0);
}

@media (prefers-reduced-motion: reduce) {
  .note-lightbox-next-leave-active,
  .note-lightbox-prev-leave-active,
  .note-lightbox-next-enter-active,
  .note-lightbox-prev-enter-active {
    transition: none;
  }
}
</style>
