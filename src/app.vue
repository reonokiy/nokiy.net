<script setup lang="ts">
import type { CSSProperties } from 'vue'
import type { SiteRuntimeConfig } from '#shared/atproto'
import { getPayloadCachedData } from '~/logics/cache'
import { beginExclusiveTransition, canUseViewTransitions } from '~/logics/view-transition'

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
const imageMorph = ref(false)
const imageDragY = ref(0)
const imageDragging = ref(false)

let imageVtSeq = 0
let activeImageTransition: ViewTransition | null = null
let activeSourceImg: HTMLImageElement | null = null
let releaseImageScope: (() => void) | null = null
let imageTouchStartX = 0
let imageTouchStartY = 0
let imageTrackingTouch = false
let imageSuppressNextClick = false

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

const imageFrameVtStyle = computed<CSSProperties | undefined>(() =>
  imageModel.value && isImageTransitioning.value && imageMorph.value
    ? { viewTransitionName: 'vt-viewer-photo' }
    : undefined,
)

const imageControlsVtStyle = computed<CSSProperties | undefined>(() =>
  imageModel.value && isImageTransitioning.value
    ? { viewTransitionName: 'vt-viewer-controls' }
    : undefined,
)

const imageBackdropStyle = computed<CSSProperties | undefined>(() => {
  if (imageDragY.value === 0)
    return undefined
  const alpha = Math.max(0.45, 0.9 * (1 - Math.abs(imageDragY.value) / 420))
  return {
    backgroundColor: `rgba(0, 0, 0, ${alpha.toFixed(3)})`,
  }
})

const imageDragStyle = computed<CSSProperties | undefined>(() => {
  if (!imageDragging.value && imageDragY.value === 0)
    return undefined
  return {
    transform: `translate3d(0, ${imageDragY.value}px, 0)`,
    transition: imageDragging.value ? 'none' : 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
  }
})

function resetImageTouchState() {
  imageTrackingTouch = false
  imageDragging.value = false
  imageDragY.value = 0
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
  imageTrackingTouch = true
}

function onImageTouchMove(event: TouchEvent) {
  if (!imageTrackingTouch || event.touches.length !== 1)
    return
  const dx = event.touches[0]!.clientX - imageTouchStartX
  const dy = event.touches[0]!.clientY - imageTouchStartY
  if (!imageDragging.value && Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx) * 1.2)
    imageDragging.value = true
  if (imageDragging.value)
    imageDragY.value = dy
}

function onImageTouchEnd(event: TouchEvent) {
  if (!imageTrackingTouch)
    return
  imageTrackingTouch = false
  const touch = event.changedTouches[0]
  if (!touch) {
    resetImageTouchState()
    return
  }
  const dx = touch.clientX - imageTouchStartX
  const dy = touch.clientY - imageTouchStartY
  if (Math.abs(dy) > 56 && Math.abs(dy) > Math.abs(dx) * 1.3) {
    imageSuppressNextClick = true
    imageDragging.value = false
    void closeImageModel()
  }
  else if (Math.hypot(dx, dy) < 12) {
    imageSuppressNextClick = true
    resetImageTouchState()
    event.preventDefault()
    void closeImageModel()
  }
  else {
    resetImageTouchState()
  }
}

function isImgInViewport(el?: HTMLImageElement | null): boolean {
  if (!el || !el.isConnected)
    return false
  const rect = el.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight
}

function clearSourceImgTransitionName() {
  if (activeSourceImg) {
    activeSourceImg.style.viewTransitionName = ''
    activeSourceImg = null
  }
}

function cleanupImageTransition(seq?: number) {
  if (seq !== undefined && seq !== imageVtSeq)
    return
  activeImageTransition = null
  imageVtState.value = 'idle'
  imageMorph.value = false
  clearSourceImgTransitionName()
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
  const current = activeImageTransition
  activeImageTransition = null
  if (current) {
    try {
      current.skipTransition()
    }
    catch {}
    await current.finished.catch(() => {})
  }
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

  if (!canUseViewTransitions()) {
    setImageModel(img)
    return
  }

  const seq = ++imageVtSeq
  const canMorph = isImgInViewport(img)
  releaseImageScope = beginExclusiveTransition('viewer', () => {
    void interruptImageTransition()
  })
  imageMorph.value = canMorph
  imageVtState.value = 'opening'
  if (canMorph) {
    img.style.viewTransitionName = 'vt-viewer-photo'
    activeSourceImg = img
  }
  const root = document.documentElement
  root.classList.add('vt-viewer')
  root.dataset.vtViewer = 'open'
  await nextTick()
  if (seq !== imageVtSeq)
    return

  try {
    const transition = document.startViewTransition(async () => {
      clearSourceImgTransitionName()
      setImageModel(img)
      await nextTick()
    })
    activeImageTransition = transition
    transition.ready.catch(() => {})
    await transition.finished
  }
  catch {
    if (seq === imageVtSeq)
      setImageModel(img)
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

  if (!canUseViewTransitions()) {
    imageModel.value = undefined
    resetImageTouchState()
    imageSuppressNextClick = false
    return
  }

  const seq = ++imageVtSeq
  const canMorph = isImgInViewport(targetImg)
  releaseImageScope = beginExclusiveTransition('viewer', () => {
    void interruptImageTransition()
  })
  imageMorph.value = canMorph
  imageVtState.value = 'closing'
  const root = document.documentElement
  root.classList.add('vt-viewer')
  root.dataset.vtViewer = 'close'
  await nextTick()
  if (seq !== imageVtSeq)
    return

  try {
    const transition = document.startViewTransition(async () => {
      imageModel.value = undefined
      resetImageTouchState()
      if (canMorph) {
        targetImg.style.viewTransitionName = 'vt-viewer-photo'
        activeSourceImg = targetImg
      }
      await nextTick()
    })
    activeImageTransition = transition
    transition.ready.catch(() => {})
    await transition.finished
  }
  catch {
    if (seq === imageVtSeq) {
      imageModel.value = undefined
      resetImageTouchState()
    }
  }
  finally {
    cleanupImageTransition(seq)
    resetImageTouchState()
    imageSuppressNextClick = false
  }
}

useEventListener('click', async (e) => {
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

  // Do not open image when they are moving. Mainly for mobile to avoid conflict with hovering behavior.
  const pos = first.getBoundingClientRect()
  await new Promise(resolve => setTimeout(resolve, 50))
  const newPos = first.getBoundingClientRect()
  if (pos.left !== newPos.left || pos.top !== newPos.top)
    return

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

watch(() => route.fullPath, () => {
  if (imageModel.value) {
    imageModel.value = undefined
    cleanupImageTransition()
  }
})

onUnmounted(() => {
  cleanupImageTransition()
})
</script>

<template>
  <ClientOnly>
    <ArtDots />
  </ClientOnly>
  <NavBar />
  <main class="vt-main px-7 py-10 of-x-hidden">
    <SubNav v-if="showSubNav" class="vt-sub-nav" />
    <AdminNav v-else-if="showAdminNav" class="vt-admin-nav" />
    <NuxtPage />
    <Footer :key="normalizedPath" />
  </main>
  <Transition :name="imageDialogTransitionName" :css="!isImageTransitioning">
    <div
      v-if="imageModel"
      role="dialog"
      aria-modal="true"
      :aria-label="imageAlt || 'Image preview'"
      class="fixed inset-0 z-500 bg-black/90 flex items-center justify-center p-4 sm:p-8 touch-none cursor-pointer"
      :style="imageBackdropStyle"
      @click="onImageDialogClick"
      @touchstart.passive="onImageTouchStart"
      @touchmove.passive="onImageTouchMove"
      @touchend="onImageTouchEnd"
      @touchcancel="resetImageTouchState"
    >
      <div
        class="app-lightbox-stage relative w-full h-full flex items-center justify-center pointer-events-none"
        :style="imageDragStyle"
      >
        <div
          class="relative overflow-hidden rounded-sm flex items-center justify-center"
          :class="imageFrameStyle ? '' : 'max-w-full max-h-full'"
          :style="[imageFrameStyle, imageFrameVtStyle]"
        >
          <img
            :src="imageModel.currentSrc || imageModel.src"
            :alt="imageModel.alt"
            class="no-preview block m-0! object-contain"
            :class="imageFrameStyle ? 'w-full h-full' : 'max-w-full max-h-full w-auto h-auto'"
          >
        </div>
      </div>
      <div
        v-if="imageAlt"
        class="text-white bg-black/70 fixed right-5 bottom-[max(1.25rem,env(safe-area-inset-bottom))] px-2 py-1 flex justify-center items-center text-xs rounded-sm pointer-events-none"
        :style="imageControlsVtStyle"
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
