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
const anchorName = `--ui-select-${listboxId.replace(/[^\w-]/g, '')}`
const triggerRef = ref<HTMLButtonElement>()
const menuRef = ref<HTMLDivElement>()
const open = ref(false)
const highlightedIndex = ref(0)
const menuStyle = ref<CSSProperties>({})
const supportsNativePopover = shallowRef(false)
const supportsCssAnchor = shallowRef(false)

const selectedOption = computed(() =>
  props.options.find(opt => opt.value === props.modelValue),
)
const displayLabel = computed(() => selectedOption.value?.label || props.placeholder)

const triggerStyle = computed<CSSProperties | undefined>(() =>
  supportsCssAnchor.value
    ? ({ anchorName } as CSSProperties)
    : undefined,
)

const resolvedMenuStyle = computed<CSSProperties>(() => {
  if (supportsNativePopover.value && supportsCssAnchor.value) {
    return {
      '--select-anchor': anchorName,
    } as CSSProperties
  }
  return menuStyle.value
})

function syncHighlightedToSelection() {
  const idx = props.options.findIndex(opt => opt.value === props.modelValue)
  highlightedIndex.value = idx >= 0 ? idx : 0
}

function updatePosition() {
  if (!import.meta.client || !triggerRef.value)
    return
  if (supportsNativePopover.value && supportsCssAnchor.value)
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
    margin: '0px',
    ...(supportsNativePopover.value ? {} : { zIndex: 600 }),
  }
}

async function openMenu() {
  if (props.disabled || open.value)
    return
  syncHighlightedToSelection()
  open.value = true
  updatePosition()
  await nextTick()
  if (supportsNativePopover.value && menuRef.value) {
    try {
      if (!menuRef.value.matches(':popover-open'))
        menuRef.value.showPopover()
    }
    catch {}
  }
  updatePosition()
}

function closeMenu(restoreFocus = false) {
  if (!open.value)
    return
  open.value = false
  if (supportsNativePopover.value && menuRef.value) {
    try {
      if (menuRef.value.matches(':popover-open'))
        menuRef.value.hidePopover()
    }
    catch {}
  }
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
  supportsNativePopover.value = typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype
  supportsCssAnchor.value = supportsNativePopover.value
    && typeof CSS !== 'undefined'
    && typeof CSS.supports === 'function'
    && CSS.supports('anchor-name: --a')
    && CSS.supports('position-anchor: --a')
    && CSS.supports('position-area: block-end span-inline-end')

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

onUnmounted(() => {
  if (supportsNativePopover.value && menuRef.value) {
    try {
      if (menuRef.value.matches(':popover-open'))
        menuRef.value.hidePopover()
    }
    catch {}
  }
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
    :style="triggerStyle"
    class="h-9 w-full rounded border-0 bg-zinc-500/[0.07] hover:bg-zinc-500/[0.10] focus:bg-zinc-500/[0.12] px-3 text-left text-sm font-sans flex items-center justify-between gap-2 transition-colors outline-none disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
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
    <!-- Native Top Layer Popover + CSS Anchor Positioning + @starting-style -->
    <div
      v-if="supportsNativePopover"
      :id="listboxId"
      ref="menuRef"
      popover="manual"
      role="listbox"
      :style="resolvedMenuStyle"
      class="ui-select-popover rounded bg-[#f4f4f5] dark:bg-[#141416] p-1 max-h-60 overflow-y-auto font-sans"
      :class="supportsCssAnchor ? 'ui-select-anchored' : ''"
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

    <!-- Fallback for browsers without native Popover API -->
    <Teleport v-else to="body">
      <Transition name="ui-popover">
        <div
          v-if="open"
          :id="listboxId"
          ref="menuRef"
          role="listbox"
          :style="menuStyle"
          class="rounded bg-[#f4f4f5] dark:bg-[#141416] p-1 max-h-60 overflow-y-auto font-sans"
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
.ui-select-popover {
  border: 0;
  margin: 0;
  inset: auto;
  opacity: 0;
  transform: translate3d(0, -4px, 0);
  transform-origin: top center;
  transition:
    opacity 140ms var(--ease-out-expo),
    transform 180ms var(--ease-spring),
    overlay 180ms allow-discrete,
    display 180ms allow-discrete;
}

.ui-select-popover:popover-open {
  opacity: 1;
  transform: translate3d(0, 0, 0);
}

@starting-style {
  .ui-select-popover:popover-open {
    opacity: 0;
    transform: translate3d(0, -4px, 0);
  }
}

.ui-select-anchored {
  position: fixed;
  position-anchor: var(--select-anchor);
  position-area: block-end span-inline-end;
  position-try-fallbacks: flip-block, flip-inline;
  margin-top: 6px;
  min-width: max(anchor-size(width), 160px);
  max-width: calc(100vw - 16px);
}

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
  transform: translate3d(0, -3px, 0);
}

@media (prefers-reduced-motion: reduce) {
  .ui-select-popover,
  .ui-popover-enter-active,
  .ui-popover-leave-active {
    transition: none;
  }
}
</style>
