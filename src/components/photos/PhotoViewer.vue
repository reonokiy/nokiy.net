<script setup lang="ts">
import type { CSSProperties } from 'vue'
import type { AdaptiveImageFormat, PhotoItem } from '#shared/atproto'
import type { LossyAdaptiveImageFormat } from './helpers'
import type { RectLike, RunningFlipAnimation } from '~/logics/lightbox-flip'
import IconArrowLeft from '~icons/ri/arrow-left-s-line'
import IconArrowRight from '~icons/ri/arrow-right-s-line'
import IconClose from '~icons/ri/close-line'
import { useImageFormatSupport } from '~/logics/image-support'
import { runLightboxCloseFlip, runLightboxOpenFlip } from '~/logics/lightbox-flip'
import {
  computeDismissVisual,
  resolveSpringEasing,
  rubberBand,
  rubberBandClamp,
  shouldCommitSwipe,
} from '~/logics/motion'
import { acquireDarkOverlay } from '~/logics/overlay-state'
import {
  extractBlobFormatFromUrl,
  getPhotoPlaceholderStyle,
  getPreferredPhotoUrl,
  hasPhotoSourceLoaded,
  isAdaptiveImagePath,
  prewarmPhotoUrl,
  resolveLossyImageFormat,
  shouldSkipPhotoPreload,
  waitForAnyImageReady,
} from './helpers'

const props = defineProps<{
  open: boolean
  photos: PhotoItem[]
  currentIndex: number
  transitioning?: boolean
}>()

const emit = defineEmits<{
  close: []
  indexChange: [index: number]
}>()

const MIN_SCALE = 1
const MAX_SCALE = 8
const ZOOM_STEP = 0.5
const DOUBLE_CLICK_SCALE = 2.5

const stageRef = ref<HTMLDivElement>()
const backdropRef = ref<HTMLDivElement>()
const stageTransformRef = ref<HTMLDivElement>()
const frameRef = ref<HTMLDivElement>()
const controlsRef = ref<HTMLDivElement>()
const filmstripWrapRef = ref<HTMLDivElement>()
const viewerPreviewRef = ref<{ imgRef?: HTMLImageElement }>()
const viewerPhotoRef = ref<{ imgRef?: HTMLImageElement }>()
const viewerPreviewEl = computed(() => viewerPreviewRef.value?.imgRef)
const viewerImgEl = computed(() => viewerPhotoRef.value?.imgRef)
const preferredAdaptiveFormat = useState<AdaptiveImageFormat | undefined>('adaptive-photo-format', () => undefined)
const preferredLossyFormat = useState<LossyAdaptiveImageFormat | undefined>('adaptive-photo-lossy-format', () => undefined)
const { preferredFormat, supportsAvif, supportsWebp } = useImageFormatSupport()

const loadedFullRkeys = ref<Record<string, boolean>>({})
const failedFullRkeys = ref<Record<string, boolean>>({})
const loadedPreviewRkeys = ref<Record<string, boolean>>({})
const failedPreviewRkeys = ref<Record<string, boolean>>({})
const settledPlaceholderRkeys = ref<Record<string, boolean>>({})
const upgradeReady = shallowRef(false)
const scale = ref(1)
const tx = ref(0)
const ty = ref(0)
const isInteracting = ref(false)
const showZoomLevel = ref(false)
const slideDir = ref<'next' | 'prev'>('next')

let activeFlipAnimation: RunningFlipAnimation | null = null

const currentPhoto = computed(() => props.photos[props.currentIndex])
const dialogTransitionName = computed(() => (props.transitioning ? '' : 'fade'))
const photoSlideTransitionName = computed(() =>
  props.transitioning ? '' : (slideDir.value === 'prev' ? 'viewer-slide-prev' : 'viewer-slide-next'),
)
const viewerFrameStyle = computed<CSSProperties | undefined>(() => {
  const photo = currentPhoto.value
  if (!photo?.width || !photo?.height || photo.width <= 0 || photo.height <= 0)
    return undefined
  const ratio = photo.width / photo.height
  return {
    aspectRatio: `${photo.width} / ${photo.height}`,
    width: `min(100cqw, calc(100cqh * ${ratio.toFixed(6)}))`,
  }
})
const viewerPlaceholderStyle = computed<CSSProperties>(() =>
  currentPhoto.value ? getPhotoPlaceholderStyle(currentPhoto.value) : {},
)
const viewerPreviewSrc = computed(() => currentPhoto.value?.url || currentPhoto.value?.originalUrl)
const viewerFullSrc = computed(() => currentPhoto.value?.originalUrl || currentPhoto.value?.url)
const hasViewerPreviewLayer = computed(() =>
  Boolean(viewerFrameStyle.value && viewerPreviewSrc.value && isAdaptiveImagePath(viewerPreviewSrc.value)),
)
const currentFullLoaded = computed(() => Boolean(currentPhoto.value && loadedFullRkeys.value[currentPhoto.value.rkey]))
const currentFullFailed = computed(() => Boolean(currentPhoto.value && failedFullRkeys.value[currentPhoto.value.rkey]))
const currentPreviewLoaded = computed(() => Boolean(currentPhoto.value && loadedPreviewRkeys.value[currentPhoto.value.rkey]))
const currentPreviewFailed = computed(() => Boolean(currentPhoto.value && failedPreviewRkeys.value[currentPhoto.value.rkey]))
const shouldRenderFullLayer = computed(() => upgradeReady.value || !hasViewerPreviewLayer.value)

let zoomBadgeTimer: ReturnType<typeof setTimeout> | null = null
let previousBodyOverflow = ''
let hasScrollLock = false
let releaseDarkOverlay: (() => void) | null = null
const placeholderSettleTimers = new Map<string, ReturnType<typeof setTimeout>>()

const activePointers = new Map<number, { x: number, y: number }>()
let gestureMode: 'none' | 'pan' | 'swipe' | 'pinch' = 'none'
let swipeAxis: 'none' | 'x' | 'y' = 'none'
let gestureStartX = 0
let gestureStartY = 0
let gestureStartTx = 0
let gestureStartTy = 0
let lastPointerX = 0
let lastPointerY = 0
let lastPointerTime = 0
let velocityX = 0
let velocityY = 0
let liveScale = 1
let liveTx = 0
let liveTy = 0
let cachedStageRect: DOMRect | null = null
let gestureRafId: number | null = null
let hasDragged = false
let pointerDownOnBackdrop = false
let suppressNextClick = false
let pinchStartDistance = 0
let pinchStartScale = 1
let pinchStartMidX = 0
let pinchStartMidY = 0

const isZoomed = computed(() => scale.value > 1.02)
const showFilmstrip = computed(() => props.photos.length > 1 && !isZoomed.value)
const hasPrevious = computed(() => props.currentIndex > 0)
const hasNext = computed(() => props.currentIndex < props.photos.length - 1)

function applyGestureVisual(nextTx: number, nextTy: number, nextScale: number, animate: boolean) {
  const isVerticalDismiss = nextScale <= 1.02 && nextTy !== 0
  const dismiss = isVerticalDismiss ? computeDismissVisual(nextTy) : null
  const effectiveScale = dismiss ? dismiss.scale : nextScale
  const springEasing = resolveSpringEasing('settle')

  const el = stageTransformRef.value
  if (el) {
    el.style.transition = animate ? `transform 320ms ${springEasing}` : 'none'
    el.style.transform = effectiveScale === 1 && nextTx === 0 && nextTy === 0
      ? ''
      : `translate3d(${nextTx}px, ${nextTy}px, 0) scale(${effectiveScale.toFixed(5)})`
  }
  const backdrop = backdropRef.value
  if (backdrop) {
    backdrop.style.transition = animate ? 'opacity 240ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
    backdrop.style.opacity = dismiss ? dismiss.backdropOpacity.toFixed(3) : ''
  }
  const controls = controlsRef.value
  if (controls) {
    controls.style.transition = animate ? 'opacity 220ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
    controls.style.opacity = dismiss ? dismiss.controlsOpacity.toFixed(3) : ''
  }
  const filmstrip = filmstripWrapRef.value
  if (filmstrip) {
    filmstrip.style.transition = animate ? 'opacity 220ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none'
    filmstrip.style.opacity = dismiss ? dismiss.controlsOpacity.toFixed(3) : ''
  }
}

function cancelGestureRaf() {
  if (gestureRafId !== null) {
    cancelAnimationFrame(gestureRafId)
    gestureRafId = null
  }
}

function scheduleGestureVisual() {
  if (gestureRafId !== null)
    return
  gestureRafId = requestAnimationFrame(() => {
    gestureRafId = null
    applyGestureVisual(liveTx, liveTy, liveScale, false)
  })
}

function schedulePlaceholderSettle(rkey: string) {
  if (settledPlaceholderRkeys.value[rkey] || placeholderSettleTimers.has(rkey))
    return
  if (!import.meta.client) {
    settledPlaceholderRkeys.value[rkey] = true
    return
  }
  placeholderSettleTimers.set(rkey, setTimeout(() => {
    placeholderSettleTimers.delete(rkey)
    settledPlaceholderRkeys.value[rkey] = true
  }, 220))
}

function clearZoomTimer() {
  if (zoomBadgeTimer) {
    clearTimeout(zoomBadgeTimer)
    zoomBadgeTimer = null
  }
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

function resetTransform(immediate = true) {
  cancelGestureRaf()
  cachedStageRect = null
  isInteracting.value = Boolean(immediate && import.meta.client)
  liveScale = 1
  liveTx = 0
  liveTy = 0
  scale.value = 1
  tx.value = 0
  ty.value = 0
  applyGestureVisual(0, 0, 1, !immediate)
  showZoomLevel.value = false
  clearZoomTimer()
  if (immediate && import.meta.client && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      isInteracting.value = false
    })
  }
  else {
    isInteracting.value = false
  }
}

function flashZoomBadge() {
  showZoomLevel.value = true
  clearZoomTimer()
  zoomBadgeTimer = setTimeout(() => {
    showZoomLevel.value = false
    zoomBadgeTimer = null
  }, 1600)
}

function getStageRect(): DOMRect | null {
  if (cachedStageRect)
    return cachedStageRect
  return stageRef.value?.getBoundingClientRect() ?? null
}

function getRenderedBounds(nextScale: number, rectOverride?: DOMRect | null) {
  const rect = rectOverride ?? getStageRect()
  if (!rect)
    return { maxX: 0, maxY: 0 }

  const imgW = currentPhoto.value?.width || viewerImgEl.value?.naturalWidth || viewerPreviewEl.value?.naturalWidth || rect.width
  const imgH = currentPhoto.value?.height || viewerImgEl.value?.naturalHeight || viewerPreviewEl.value?.naturalHeight || rect.height
  const stageRatio = rect.width / Math.max(1, rect.height)
  const imgRatio = imgW / Math.max(1, imgH)

  let fittedW = rect.width
  let fittedH = rect.height
  if (imgRatio > stageRatio)
    fittedH = rect.width / imgRatio
  else
    fittedW = rect.height * imgRatio

  return {
    maxX: Math.max(0, (fittedW * nextScale - rect.width) / 2),
    maxY: Math.max(0, (fittedH * nextScale - rect.height) / 2),
  }
}

function clampPan(nextTx: number, nextTy: number, nextScale: number, rectOverride?: DOMRect | null) {
  if (nextScale <= 1.02)
    return { x: 0, y: 0 }
  const { maxX, maxY } = getRenderedBounds(nextScale, rectOverride)
  return {
    x: Math.max(-maxX, Math.min(maxX, nextTx)),
    y: Math.max(-maxY, Math.min(maxY, nextTy)),
  }
}

function computeZoomState(
  baseScale: number,
  baseTx: number,
  baseTy: number,
  targetScale: number,
  focalClientX?: number,
  focalClientY?: number,
  rectOverride?: DOMRect | null,
) {
  const clampedScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, targetScale))
  if (clampedScale <= 1.02)
    return { scale: 1, x: 0, y: 0 }

  let nextTx = baseTx
  let nextTy = baseTy
  const rect = rectOverride ?? getStageRect()

  if (focalClientX !== undefined && focalClientY !== undefined && rect) {
    const dx = focalClientX - (rect.left + rect.width / 2)
    const dy = focalClientY - (rect.top + rect.height / 2)
    const ratio = clampedScale / baseScale
    nextTx = dx - (dx - baseTx) * ratio
    nextTy = dy - (dy - baseTy) * ratio
  }
  else {
    const ratio = clampedScale / baseScale
    nextTx = baseTx * ratio
    nextTy = baseTy * ratio
  }

  const clampedPan = clampPan(nextTx, nextTy, clampedScale, rect)
  return {
    scale: clampedScale,
    x: clampedPan.x,
    y: clampedPan.y,
  }
}

function applyZoom(targetScale: number, focalClientX?: number, focalClientY?: number, animate = true) {
  isInteracting.value = !animate
  const next = computeZoomState(scale.value, tx.value, ty.value, targetScale, focalClientX, focalClientY)
  liveScale = next.scale
  liveTx = next.x
  liveTy = next.y
  scale.value = next.scale
  tx.value = next.x
  ty.value = next.y
  applyGestureVisual(next.x, next.y, next.scale, animate)
  flashZoomBadge()
}

function goPrevious() {
  if (hasPrevious.value)
    emit('indexChange', props.currentIndex - 1)
}

function goNext() {
  if (hasNext.value)
    emit('indexChange', props.currentIndex + 1)
}

function zoomInStep() {
  applyZoom(Math.round((scale.value + ZOOM_STEP) * 10) / 10, undefined, undefined, true)
}

function zoomOutStep() {
  applyZoom(Math.round((scale.value - ZOOM_STEP) * 10) / 10, undefined, undefined, true)
}

function resetZoom() {
  applyZoom(1, undefined, undefined, true)
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('button, a, .filmstrip-container'))
}

function onStageWheel(event: WheelEvent) {
  if (!props.open || !stageRef.value)
    return
  event.preventDefault()
  const multiplier = Math.min(1.35, Math.max(0.7, Math.exp(-event.deltaY * 0.0022)))
  applyZoom(scale.value * multiplier, event.clientX, event.clientY, false)
}

function onStageDblClick(event: MouseEvent) {
  if (isInteractiveTarget(event.target))
    return
  if (isZoomed.value)
    applyZoom(1, undefined, undefined, true)
  else
    applyZoom(DOUBLE_CLICK_SCALE, event.clientX, event.clientY, true)
}

function isPhotoFrameTarget(target: EventTarget | null): boolean {
  return target === viewerImgEl.value || (target instanceof Element && Boolean(target.closest('.viewer-photo-frame')))
}

function onStageClick(event: MouseEvent) {
  if (suppressNextClick) {
    suppressNextClick = false
    return
  }
  if (isInteractiveTarget(event.target))
    return
  if (hasDragged) {
    hasDragged = false
    return
  }
  if (isZoomed.value || isPhotoFrameTarget(event.target))
    return
  emit('close')
}

function tryCaptureStagePointer(pointerId: number) {
  try {
    stageRef.value?.setPointerCapture?.(pointerId)
  }
  catch {
    // Ignore when the pointer is no longer active (e.g. cancelled or synthetic events).
  }
}

function onStagePointerDown(event: PointerEvent) {
  if (isInteractiveTarget(event.target))
    return
  if (event.pointerType === 'mouse' && event.button !== 0)
    return

  hasDragged = false
  pointerDownOnBackdrop = !isPhotoFrameTarget(event.target)
  activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  cachedStageRect = stageRef.value?.getBoundingClientRect() ?? null
  liveScale = scale.value
  liveTx = tx.value
  liveTy = ty.value

  if (activePointers.size === 2) {
    const pts = [...activePointers.values()]
    const p1 = pts[0]!
    const p2 = pts[1]!
    gestureMode = 'pinch'
    swipeAxis = 'none'
    isInteracting.value = true
    pinchStartDistance = Math.hypot(p2.x - p1.x, p2.y - p1.y)
    pinchStartScale = liveScale
    pinchStartMidX = (p1.x + p2.x) / 2
    pinchStartMidY = (p1.y + p2.y) / 2
    tryCaptureStagePointer(event.pointerId)
    return
  }

  if (activePointers.size === 1) {
    gestureStartX = event.clientX
    gestureStartY = event.clientY
    lastPointerX = event.clientX
    lastPointerY = event.clientY
    lastPointerTime = performance.now()
    velocityX = 0
    velocityY = 0
    gestureStartTx = liveTx
    gestureStartTy = liveTy
    swipeAxis = 'none'
    if (isZoomed.value) {
      gestureMode = 'pan'
      isInteracting.value = true
      tryCaptureStagePointer(event.pointerId)
    }
    else if (event.pointerType === 'touch') {
      gestureMode = 'swipe'
      tryCaptureStagePointer(event.pointerId)
    }
    else {
      gestureMode = 'none'
      activePointers.delete(event.pointerId)
      cachedStageRect = null
    }
  }
}

function onStagePointerMove(event: PointerEvent) {
  if (!activePointers.has(event.pointerId))
    return
  activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY })

  const now = performance.now()
  const dt = now - lastPointerTime
  if (dt > 0) {
    const instVx = (event.clientX - lastPointerX) / dt
    const instVy = (event.clientY - lastPointerY) / dt
    velocityX = velocityX * 0.35 + instVx * 0.65
    velocityY = velocityY * 0.35 + instVy * 0.65
    lastPointerX = event.clientX
    lastPointerY = event.clientY
    lastPointerTime = now
  }

  if (gestureMode === 'pinch' && activePointers.size >= 2 && pinchStartDistance > 0) {
    hasDragged = true
    const pts = [...activePointers.values()]
    const p1 = pts[0]!
    const p2 = pts[1]!
    const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y)
    const midX = (p1.x + p2.x) / 2
    const midY = (p1.y + p2.y) / 2
    const nextScale = pinchStartScale * (dist / pinchStartDistance)
    const zoomed = computeZoomState(liveScale, liveTx, liveTy, nextScale, pinchStartMidX, pinchStartMidY, cachedStageRect)
    liveScale = zoomed.scale
    liveTx = zoomed.x
    liveTy = zoomed.y
    if (liveScale > 1.02) {
      const clamped = clampPan(liveTx + (midX - pinchStartMidX) * 0.25, liveTy + (midY - pinchStartMidY) * 0.25, liveScale, cachedStageRect)
      liveTx = clamped.x
      liveTy = clamped.y
    }
    if ((scale.value > 1.02) !== (liveScale > 1.02))
      scale.value = liveScale
    pinchStartMidX = midX
    pinchStartMidY = midY
    scheduleGestureVisual()
    return
  }

  if (gestureMode === 'pan') {
    const dx = event.clientX - gestureStartX
    const dy = event.clientY - gestureStartY
    if (Math.hypot(dx, dy) > 5)
      hasDragged = true
    const { maxX, maxY } = getRenderedBounds(liveScale, cachedStageRect)
    liveTx = rubberBandClamp(gestureStartTx + dx, -maxX, maxX)
    liveTy = rubberBandClamp(gestureStartTy + dy, -maxY, maxY)
    scheduleGestureVisual()
    return
  }

  if (gestureMode === 'swipe' && !isZoomed.value) {
    const dx = event.clientX - gestureStartX
    const dy = event.clientY - gestureStartY
    if (swipeAxis === 'none' && Math.hypot(dx, dy) > 10) {
      if (Math.abs(dy) > Math.abs(dx) * 1.15) {
        swipeAxis = 'y'
        hasDragged = true
        isInteracting.value = true
      }
      else if (Math.abs(dx) > Math.abs(dy) * 1.15) {
        swipeAxis = 'x'
        if (props.photos.length > 1) {
          hasDragged = true
          isInteracting.value = true
        }
      }
    }
    if (swipeAxis === 'y') {
      liveTx = dx * 0.45
      liveTy = dy
      scheduleGestureVisual()
    }
    else if (swipeAxis === 'x' && props.photos.length > 1) {
      const resisted = (dx > 0 && !hasPrevious.value) || (dx < 0 && !hasNext.value)
      liveTx = resisted ? rubberBand(dx, 240, 0.42) : dx
      liveTy = 0
      scheduleGestureVisual()
    }
  }
}

function onStagePointerEnd(event: PointerEvent) {
  const prev = activePointers.get(event.pointerId)
  activePointers.delete(event.pointerId)

  let shouldClose = false
  let stepped = false
  if (gestureMode === 'swipe' && prev && !isZoomed.value) {
    const dx = event.clientX - gestureStartX
    const dy = event.clientY - gestureStartY
    const staleVelocity = performance.now() - lastPointerTime > 120
    const vx = staleVelocity ? 0 : velocityX
    const vy = staleVelocity ? 0 : velocityY

    if (
      swipeAxis === 'y'
      && Math.abs(dy) > Math.abs(dx) * 1.1
      && shouldCommitSwipe(dy, vy, { distanceThreshold: 64, velocityThreshold: 0.48, minFlickDistance: 22 })
    ) {
      hasDragged = true
      suppressNextClick = true
      shouldClose = true
    }
    else if (
      swipeAxis === 'x'
      && props.photos.length > 1
      && Math.abs(dx) > Math.abs(dy) * 1.2
      && shouldCommitSwipe(dx, vx, { distanceThreshold: 56, velocityThreshold: 0.45, minFlickDistance: 20 })
    ) {
      hasDragged = true
      if (dx > 0 && hasPrevious.value) {
        stepped = true
        cancelGestureRaf()
        liveTx = 0
        liveTy = 0
        applyGestureVisual(0, 0, liveScale, false)
        goPrevious()
      }
      else if (dx < 0 && hasNext.value) {
        stepped = true
        cancelGestureRaf()
        liveTx = 0
        liveTy = 0
        applyGestureVisual(0, 0, liveScale, false)
        goNext()
      }
    }
    else if (event.type === 'pointerup' && event.pointerType === 'touch' && pointerDownOnBackdrop && !hasDragged && Math.hypot(dx, dy) < 12) {
      suppressNextClick = true
      shouldClose = true
    }
  }

  if (activePointers.size === 0) {
    cancelGestureRaf()
    const stageRectSnapshot = cachedStageRect
    cachedStageRect = null
    const wasPinch = gestureMode === 'pinch'
    const wasSwipe = gestureMode === 'swipe'
    const wasPan = gestureMode === 'pan'
    gestureMode = 'none'
    swipeAxis = 'none'
    pointerDownOnBackdrop = false
    isInteracting.value = false

    if (wasSwipe && !shouldClose && !stepped) {
      liveTx = 0
      liveTy = 0
      tx.value = 0
      ty.value = 0
      applyGestureVisual(0, 0, liveScale, true)
    }
    else if (wasPan && !shouldClose && !stepped) {
      const clamped = clampPan(liveTx, liveTy, liveScale, stageRectSnapshot)
      const needsBounce = Math.abs(clamped.x - liveTx) > 0.5 || Math.abs(clamped.y - liveTy) > 0.5
      liveTx = clamped.x
      liveTy = clamped.y
      scale.value = liveScale
      tx.value = liveTx
      ty.value = liveTy
      applyGestureVisual(liveTx, liveTy, liveScale, needsBounce)
    }
    else if (!shouldClose && !stepped) {
      scale.value = liveScale
      tx.value = liveTx
      ty.value = liveTy
      applyGestureVisual(liveTx, liveTy, liveScale, false)
      if (wasPinch)
        flashZoomBadge()
    }
  }

  if (shouldClose)
    emit('close')
}

function handleFullLoad(rkey: string) {
  loadedFullRkeys.value[rkey] = true
  failedFullRkeys.value[rkey] = false
  schedulePlaceholderSettle(rkey)
}

function handleFullError(rkey: string) {
  failedFullRkeys.value[rkey] = true
  if (!loadedPreviewRkeys.value[rkey])
    loadedFullRkeys.value[rkey] = true
  schedulePlaceholderSettle(rkey)
}

function handlePreviewLoad(rkey: string) {
  loadedPreviewRkeys.value[rkey] = true
  failedPreviewRkeys.value[rkey] = false
  schedulePlaceholderSettle(rkey)
}

function handlePreviewError(rkey: string) {
  failedPreviewRkeys.value[rkey] = true
}

function settlePlaceholderImmediately(rkey: string) {
  const timer = placeholderSettleTimers.get(rkey)
  if (timer) {
    clearTimeout(timer)
    placeholderSettleTimers.delete(rkey)
  }
  settledPlaceholderRkeys.value[rkey] = true
}

function syncViewerImagesLoaded() {
  const rkey = currentPhoto.value?.rkey
  if (!rkey)
    return
  const fullEl = viewerImgEl.value
  if (fullEl?.complete && fullEl.naturalWidth > 0) {
    loadedFullRkeys.value[rkey] = true
    failedFullRkeys.value[rkey] = false
    settlePlaceholderImmediately(rkey)
  }
  const previewEl = viewerPreviewEl.value
  if (previewEl?.complete && previewEl.naturalWidth > 0) {
    loadedPreviewRkeys.value[rkey] = true
    failedPreviewRkeys.value[rkey] = false
    settlePlaceholderImmediately(rkey)
  }
}

async function waitForImageReady(timeoutMs = 120): Promise<void> {
  if (!import.meta.client)
    return
  await waitForAnyImageReady([viewerImgEl.value, viewerPreviewEl.value], timeoutMs)
  syncViewerImagesLoaded()
}

function preloadAdjacentPhotos() {
  if (!import.meta.client || !props.open || !upgradeReady.value || shouldSkipPhotoPreload())
    return
  const format = preferredFormat.value
    ?? extractBlobFormatFromUrl(viewerImgEl.value?.currentSrc)
    ?? preferredAdaptiveFormat.value
  const lossyFormat = resolveLossyImageFormat({
    avif: supportsAvif.value,
    webp: supportsWebp.value,
  }) ?? preferredLossyFormat.value
  for (const candidate of [props.photos[props.currentIndex - 1], props.photos[props.currentIndex + 1]]) {
    if (!candidate)
      continue
    const previewSrc = candidate.url || candidate.originalUrl
    if (lossyFormat && previewSrc && isAdaptiveImagePath(previewSrc))
      prewarmPhotoUrl(getPreferredPhotoUrl(previewSrc, { width: 1200, format: lossyFormat }))
    const fullSrc = candidate.originalUrl || candidate.url
    if (format && fullSrc && isAdaptiveImagePath(fullSrc))
      prewarmPhotoUrl(getPreferredPhotoUrl(fullSrc, { width: 2400, format }))
  }
}

function cancelFlipAnimation() {
  activeFlipAnimation?.cancel()
  activeFlipAnimation = null
}

async function playOpenFlip(sourceRect?: RectLike | null): Promise<void> {
  if (!import.meta.client)
    return
  cancelFlipAnimation()
  upgradeReady.value = false
  await nextTick()
  const frameEl = frameRef.value
  if (!frameEl) {
    upgradeReady.value = true
    lockBodyScroll()
    preloadAdjacentPhotos()
    return
  }
  const anim = runLightboxOpenFlip({
    frameEl,
    backdropEl: backdropRef.value,
    controlsEl: controlsRef.value,
    sourceRect,
  })
  activeFlipAnimation = anim
  await anim.finished
  if (activeFlipAnimation === anim)
    activeFlipAnimation = null
  if (props.open) {
    upgradeReady.value = true
    lockBodyScroll()
    preloadAdjacentPhotos()
  }
}

async function playCloseFlip(sourceRect?: RectLike | null): Promise<void> {
  if (!import.meta.client)
    return
  cancelFlipAnimation()
  cancelGestureRaf()
  const frameEl = frameRef.value
  if (!frameEl)
    return
  const isDragDismiss = !isZoomed.value && liveTy !== 0
  const dismiss = isDragDismiss ? computeDismissVisual(liveTy) : null
  const startOffset = isZoomed.value ? { x: 0, y: 0 } : { x: liveTx, y: liveTy }
  const startScale = dismiss ? dismiss.scale : 1
  const startBackdropOpacity = dismiss ? dismiss.backdropOpacity : 1
  const startControlsOpacity = dismiss ? dismiss.controlsOpacity : 1
  if (!isZoomed.value && (liveTx !== 0 || liveTy !== 0)) {
    liveTx = 0
    liveTy = 0
    tx.value = 0
    ty.value = 0
    applyGestureVisual(0, 0, 1, false)
  }
  const anim = runLightboxCloseFlip({
    frameEl,
    backdropEl: backdropRef.value,
    controlsEl: controlsRef.value,
    filmstripEl: filmstripWrapRef.value,
    sourceRect: isZoomed.value ? null : sourceRect,
    startOffset,
    startScale,
    startBackdropOpacity,
    startControlsOpacity,
  })
  activeFlipAnimation = anim
  await anim.finished
  if (activeFlipAnimation === anim)
    activeFlipAnimation = null
}

watch(() => props.open, (isOpen) => {
  if (!import.meta.client)
    return
  if (isOpen) {
    if (!releaseDarkOverlay)
      releaseDarkOverlay = acquireDarkOverlay()
    if (!props.transitioning) {
      upgradeReady.value = true
      lockBodyScroll()
      preloadAdjacentPhotos()
    }
  }
  else {
    cancelFlipAnimation()
    upgradeReady.value = false
    releaseDarkOverlay?.()
    releaseDarkOverlay = null
    clearZoomTimer()
    activePointers.clear()
    gestureMode = 'none'
    swipeAxis = 'none'
    hasDragged = false
    pointerDownOnBackdrop = false
    suppressNextClick = false
    resetTransform(true)
    unlockBodyScroll()
  }
}, { immediate: true })

watch(() => props.open, (isOpen) => {
  if (import.meta.client && isOpen)
    syncViewerImagesLoaded()
}, { immediate: true, flush: 'post' })

watch(() => props.currentIndex, (nextIndex, prevIndex) => {
  if (typeof prevIndex === 'number' && nextIndex !== prevIndex)
    slideDir.value = nextIndex < prevIndex ? 'prev' : 'next'
  activePointers.clear()
  gestureMode = 'none'
  hasDragged = false
  resetTransform(true)
  preloadAdjacentPhotos()
})

watch([preferredFormat, supportsAvif, supportsWebp, preferredLossyFormat], () => {
  if (props.open && upgradeReady.value)
    preloadAdjacentPhotos()
})

defineExpose({
  isZoomed,
  waitForImageReady,
  playOpenFlip,
  playCloseFlip,
  cancelFlipAnimation,
})

onMounted(() => {
  useEventListener(window, 'keydown', (event: KeyboardEvent) => {
    if (!props.open)
      return
    const target = event.target as HTMLElement | null
    if (target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable))
      return
    if (event.metaKey || event.ctrlKey || event.altKey)
      return

    if (event.key === 'Escape') {
      event.preventDefault()
      emit('close')
    }
    else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      goPrevious()
    }
    else if (event.key === 'ArrowRight') {
      event.preventDefault()
      goNext()
    }
    else if (event.key === '+' || event.key === '=') {
      event.preventDefault()
      zoomInStep()
    }
    else if (event.key === '-' || event.key === '_') {
      event.preventDefault()
      zoomOutStep()
    }
    else if (event.key === '0') {
      event.preventDefault()
      resetZoom()
    }
  })
})

onUnmounted(() => {
  cancelFlipAnimation()
  releaseDarkOverlay?.()
  releaseDarkOverlay = null
  cancelGestureRaf()
  for (const timer of placeholderSettleTimers.values())
    clearTimeout(timer)
  placeholderSettleTimers.clear()
  clearZoomTimer()
  unlockBodyScroll()
})
</script>

<template>
  <ClientOnly>
    <Teleport to="body">
      <Transition :name="dialogTransitionName" :css="!transitioning">
        <div
          v-if="open && currentPhoto"
          ref="stageRef"
          role="dialog"
          aria-modal="true"
          :aria-label="currentPhoto.caption || 'Photo viewer'"
          class="fixed inset-0 z-500 text-white select-none flex items-center justify-center overflow-hidden touch-none"
          :class="isZoomed ? (isInteracting ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-pointer'"
          @wheel="onStageWheel"
          @dblclick="onStageDblClick"
          @click="onStageClick"
          @pointerdown="onStagePointerDown"
          @pointermove="onStagePointerMove"
          @pointerup="onStagePointerEnd"
          @pointercancel="onStagePointerEnd"
        >
          <div
            ref="backdropRef"
            aria-hidden="true"
            class="fixed inset-0 bg-[#050505] pointer-events-none"
          />
          <div
            ref="stageTransformRef"
            class="relative z-1 w-full h-full flex items-center justify-center origin-center pointer-events-none"
            :class="[
              showFilmstrip ? 'p-4 pb-26 sm:p-10 sm:pb-28' : 'p-4 pb-12 sm:p-10 sm:pb-12',
              isZoomed || isInteracting ? 'will-change-transform' : '',
            ]"
          >
            <div class="viewer-stage-bounds relative w-full h-full flex items-center justify-center">
              <Transition
                :name="photoSlideTransitionName"
                :css="!transitioning"
                @before-enter="syncViewerImagesLoaded"
              >
                <div
                  ref="frameRef"
                  :key="currentPhoto.rkey"
                  class="viewer-photo-frame relative isolate overflow-hidden flex items-center justify-center pointer-events-auto"
                  :class="viewerFrameStyle ? '' : 'max-w-full max-h-full'"
                  :style="viewerFrameStyle"
                >
                  <div
                    v-if="currentPhoto.placeholder && !settledPlaceholderRkeys[currentPhoto.rkey] && !hasPhotoSourceLoaded(viewerPreviewSrc, 1200) && !hasPhotoSourceLoaded(viewerFullSrc, 2400)"
                    aria-hidden="true"
                    class="absolute z-0 pointer-events-none transition-opacity duration-200"
                    :class="currentPreviewLoaded || currentFullLoaded || currentFullFailed ? 'opacity-0' : 'opacity-100'"
                    :style="viewerPlaceholderStyle"
                  />
                  <AdaptivePhoto
                    v-if="hasViewerPreviewLayer"
                    ref="viewerPreviewRef"
                    :src="viewerPreviewSrc"
                    :blob-width="1200"
                    :lossless="false"
                    alt=""
                    :aria-hidden="true"
                    :width="currentPhoto.width"
                    :height="currentPhoto.height"
                    loading="eager"
                    decoding="async"
                    :draggable="false"
                    data-photo-layer="preview"
                    :img-class="[
                      'photo-hdr-bloom no-preview absolute inset-0 z-1 block w-full h-full object-contain m-0! select-none pointer-events-none transition-opacity duration-150',
                      currentPreviewFailed
                        ? 'opacity-0'
                        : (currentFullLoaded && !currentFullFailed ? 'opacity-0 delay-150' : 'opacity-100'),
                    ].join(' ')"
                    @load="handlePreviewLoad(currentPhoto.rkey)"
                    @error="handlePreviewError(currentPhoto.rkey)"
                  />
                  <AdaptivePhoto
                    v-if="shouldRenderFullLayer"
                    ref="viewerPhotoRef"
                    :src="viewerFullSrc"
                    :blob-width="2400"
                    :lossless="true"
                    :alt="currentPhoto.caption || currentPhoto.rkey"
                    :width="currentPhoto.width"
                    :height="currentPhoto.height"
                    loading="eager"
                    decoding="async"
                    fetchpriority="high"
                    :draggable="false"
                    data-photo-layer="full"
                    :img-class="[
                      viewerFrameStyle
                        ? 'photo-hdr-bloom no-preview relative z-2 block w-full h-full object-contain m-0! select-none transition-opacity duration-150'
                        : 'photo-hdr-bloom no-preview relative z-2 block max-w-full max-h-full w-auto h-auto object-contain m-0! select-none transition-opacity duration-150',
                      isZoomed ? '' : 'cursor-zoom-in',
                      (currentFullFailed && currentPreviewLoaded)
                        ? 'opacity-0'
                        : (currentFullLoaded || (!currentPhoto.placeholder && (!hasViewerPreviewLayer || currentPreviewFailed)) ? 'opacity-100' : 'opacity-0'),
                    ].join(' ')"
                    @load="handleFullLoad(currentPhoto.rkey)"
                    @error="handleFullError(currentPhoto.rkey)"
                  />
                </div>
              </Transition>
            </div>
          </div>

          <div
            ref="controlsRef"
            class="fixed inset-0 z-30 pointer-events-none"
          >
            <button
              type="button"
              aria-label="Close photo viewer"
              class="fixed top-4 right-4 z-30 w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center border-0 cursor-pointer pointer-events-auto transition-colors duration-150"
              @pointerdown.stop
              @click="emit('close')"
            >
              <IconClose class="w-5 h-5" aria-hidden="true" />
            </button>

            <button
              v-if="photos.length > 1 && hasPrevious && !isZoomed"
              type="button"
              aria-label="Previous photo"
              class="fixed left-3 sm:left-6 top-1/2 -translate-y-1/2 z-30 w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center border-0 cursor-pointer pointer-events-auto transition-colors duration-150"
              @pointerdown.stop
              @click="goPrevious"
            >
              <IconArrowLeft class="w-5 h-5" aria-hidden="true" />
            </button>

            <button
              v-if="photos.length > 1 && hasNext && !isZoomed"
              type="button"
              aria-label="Next photo"
              class="fixed right-3 sm:right-6 top-1/2 -translate-y-1/2 z-30 w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center border-0 cursor-pointer pointer-events-auto transition-colors duration-150"
              @pointerdown.stop
              @click="goNext"
            >
              <IconArrowRight class="w-5 h-5" aria-hidden="true" />
            </button>

            <Transition name="fade">
              <div
                v-if="showZoomLevel"
                data-testid="viewer-zoom-badge"
                class="fixed left-5 z-25 text-xs font-mono tabular-nums text-white/75 bg-black/45 px-2 py-0.5 rounded pointer-events-none"
                :class="showFilmstrip ? 'bottom-18 sm:bottom-20' : 'bottom-4'"
              >
                {{ scale.toFixed(1) }}x
              </div>
            </Transition>

            <div
              v-if="currentPhoto.caption || photos.length > 1"
              class="fixed right-5 z-25 text-xs text-white/65 flex items-center gap-3 max-w-[70vw] pointer-events-none"
              :class="showFilmstrip ? 'bottom-18 sm:bottom-20' : 'bottom-4'"
            >
              <span v-if="currentPhoto.caption" class="truncate">{{ currentPhoto.caption }}</span>
              <span v-if="photos.length > 1" class="font-mono tabular-nums opacity-75 shrink-0">{{ currentIndex + 1 }} / {{ photos.length }}</span>
            </div>
          </div>

          <Transition name="viewer-filmstrip-in">
            <div
              v-if="showFilmstrip && upgradeReady"
              ref="filmstripWrapRef"
              class="fixed bottom-0 inset-x-0 z-30"
              @pointerdown.stop
              @click.stop
            >
              <PhotoFilmstrip
                :photos="photos"
                :current-index="currentIndex"
                tone="dark"
                @select="emit('indexChange', $event)"
              />
            </div>
          </Transition>
        </div>
      </Transition>
    </Teleport>
  </ClientOnly>
</template>

<style scoped>
.viewer-stage-bounds {
  container-type: size;
}

.viewer-slide-next-leave-active,
.viewer-slide-prev-leave-active {
  position: absolute;
  z-index: 1;
  transition:
    opacity 0.19s var(--ease-out-expo),
    transform 0.22s var(--ease-out-expo);
}

.viewer-slide-next-enter-active,
.viewer-slide-prev-enter-active {
  position: relative;
  z-index: 2;
  transition:
    opacity 0.22s var(--ease-out-expo),
    transform 0.3s var(--ease-spring);
}

.viewer-slide-next-leave-to {
  opacity: 0;
  transform: translate3d(-40px, 0, 0) scale(0.97);
}

.viewer-slide-next-enter-from {
  opacity: 0;
  transform: translate3d(44px, 0, 0);
}

.viewer-slide-prev-leave-to {
  opacity: 0;
  transform: translate3d(40px, 0, 0) scale(0.97);
}

.viewer-slide-prev-enter-from {
  opacity: 0;
  transform: translate3d(-44px, 0, 0);
}

.viewer-filmstrip-in-enter-active {
  transition:
    opacity 0.22s var(--ease-out-expo),
    transform 0.3s var(--ease-spring);
}

.viewer-filmstrip-in-enter-from {
  opacity: 0;
  transform: translate3d(0, 14px, 0);
}

@media (prefers-reduced-motion: reduce) {
  .viewer-filmstrip-in-enter-active,
  .viewer-slide-next-leave-active,
  .viewer-slide-prev-leave-active,
  .viewer-slide-next-enter-active,
  .viewer-slide-prev-enter-active {
    transition: none;
  }
}
</style>
