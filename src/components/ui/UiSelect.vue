<script setup lang="ts">
import type { CSSProperties } from 'vue'
import IconArrowDown from '~icons/ri/arrow-down-s-line'
import IconCheck from '~icons/ri/check-line'

export interface UiSelectOption {
  value: string
  label: string
}

const props = withDefaults(defineProps<{
  modelValue: string
  options: ReadonlyArray<UiSelectOption>
  id?: string
  placeholder?: string
  disabled?: boolean
  ariaLabel?: string
}>(), {
  placeholder: 'Select...',
  disabled: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const listboxId = useId()
const triggerRef = ref<HTMLButtonElement>()
const menuRef = ref<HTMLDivElement>()
const open = ref(false)
const highlightedIndex = ref(0)
const menuStyle = ref<CSSProperties>({})

const selectedOption = computed(() =>
  props.options.find(opt => opt.value === props.modelValue),
)
const displayLabel = computed(() => selectedOption.value?.label || props.placeholder)

function syncHighlightedToSelection() {
  const idx = props.options.findIndex(opt => opt.value === props.modelValue)
  highlightedIndex.value = idx >= 0 ? idx : 0
}

function updatePosition() {
  if (!import.meta.client || !triggerRef.value)
    return
  const rect = triggerRef.value.getBoundingClientRect()
  const viewportW = window.innerWidth
  const viewportH = window.innerHeight
  const width = Math.min(Math.max(rect.width, 160), viewportW - 16)
  const measuredHeight = menuRef.value?.offsetHeight || Math.min(248, props.options.length * 34 + 12)
  const spaceBelow = viewportH - rect.bottom - 8
  const spaceAbove = rect.top - 8
  const openAbove = spaceBelow < measuredHeight && spaceAbove > spaceBelow
  const top = openAbove
    ? Math.max(8, rect.top - measuredHeight - 6)
    : Math.min(viewportH - measuredHeight - 8, rect.bottom + 6)
  const left = Math.max(8, Math.min(rect.left, viewportW - width - 8))

  menuStyle.value = {
    position: 'fixed',
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    width: `${Math.round(width)}px`,
    zIndex: 600,
  }
}

async function openMenu() {
  if (props.disabled || open.value)
    return
  syncHighlightedToSelection()
  open.value = true
  updatePosition()
  await nextTick()
  updatePosition()
}

function closeMenu(restoreFocus = false) {
  if (!open.value)
    return
  open.value = false
  if (restoreFocus)
    nextTick(() => triggerRef.value?.focus())
}

function selectIndex(idx: number) {
  const opt = props.options[idx]
  if (!opt)
    return
  emit('update:modelValue', opt.value)
  closeMenu(true)
}

function toggleMenu() {
  if (open.value)
    closeMenu(false)
  else
    void openMenu()
}

function onTriggerKeydown(event: KeyboardEvent) {
  if (props.disabled)
    return

  if (event.key === 'ArrowDown') {
    event.preventDefault()
    if (!open.value) {
      void openMenu()
      return
    }
    highlightedIndex.value = Math.min(props.options.length - 1, highlightedIndex.value + 1)
  }
  else if (event.key === 'ArrowUp') {
    event.preventDefault()
    if (!open.value) {
      void openMenu()
      return
    }
    highlightedIndex.value = Math.max(0, highlightedIndex.value - 1)
  }
  else if (event.key === 'Home' && open.value) {
    event.preventDefault()
    highlightedIndex.value = 0
  }
  else if (event.key === 'End' && open.value) {
    event.preventDefault()
    highlightedIndex.value = Math.max(0, props.options.length - 1)
  }
  else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    if (open.value)
      selectIndex(highlightedIndex.value)
    else
      void openMenu()
  }
  else if (event.key === 'Escape' && open.value) {
    event.preventDefault()
    event.stopPropagation()
    closeMenu(true)
  }
  else if (event.key === 'Tab' && open.value) {
    closeMenu(false)
  }
}

onMounted(() => {
  useEventListener(document, 'pointerdown', (event: PointerEvent) => {
    if (!open.value)
      return
    const target = event.target as Node | null
    if (!target)
      return
    if (triggerRef.value?.contains(target) || menuRef.value?.contains(target))
      return
    closeMenu(false)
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
  <button
    :id="id"
    ref="triggerRef"
    type="button"
    role="combobox"
    :aria-label="ariaLabel"
    :aria-expanded="open"
    :aria-controls="listboxId"
    aria-haspopup="listbox"
    :disabled="disabled"
    class="h-9 w-full rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50/40 dark:bg-zinc-900/40 px-3 text-left text-sm font-sans flex items-center justify-between gap-2 transition-colors outline-none focus:border-zinc-500 dark:focus:border-zinc-400 focus:ring-2 focus:ring-zinc-500/15 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
    :class="selectedOption ? 'text-zinc-900 dark:text-zinc-100' : 'text-zinc-400 dark:text-zinc-500'"
    @click="toggleMenu"
    @keydown="onTriggerKeydown"
  >
    <span class="truncate">{{ displayLabel }}</span>
    <IconArrowDown
      class="w-4 h-4 shrink-0 text-zinc-400 dark:text-zinc-500 transition-transform duration-150"
      :class="open ? 'rotate-180' : ''"
      aria-hidden="true"
    />
  </button>

  <ClientOnly>
    <Teleport to="body">
      <Transition name="ui-popover">
        <div
          v-if="open"
          :id="listboxId"
          ref="menuRef"
          role="listbox"
          :style="menuStyle"
          class="rounded-md border border-zinc-200 dark:border-zinc-800 bg-white/95 dark:bg-[#0c0c0e]/95 backdrop-blur-md shadow-lg shadow-black/8 dark:shadow-black/50 p-1 max-h-60 overflow-y-auto font-sans"
        >
          <button
            v-for="(option, idx) in options"
            :key="option.value || '__empty'"
            type="button"
            role="option"
            :aria-selected="option.value === modelValue"
            class="w-full px-2.5 py-1.5 rounded text-left text-sm flex items-center justify-between gap-2 border-0 cursor-pointer transition-colors"
            :class="[
              idx === highlightedIndex
                ? 'bg-zinc-100 dark:bg-zinc-800/80 text-zinc-900 dark:text-zinc-100'
                : 'bg-transparent text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100/80 dark:hover:bg-zinc-800/60',
              option.value === modelValue ? 'font-medium text-zinc-900 dark:text-zinc-100' : '',
            ]"
            @mouseenter="highlightedIndex = idx"
            @click="selectIndex(idx)"
          >
            <span class="truncate">{{ option.label }}</span>
            <IconCheck
              v-if="option.value === modelValue"
              class="w-4 h-4 shrink-0 text-zinc-700 dark:text-zinc-200"
              aria-hidden="true"
            />
          </button>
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
  transform-origin: top center;
}

.ui-popover-leave-active {
  transition:
    opacity 110ms cubic-bezier(0.4, 0, 1, 1),
    transform 110ms cubic-bezier(0.4, 0, 1, 1);
  transform-origin: top center;
}

.ui-popover-enter-from,
.ui-popover-leave-to {
  opacity: 0;
  transform: translate3d(0, -4px, 0) scale(0.97);
}
</style>
