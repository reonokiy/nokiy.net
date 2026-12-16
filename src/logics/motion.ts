/**
 * Shared spring motion curves, gesture physics helpers, and ambient canvas impulse channel.
 */

// Critically-damped Apple-style spring (approx. stiffness 360, damping 32, mass 1)
// represented as a CSS linear() curve for native GPU WAAPI & CSS transitions.
export const SPRING_EASING = 'linear(0, 0.009, 0.035 2.1%, 0.141 4.4%, 0.723 12.9%, 0.938 16.7%, 1.017, 1.077, 1.121, 1.149 24.3%, 1.159, 1.163, 1.161, 1.154 29.9%, 1.129 32.8%, 1.051 39.6%, 1.017 43.1%, 0.991, 0.977 51%, 0.974 53.8%, 0.975 57.1%, 0.997 69.8%, 1.003 76.9%, 1.004 83.8%, 1)'

// Smooth near-critically-damped settle curve (subtle 1.5% micro-overshoot, zero bouncy cartoon feel).
export const SPRING_SETTLE_EASING = 'linear(0, 0.012, 0.047 2.2%, 0.175 4.8%, 0.562 11.4%, 0.788 16.5%, 0.916 21.5%, 0.98 26.2%, 1.008 30.8%, 1.016 35.6%, 1.014 41.2%, 1.006 49.5%, 1.001 60.2%, 0.999 75%, 1)'

// Crisp deceleration fallback for opacity & non-overshooting fades.
export const EASE_OUT_EXPO = 'cubic-bezier(0.22, 1, 0.36, 1)'

let cachedLinearSupport: boolean | null = null

export function supportsCssLinearEasing(): boolean {
  if (cachedLinearSupport !== null)
    return cachedLinearSupport
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') {
    cachedLinearSupport = false
    return false
  }
  try {
    cachedLinearSupport = CSS.supports('animation-timing-function', SPRING_SETTLE_EASING)
  }
  catch {
    cachedLinearSupport = false
  }
  return cachedLinearSupport
}

export function resolveSpringEasing(kind: 'settle' | 'bouncy' = 'settle'): string {
  if (!supportsCssLinearEasing())
    return EASE_OUT_EXPO
  return kind === 'bouncy' ? SPRING_EASING : SPRING_SETTLE_EASING
}

/**
 * Apple-style rubber-banding resistance curve for overscroll / boundary dragging.
 * Returns a damped offset that smoothly approaches `dimension` without ever feeling like a hard wall.
 */
export function rubberBand(offset: number, dimension = 320, constant = 0.55): number {
  if (offset === 0 || dimension <= 0)
    return 0
  const sign = offset < 0 ? -1 : 1
  const abs = Math.abs(offset)
  return sign * ((abs * dimension * constant) / (dimension + constant * abs))
}

/**
 * Clamp a coordinate to `[min, max]` while applying soft rubber-banding past either edge.
 */
export function rubberBandClamp(value: number, min: number, max: number, dimension = 260, constant = 0.45): number {
  if (value < min)
    return min + rubberBand(value - min, dimension, constant)
  if (value > max)
    return max + rubberBand(value - max, dimension, constant)
  return value
}

export interface DismissVisualState {
  progress: number
  scale: number
  backdropOpacity: number
  controlsOpacity: number
}

/**
 * Derive Apple Photos-style visual coupling during vertical swipe-to-dismiss:
 * photo gently shrinks (`1 -> 0.82`), backdrop clears (`1 -> 0.28`), and chrome fades out early.
 */
export function computeDismissVisual(
  dy: number,
  options: {
    maxDistance?: number
    minScale?: number
    minBackdropOpacity?: number
    controlsFadeDistance?: number
  } = {},
): DismissVisualState {
  const maxDistance = options.maxDistance ?? 360
  const minScale = options.minScale ?? 0.82
  const minBackdropOpacity = options.minBackdropOpacity ?? 0.28
  const controlsFadeDistance = options.controlsFadeDistance ?? 90
  const absY = Math.abs(dy)
  const progress = Math.min(1, absY / maxDistance)
  const scale = 1 - (1 - minScale) * progress
  const backdropOpacity = 1 - (1 - minBackdropOpacity) * progress
  const controlsOpacity = Math.max(0, 1 - absY / controlsFadeDistance)
  return {
    progress,
    scale,
    backdropOpacity,
    controlsOpacity,
  }
}

/**
 * Decide whether a swipe gesture should commit based on either travel distance or release flick velocity (px/ms).
 */
export function shouldCommitSwipe(
  distancePx: number,
  velocityPxPerMs: number,
  options: {
    distanceThreshold?: number
    velocityThreshold?: number
    minFlickDistance?: number
  } = {},
): boolean {
  const distanceThreshold = options.distanceThreshold ?? 64
  const velocityThreshold = options.velocityThreshold ?? 0.48
  const minFlickDistance = options.minFlickDistance ?? 20
  const absDist = Math.abs(distancePx)
  if (absDist >= distanceThreshold)
    return true
  return absDist >= minFlickDistance
    && Math.abs(velocityPxPerMs) >= velocityThreshold
    && Math.sign(distancePx) === Math.sign(velocityPxPerMs)
}

// Lightweight ambient impulse channel connecting route transitions & clicks to ArtDots WGSL.
export interface ArtDotsImpulse {
  windX?: number
  rippleX?: number
  rippleY?: number
}

type ArtDotsImpulseListener = (impulse: ArtDotsImpulse) => void
const impulseListeners = new Set<ArtDotsImpulseListener>()

export function emitArtDotsImpulse(impulse: ArtDotsImpulse): void {
  for (const listener of impulseListeners)
    listener(impulse)
}

export function onArtDotsImpulse(listener: ArtDotsImpulseListener): () => void {
  impulseListeners.add(listener)
  return () => {
    impulseListeners.delete(listener)
  }
}
