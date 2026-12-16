export interface HistogramDataCompressed {
  red: number[]
  green: number[]
  blue: number[]
  gray: number[]
}

export interface HistogramPalette {
  background: string
  border: string
  grid: string
  red: string
  green: string
  blue: string
  gray: string
  compositeOperation: 'screen' | 'multiply' | 'source-over'
}

export const DARK_HISTOGRAM_PALETTE: HistogramPalette = {
  background: 'rgba(24, 24, 27, 0.72)',
  border: 'rgba(255, 255, 255, 0.08)',
  grid: 'rgba(255, 255, 255, 0.14)',
  red: 'rgba(255, 98, 89, 1)',
  green: 'rgba(46, 209, 87, 1)',
  blue: 'rgba(59, 154, 255, 1)',
  gray: 'rgba(255, 255, 255, 1)',
  compositeOperation: 'screen',
}

export const LIGHT_HISTOGRAM_PALETTE: HistogramPalette = {
  background: 'rgba(244, 244, 245, 0.85)',
  border: 'rgba(24, 24, 27, 0.08)',
  grid: 'rgba(24, 24, 27, 0.12)',
  red: 'rgba(220, 38, 38, 1)',
  green: 'rgba(22, 163, 74, 1)',
  blue: 'rgba(37, 99, 235, 1)',
  gray: 'rgba(82, 82, 91, 1)',
  compositeOperation: 'multiply',
}

const MAX_HISTOGRAM_CACHE_ENTRIES = 64
const histogramCache = new Map<string, HistogramDataCompressed>()
const activeCanvasCancels = new WeakMap<HTMLCanvasElement, () => void>()

function compressHistogramBins(bins: number[]): number[] {
  const compressed = Array.from<number>({ length: 128 }).fill(0)
  for (let i = 0; i < bins.length; i++)
    compressed[i >> 1] = (compressed[i >> 1] ?? 0) + (bins[i] ?? 0)
  return compressed
}

function clampByte(value: number): number {
  if (value <= 0)
    return 0
  if (value >= 255)
    return 255
  return value
}

/**
 * Compute compressed 128-bin RGB + Rec.601 luminance histograms from raw RGBA pixel data.
 */
export function calculateHistogramCompressed(imageData: { data: ArrayLike<number> }): HistogramDataCompressed {
  const red = Array.from<number>({ length: 256 }).fill(0)
  const green = Array.from<number>({ length: 256 }).fill(0)
  const blue = Array.from<number>({ length: 256 }).fill(0)
  const gray = Array.from<number>({ length: 256 }).fill(0)

  const { data } = imageData
  for (let i = 0; i + 2 < data.length; i += 4) {
    const r = clampByte(data[i] ?? 0)
    const g = clampByte(data[i + 1] ?? 0)
    const b = clampByte(data[i + 2] ?? 0)
    const luma = clampByte(Math.round(0.299 * r + 0.587 * g + 0.114 * b))

    red[r] = (red[r] ?? 0) + 1
    green[g] = (green[g] ?? 0) + 1
    blue[b] = (blue[b] ?? 0) + 1
    gray[luma] = (gray[luma] ?? 0) + 1
  }

  return {
    red: compressHistogramBins(red),
    green: compressHistogramBins(green),
    blue: compressHistogramBins(blue),
    gray: compressHistogramBins(gray),
  }
}

function setCachedHistogram(key: string, data: HistogramDataCompressed): void {
  if (histogramCache.has(key))
    histogramCache.delete(key)
  histogramCache.set(key, data)
  if (histogramCache.size > MAX_HISTOGRAM_CACHE_ENTRIES) {
    const oldestKey = histogramCache.keys().next().value
    if (oldestKey !== undefined)
      histogramCache.delete(oldestKey)
  }
}

/**
 * Downscale a same-origin or CORS-enabled image and compute its compressed histogram client-side.
 */
export async function loadPhotoHistogram(src: string): Promise<HistogramDataCompressed> {
  if (import.meta.server || typeof window === 'undefined' || !src)
    throw new Error('Histogram calculation is only available in browser contexts')

  const cached = histogramCache.get(src)
  if (cached)
    return cached

  const resolvedUrl = new URL(src, window.location.origin)

  return new Promise<HistogramDataCompressed>((resolve, reject) => {
    const img = new Image()
    if (resolvedUrl.origin !== window.location.origin)
      img.crossOrigin = 'anonymous'
    img.decoding = 'async'

    img.onload = () => {
      try {
        const naturalWidth = img.naturalWidth || img.width
        const naturalHeight = img.naturalHeight || img.height
        if (naturalWidth <= 0 || naturalHeight <= 0) {
          reject(new Error('Image has empty dimensions'))
          return
        }

        const scale = Math.min(1, 360 / Math.max(naturalWidth, naturalHeight))
        const targetWidth = Math.max(1, Math.floor(naturalWidth * scale))
        const targetHeight = Math.max(1, Math.floor(naturalHeight * scale))

        const offscreen = document.createElement('canvas')
        offscreen.width = targetWidth
        offscreen.height = targetHeight
        const ctx = offscreen.getContext('2d')
        if (!ctx) {
          reject(new Error('Failed to create offscreen 2D context'))
          return
        }

        ctx.drawImage(img, 0, 0, targetWidth, targetHeight)
        const imageData = ctx.getImageData(0, 0, targetWidth, targetHeight)
        const computed = calculateHistogramCompressed(imageData)
        setCachedHistogram(src, computed)
        resolve(computed)
      }
      catch (err) {
        reject(err instanceof Error ? err : new Error('Failed to sample histogram pixels'))
      }
    }

    img.onerror = () => {
      reject(new Error('Failed to load image for histogram'))
    }

    img.src = resolvedUrl.toString()
  })
}

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3
}

function applyColorAlpha(color: string, alpha: number): string {
  const safeAlpha = Math.max(0, Math.min(1, alpha))
  if (/rgba\([^)]+\)/i.test(color))
    return color.replace(/[\d.]+\s*\)$/, `${safeAlpha})`)
  if (/rgb\([^)]+\)/i.test(color))
    return color.replace(/rgb\(([^)]+)\)/i, `rgba($1, ${safeAlpha})`)
  return color
}

/**
 * Draw compressed RGB + luminance histograms onto a `<canvas>` with crisp HiDPI scaling.
 * Returns a cancellation function for any running entry animation.
 */
export function drawHistogramToCanvas(
  canvas: HTMLCanvasElement,
  histogram: HistogramDataCompressed,
  options: {
    padding?: number
    palette: HistogramPalette
    animate?: boolean
  },
): () => void {
  activeCanvasCancels.get(canvas)?.()

  const noop = () => {}
  const ctx = canvas.getContext('2d')
  if (!ctx)
    return noop

  const rect = canvas.getBoundingClientRect()
  const logicalWidth = rect.width
  const logicalHeight = rect.height
  if (logicalWidth <= 0 || logicalHeight <= 0)
    return noop

  const dpr = window.devicePixelRatio || 1
  const pixelWidth = Math.max(1, Math.round(logicalWidth * dpr))
  const pixelHeight = Math.max(1, Math.round(logicalHeight * dpr))
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth
    canvas.height = pixelHeight
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

  const maxCount = Math.max(
    ...histogram.red,
    ...histogram.green,
    ...histogram.blue,
    ...histogram.gray,
  )

  const padding = options.padding ?? 0
  const chartWidth = Math.max(0, logicalWidth - padding * 2)
  const chartHeight = Math.max(0, logicalHeight - padding * 2)
  const { palette } = options
  const isMultiply = palette.compositeOperation === 'multiply'
  const chartBottom = padding + chartHeight

  const createChannelGradient = (color: string, topAlpha: number, bottomAlpha: number) => {
    const gradient = ctx.createLinearGradient(0, padding, 0, chartBottom)
    gradient.addColorStop(0, applyColorAlpha(color, topAlpha))
    gradient.addColorStop(1, applyColorAlpha(color, bottomAlpha))
    return gradient
  }

  const rgbTop = isMultiply ? 0.62 : 0.78
  const rgbBottom = isMultiply ? 0.18 : 0.24
  const grayGradient = createChannelGradient(palette.gray, isMultiply ? 0.22 : 0.28, isMultiply ? 0.06 : 0.08)
  const redGradient = createChannelGradient(palette.red, rgbTop, rgbBottom)
  const greenGradient = createChannelGradient(palette.green, rgbTop, rgbBottom)
  const blueGradient = createChannelGradient(palette.blue, rgbTop, rgbBottom)

  const drawChannelBars = (
    data: number[],
    fillStyle: CanvasGradient,
    progress: number,
  ) => {
    if (maxCount === 0 || chartWidth <= 0 || chartHeight <= 0)
      return

    const barWidth = chartWidth / data.length
    const visibleWidth = Math.max(1, barWidth * 0.82)
    const maxRadius = Math.min(visibleWidth / 2, 1.5)
    ctx.fillStyle = fillStyle
    ctx.beginPath()
    for (let i = 0; i < data.length; i++) {
      const value = data[i] ?? 0
      if (value <= 0)
        continue
      const barHeight = (value / maxCount) * chartHeight * progress
      if (barHeight < 0.5)
        continue

      const x = padding + i * barWidth
      const y = chartBottom - barHeight
      const radius = Math.min(maxRadius, barHeight / 2)
      ctx.roundRect(x, y, visibleWidth, barHeight, [radius, radius, 0, 0])
    }
    ctx.fill()
  }

  const renderFrame = (progress: number) => {
    ctx.clearRect(0, 0, logicalWidth, logicalHeight)

    ctx.fillStyle = palette.background
    ctx.fillRect(0, 0, logicalWidth, logicalHeight)

    ctx.lineWidth = 0.5
    ctx.strokeStyle = palette.grid
    ctx.beginPath()
    for (let i = 1; i <= 3; i++) {
      const lineY = Math.round(padding + (chartHeight / 4) * i) + 0.5
      ctx.moveTo(padding, lineY)
      ctx.lineTo(logicalWidth - padding, lineY)
    }
    ctx.stroke()

    drawChannelBars(histogram.gray, grayGradient, progress)
    ctx.globalCompositeOperation = palette.compositeOperation
    drawChannelBars(histogram.red, redGradient, progress)
    drawChannelBars(histogram.green, greenGradient, progress)
    drawChannelBars(histogram.blue, blueGradient, progress)
    ctx.globalCompositeOperation = 'source-over'
  }

  const prefersReducedMotion = typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches

  if (options.animate === false || prefersReducedMotion || maxCount === 0) {
    renderFrame(1)
    return noop
  }

  let rafId: number | null = null
  let cancelled = false
  const startTime = performance.now()
  const duration = 380

  const cancel = () => {
    cancelled = true
    if (rafId !== null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
  }

  activeCanvasCancels.set(canvas, cancel)

  const tick = (now: number) => {
    if (cancelled)
      return
    const rawProgress = Math.min((now - startTime) / duration, 1)
    renderFrame(easeOutCubic(rawProgress))
    if (rawProgress < 1) {
      rafId = requestAnimationFrame(tick)
    }
    else {
      rafId = null
      activeCanvasCancels.delete(canvas)
    }
  }

  renderFrame(0)
  rafId = requestAnimationFrame(tick)
  return cancel
}
