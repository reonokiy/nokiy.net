import { EASE_OUT_EXPO, resolveSpringEasing } from '~/logics/motion'

export interface RectLike {
  left: number
  top: number
  width: number
  height: number
}

export interface LightboxFlipKeyframes {
  fromTransform: string
  toTransform: string
  fromClipPath?: string
  toClipPath?: string
  isCropped: boolean
}

export interface RunningFlipAnimation {
  finished: Promise<void>
  cancel: () => void
}

const ASPECT_RATIO_EPSILON = 0.03
const OPEN_DURATION_MS = 340
const CLOSE_DURATION_MS = 270
const BACKDROP_OPEN_DURATION_MS = 240
const BACKDROP_CLOSE_DURATION_MS = 210
const FADE_EASING = EASE_OUT_EXPO

export function prefersReducedMotion(): boolean {
  if (!import.meta.client || typeof window === 'undefined' || typeof window.matchMedia !== 'function')
    return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function isValidRectInViewport(
  rect: RectLike | null | undefined,
  viewportWidth?: number,
  viewportHeight?: number,
): boolean {
  if (!rect)
    return false
  const vw = viewportWidth ?? (typeof window !== 'undefined' ? window.innerWidth : 0)
  const vh = viewportHeight ?? (typeof window !== 'undefined' ? window.innerHeight : 0)
  return rect.width > 0
    && rect.height > 0
    && rect.top + rect.height > 0
    && rect.top < vh
    && rect.left + rect.width > 0
    && rect.left < vw
}

/**
 * Compute GPU-only FLIP transform (and optional cover-crop `clip-path`) mapping
 * `targetRect` (at rest in the lightbox) to/from `sourceRect` (thumbnail on page).
 */
export function computeLightboxFlipKeyframes(
  sourceRect: RectLike,
  targetRect: RectLike,
  options: {
    startOffset?: { x: number, y: number }
    startScale?: number
    borderRadiusPx?: number
  } = {},
): LightboxFlipKeyframes | null {
  if (
    sourceRect.width <= 0
    || sourceRect.height <= 0
    || targetRect.width <= 0
    || targetRect.height <= 0
  ) {
    return null
  }

  const startX = options.startOffset?.x ?? 0
  const startY = options.startOffset?.y ?? 0
  const startScale = options.startScale ?? 1
  const radius = options.borderRadiusPx ?? 2

  const sourceCx = sourceRect.left + sourceRect.width / 2
  const sourceCy = sourceRect.top + sourceRect.height / 2
  const targetCx = targetRect.left + targetRect.width / 2
  const targetCy = targetRect.top + targetRect.height / 2

  const dx = sourceCx - targetCx
  const dy = sourceCy - targetCy
  const scaleX = sourceRect.width / targetRect.width
  const scaleY = sourceRect.height / targetRect.height
  const maxScale = Math.max(scaleX, scaleY)
  const ratioDiff = maxScale > 0 ? Math.abs(scaleX - scaleY) / maxScale : 0

  const scaleStr = startScale === 1 ? '1, 1' : `${startScale.toFixed(5)}, ${startScale.toFixed(5)}`
  const toTransform = `translate3d(${startX.toFixed(2)}px, ${startY.toFixed(2)}px, 0) scale(${scaleStr})`

  if (ratioDiff < ASPECT_RATIO_EPSILON) {
    return {
      fromTransform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${scaleX.toFixed(5)}, ${scaleY.toFixed(5)})`,
      toTransform,
      isCropped: false,
    }
  }

  // Thumbnail is cover-cropped (e.g. square grid tile -> landscape/portrait photo):
  // scale uniformly to cover the thumbnail and clip the excess edges cleanly on the GPU.
  const coverScale = maxScale
  const visibleW = sourceRect.width / coverScale
  const visibleH = sourceRect.height / coverScale
  const cropX = Math.max(0, (targetRect.width - visibleW) / 2)
  const cropY = Math.max(0, (targetRect.height - visibleH) / 2)
  const scaledRadius = radius / Math.max(coverScale, 0.01)

  return {
    fromTransform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${coverScale.toFixed(5)})`,
    toTransform,
    fromClipPath: `inset(${cropY.toFixed(2)}px ${cropX.toFixed(2)}px round ${scaledRadius.toFixed(2)}px)`,
    toClipPath: `inset(0px 0px round ${radius}px)`,
    isCropped: true,
  }
}

function waitAnimations(animations: Animation[], onCleanup: () => void): RunningFlipAnimation {
  let done = false
  const finishCleanup = () => {
    if (done)
      return
    done = true
    onCleanup()
  }

  const finished = Promise.all(
    animations.map(anim => anim.finished.catch(() => {})),
  ).then(() => {
    finishCleanup()
  })

  return {
    finished,
    cancel: () => {
      for (const anim of animations) {
        try {
          anim.cancel()
        }
        catch {}
      }
      finishCleanup()
    },
  }
}

export interface RunLightboxOpenOptions {
  frameEl: HTMLElement
  backdropEl?: HTMLElement | null
  controlsEl?: HTMLElement | null
  sourceRect?: RectLike | null
}

export function runLightboxOpenFlip(options: RunLightboxOpenOptions): RunningFlipAnimation {
  const { frameEl, backdropEl, controlsEl, sourceRect } = options

  if (prefersReducedMotion() || typeof frameEl.animate !== 'function') {
    return { finished: Promise.resolve(), cancel: () => {} }
  }

  const targetRect = frameEl.getBoundingClientRect()
  const flip = sourceRect && isValidRectInViewport(sourceRect)
    ? computeLightboxFlipKeyframes(sourceRect, targetRect)
    : null

  const prevFrameWillChange = frameEl.style.willChange
  const prevBackdropWillChange = backdropEl?.style.willChange ?? ''
  const prevControlsWillChange = controlsEl?.style.willChange ?? ''
  const prevFrameTransform = frameEl.style.transform
  const prevFrameClipPath = frameEl.style.clipPath
  const prevFrameOpacity = frameEl.style.opacity
  const prevBackdropOpacity = backdropEl?.style.opacity ?? ''
  const prevControlsOpacity = controlsEl?.style.opacity ?? ''

  frameEl.style.willChange = flip?.isCropped ? 'transform, clip-path' : 'transform, opacity'
  if (backdropEl)
    backdropEl.style.willChange = 'opacity'
  if (controlsEl)
    controlsEl.style.willChange = 'opacity'

  // Hold the initial inverted pose synchronously on frame 0 while the newly mounted
  // Teleport DOM commits and promotes GPU layers, then launch WAAPI on the next rAF
  // so frame 1 of the morph starts cleanly with zero skipped opening frames.
  if (flip) {
    frameEl.style.transform = flip.fromTransform
    if (flip.isCropped && flip.fromClipPath)
      frameEl.style.clipPath = flip.fromClipPath
  }
  else {
    frameEl.style.opacity = '0'
    frameEl.style.transform = 'translate3d(0, 10px, 0) scale(0.97)'
  }
  if (backdropEl)
    backdropEl.style.opacity = '0'
  if (controlsEl)
    controlsEl.style.opacity = '0'

  const restoreStartInlineStyles = () => {
    frameEl.style.transform = prevFrameTransform
    frameEl.style.clipPath = prevFrameClipPath
    frameEl.style.opacity = prevFrameOpacity
    if (backdropEl)
      backdropEl.style.opacity = prevBackdropOpacity
    if (controlsEl)
      controlsEl.style.opacity = prevControlsOpacity
  }

  const restoreAllStyles = () => {
    restoreStartInlineStyles()
    frameEl.style.willChange = prevFrameWillChange
    if (backdropEl)
      backdropEl.style.willChange = prevBackdropWillChange
    if (controlsEl)
      controlsEl.style.willChange = prevControlsWillChange
  }

  const startAnimations = (): Animation[] => {
    restoreStartInlineStyles()
    const animations: Animation[] = []
    const morphEasing = resolveSpringEasing('settle')

    if (flip) {
      const startFrame: Keyframe = flip.isCropped
        ? { transform: flip.fromTransform, clipPath: flip.fromClipPath }
        : { transform: flip.fromTransform }
      const endFrame: Keyframe = flip.isCropped
        ? { transform: flip.toTransform, clipPath: flip.toClipPath }
        : { transform: flip.toTransform }

      animations.push(frameEl.animate([startFrame, endFrame], {
        duration: OPEN_DURATION_MS,
        easing: morphEasing,
      }))
    }
    else {
      animations.push(frameEl.animate(
        [
          { opacity: 0, transform: 'translate3d(0, 12px, 0) scale(0.96)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
        ],
        {
          duration: OPEN_DURATION_MS,
          easing: morphEasing,
        },
      ))
    }

    if (backdropEl) {
      animations.push(backdropEl.animate(
        [{ opacity: 0 }, { opacity: 1 }],
        {
          duration: BACKDROP_OPEN_DURATION_MS,
          easing: FADE_EASING,
        },
      ))
    }

    if (controlsEl) {
      animations.push(controlsEl.animate(
        [
          { opacity: 0, transform: 'translate3d(0, 6px, 0)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' },
        ],
        {
          duration: 210,
          delay: 85,
          easing: FADE_EASING,
          fill: 'backwards',
        },
      ))
    }

    return animations
  }

  if (typeof requestAnimationFrame !== 'function') {
    return waitAnimations(startAnimations(), restoreAllStyles)
  }

  let cancelled = false
  let inner: RunningFlipAnimation | null = null
  let rafId: number | null = null
  let resolveFinished!: () => void
  const finished = new Promise<void>((resolve) => {
    resolveFinished = resolve
  })

  rafId = requestAnimationFrame(() => {
    rafId = null
    if (cancelled) {
      restoreAllStyles()
      resolveFinished()
      return
    }
    inner = waitAnimations(startAnimations(), restoreAllStyles)
    void inner.finished.then(resolveFinished)
  })

  return {
    finished,
    cancel: () => {
      if (cancelled)
        return
      cancelled = true
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
        rafId = null
        restoreAllStyles()
        resolveFinished()
        return
      }
      inner?.cancel()
    },
  }
}

export interface RunLightboxCloseOptions {
  frameEl: HTMLElement
  backdropEl?: HTMLElement | null
  controlsEl?: HTMLElement | null
  filmstripEl?: HTMLElement | null
  sourceRect?: RectLike | null
  startOffset?: { x: number, y: number }
  startScale?: number
  startBackdropOpacity?: number
  startControlsOpacity?: number
}

export function runLightboxCloseFlip(options: RunLightboxCloseOptions): RunningFlipAnimation {
  const {
    frameEl,
    backdropEl,
    controlsEl,
    filmstripEl,
    sourceRect,
    startOffset,
    startScale,
    startBackdropOpacity,
    startControlsOpacity,
  } = options

  if (prefersReducedMotion() || typeof frameEl.animate !== 'function') {
    return { finished: Promise.resolve(), cancel: () => {} }
  }

  const targetRect = frameEl.getBoundingClientRect()
  const flip = sourceRect && isValidRectInViewport(sourceRect)
    ? computeLightboxFlipKeyframes(sourceRect, targetRect, { startOffset, startScale })
    : null

  const animations: Animation[] = []
  const morphEasing = resolveSpringEasing('settle')
  const prevFrameWillChange = frameEl.style.willChange
  const prevBackdropWillChange = backdropEl?.style.willChange ?? ''

  frameEl.style.willChange = flip?.isCropped ? 'transform, clip-path' : 'transform, opacity'
  if (backdropEl)
    backdropEl.style.willChange = 'opacity'

  if (flip) {
    const startFrame: Keyframe = flip.isCropped
      ? { transform: flip.toTransform, clipPath: flip.toClipPath }
      : { transform: flip.toTransform }
    const endFrame: Keyframe = flip.isCropped
      ? { transform: flip.fromTransform, clipPath: flip.fromClipPath }
      : { transform: flip.fromTransform }

    animations.push(frameEl.animate([startFrame, endFrame], {
      duration: CLOSE_DURATION_MS,
      easing: morphEasing,
      fill: 'forwards',
    }))
  }
  else {
    const ox = startOffset?.x ?? 0
    const oy = startOffset?.y ?? 0
    const initialScale = startScale ?? 1
    const exitScale = Math.max(0.84, initialScale * 0.94)
    animations.push(frameEl.animate(
      [
        { opacity: 1, transform: `translate3d(${ox.toFixed(2)}px, ${oy.toFixed(2)}px, 0) scale(${initialScale.toFixed(5)})` },
        { opacity: 0, transform: `translate3d(${ox.toFixed(2)}px, ${(oy + 20).toFixed(2)}px, 0) scale(${exitScale.toFixed(5)})` },
      ],
      {
        duration: BACKDROP_CLOSE_DURATION_MS,
        easing: FADE_EASING,
        fill: 'forwards',
      },
    ))
  }

  if (backdropEl) {
    const fromOpacity = startBackdropOpacity ?? 1
    animations.push(backdropEl.animate(
      [{ opacity: fromOpacity }, { opacity: 0 }],
      {
        duration: BACKDROP_CLOSE_DURATION_MS,
        easing: FADE_EASING,
        fill: 'forwards',
      },
    ))
  }

  const controlsFromOpacity = startControlsOpacity ?? 1
  if (controlsEl) {
    animations.push(controlsEl.animate(
      [{ opacity: controlsFromOpacity }, { opacity: 0 }],
      {
        duration: 130,
        easing: FADE_EASING,
        fill: 'forwards',
      },
    ))
  }

  if (filmstripEl) {
    animations.push(filmstripEl.animate(
      [
        { opacity: controlsFromOpacity, transform: 'translate3d(0, 0, 0)' },
        { opacity: 0, transform: 'translate3d(0, 12px, 0)' },
      ],
      {
        duration: 150,
        easing: FADE_EASING,
        fill: 'forwards',
      },
    ))
  }

  return waitAnimations(animations, () => {
    frameEl.style.willChange = prevFrameWillChange
    if (backdropEl)
      backdropEl.style.willChange = prevBackdropWillChange
  })
}
