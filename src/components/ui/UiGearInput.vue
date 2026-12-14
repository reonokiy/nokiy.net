<script setup lang="ts">
import IconCamera from '~icons/ri/camera-3-line'
import IconLens from '~icons/ri/camera-lens-line'
import IconClose from '~icons/ri/close-line'
import IconHistory from '~icons/ri/history-line'
import IconLoader from '~icons/ri/loader-4-line'
import IconSparkles from '~icons/ri/sparkling-line'

interface GearSearchResponse {
  type: 'camera' | 'lens'
  resolvedMount?: string
  suggested: { label: string, detail: string } | null
  existing: Array<{ label: string, count: number }>
  catalog: Array<{ label: string, mount?: string, detail?: string, compatible?: boolean }>
}

interface GearOption {
  kind: 'suggested' | 'existing' | 'catalog'
  label: string
  badge?: string
  detail?: string
}

const props = withDefaults(defineProps<{
  modelValue: string
  kind: 'camera' | 'lens'
  camera?: string
  id?: string
  placeholder?: string
  disabled?: boolean
}>(), {
  camera: '',
  placeholder: '',
  disabled: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const uid = useId()
const listboxId = computed(() => `${props.id || uid}-listbox`)

const containerRef = ref<HTMLElement>()
const inputRef = ref<HTMLInputElement>()
const menuRef = ref<HTMLElement>()

const menuOpen = ref(false)
const loading = ref(false)
const isComposing = ref(false)
const highlightedIndex = ref(0)
const resolvedMount = ref<string>()
const suggestedItem = ref<{ label: string, detail: string } | null>(null)
const existingItems = ref<Array<{ label: string, count: number }>>([])
const catalogItems = ref<Array<{ label: string, mount?: string, detail?: string, compatible?: boolean }>>([])
const menuStyle = ref<Record<string, string>>({})

let debounceTimer: ReturnType<typeof setTimeout> | null = null
let requestCounter = 0

const options = computed<GearOption[]>(() => {
  const list: GearOption[] = []
  if (suggestedItem.value) {
    list.push({
      kind: 'suggested',
      label: suggestedItem.value.label,
      detail: suggestedItem.value.detail,
    })
  }
  for (const item of existingItems.value) {
    list.push({
      kind: 'existing',
      label: item.label,
      badge: String(item.count),
    })
  }
  for (const item of catalogItems.value) {
    const showMountBadge = item.mount && !(props.kind === 'lens' && resolvedMount.value && item.mount === resolvedMount.value)
    list.push({
      kind: 'catalog',
      label: item.label,
      badge: showMountBadge ? item.mount : undefined,
      detail: item.detail,
    })
  }
  return list
})

const catalogSectionLabel = computed(() => {
  if (props.kind === 'lens')
    return resolvedMount.value || 'Lenses'
  return 'Cameras'
})

function updatePosition() {
  const el = containerRef.value
  if (!el || typeof window === 'undefined')
    return
  const rect = el.getBoundingClientRect()
  const viewportHeight = window.innerHeight
  const spaceBelow = viewportHeight - rect.bottom
  const openAbove = spaceBelow < 220 && rect.top > spaceBelow

  menuStyle.value = {
    position: 'fixed',
    left: `${rect.left}px`,
    width: `${rect.width}px`,
    zIndex: '70',
    ...(openAbove
      ? { bottom: `${viewportHeight - rect.top + 6}px` }
      : { top: `${rect.bottom + 6}px` }),
  }
}

async function fetchSuggestions(query: string) {
  if (!import.meta.client || props.disabled)
    return
  const reqId = ++requestCounter
  loading.value = true
  try {
    const res = await $fetch<GearSearchResponse>('/api/admin/gear/search', {
      query: {
        type: props.kind,
        ...(query.trim() ? { q: query.trim() } : {}),
        ...(props.kind === 'lens' && props.camera?.trim() ? { camera: props.camera.trim() } : {}),
      },
    })
    if (reqId !== requestCounter)
      return
    resolvedMount.value = res.resolvedMount
    suggestedItem.value = res.suggested ?? null
    existingItems.value = Array.isArray(res.existing) ? res.existing : []
    catalogItems.value = Array.isArray(res.catalog) ? res.catalog : []
    highlightedIndex.value = 0
    if (menuOpen.value)
      await nextTick(() => updatePosition())
  }
  catch {
    if (reqId !== requestCounter)
      return
    catalogItems.value = []
  }
  finally {
    if (reqId === requestCounter)
      loading.value = false
  }
}

function scheduleFetch(query: string, immediate = false) {
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (immediate) {
    void fetchSuggestions(query)
    return
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    void fetchSuggestions(query)
  }, 150)
}

async function openMenu() {
  if (props.disabled)
    return
  menuOpen.value = true
  await nextTick()
  updatePosition()
}

function selectOption(option: GearOption) {
  emit('update:modelValue', option.label)
  menuOpen.value = false
  highlightedIndex.value = 0
}

function clearValue() {
  if (props.disabled)
    return
  emit('update:modelValue', '')
  inputRef.value?.focus()
  void openMenu()
  scheduleFetch('', true)
}

function onInput(event: Event) {
  const value = (event.target as HTMLInputElement).value
  emit('update:modelValue', value)
  if (!menuOpen.value)
    void openMenu()
  if (!isComposing.value)
    scheduleFetch(value, false)
}

function onCompositionStart() {
  isComposing.value = true
}

function onCompositionEnd() {
  isComposing.value = false
  scheduleFetch(props.modelValue, false)
}

function onFocus() {
  void openMenu()
  scheduleFetch(props.modelValue, true)
}

function onBlur() {
  menuOpen.value = false
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || isComposing.value)
    return

  if (event.key === 'ArrowDown') {
    if (!options.value.length)
      return
    event.preventDefault()
    if (!menuOpen.value) {
      void openMenu()
      return
    }
    highlightedIndex.value = (highlightedIndex.value + 1) % options.value.length
    return
  }

  if (event.key === 'ArrowUp') {
    if (!options.value.length)
      return
    event.preventDefault()
    if (!menuOpen.value) {
      void openMenu()
      return
    }
    highlightedIndex.value = (highlightedIndex.value - 1 + options.value.length) % options.value.length
    return
  }

  if (event.key === 'Enter' && menuOpen.value && options.value.length > 0) {
    const target = options.value[highlightedIndex.value]
    if (target) {
      event.preventDefault()
      selectOption(target)
    }
    return
  }

  if (event.key === 'Escape' && menuOpen.value) {
    event.preventDefault()
    event.stopPropagation()
    menuOpen.value = false
  }
}

watch(() => props.disabled, (disabled) => {
  if (disabled)
    menuOpen.value = false
})

watch(() => props.camera, () => {
  if (props.kind === 'lens' && menuOpen.value)
    scheduleFetch(props.modelValue, true)
})

onMounted(() => {
  useEventListener(window, 'resize', () => {
    if (menuOpen.value)
      updatePosition()
  })
  useEventListener(window, 'scroll', () => {
    if (menuOpen.value)
      updatePosition()
  }, { capture: true, passive: true })
})

onUnmounted(() => {
  if (debounceTimer)
    clearTimeout(debounceTimer)
})
</script>

<template>
  <div
    ref="containerRef"
    class="relative flex items-center h-9 w-full rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50/40 dark:bg-zinc-900/40 focus-within:border-zinc-500 dark:focus-within:border-zinc-400 focus-within:ring-2 focus-within:ring-zinc-500/15 transition-colors"
    :class="disabled ? 'opacity-60 cursor-not-allowed' : ''"
  >
    <IconLens
      v-if="kind === 'lens'"
      class="w-3.5 h-3.5 ml-2.5 shrink-0 text-zinc-400 dark:text-zinc-500 pointer-events-none"
      aria-hidden="true"
    />
    <IconCamera
      v-else
      class="w-3.5 h-3.5 ml-2.5 shrink-0 text-zinc-400 dark:text-zinc-500 pointer-events-none"
      aria-hidden="true"
    />
    <input
      :id="id"
      ref="inputRef"
      :value="modelValue"
      type="text"
      role="combobox"
      :aria-expanded="menuOpen && (options.length > 0 || loading)"
      :aria-controls="listboxId"
      aria-autocomplete="list"
      maxlength="120"
      autocomplete="off"
      data-1p-ignore
      :disabled="disabled"
      :placeholder="placeholder"
      class="h-full min-w-0 flex-1 border-0 bg-transparent px-2 text-sm font-sans text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 outline-none"
      @input="onInput"
      @focus="onFocus"
      @blur="onBlur"
      @keydown="onKeydown"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
    >
    <IconLoader
      v-if="loading"
      class="w-3.5 h-3.5 mr-2.5 shrink-0 text-zinc-400 dark:text-zinc-500 animate-spin"
      aria-hidden="true"
    />
    <button
      v-else-if="modelValue && !disabled"
      type="button"
      :aria-label="kind === 'lens' ? 'Clear lens' : 'Clear camera'"
      class="mr-1.5 w-6 h-6 rounded inline-flex items-center justify-center border-0 bg-transparent text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer transition-colors"
      @mousedown.prevent="clearValue"
    >
      <IconClose class="w-3.5 h-3.5" aria-hidden="true" />
    </button>
  </div>

  <ClientOnly>
    <Teleport to="body">
      <Transition name="ui-popover">
        <div
          v-if="menuOpen && !disabled && (options.length > 0 || loading)"
          :id="listboxId"
          ref="menuRef"
          role="listbox"
          :style="menuStyle"
          class="rounded-md border border-zinc-200 dark:border-zinc-800 bg-white/95 dark:bg-[#0c0c0e]/95 backdrop-blur-md shadow-lg shadow-black/8 dark:shadow-black/50 p-1 max-h-64 overflow-y-auto font-sans"
        >
          <div
            v-if="loading && options.length === 0"
            class="px-2.5 py-2 text-xs text-zinc-500 dark:text-zinc-400 flex items-center gap-2"
          >
            <IconLoader class="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
            <span>{{ kind === 'lens' ? 'Searching lenses...' : 'Searching cameras...' }}</span>
          </div>

          <template v-for="(item, idx) in options" :key="`${item.kind}:${item.label}:${item.badge || ''}`">
            <div
              v-if="item.kind === 'suggested' && idx === 0"
              class="px-2.5 pt-1 pb-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-400 dark:text-zinc-500"
            >
              Suggested
            </div>
            <div
              v-else-if="item.kind === 'existing' && (idx === 0 || options[idx - 1]?.kind !== 'existing')"
              class="px-2.5 pt-1.5 pb-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-400 dark:text-zinc-500"
              :class="idx > 0 ? 'mt-1 border-t border-zinc-200/70 dark:border-zinc-800/70' : ''"
            >
              Previously used
            </div>
            <div
              v-else-if="item.kind === 'catalog' && (idx === 0 || options[idx - 1]?.kind !== 'catalog')"
              class="px-2.5 pt-1.5 pb-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-400 dark:text-zinc-500"
              :class="idx > 0 ? 'mt-1 border-t border-zinc-200/70 dark:border-zinc-800/70' : ''"
            >
              {{ catalogSectionLabel }}
            </div>

            <button
              type="button"
              role="option"
              :aria-selected="idx === highlightedIndex"
              class="w-full px-2.5 py-1.5 rounded text-left text-sm flex items-start justify-between gap-2 border-0 cursor-pointer transition-colors"
              :class="idx === highlightedIndex
                ? 'bg-zinc-100 dark:bg-zinc-800/80 text-zinc-900 dark:text-zinc-100'
                : 'bg-transparent text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100/80 dark:hover:bg-zinc-800/60'"
              @mouseenter="highlightedIndex = idx"
              @mousedown.prevent="selectOption(item)"
            >
              <span class="inline-flex items-start gap-2 min-w-0">
                <IconSparkles
                  v-if="item.kind === 'suggested'"
                  class="w-3.5 h-3.5 mt-0.5 shrink-0 text-zinc-500 dark:text-zinc-400"
                  aria-hidden="true"
                />
                <IconHistory
                  v-else-if="item.kind === 'existing'"
                  class="w-3.5 h-3.5 mt-0.5 shrink-0 text-zinc-400 dark:text-zinc-500"
                  aria-hidden="true"
                />
                <IconLens
                  v-else-if="kind === 'lens'"
                  class="w-3.5 h-3.5 mt-0.5 shrink-0 text-zinc-400 dark:text-zinc-500"
                  aria-hidden="true"
                />
                <IconCamera
                  v-else
                  class="w-3.5 h-3.5 mt-0.5 shrink-0 text-zinc-400 dark:text-zinc-500"
                  aria-hidden="true"
                />
                <span class="min-w-0">
                  <span class="block truncate">{{ item.label }}</span>
                  <span
                    v-if="item.detail"
                    class="block truncate text-[11px] text-zinc-400 dark:text-zinc-500 font-mono"
                  >
                    {{ item.detail }}
                  </span>
                </span>
              </span>
              <span
                v-if="item.badge"
                class="shrink-0 text-[11px] text-zinc-400 dark:text-zinc-500 tabular-nums mt-0.5"
              >
                {{ item.badge }}
              </span>
            </button>
          </template>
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
