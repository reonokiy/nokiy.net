<script setup lang="ts">
import type { CSSProperties } from 'vue'
import IconArrowLeft from '~icons/ri/arrow-left-s-line'
import IconArrowRight from '~icons/ri/arrow-right-s-line'
import IconCalendar from '~icons/ri/calendar-line'
import IconClose from '~icons/ri/close-line'
import IconTime from '~icons/ri/time-line'

interface ParsedLocalDateTime {
  year: number
  month: number
  day: number
  hours: number
  minutes: number
  seconds: number
}

interface CalendarCell {
  year: number
  month: number
  day: number
  inCurrentMonth: boolean
  isSelected: boolean
  isToday: boolean
}

const props = withDefaults(defineProps<{
  modelValue: string
  id?: string
  placeholder?: string
  disabled?: boolean
  includeSeconds?: boolean
}>(), {
  placeholder: 'Pick a date & time',
  disabled: false,
  includeSeconds: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

const popoverId = useId()
const triggerRef = ref<HTMLButtonElement>()
const popoverRef = ref<HTMLDivElement>()
const open = ref(false)
const pickerMode = ref<'days' | 'months'>('days')
const popoverStyle = ref<CSSProperties>({})

const viewYear = ref(new Date().getFullYear())
const viewMonth = ref(new Date().getMonth())
const hourInput = ref('00')
const minuteInput = ref('00')
const secondInput = ref('00')

function pad2(value: number): string {
  return String(Math.max(0, Math.floor(value))).padStart(2, '0')
}

function parseLocalDateTime(raw: string): ParsedLocalDateTime | null {
  const match = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/)
  if (!match)
    return null
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  const hours = Number(match[4])
  const minutes = Number(match[5])
  const seconds = match[6] ? Number(match[6]) : 0
  if (
    month < 0 || month > 11
    || day < 1 || day > 31
    || hours < 0 || hours > 23
    || minutes < 0 || minutes > 59
    || seconds < 0 || seconds > 59
  ) {
    return null
  }
  return { year, month, day, hours, minutes, seconds }
}

const parsedValue = computed(() => parseLocalDateTime(props.modelValue))

const formattedDisplay = computed(() => {
  const parsed = parsedValue.value
  if (!parsed)
    return ''
  const datePart = `${MONTH_SHORT[parsed.month]} ${parsed.day}, ${parsed.year}`
  const timePart = props.includeSeconds
    ? `${pad2(parsed.hours)}:${pad2(parsed.minutes)}:${pad2(parsed.seconds)}`
    : `${pad2(parsed.hours)}:${pad2(parsed.minutes)}`
  return `${datePart}  ${timePart}`
})

const calendarCells = computed<CalendarCell[]>(() => {
  const firstOfMonth = new Date(viewYear.value, viewMonth.value, 1)
  const startOffset = firstOfMonth.getDay()
  const gridStart = new Date(viewYear.value, viewMonth.value, 1 - startOffset)
  const now = new Date()
  const sel = parsedValue.value

  const cells: CalendarCell[] = []
  for (let i = 0; i < 42; i++) {
    const cellDate = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i)
    const y = cellDate.getFullYear()
    const m = cellDate.getMonth()
    const d = cellDate.getDate()
    cells.push({
      year: y,
      month: m,
      day: d,
      inCurrentMonth: y === viewYear.value && m === viewMonth.value,
      isSelected: Boolean(sel && sel.year === y && sel.month === m && sel.day === d),
      isToday: now.getFullYear() === y && now.getMonth() === m && now.getDate() === d,
    })
  }
  return cells
})

function syncViewFromValue() {
  const target = parsedValue.value
  const now = new Date()
  viewYear.value = target?.year ?? now.getFullYear()
  viewMonth.value = target?.month ?? now.getMonth()
  hourInput.value = pad2(target?.hours ?? now.getHours())
  minuteInput.value = pad2(target?.minutes ?? now.getMinutes())
  secondInput.value = pad2(target?.seconds ?? 0)
}

function clampInt(raw: string, max: number, fallback: number): number {
  const digits = raw.replace(/\D/g, '')
  if (!digits)
    return fallback
  const num = Number(digits)
  return Number.isFinite(num) ? Math.max(0, Math.min(max, num)) : fallback
}

function buildValue(year: number, month: number, day: number, hours: number, minutes: number, seconds: number): string {
  const datePart = `${String(year).padStart(4, '0')}-${pad2(month + 1)}-${pad2(day)}`
  const timePart = props.includeSeconds
    ? `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`
    : `${pad2(hours)}:${pad2(minutes)}`
  return `${datePart}T${timePart}`
}

function selectDay(cell: CalendarCell) {
  viewYear.value = cell.year
  viewMonth.value = cell.month
  const hrs = clampInt(hourInput.value, 23, 0)
  const mins = clampInt(minuteInput.value, 59, 0)
  const secs = clampInt(secondInput.value, 59, 0)
  emit('update:modelValue', buildValue(cell.year, cell.month, cell.day, hrs, mins, secs))
}

function commitTimeInputs(normalizeInputs = false) {
  const hrs = clampInt(hourInput.value, 23, 0)
  const mins = clampInt(minuteInput.value, 59, 0)
  const secs = clampInt(secondInput.value, 59, 0)
  if (normalizeInputs) {
    hourInput.value = pad2(hrs)
    minuteInput.value = pad2(mins)
    secondInput.value = pad2(secs)
  }

  const base = parsedValue.value ?? (() => {
    const now = new Date()
    return {
      year: now.getFullYear(),
      month: now.getMonth(),
      day: now.getDate(),
      hours: hrs,
      minutes: mins,
      seconds: secs,
    }
  })()

  emit('update:modelValue', buildValue(base.year, base.month, base.day, hrs, mins, secs))
}

function stepHeader(delta: number) {
  if (pickerMode.value === 'months') {
    viewYear.value += delta
    return
  }
  const shifted = new Date(viewYear.value, viewMonth.value + delta, 1)
  viewYear.value = shifted.getFullYear()
  viewMonth.value = shifted.getMonth()
}

function pickMonth(monthIdx: number) {
  viewMonth.value = monthIdx
  pickerMode.value = 'days'
}

function setNow() {
  const now = new Date()
  viewYear.value = now.getFullYear()
  viewMonth.value = now.getMonth()
  hourInput.value = pad2(now.getHours())
  minuteInput.value = pad2(now.getMinutes())
  secondInput.value = pad2(now.getSeconds())
  pickerMode.value = 'days'
  emit('update:modelValue', buildValue(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    now.getHours(),
    now.getMinutes(),
    now.getSeconds(),
  ))
}

function clearValue() {
  emit('update:modelValue', '')
}

function updatePosition() {
  if (!import.meta.client || !triggerRef.value)
    return
  const rect = triggerRef.value.getBoundingClientRect()
  const viewportW = window.innerWidth
  const viewportH = window.innerHeight
  const width = Math.min(304, viewportW - 16)
  const measuredHeight = popoverRef.value?.offsetHeight || 336
  const spaceBelow = viewportH - rect.bottom - 8
  const spaceAbove = rect.top - 8
  const openAbove = spaceBelow < measuredHeight && spaceAbove > spaceBelow
  const top = openAbove
    ? Math.max(8, rect.top - measuredHeight - 6)
    : Math.min(viewportH - measuredHeight - 8, rect.bottom + 6)
  const left = Math.max(8, Math.min(rect.left, viewportW - width - 8))

  popoverStyle.value = {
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
  syncViewFromValue()
  pickerMode.value = 'days'
  open.value = true
  updatePosition()
  await nextTick()
  updatePosition()
}

function closePopover(restoreFocus = false) {
  if (!open.value)
    return
  open.value = false
  if (restoreFocus)
    nextTick(() => triggerRef.value?.focus())
}

function togglePopover() {
  if (open.value)
    closePopover(false)
  else
    void openPopover()
}

watch(() => props.modelValue, () => {
  if (!open.value)
    syncViewFromValue()
})

onMounted(() => {
  syncViewFromValue()

  useEventListener(document, 'pointerdown', (event: PointerEvent) => {
    if (!open.value)
      return
    const target = event.target as Node | null
    if (!target)
      return
    if (triggerRef.value?.contains(target) || popoverRef.value?.contains(target))
      return
    closePopover(false)
  })

  useEventListener(window, 'keydown', (event: KeyboardEvent) => {
    if (open.value && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closePopover(true)
    }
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
</script>

<template>
  <div class="relative flex items-center">
    <button
      :id="id"
      ref="triggerRef"
      type="button"
      aria-haspopup="dialog"
      :aria-expanded="open"
      :aria-controls="popoverId"
      :disabled="disabled"
      class="h-9 w-full rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50/40 dark:bg-zinc-900/40 pl-3 text-left text-sm font-sans flex items-center gap-2 transition-colors outline-none focus:border-zinc-500 dark:focus:border-zinc-400 focus:ring-2 focus:ring-zinc-500/15 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
      :class="[
        formattedDisplay && !disabled ? 'pr-8' : 'pr-3',
        formattedDisplay ? 'text-zinc-900 dark:text-zinc-100' : 'text-zinc-400 dark:text-zinc-500',
      ]"
      @click="togglePopover"
    >
      <IconCalendar class="w-4 h-4 shrink-0 text-zinc-400 dark:text-zinc-500" aria-hidden="true" />
      <span class="truncate tabular-nums">{{ formattedDisplay || placeholder }}</span>
    </button>

    <button
      v-if="formattedDisplay && !disabled"
      type="button"
      aria-label="Clear date and time"
      class="absolute right-1.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded flex items-center justify-center border-0 bg-transparent text-zinc-400 hover:text-zinc-800 dark:text-zinc-500 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70 cursor-pointer transition-colors"
      @click.stop="clearValue"
    >
      <IconClose class="w-3.5 h-3.5" aria-hidden="true" />
    </button>
  </div>

  <ClientOnly>
    <Teleport to="body">
      <Transition name="ui-popover">
        <div
          v-if="open"
          :id="popoverId"
          ref="popoverRef"
          role="dialog"
          aria-modal="false"
          aria-label="Choose date and time"
          :style="popoverStyle"
          class="rounded-md border border-zinc-200 dark:border-zinc-800 bg-white/95 dark:bg-[#0c0c0e]/95 backdrop-blur-md shadow-xl shadow-black/10 dark:shadow-black/55 p-3 text-zinc-900 dark:text-zinc-100 font-sans select-none"
        >
          <div class="flex items-center justify-between gap-2 pb-2.5">
            <button
              type="button"
              :aria-label="pickerMode === 'months' ? 'Previous year' : 'Previous month'"
              class="w-7 h-7 rounded-md border border-zinc-200/80 dark:border-zinc-800/80 bg-transparent hover:bg-zinc-100 dark:hover:bg-zinc-800/70 text-zinc-600 dark:text-zinc-300 flex items-center justify-center cursor-pointer transition-colors"
              @click="stepHeader(-1)"
            >
              <IconArrowLeft class="w-4 h-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              class="px-2.5 py-1 rounded-md border-0 bg-transparent hover:bg-zinc-100 dark:hover:bg-zinc-800/70 text-sm font-medium text-zinc-900 dark:text-zinc-100 cursor-pointer transition-colors tabular-nums"
              @click="pickerMode = pickerMode === 'days' ? 'months' : 'days'"
            >
              {{ pickerMode === 'months' ? viewYear : `${MONTH_NAMES[viewMonth]} ${viewYear}` }}
            </button>

            <button
              type="button"
              :aria-label="pickerMode === 'months' ? 'Next year' : 'Next month'"
              class="w-7 h-7 rounded-md border border-zinc-200/80 dark:border-zinc-800/80 bg-transparent hover:bg-zinc-100 dark:hover:bg-zinc-800/70 text-zinc-600 dark:text-zinc-300 flex items-center justify-center cursor-pointer transition-colors"
              @click="stepHeader(1)"
            >
              <IconArrowRight class="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div v-if="pickerMode === 'days'">
            <div class="grid grid-cols-7 gap-0.5 text-center pb-1">
              <span
                v-for="weekday in WEEKDAYS"
                :key="weekday"
                class="h-7 flex items-center justify-center text-[11px] font-medium text-zinc-400 dark:text-zinc-500"
              >
                {{ weekday }}
              </span>
            </div>

            <div class="grid grid-cols-7 gap-0.5">
              <button
                v-for="cell in calendarCells"
                :key="`${cell.year}-${cell.month}-${cell.day}`"
                type="button"
                class="h-8 w-full rounded-md border-0 text-xs tabular-nums flex items-center justify-center cursor-pointer transition-colors"
                :class="[
                  cell.isSelected
                    ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 font-medium'
                    : cell.inCurrentMonth
                      ? 'bg-transparent text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800/70'
                      : 'bg-transparent text-zinc-400/70 dark:text-zinc-600 hover:bg-zinc-100/70 dark:hover:bg-zinc-800/40',
                  cell.isToday && !cell.isSelected
                    ? 'ring-1 ring-inset ring-zinc-400 dark:ring-zinc-600 font-medium'
                    : '',
                ]"
                @click="selectDay(cell)"
              >
                {{ cell.day }}
              </button>
            </div>
          </div>

          <div v-else class="grid grid-cols-3 gap-1.5 py-2">
            <button
              v-for="(shortName, idx) in MONTH_SHORT"
              :key="shortName"
              type="button"
              class="h-9 rounded-md border-0 text-xs font-medium cursor-pointer transition-colors"
              :class="idx === viewMonth
                ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950'
                : 'bg-transparent text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/70'"
              @click="pickMonth(idx)"
            >
              {{ shortName }}
            </button>
          </div>

          <div class="mt-2.5 pt-2.5 border-t border-zinc-200/80 dark:border-zinc-800/80 flex items-center justify-between gap-2">
            <span class="inline-flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
              <IconTime class="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Time</span>
            </span>

            <div class="inline-flex items-center gap-1 tabular-nums text-xs">
              <input
                v-model="hourInput"
                type="text"
                inputmode="numeric"
                maxlength="2"
                aria-label="Hours"
                class="w-9 h-7 rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-900/60 text-center text-xs font-sans text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-500 dark:focus:border-zinc-400"
                @input="commitTimeInputs(false)"
                @blur="commitTimeInputs(true)"
              >
              <span class="text-zinc-400 dark:text-zinc-500">:</span>
              <input
                v-model="minuteInput"
                type="text"
                inputmode="numeric"
                maxlength="2"
                aria-label="Minutes"
                class="w-9 h-7 rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-900/60 text-center text-xs font-sans text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-500 dark:focus:border-zinc-400"
                @input="commitTimeInputs(false)"
                @blur="commitTimeInputs(true)"
              >
              <template v-if="includeSeconds">
                <span class="text-zinc-400 dark:text-zinc-500">:</span>
                <input
                  v-model="secondInput"
                  type="text"
                  inputmode="numeric"
                  maxlength="2"
                  aria-label="Seconds"
                  class="w-9 h-7 rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-900/60 text-center text-xs font-sans text-zinc-900 dark:text-zinc-100 outline-none focus:border-zinc-500 dark:focus:border-zinc-400"
                  @input="commitTimeInputs(false)"
                  @blur="commitTimeInputs(true)"
                >
              </template>
            </div>
          </div>

          <div class="mt-2.5 pt-2.5 border-t border-zinc-200/80 dark:border-zinc-800/80 flex items-center justify-between gap-2 text-xs">
            <button
              type="button"
              class="px-1.5 py-1 rounded border-0 bg-transparent text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 cursor-pointer transition-colors"
              @click="clearValue"
            >
              Clear
            </button>

            <div class="inline-flex items-center gap-1.5">
              <button
                type="button"
                class="px-2 py-1 rounded border border-zinc-200 dark:border-zinc-800 bg-transparent text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/70 cursor-pointer transition-colors"
                @click="setNow"
              >
                Now
              </button>
              <button
                type="button"
                class="px-2.5 py-1 rounded border-0 bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 font-medium hover:opacity-90 cursor-pointer transition-opacity"
                @click="closePopover(true)"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </ClientOnly>
</template>

<style scoped>
.ui-popover-enter-active {
  transition:
    opacity 150ms cubic-bezier(0.16, 1, 0.3, 1),
    transform 150ms cubic-bezier(0.16, 1, 0.3, 1);
  transform-origin: top left;
}

.ui-popover-leave-active {
  transition:
    opacity 110ms cubic-bezier(0.4, 0, 1, 1),
    transform 110ms cubic-bezier(0.4, 0, 1, 1);
  transform-origin: top left;
}

.ui-popover-enter-from,
.ui-popover-leave-to {
  opacity: 0;
  transform: translate3d(0, -4px, 0) scale(0.97);
}
</style>
