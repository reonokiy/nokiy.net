<script setup lang="ts">
import {
  bind,
  createBindGroup,
  createBindGroupLayout,
  createPipelineLayout,
  Device,
} from '@vgpu/core'
import { hasActiveDarkOverlay, onDarkOverlayChange } from '~/logics/overlay-state'
import artDotsShader from './art-dots.wgsl'

const MAX_DPR = 1.5
const DOT_SPACING = 15
const SCROLL_RESUME_DELAY_MS = 140
const RESIZE_DEBOUNCE_MS = 180
const SAFARI_URL_BAR_DELTA_PX = 140
const LIGHT_DOT_LUMA = 0.8
const DARK_DOT_LUMA = 0.2

const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')

let disposed = false
let rafId: number | null = null
let singleFrameRafId: number | null = null
let scrollTimer: ReturnType<typeof setTimeout> | null = null
let resizeTimer: ReturnType<typeof setTimeout> | null = null
let device: Device | null = null
let context: GPUCanvasContext | null = null
let pipeline: GPURenderPipeline | null = null
let uniformBuffer: ReturnType<Device['createBuffer']> | null = null
let bindGroup: GPUBindGroup | null = null
let shaderModule: ReturnType<Device['createShader']> | null = null
let rootObserver: MutationObserver | null = null
let removeOverlayListener: (() => void) | null = null
let motionMedia: MediaQueryList | null = null

let viewportWidth = 0
let viewportHeight = 0
let gridCols = 1
let dotCount = 1
let currentDpr = 1
let isDark = false
let isTransitioning = false
let isOverlayOpen = false
let isScrolling = false
let reducedMotion = false
let lastFrameWallTime = 0
let elapsedMs = 0

const uniformData = new Float32Array(8)

function readRootFlags() {
  const root = document.documentElement
  isDark = root.classList.contains('dark')
  isTransitioning = root.classList.contains('vt-nav')
    || root.classList.contains('vt-viewer')
    || root.classList.contains('theme-transition')
}

function canAnimate(): boolean {
  return !disposed
    && Boolean(device && context && pipeline && uniformBuffer && bindGroup)
    && !reducedMotion
    && !document.hidden
    && !isScrolling
    && !isTransitioning
    && !isOverlayOpen
}

function stopLoop() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
  if (singleFrameRafId !== null) {
    cancelAnimationFrame(singleFrameRafId)
    singleFrameRafId = null
  }
}

function renderOnce() {
  if (disposed || !device || !context || !pipeline || !uniformBuffer || !bindGroup)
    return
  if (viewportWidth <= 0 || viewportHeight <= 0)
    return

  const luma = isDark ? DARK_DOT_LUMA : LIGHT_DOT_LUMA
  uniformData[0] = viewportWidth
  uniformData[1] = viewportHeight
  uniformData[2] = elapsedMs / 10_000
  uniformData[3] = currentDpr
  uniformData[4] = luma
  uniformData[5] = luma
  uniformData[6] = luma
  uniformData[7] = gridCols

  uniformBuffer.write(uniformData)

  let textureView: GPUTextureView
  try {
    textureView = context.getCurrentTexture().createView()
  }
  catch {
    return
  }

  const encoder = device.gpu.createCommandEncoder({ label: 'art-dots-frame' })
  const pass = encoder.beginRenderPass({
    colorAttachments: [{
      view: textureView,
      clearValue: { r: 0, g: 0, b: 0, a: 0 },
      loadOp: 'clear',
      storeOp: 'store',
    }],
  })
  pass.setPipeline(pipeline)
  pass.setBindGroup(0, bindGroup)
  pass.draw(4, dotCount)
  pass.end()
  device.gpu.queue.submit([encoder.finish()])
}

function tick(now: number) {
  rafId = null
  if (!canAnimate())
    return

  if (lastFrameWallTime === 0)
    lastFrameWallTime = now

  const delta = now - lastFrameWallTime
  lastFrameWallTime = now
  if (delta > 0) {
    elapsedMs += Math.min(delta, 50)
    renderOnce()
  }

  rafId = requestAnimationFrame(tick)
}

function scheduleSingleFrame() {
  if (disposed || document.hidden || singleFrameRafId !== null)
    return
  singleFrameRafId = requestAnimationFrame(() => {
    singleFrameRafId = null
    renderOnce()
  })
}

function syncAnimationLoop(forceSingleFrame = false) {
  if (forceSingleFrame && !disposed && !document.hidden)
    scheduleSingleFrame()

  if (canAnimate()) {
    if (rafId === null) {
      lastFrameWallTime = 0
      rafId = requestAnimationFrame(tick)
    }
  }
  else if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
}

function updateCanvasDimensions(force = false): boolean {
  const canvas = canvasRef.value
  if (!canvas || disposed)
    return false

  const nextWidth = Math.round(canvas.clientWidth || window.innerWidth)
  const nextHeight = Math.round(canvas.clientHeight || window.innerHeight)
  const nextDpr = Math.min(window.devicePixelRatio || 1, MAX_DPR)

  if (!force && viewportWidth > 0) {
    if (nextWidth === viewportWidth && nextHeight === viewportHeight && nextDpr === currentDpr)
      return false
    const widthUnchanged = nextWidth === viewportWidth && nextDpr === currentDpr
    const heightDelta = Math.abs(nextHeight - viewportHeight)
    // Ignore minor vertical-only resizes caused by mobile Safari URL bar expand/collapse during scroll.
    if (widthUnchanged && heightDelta <= SAFARI_URL_BAR_DELTA_PX)
      return false
  }

  viewportWidth = nextWidth
  viewportHeight = nextHeight
  gridCols = Math.ceil(viewportWidth / DOT_SPACING) + 2
  const gridRows = Math.ceil(viewportHeight / DOT_SPACING) + 2
  dotCount = Math.max(1, gridCols * gridRows)
  currentDpr = nextDpr

  const pixelWidth = Math.max(1, Math.round(viewportWidth * currentDpr))
  const pixelHeight = Math.max(1, Math.round(viewportHeight * currentDpr))
  if (canvas.width !== pixelWidth)
    canvas.width = pixelWidth
  if (canvas.height !== pixelHeight)
    canvas.height = pixelHeight

  return true
}

function resizeSurface(force = false) {
  if (updateCanvasDimensions(force))
    scheduleSingleFrame()
}

function onScroll() {
  isScrolling = true
  stopLoop()
  if (scrollTimer)
    clearTimeout(scrollTimer)
  scrollTimer = setTimeout(() => {
    scrollTimer = null
    isScrolling = false
    syncAnimationLoop()
  }, SCROLL_RESUME_DELAY_MS)
}

function onResize() {
  if (resizeTimer)
    clearTimeout(resizeTimer)
  resizeTimer = setTimeout(() => {
    resizeTimer = null
    resizeSurface(false)
  }, RESIZE_DEBOUNCE_MS)
}

function onVisibilityChange() {
  syncAnimationLoop(!document.hidden)
}

function onMotionChange(event: MediaQueryListEvent) {
  reducedMotion = event.matches
  syncAnimationLoop(true)
}

async function setup() {
  const canvas = canvasRef.value
  if (!canvas || typeof navigator === 'undefined' || !navigator.gpu)
    return

  let rawDevice: GPUDevice | null = null
  let vgpuDevice: Device | null = null
  let gpuContext: GPUCanvasContext | null = null
  let compiledShader: ReturnType<Device['createShader']> | null = null
  let uniforms: ReturnType<Device['createBuffer']> | null = null

  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'low-power' }).catch(() => null)
    if (!adapter || disposed)
      return

    rawDevice = await adapter.requestDevice().catch(() => null)
    if (!rawDevice || disposed)
      return

    gpuContext = canvas.getContext('webgpu')
    if (!gpuContext) {
      rawDevice.destroy()
      return
    }

    const format = navigator.gpu.getPreferredCanvasFormat()
    updateCanvasDimensions(true)
    gpuContext.configure({
      device: rawDevice,
      format,
      alphaMode: 'premultiplied',
    })

    vgpuDevice = new Device(rawDevice, adapter.info ?? null)
    compiledShader = vgpuDevice.createShader(artDotsShader.wgsl)
    uniforms = vgpuDevice.createBuffer({
      size: uniformData.byteLength,
      usage: ['uniform', 'copy_dst'],
      label: 'art-dots-uniforms',
    })

    const bindGroupLayout = createBindGroupLayout(vgpuDevice, {
      label: 'art-dots-bgl',
      entries: [bind.uniform(0, ['vertex', 'fragment'])],
    })
    const pipelineLayout = createPipelineLayout(vgpuDevice, {
      label: 'art-dots-pl',
      bindGroups: [bindGroupLayout],
    })
    const group = createBindGroup(vgpuDevice, {
      label: 'art-dots-bg',
      layout: bindGroupLayout,
      entries: [bind.resource(0, uniforms)],
    })

    const renderPipeline = rawDevice.createRenderPipeline({
      label: 'art-dots-pipeline',
      layout: pipelineLayout,
      vertex: {
        module: compiledShader.gpu,
        entryPoint: 'vs_main',
      },
      fragment: {
        module: compiledShader.gpu,
        entryPoint: 'fs_main',
        targets: [{
          format,
          blend: {
            color: {
              srcFactor: 'one',
              dstFactor: 'one-minus-src-alpha',
              operation: 'add',
            },
            alpha: {
              srcFactor: 'one',
              dstFactor: 'one-minus-src-alpha',
              operation: 'add',
            },
          },
        }],
      },
      primitive: {
        topology: 'triangle-strip',
      },
    })

    if (disposed) {
      gpuContext.unconfigure()
      uniforms.dispose()
      compiledShader.dispose()
      vgpuDevice.dispose()
      return
    }

    device = vgpuDevice
    context = gpuContext
    shaderModule = compiledShader
    uniformBuffer = uniforms
    bindGroup = group
    pipeline = renderPipeline
  }
  catch {
    try {
      gpuContext?.unconfigure()
    }
    catch {}
    uniforms?.dispose()
    compiledShader?.dispose()
    try {
      vgpuDevice?.dispose()
    }
    catch {
      rawDevice?.destroy()
    }
    return
  }

  void rawDevice.lost.then(() => {
    stopLoop()
    device = null
    context = null
    pipeline = null
    uniformBuffer = null
    bindGroup = null
    shaderModule = null
  })

  readRootFlags()
  isOverlayOpen = hasActiveDarkOverlay()
  motionMedia = window.matchMedia('(prefers-reduced-motion: reduce)')
  reducedMotion = motionMedia.matches
  motionMedia.addEventListener('change', onMotionChange)

  rootObserver = new MutationObserver(() => {
    const prevDark = isDark
    readRootFlags()
    const themeChanged = prevDark !== isDark
    if (themeChanged && isTransitioning && !disposed && !document.hidden) {
      // Redraw synchronously before startViewTransition captures the new root snapshot
      // so dot color updates cleanly without firing a GPU pass mid-transition.
      renderOnce()
      syncAnimationLoop(false)
      return
    }
    syncAnimationLoop(themeChanged)
  })
  rootObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class'],
  })

  removeOverlayListener = onDarkOverlayChange((open) => {
    isOverlayOpen = open
    syncAnimationLoop()
  })

  window.addEventListener('scroll', onScroll, { passive: true })
  window.addEventListener('resize', onResize, { passive: true })
  document.addEventListener('visibilitychange', onVisibilityChange)

  syncAnimationLoop(true)
}

onMounted(() => {
  void setup()
})

onUnmounted(() => {
  disposed = true
  stopLoop()
  if (scrollTimer) {
    clearTimeout(scrollTimer)
    scrollTimer = null
  }
  if (resizeTimer) {
    clearTimeout(resizeTimer)
    resizeTimer = null
  }
  rootObserver?.disconnect()
  rootObserver = null
  removeOverlayListener?.()
  removeOverlayListener = null
  motionMedia?.removeEventListener('change', onMotionChange)
  motionMedia = null
  window.removeEventListener('scroll', onScroll)
  window.removeEventListener('resize', onResize)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  try {
    context?.unconfigure()
  }
  catch {}
  uniformBuffer?.dispose()
  shaderModule?.dispose()
  try {
    device?.dispose()
  }
  catch {}
  context = null
  uniformBuffer = null
  shaderModule = null
  bindGroup = null
  pipeline = null
  device = null
})
</script>

<template>
  <canvas
    ref="canvas"
    aria-hidden="true"
    class="art-dots-canvas z--1 fixed inset-0 w-screen h-[100lvh] pointer-events-none"
  />
</template>
