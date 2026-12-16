<script setup lang="ts">
import type { CSSProperties } from 'vue'
import type { SiteRuntimeConfig } from '#shared/atproto'
import type { RectLike, RunningFlipAnimation } from '~/logics/lightbox-flip'
import { getPayloadCachedData } from '~/logics/cache'
import { isValidRectInViewport, prefersReducedMotion, runLightboxCloseFlip, runLightboxOpenFlip } from '~/logics/lightbox-flip'
import { computeDismissVisual, resolveSpringEasing, shouldCommitSwipe } from '~/logics/motion'
import { acquireDarkOverlay } from '~/logics/overlay-state'
import { beginExclusiveTransition } from '~/logics/view-transition'

const AsyncArtDots = defineAsyncComponent(() => import('~/components/ArtDots.vue'))
const artDotsReady = shallowRef(false)

onNuxtReady(() => {
  artDotsReady.value = true
})

const SECTION_TAB_PATHS = new Set(['/', '/posts', '/notes', '/photos'])
const route = useRoute()
const normalizedPath = computed(() => route.path.replace(/\/+$/, '') || '/')
const showSubNav = computed(() => SECTION_TAB_PATHS.has(normalizedPath.value))
const showAdminNav = computed(() => normalizedPath.value === '/admin/photos' || normalizedPath.value.startsWith('/admin/photos/'))

// Preload runtime site config in the root SSR payload so detail pages never flash or shift comment composers on first client navigation.
await useFetch<SiteRuntimeConfig>('/api/config', {
  key: 'site-runtime-config',
  getCachedData: getPayloadCachedData,
})

const imageModel = ref<HTMLImageElement>()
const imageAlt = ref<string>()
const imageVtState = ref<'idle' | 'opening' | 'closing'>('idle')
const imageBackdropRef = ref<HTMLDivElement>()
const imageStageRef = ref<HTMLDivElement>()
const imageFrameRef = ref<HTMLDivElement>()
const imageCaptionRef = ref<HTMLDivElement>()

let imageVtSeq = 0
let activeImageFlip: RunningFlipAnimation | null = null
let activeSourceImg: HTMLImageElement | null = null
let releaseImageScope: (() => void) | null = null
let releaseImageOverlay: (() => void) | null = null
let imageTouchStartX = 0
let imageTouchStartY = 0
let imageLastTouchY = 0
let imageLastTouchTime = 0
let imageTouchVelocityY = 0
let imageDragging = false
let imageDragX = 0
let imageDragY = 0
let imageDragRafId: number | null = null
let imageTrackingTouch = false
let imageSuppressNextClick = false
let lastProsePointerDown: { target: EventTarget | null, x: number, y: number, scrollY: number, time: number } | null = null

const isImageTransitioning = computed(() => imageVtState.value !== 'idle')
const imageDialogTransitionName = computed(() => (isImageTransitioning.value ? '' : 'fade'))

const imageFrameStyle = computed<CSSProperties | undefined>(() => {
  const img = imageModel.value
  if (!img)
    return undefined
  const w = img.naturalWidth || img.width
  const h = img.naturalHeight || img.height
  if (!w || !h || w <= 0 || h <= 0)
    return undefined
  const ratio = w / h
  return {
    aspectRatio: `${w} / ${h}`,
    width: `min(100cqw, calc(100cqh * ${ratio.toFixed(6)}))`,
  }
})

function applyImageDragVisual(x: number, y: number, animate: boolean) {
  const dismiss = y !== 0 ? computeDismissVisual(y) : null
  const scale = dismiss ? dismiss.scale : 1
  const springEasing = resolveSpringEasing('settle')
  const stage = imageStageRef.value
  const backdrop = imageBackdropRef.value
  const caption = imageCaptionRef.value
  if (stage) {
    stage.style.transition = animate ? `transform 320ms ${springEasing}` : 'none'
    stage.style.transform = x === 0 && y === 0 && scale === 1
      ? ''
      : `translate3d(${x}px, ${y}px, 0) scale(${scale.toFixed(5)})`
  }
  if (backdrop) {
    backdrop.style.transition = animate ? 'opacity 240ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
    backdrop.style.opacity = dismiss ? dismiss.backdropOpacity.toFixed(3) : ''
  }
  if (caption) {
    caption.style.transition = animate ? 'opacity 220ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
    caption.style.opacity = dismiss ? dismiss.controlsOpacity.toFixed(3) : ''
  }
}

function scheduleImageDragVisual() {
  if (imageDragRafId !== null)
    return
  imageDragRafId = requestAnimationFrame(() => {
    imageDragRafId = null
    applyImageDragVisual(imageDragX, imageDragY, !imageDragging)
  })
}

function resetImageTouchState(animate = false) {
  imageTrackingTouch = false
  imageDragging = false
  imageDragX = 0
  imageDragY = 0
  if (imageDragRafId !== null) {
    cancelAnimationFrame(imageDragRafId)
    imageDragRafId = null
  }
  applyImageDragVisual(0, 0, animate)
}

function onImageDialogClick() {
  if (imageSuppressNextClick) {
    imageSuppressNextClick = false
    return
  }
  void closeImageModel()
}

function onImageTouchStart(event: TouchEvent) {
  if (event.touches.length !== 1)
    return
  imageTouchStartX = event.touches[0]!.clientX
  imageTouchStartY = event.touches[0]!.clientY
  imageLastTouchY = imageTouchStartY
  imageLastTouchTime = performance.now()
  imageTouchVelocityY = 0
  imageTrackingTouch = true
}

function onImageTouchMove(event: TouchEvent) {
  if (!imageTrackingTouch || event.touches.length !== 1)
    return
  const touch = event.touches[0]!
  const now = performance.now()
  const dt = now - imageLastTouchTime
  if (dt > 0) {
    imageTouchVelocityY = imageTouchVelocityY * 0.35 + ((touch.clientY - imageLastTouchY) / dt) * 0.65
    imageLastTouchY = touch.clientY
    imageLastTouchTime = now
  }
  const dx = touch.clientX - imageTouchStartX
  const dy = touch.clientY - imageTouchStartY
  if (!imageDragging && Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx) * 1.15)
    imageDragging = true
  if (imageDragging) {
    imageDragX = dx * 0.45
    imageDragY = dy
    scheduleImageDragVisual()
  }
}

function onImageTouchEnd(event: TouchEvent) {
  if (!imageTrackingTouch)
    return
  imageTrackingTouch = false
  const touch = event.changedTouches[0]
  if (!touch) {
    resetImageTouchState(true)
    return
  }
  const dx = touch.clientX - imageTouchStartX
  const dy = touch.clientY - imageTouchStartY
  const vy = performance.now() - imageLastTouchTime > 120 ? 0 : imageTouchVelocityY
  if (
    Math.abs(dy) > Math.abs(dx) * 1.1
    && shouldCommitSwipe(dy, vy, { distanceThreshold: 64, velocityThreshold: 0.48, minFlickDistance: 22 })
  ) {
    imageSuppressNextClick = true
    imageDragging = false
    void closeImageModel()
  }
  else if (Math.hypot(dx, dy) < 12) {
    imageSuppressNextClick = true
    resetImageTouchState(false)
    event.preventDefault()
    void closeImageModel()
  }
  else {
    resetImageTouchState(true)
  }
}

function getImgRectIfVisible(el?: HTMLImageElement | null): RectLike | null {
  if (!el || !el.isConnected)
    return null
  const rect = el.getBoundingClientRect()
  return isValidRectInViewport(rect) ? rect : null
}

function setHiddenSourceImg(el: HTMLImageElement | null) {
  if (activeSourceImg && activeSourceImg !== el)
    activeSourceImg.style.visibility = ''
  activeSourceImg = el
  if (activeSourceImg)
    activeSourceImg.style.visibility = 'hidden'
}

function cleanupImageTransition(seq?: number) {
  if (seq !== undefined && seq !== imageVtSeq)
    return
  activeImageFlip = null
  imageVtState.value = 'idle'
  const release = releaseImageScope
  releaseImageScope = null
  release?.()
  if (import.meta.client) {
    const root = document.documentElement
    root.classList.remove('vt-viewer')
    delete root.dataset.vtViewer
  }
}

async function interruptImageTransition() {
  imageVtSeq += 1
  const current = activeImageFlip
  activeImageFlip = null
  current?.cancel()
  cleanupImageTransition()
}

function setImageModel(img: HTMLImageElement) {
  imageModel.value = img
  imageAlt.value = img.alt
  const figure = img.closest('figure')
  if (figure) {
    const caption = figure.querySelector('figcaption')
    if (caption?.textContent)
      imageAlt.value ||= caption.textContent
  }
}

async function openImageModel(img: HTMLImageElement) {
  if (imageVtState.value === 'opening')
    return
  if (imageVtState.value === 'closing')
    await interruptImageTransition()
  if (imageModel.value)
    return

  if (!import.meta.client || prefersReducedMotion()) {
    setImageModel(img)
    return
  }

  const seq = ++imageVtSeq
  const sourceRect = getImgRectIfVisible(img)
  releaseImageScope = beginExclusiveTransition('viewer', () => {
    void interruptImageTransition()
  })
  imageVtState.value = 'opening'
  if (sourceRect)
    setHiddenSourceImg(img)
  const root = document.documentElement
  root.classList.add('vt-viewer')
  root.dataset.vtViewer = 'open'

  setImageModel(img)
  await nextTick()
  if (seq !== imageVtSeq)
    return

  try {
    const frameEl = imageFrameRef.value
    if (frameEl) {
      const anim = runLightboxOpenFlip({
        frameEl,
        backdropEl: imageBackdropRef.value,
        controlsEl: imageCaptionRef.value,
        sourceRect,
      })
      activeImageFlip = anim
      await anim.finished
    }
  }
  finally {
    cleanupImageTransition(seq)
  }
}

async function closeImageModel() {
  if (imageVtState.value === 'closing')
    return
  if (imageVtState.value === 'opening')
    await interruptImageTransition()
  const targetImg = imageModel.value
  if (!targetImg)
    return

  if (!import.meta.client || prefersReducedMotion()) {
    setHiddenSourceImg(null)
    imageModel.value = undefined
    resetImageTouchState(false)
    imageSuppressNextClick = false
    return
  }

  const seq = ++imageVtSeq
  const sourceRect = getImgRectIfVisible(targetImg)
  setHiddenSourceImg(sourceRect ? targetImg : null)
  releaseImageScope = beginExclusiveTransition('viewer', () => {
    void interruptImageTransition()
  })
  imageVtState.value = 'closing'
  const root = document.documentElement
  root.classList.add('vt-viewer')
  root.dataset.vtViewer = 'close'

  const dismiss = imageDragY !== 0 ? computeDismissVisual(imageDragY) : null
  const startOffset = { x: imageDragX, y: imageDragY }
  const startScale = dismiss ? dismiss.scale : 1
  const startBackdropOpacity = dismiss ? dismiss.backdropOpacity : 1
  const startControlsOpacity = dismiss ? dismiss.controlsOpacity : 1
  if (imageDragX !== 0 || imageDragY !== 0)
    resetImageTouchState(false)

  try {
    const frameEl = imageFrameRef.value
    if (frameEl) {
      const anim = runLightboxCloseFlip({
        frameEl,
        backdropEl: imageBackdropRef.value,
        controlsEl: imageCaptionRef.value,
        sourceRect,
        startOffset,
        startScale,
        startBackdropOpacity,
        startControlsOpacity,
      })
      activeImageFlip = anim
      await anim.finished
    }
  }
  finally {
    setHiddenSourceImg(null)
    if (seq === imageVtSeq) {
      imageModel.value = undefined
      resetImageTouchState(false)
    }
    cleanupImageTransition(seq)
    imageSuppressNextClick = false
  }
}

useEventListener('pointerdown', (e) => {
  if (e.target instanceof HTMLImageElement) {
    lastProsePointerDown = {
      target: e.target,
      x: e.clientX,
      y: e.clientY,
      scrollY: window.scrollY,
      time: performance.now(),
    }
  }
  else {
    lastProsePointerDown = null
  }
}, { passive: true })

useEventListener('click', (e) => {
  const path = Array.from(e.composedPath())
  const first = path[0] as HTMLImageElement
  if (!(first instanceof HTMLElement))
    return
  if (first.tagName !== 'IMG')
    return
  if (first.classList.contains('no-preview'))
    return
  if (path.some(el => el instanceof HTMLElement && ['A', 'BUTTON'].includes(el.tagName)))
    return
  if (!path.some(el => el instanceof HTMLElement && (el.classList.contains('prose') || el.classList.contains('photos'))))
    return

  // Ignore drags or scrolls without adding artificial click latency.
  const down = lastProsePointerDown
  lastProsePointerDown = null
  if (down && down.target === first && performance.now() - down.time < 1200) {
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 10 || Math.abs(window.scrollY - down.scrollY) > 10)
      return
  }

  void openImageModel(first)
})

onKeyStroke('ArrowRight', (e) => {
  if (!imageModel.value || imageModel.value.dataset.photoIndex == null)
    return

  const index = Number.parseInt(imageModel.value.dataset.photoIndex)
  const nextIndex = index + 1
  const nextImg = document.querySelector(`img[data-photo-index="${nextIndex}"]`) as HTMLImageElement | null
  if (nextImg) {
    setImageModel(nextImg)
    e.preventDefault()
  }
})

onKeyStroke('ArrowLeft', (e) => {
  if (!imageModel.value || imageModel.value.dataset.photoIndex == null)
    return

  const index = Number.parseInt(imageModel.value.dataset.photoIndex)
  const prevIndex = index - 1
  const prevImg = document.querySelector(`img[data-photo-index="${prevIndex}"]`) as HTMLImageElement | null
  if (prevImg) {
    setImageModel(prevImg)
    e.preventDefault()
  }
})

onKeyStroke('Escape', (e) => {
  if (imageModel.value) {
    void closeImageModel()
    e.preventDefault()
  }
})

watch(imageModel, (model) => {
  if (!import.meta.client)
    return
  if (model) {
    if (!releaseImageOverlay)
      releaseImageOverlay = acquireDarkOverlay()
  }
  else {
    releaseImageOverlay?.()
    releaseImageOverlay = null
  }
})

watch(() => route.fullPath, () => {
  if (imageModel.value) {
    activeImageFlip?.cancel()
    activeImageFlip = null
    setHiddenSourceImg(null)
    imageModel.value = undefined
    cleanupImageTransition()
  }
})

onUnmounted(() => {
  activeImageFlip?.cancel()
  activeImageFlip = null
  setHiddenSourceImg(null)
  releaseImageOverlay?.()
  releaseImageOverlay = null
  resetImageTouchState(false)
  cleanupImageTransition()
})
</script>

<template>
  <ClientOnly>
    <AsyncArtDots v-if="artDotsReady" />
  </ClientOnly>
  <NavBar />
  <main class="vt-main px-7 py-10 of-x-hidden">
    <SubNav v-if="showSubNav" class="vt-sub-nav" />
    <AdminNav v-else-if="showAdminNav" class="vt-admin-nav" />
    <NuxtPage />
    <Footer />
  </main>
  <Transition :name="imageDialogTransitionName" :css="!isImageTransitioning">
    <div
      v-if="imageModel"
      role="dialog"
      aria-modal="true"
      :aria-label="imageAlt || 'Image preview'"
      class="fixed inset-0 z-500 flex items-center justify-center p-4 sm:p-8 touch-none cursor-pointer"
      @click="onImageDialogClick"
      @touchstart.passive="onImageTouchStart"
      @touchmove.passive="onImageTouchMove"
      @touchend="onImageTouchEnd"
      @touchcancel="resetImageTouchState(true)"
    >
      <div
        ref="imageBackdropRef"
        aria-hidden="true"
        class="fixed inset-0 bg-black/90 pointer-events-none"
      />
      <div
        ref="imageStageRef"
        class="app-lightbox-stage relative z-1 w-full h-full flex items-center justify-center pointer-events-none"
      >
        <div
          ref="imageFrameRef"
          class="relative overflow-hidden rounded-sm flex items-center justify-center"
          :class="imageFrameStyle ? '' : 'max-w-full max-h-full'"
          :style="imageFrameStyle"
        >
          <img
            :src="imageModel.currentSrc || imageModel.src"
            :alt="imageModel.alt"
            class="photo-hdr-bloom no-preview block m-0! object-contain"
            :class="imageFrameStyle ? 'w-full h-full' : 'max-w-full max-h-full w-auto h-auto'"
          >
        </div>
      </div>
      <div
        v-if="imageAlt"
        ref="imageCaptionRef"
        class="text-white bg-black/70 fixed right-5 bottom-[max(1.25rem,env(safe-area-inset-bottom))] px-2 py-1 flex justify-center items-center text-xs rounded-sm pointer-events-none"
      >
        {{ imageAlt }}
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.app-lightbox-stage {
  container-type: size;
}
</style>
