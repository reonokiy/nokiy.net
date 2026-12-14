<script setup lang="ts">
import type { CSSProperties } from 'vue'
import type { ExposureFieldKind, ExposurePreset } from '~/logics/exposure-presets'
import IconAdd from '~icons/ri/add-line'
import IconArrowDown from '~icons/ri/arrow-down-s-line'
import IconClose from '~icons/ri/close-line'
import IconSubtract from '~icons/ri/subtract-line'
import {
  extractLensExposureHints,
  findExposureDialPosition,
  formatExposureForInput,
  formatExposureReadout,
  getExposurePresets,
  isExposurePresetActive,
  normalizeExposureValue,
  stepExposurePreset,
} from '~/logics/exposure-presets'

const props = withDefaults(defineProps<{
  modelValue: string
  kind: ExposureFieldKind
  lens?: string
  id?: string
  placeholder?: string
  disabled?: boolean
}>(), {
  lens: '',
  placeholder: '',
  disabled: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const uid = useId()
const popoverId = computed(() => `${props.id || uid}-dial`)

const containerRef = ref<HTMLElement>()
const inputRef = ref<HTMLInputElement>()
const menuRef = ref<HTMLElement>()
const rulerRef = ref<HTMLElement>()

const open = ref(false)
const openAbove = ref(false)
const draft = ref(formatExposureForInput(props.kind, props.modelValue))
const menuStyle = ref<CSSProperties>({})

const allPresets = computed(() => getExposurePresets(props.kind))
const lensHints = computed(() => extractLensExposureHints(props.lens))

// Tick spacing in CSS px — slightly wider for shutter strings like "1/4000"
const tickStep = computed(() => (props.kind === 'shutter' ? 24 : 20))

// Continuous dial index in [0, allPresets.length - 1]
const dialPos = ref(findExposureDialPosition(props.kind, props.modelValue))
const isDragging = ref(false)
const isWheeling = ref(false)
const isAnimating = ref(false)

let activePointerId: number | null = null
let dragStartX = 0
let dragStartPos = 0
let dragMoved = false
let lastPointerX = 0
let lastPointerTime = 0
let dragVelocity = 0 // stops per ms
let animRafId = 0
let animTargetPos: number | null = null
let wheelSettleTimer: ReturnType<typeof setTimeout> | null = null
let wheelSessionMode: 'trackpad' | 'mouse' | null = null

const maxIdx = computed(() => Math.max(0, allPresets.value.length - 1))
const nearestIdx = computed(() => Math.max(0, Math.min(maxIdx.value, Math.round(dialPos.value))))

const adornment = computed(() => {
  switch (props.kind) {
    case 'focal':
      return { prefix: '', suffix: 'mm', title: 'Focal length', inputmode: 'decimal' as const }
    case 'aperture':
      return { prefix: 'f/', suffix: '', title: 'Aperture', inputmode: 'decimal' as const }
    case 'shutter':
      return { prefix: '', suffix: 's', title: 'Shutter speed', inputmode: 'text' as const }
    case 'iso':
    default:
      return { prefix: 'ISO', suffix: '', title: 'ISO sensitivity', inputmode: 'numeric' as const }
  }
})

const effectivePlaceholder = computed(() => {
  if (props.placeholder)
    return props.placeholder
  switch (props.kind) {
    case 'focal':
      return '35'
    case 'aperture':
      return '1.8'
    case 'shutter':
      return '1/250'
    case 'iso':
    default:
      return '100'
  }
})

const currentReadout = computed(() => {
  if (isDragging.value || isWheeling.value) {
    const preset = allPresets.value[nearestIdx.value]
    return preset?.readout || ''
  }
  return formatExposureReadout(props.kind, props.modelValue)
})

const lensQuickAnchors = computed<Array<{ label: string, value: string }>>(() => {
  if (props.kind === 'focal' && lensHints.value.focalMin != null) {
    const min = lensHints.value.focalMin
    const max = lensHints.value.focalMax ?? min
    const fmt = (n: number) => Number.isInteger(n) ? String(n) : String(Number(n.toFixed(1)))
    if (min === max)
      return [{ label: `${fmt(min)}mm`, value: `${fmt(min)}mm` }]
    return [
      { label: `${fmt(min)}mm`, value: `${fmt(min)}mm` },
      { label: `${fmt(max)}mm`, value: `${fmt(max)}mm` },
    ]
  }
  if (props.kind === 'aperture' && lensHints.value.maxAperture != null) {
    const f = lensHints.value.maxAperture
    const fmt = Number.isInteger(f) ? String(f) : String(Number(f.toFixed(1)))
    return [{ label: `f/${fmt}`, value: fmt }]
  }
  return []
})

function isDimmedByLens(preset: ExposurePreset): boolean {
  if (props.kind === 'aperture' && lensHints.value.maxAperture != null)
    return preset.numeric < lensHints.value.maxAperture - 0.05
  if (props.kind === 'focal' && lensHints.value.focalMin != null && lensHints.value.focalMax != null)
    return preset.numeric < lensHints.value.focalMin - 0.5 || preset.numeric > lensHints.value.focalMax + 0.5
  return false
}

function isTickLabelVisible(preset: ExposurePreset, idx: number): boolean {
  if (idx === nearestIdx.value)
    return true
  if (!preset.major)
    return false
  const minGap = props.kind === 'shutter' ? 2 : 1.5
  return Math.abs(idx - nearestIdx.value) >= minGap
}

function isReducedMotion(): boolean {
  return import.meta.client && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
}

function stopDialAnimation() {
  if (animRafId) {
    cancelAnimationFrame(animRafId)
    animRafId = 0
  }
  animTargetPos = null
  isAnimating.value = false
}

function clearWheelState() {
  if (wheelSettleTimer) {
    clearTimeout(wheelSettleTimer)
    wheelSettleTimer = null
  }
  wheelSessionMode = null
  isWheeling.value = false
}

function emitIndex(idx: number) {
  const clamped = Math.max(0, Math.min(maxIdx.value, idx))
  const preset = allPresets.value[clamped]
  if (!preset)
    return
  draft.value = formatExposureForInput(props.kind, preset.value)
  if (props.modelValue !== preset.value)
    emit('update:modelValue', preset.value)
}

function animateDialTo(targetPos: number, initialVel = 0) {
  stopDialAnimation()
  const clampedTarget = Math.max(0, Math.min(maxIdx.value, targetPos))
  if (isReducedMotion() || (Math.abs(clampedTarget - dialPos.value) < 0.004 && Math.abs(initialVel) < 0.0005)) {
    dialPos.value = clampedTarget
    return
  }

  let pos = dialPos.value
  let vel = initialVel // stops / ms
  let lastTs = performance.now()
  animTargetPos = clampedTarget
  isAnimating.value = true

  // Critically-damped spring toward clampedTarget
  const stiffness = 0.00032
  const damping = 0.036

  const tick = (now: number) => {
    const dt = Math.min(32, Math.max(1, now - lastTs))
    lastTs = now
    const force = (clampedTarget - pos) * stiffness
    vel = (vel + force * dt) * Math.exp(-damping * dt)
    pos += vel * dt

    if (Math.abs(clampedTarget - pos) < 0.004 && Math.abs(vel) < 0.0005) {
      dialPos.value = clampedTarget
      animRafId = 0
      animTargetPos = null
      isAnimating.value = false
      return
    }
    dialPos.value = pos
    animRafId = requestAnimationFrame(tick)
  }

  animRafId = requestAnimationFrame(tick)
}

watch(
  () => [props.modelValue, props.kind] as const,
  ([val, kind]) => {
    const formatted = formatExposureForInput(kind, val)
    if (document.activeElement !== inputRef.value || formatted !== draft.value)
      draft.value = formatted
    if (isDragging.value || isWheeling.value)
      return

    const target = findExposureDialPosition(kind, val)
    if (!open.value) {
      stopDialAnimation()
      dialPos.value = target
      return
    }
    if (isAnimating.value && animTargetPos !== null && Math.abs(animTargetPos - target) < 0.01)
      return
    if (Math.abs(dialPos.value - target) < 0.005) {
      stopDialAnimation()
      dialPos.value = target
      return
    }
    animateDialTo(target)
  },
)

const trackStyle = computed<CSSProperties>(() => ({
  transform: `translate3d(${(-dialPos.value * tickStep.value).toFixed(2)}px, 0, 0)`,
}))

function updatePosition() {
  if (!import.meta.client || !containerRef.value)
    return
  const rect = containerRef.value.getBoundingClientRect()
  const viewportW = window.innerWidth
  const viewportH = window.innerHeight
  const width = Math.min(284, viewportW - 16)
  const measuredHeight = menuRef.value?.offsetHeight || 100
  const spaceBelow = viewportH - rect.bottom - 8
  const spaceAbove = rect.top - 8
  const shouldOpenAbove = spaceBelow < measuredHeight && spaceAbove > spaceBelow
  openAbove.value = shouldOpenAbove

  const top = shouldOpenAbove
    ? Math.max(8, rect.top - measuredHeight - 6)
    : Math.min(viewportH - measuredHeight - 8, rect.bottom + 6)
  // Center popover horizontally over the trigger input while clamping within viewport
  const centeredLeft = rect.left + rect.width / 2 - width / 2
  const left = Math.max(8, Math.min(centeredLeft, viewportW - width - 8))

  menuStyle.value = {
    position: 'fixed',
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    width: `${Math.round(width)}px`,
    zIndex: 600,
  }
}

async function openPopover() {
  if (props.disabled || open.value)
    return
  clearWheelState()
  stopDialAnimation()
  dialPos.value = findExposureDialPosition(props.kind, props.modelValue)
  open.value = true
  updatePosition()
  await nextTick()
  updatePosition()
}

function closePopover() {
  if (isWheeling.value) {
    const snapIdx = nearestIdx.value
    clearWheelState()
    emitIndex(snapIdx)
    dialPos.value = snapIdx
  }
  else {
    clearWheelState()
  }
  stopDialAnimation()
  isDragging.value = false
  activePointerId = null
  open.value = false
}

function commitNormalized() {
  const normalized = normalizeExposureValue(props.kind, draft.value)
  draft.value = formatExposureForInput(props.kind, normalized)
  if (normalized !== props.modelValue)
    emit('update:modelValue', normalized)
}

function selectValue(value: string) {
  clearWheelState()
  const normalized = normalizeExposureValue(props.kind, value)
  draft.value = formatExposureForInput(props.kind, normalized)
  emit('update:modelValue', normalized)
  animateDialTo(findExposureDialPosition(props.kind, normalized))
}

function stepValue(delta: 1 | -1) {
  if (props.disabled)
    return
  clearWheelState()
  const next = stepExposurePreset(props.kind, draft.value || props.modelValue, delta)
  draft.value = formatExposureForInput(props.kind, next)
  emit('update:modelValue', next)
  animateDialTo(findExposureDialPosition(props.kind, next))
}

function clearValue() {
  clearWheelState()
  draft.value = ''
  emit('update:modelValue', '')
  animateDialTo(findExposureDialPosition(props.kind, ''))
  nextTick(() => inputRef.value?.focus())
}

// Pointer drag + inertia on the camera ruler track
function onRulerPointerDown(event: PointerEvent) {
  if (props.disabled || (event.pointerType === 'mouse' && event.button !== 0))
    return
  event.preventDefault()
  clearWheelState()
  stopDialAnimation()

  activePointerId = event.pointerId
  isDragging.value = true
  dragMoved = false
  dragStartX = event.clientX
  dragStartPos = dialPos.value
  lastPointerX = event.clientX
  lastPointerTime = performance.now()
  dragVelocity = 0
  rulerRef.value?.setPointerCapture?.(event.pointerId)
}

function onRulerPointerMove(event: PointerEvent) {
  if (!isDragging.value || activePointerId !== event.pointerId)
    return
  const dxTotal = event.clientX - dragStartX
  if (Math.abs(dxTotal) > 3)
    dragMoved = true

  const now = performance.now()
  const dt = Math.max(1, now - lastPointerTime)
  const dxStep = event.clientX - lastPointerX
  // Pulling ruler left increases index (just like a physical camera dial)
  const instVel = (-dxStep / tickStep.value) / dt
  dragVelocity = dragVelocity * 0.55 + instVel * 0.45
  lastPointerX = event.clientX
  lastPointerTime = now

  const rawPos = dragStartPos - dxTotal / tickStep.value
  // Subtle rubber-band resistance past ends
  let clampedPos = rawPos
  if (rawPos < 0)
    clampedPos = rawPos * 0.25
  else if (rawPos > maxIdx.value)
    clampedPos = maxIdx.value + (rawPos - maxIdx.value) * 0.25

  dialPos.value = clampedPos
  emitIndex(Math.round(clampedPos))
}

function finishRulerPointer(event: PointerEvent) {
  if (!isDragging.value || activePointerId !== event.pointerId)
    return
  try {
    rulerRef.value?.releasePointerCapture?.(event.pointerId)
  }
  catch {}
  activePointerId = null
  isDragging.value = false

  if (!dragMoved && rulerRef.value) {
    // Tap/click on ruler: snap smoothly to the clicked tick
    const rect = rulerRef.value.getBoundingClientRect()
    const offsetPx = event.clientX - (rect.left + rect.width / 2)
    const targetIdx = Math.max(0, Math.min(maxIdx.value, Math.round(dialPos.value + offsetPx / tickStep.value)))
    emitIndex(targetIdx)
    animateDialTo(targetIdx)
    return
  }

  // Project gentle momentum (capped so it never overshoots wildly) and snap to nearest stop
  const projected = dialPos.value + Math.max(-4, Math.min(4, dragVelocity * 110))
  const snapIdx = Math.max(0, Math.min(maxIdx.value, Math.round(projected)))
  emitIndex(snapIdx)
  animateDialTo(snapIdx, dragVelocity * 0.5)
}

function normalizeWheelDelta(delta: number, deltaMode: number): number {
  if (deltaMode === 1)
    return delta * 24 // DOM_DELTA_LINE
  if (deltaMode === 2)
    return delta * 120 // DOM_DELTA_PAGE
  return delta // DOM_DELTA_PIXEL
}

function isDiscreteMouseWheel(event: WheelEvent): boolean {
  if (event.deltaMode !== 0)
    return true
  if (wheelSessionMode === 'trackpad')
    return false
  if (event.deltaX !== 0)
    return false
  const absY = Math.abs(event.deltaY)
  return absY >= 96 && Number.isInteger(absY) && (absY % 100 === 0 || absY % 120 === 0)
}

function onDialWheel(event: WheelEvent) {
  if (props.disabled || !open.value || isDragging.value || event.ctrlKey)
    return

  const dx = normalizeWheelDelta(event.deltaX, event.deltaMode)
  const dy = normalizeWheelDelta(event.deltaY, event.deltaMode)
  // Bias slightly toward horizontal axis so sloppy horizontal trackpad swipes never flip sign
  const primaryDelta = Math.abs(dx) >= Math.abs(dy) * 0.8 ? dx : dy
  if (primaryDelta === 0)
    return

  event.preventDefault()
  event.stopPropagation()

  if (isDiscreteMouseWheel(event)) {
    wheelSessionMode = 'mouse'
    isWheeling.value = false
    const baseIdx = isAnimating.value && animTargetPos !== null
      ? Math.round(animTargetPos)
      : Math.round(dialPos.value)
    const step = primaryDelta > 0 ? 1 : -1
    const nextIdx = Math.max(0, Math.min(maxIdx.value, baseIdx + step))
    emitIndex(nextIdx)
    animateDialTo(nextIdx)

    if (wheelSettleTimer)
      clearTimeout(wheelSettleTimer)
    wheelSettleTimer = setTimeout(() => {
      wheelSettleTimer = null
      wheelSessionMode = null
    }, 140)
    return
  }

  // Smooth continuous trackpad / precision scroll: track 1:1 in CSS px, then spring-snap on rest
  wheelSessionMode = 'trackpad'
  isWheeling.value = true
  stopDialAnimation()

  const deltaStops = Math.max(-3, Math.min(3, primaryDelta / tickStep.value))
  const nextPos = Math.max(0, Math.min(maxIdx.value, dialPos.value + deltaStops))
  dialPos.value = nextPos
  emitIndex(Math.round(nextPos))

  if (wheelSettleTimer)
    clearTimeout(wheelSettleTimer)
  wheelSettleTimer = setTimeout(() => {
    wheelSettleTimer = null
    wheelSessionMode = null
    isWheeling.value = false
    const snapIdx = Math.max(0, Math.min(maxIdx.value, Math.round(dialPos.value)))
    emitIndex(snapIdx)
    animateDialTo(snapIdx)
  }, 110)
}

watch(menuRef, (el, _prev, onCleanup) => {
  if (!el)
    return
  el.addEventListener('wheel', onDialWheel, { passive: false })
  onCleanup(() => el.removeEventListener('wheel', onDialWheel))
}, { immediate: true, flush: 'post' })

watch(containerRef, (el, _prev, onCleanup) => {
  if (!el)
    return
  el.addEventListener('wheel', onDialWheel, { passive: false })
  onCleanup(() => el.removeEventListener('wheel', onDialWheel))
}, { immediate: true, flush: 'post' })

function onInput(event: Event) {
  clearWheelState()
  const raw = (event.target as HTMLInputElement).value
  draft.value = raw
  const normalized = normalizeExposureValue(props.kind, raw)
  emit('update:modelValue', normalized)
  if (!open.value)
    void openPopover()
  animateDialTo(findExposureDialPosition(props.kind, normalized))
}

function onFocus() {
  void openPopover()
}

function onBlur() {
  commitNormalized()
}

function onKeydown(event: KeyboardEvent) {
  if (props.disabled)
    return
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    stepValue(1)
  }
  else if (event.key === 'ArrowDown') {
    event.preventDefault()
    if (!open.value) {
      void openPopover()
      return
    }
    stepValue(-1)
  }
  else if (event.key === 'Enter') {
    commitNormalized()
    closePopover()
  }
  else if (event.key === 'Escape' && open.value) {
    event.preventDefault()
    event.stopPropagation()
    closePopover()
  }
  else if (event.key === 'Tab' && open.value) {
    closePopover()
  }
}

onMounted(() => {
  useEventListener(document, 'pointerdown', (event: PointerEvent) => {
    if (!open.value)
      return
    const target = event.target as Node | null
    if (!target)
      return
    if (containerRef.value?.contains(target) || menuRef.value?.contains(target))
      return
    commitNormalized()
    closePopover()
  })

  useEventListener(window, 'resize', () => {
    if (open.value)
      updatePosition()
  })

  useEventListener(window, 'scroll', () => {
    if (open.value)
      updatePosition()
  }, { capture: true, passive: true })
})

onUnmounted(() => {
  clearWheelState()
  stopDialAnimation()
})
</script>

<template>
  <div
    ref="containerRef"
    class="group relative flex items-stretch h-9 w-full rounded-md border bg-zinc-50/40 dark:bg-zinc-900/40 focus-within:border-zinc-500 dark:focus-within:border-zinc-400 focus-within:ring-2 focus-within:ring-zinc-500/15 transition-colors overflow-hidden"
    :class="[
      open
        ? 'border-zinc-400 dark:border-zinc-500 overscroll-contain'
        : 'border-zinc-200 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700',
      disabled ? 'opacity-55 cursor-not-allowed' : '',
    ]"
  >
    <span
      v-if="adornment.prefix"
      class="inline-flex items-center pl-2.5 pr-1 text-xs font-mono text-zinc-400 dark:text-zinc-500 select-none shrink-0"
    >
      {{ adornment.prefix }}
    </span>

    <input
      :id="id"
      ref="inputRef"
      :value="draft"
      type="text"
      role="combobox"
      :aria-expanded="open"
      :aria-controls="popoverId"
      aria-haspopup="dialog"
      :inputmode="adornment.inputmode"
      maxlength="24"
      autocomplete="off"
      spellcheck="false"
      data-1p-ignore
      :disabled="disabled"
      :placeholder="effectivePlaceholder"
      class="h-full min-w-0 flex-1 border-0 bg-transparent text-sm font-sans tabular-nums text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 outline-none"
      :class="adornment.prefix ? 'pl-0.5 pr-1' : 'pl-2.5 pr-1'"
      @input="onInput"
      @focus="onFocus"
      @blur="onBlur"
      @keydown="onKeydown"
    >

    <span
      v-if="adornment.suffix"
      class="inline-flex items-center pr-1 text-xs font-mono text-zinc-400 dark:text-zinc-500 select-none shrink-0"
    >
      {{ adornment.suffix }}
    </span>

    <button
      v-if="draft && !disabled"
      type="button"
      tabindex="-1"
      :aria-label="`Clear ${adornment.title}`"
      class="hidden group-hover:inline-flex group-focus-within:inline-flex items-center justify-center px-1 border-0 bg-transparent text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer shrink-0 transition-colors"
      @mousedown.prevent
      @click="clearValue"
    >
      <IconClose class="w-3.5 h-3.5" aria-hidden="true" />
    </button>

    <button
      type="button"
      tabindex="-1"
      :disabled="disabled"
      :aria-label="`Toggle ${adornment.title} dial`"
      class="inline-flex items-center justify-center pr-2 pl-0.5 border-0 bg-transparent text-zinc-400 dark:text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer disabled:cursor-not-allowed shrink-0 transition-colors"
      @mousedown.prevent
      @click="open ? closePopover() : openPopover()"
    >
      <IconArrowDown
        class="w-3.5 h-3.5 transition-transform duration-150"
        :class="open ? 'rotate-180' : ''"
        aria-hidden="true"
      />
    </button>
  </div>

  <ClientOnly>
    <Teleport to="body">
      <Transition :name="openAbove ? 'ui-dial-up' : 'ui-dial-down'">
        <div
          v-if="open"
          :id="popoverId"
          ref="menuRef"
          role="dialog"
          :aria-label="`${adornment.title} dial`"
          :style="menuStyle"
          class="rounded-lg border border-zinc-200/90 dark:border-zinc-800 bg-white/95 dark:bg-[#0c0c0e]/95 backdrop-blur-md shadow-lg shadow-black/8 dark:shadow-black/55 font-sans select-none overflow-hidden overscroll-contain"
          @mousedown.prevent
        >
          <!-- Compact readout & controls bar -->
          <div class="px-3 pt-2 pb-1.5 flex items-center justify-between gap-2">
            <div class="flex items-baseline gap-2 min-w-0">
              <span class="text-xs font-mono font-medium tabular-nums text-zinc-900 dark:text-zinc-100 truncate">
                {{ currentReadout || adornment.title }}
              </span>
              <div v-if="lensQuickAnchors.length" class="flex items-center gap-1 shrink-0">
                <button
                  v-for="anchor in lensQuickAnchors"
                  :key="anchor.value"
                  type="button"
                  title="Snap to lens spec"
                  class="px-1.5 py-0.25 rounded text-[10px] font-mono tabular-nums border border-zinc-200/90 dark:border-zinc-700/80 bg-zinc-100/70 dark:bg-zinc-800/70 text-zinc-600 dark:text-zinc-300 hover:border-zinc-400 dark:hover:border-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 active:scale-95 cursor-pointer transition-[border-color,color,transform] duration-120"
                  @click="selectValue(anchor.value)"
                >
                  {{ anchor.label }}
                </button>
              </div>
            </div>

            <div class="flex items-center gap-1 shrink-0">
              <button
                v-if="modelValue"
                type="button"
                class="px-1.5 py-0.5 mr-0.5 border-0 bg-transparent text-[11px] text-zinc-400 hover:text-zinc-800 dark:text-zinc-500 dark:hover:text-zinc-200 cursor-pointer transition-colors"
                @click="clearValue"
              >
                Clear
              </button>
              <button
                type="button"
                title="Previous stop (ArrowDown)"
                aria-label="Previous stop"
                class="inline-flex items-center justify-center w-5.5 h-5 rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/70 text-zinc-600 dark:text-zinc-300 hover:border-zinc-400 dark:hover:border-zinc-600 hover:text-zinc-900 dark:hover:text-zinc-100 active:scale-90 cursor-pointer transition-[border-color,color,transform] duration-120"
                @click="stepValue(-1)"
              >
                <IconSubtract class="w-3 h-3" aria-hidden="true" />
              </button>
              <button
                type="button"
                title="Next stop (ArrowUp)"
                aria-label="Next stop"
                class="inline-flex items-center justify-center w-5.5 h-5 rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/70 text-zinc-600 dark:text-zinc-300 hover:border-zinc-400 dark:hover:border-zinc-600 hover:text-zinc-900 dark:hover:text-zinc-100 active:scale-90 cursor-pointer transition-[border-color,color,transform] duration-120"
                @click="stepValue(1)"
              >
                <IconAdd class="w-3 h-3" aria-hidden="true" />
              </button>
            </div>
          </div>

          <!-- Camera ruler dial track -->
          <div
            ref="rulerRef"
            role="slider"
            :aria-label="adornment.title"
            :aria-valuemin="0"
            :aria-valuemax="maxIdx"
            :aria-valuenow="nearestIdx"
            :aria-valuetext="currentReadout || 'Unset'"
            class="dial-ruler relative h-12 w-full overflow-hidden touch-none overscroll-contain border-t border-zinc-200/60 dark:border-zinc-800/70 bg-zinc-50/50 dark:bg-zinc-950/40"
            :class="isDragging ? 'cursor-grabbing' : 'cursor-grab'"
            @pointerdown="onRulerPointerDown"
            @pointermove="onRulerPointerMove"
            @pointerup="finishRulerPointer"
            @pointercancel="finishRulerPointer"
          >
            <!-- Fixed center indicator needle (Leica / Halide inspired hairline) -->
            <div
              aria-hidden="true"
              class="pointer-events-none absolute top-0 left-1/2 -translate-x-1/2 z-2 flex flex-col items-center"
            >
              <span class="w-0 h-0 border-l-[3.5px] border-r-[3.5px] border-t-[4px] border-l-transparent border-r-transparent border-t-amber-600 dark:border-t-amber-400" />
              <span class="w-[1.5px] h-4.5 rounded-full bg-amber-600 dark:bg-amber-400 shadow-[0_0_6px_rgba(245,158,11,0.35)]" />
            </div>

            <!-- Translating tick track anchored at center -->
            <div
              class="dial-track absolute top-0 left-1/2 h-full will-change-transform"
              :style="trackStyle"
            >
              <div
                v-for="(preset, idx) in allPresets"
                :key="preset.value"
                class="absolute top-0 -translate-x-1/2 flex flex-col items-center pointer-events-none"
                :style="{ left: `${idx * tickStep}px` }"
              >
                <!-- Fixed-height tick slot keeps all labels on one crisp horizontal baseline -->
                <div class="h-6 flex items-start justify-center pt-1.5">
                  <span
                    class="rounded-full transition-[background-color,height,opacity] duration-150"
                    :class="[
                      idx === nearestIdx && (isDragging || isWheeling || isExposurePresetActive(kind, modelValue, preset))
                        ? 'w-[1.5px] h-4 bg-zinc-900 dark:bg-zinc-100'
                        : preset.major
                          ? (isDimmedByLens(preset) ? 'w-px h-3.5 bg-zinc-300/60 dark:bg-zinc-700/50' : 'w-px h-3.5 bg-zinc-500/80 dark:bg-zinc-400/80')
                          : (isDimmedByLens(preset) ? 'w-px h-2 bg-zinc-300/45 dark:bg-zinc-800/70' : 'w-px h-2 bg-zinc-400/55 dark:bg-zinc-600/80'),
                    ]"
                  />
                </div>
                <!-- Tick label (smoothly fades out neighbors so active label never collides) -->
                <span
                  v-if="preset.major || Math.abs(idx - nearestIdx) <= 1"
                  class="mt-0.5 text-[10px] font-mono tabular-nums leading-none whitespace-nowrap transition-[color,opacity,transform] duration-150"
                  :class="[
                    !isTickLabelVisible(preset, idx)
                      ? 'opacity-0'
                      : idx === nearestIdx
                        ? 'opacity-100 text-zinc-900 dark:text-zinc-100 font-medium scale-105'
                        : isDimmedByLens(preset)
                          ? 'opacity-45 text-zinc-400 dark:text-zinc-600'
                          : 'opacity-100 text-zinc-400 dark:text-zinc-500',
                  ]"
                >
                  {{ preset.label }}
                </span>
              </div>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </ClientOnly>
</template>

<style scoped>
.dial-ruler {
  overscroll-behavior: contain;
  -webkit-mask-image: linear-gradient(to right, transparent 0%, black 15%, black 85%, transparent 100%);
  mask-image: linear-gradient(to right, transparent 0%, black 15%, black 85%, transparent 100%);
}

.ui-dial-down-enter-active,
.ui-dial-up-enter-active {
  transition:
    opacity 160ms cubic-bezier(0.16, 1, 0.3, 1),
    transform 190ms cubic-bezier(0.16, 1, 0.3, 1);
}

.ui-dial-down-enter-active,
.ui-dial-down-leave-active {
  transform-origin: top center;
}

.ui-dial-up-enter-active,
.ui-dial-up-leave-active {
  transform-origin: bottom center;
}

.ui-dial-down-leave-active,
.ui-dial-up-leave-active {
  transition:
    opacity 110ms cubic-bezier(0.4, 0, 1, 1),
    transform 110ms cubic-bezier(0.4, 0, 1, 1);
}

.ui-dial-down-enter-from,
.ui-dial-down-leave-to {
  opacity: 0;
  transform: translate3d(0, -6px, 0) scale(0.97);
}

.ui-dial-up-enter-from,
.ui-dial-up-leave-to {
  opacity: 0;
  transform: translate3d(0, 6px, 0) scale(0.97);
}
</style>
