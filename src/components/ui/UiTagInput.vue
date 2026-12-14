<script setup lang="ts">
import type { CSSProperties } from 'vue'
import IconAdd from '~icons/ri/add-line'
import IconClose from '~icons/ri/close-line'
import IconHashtag from '~icons/ri/hashtag'

export interface UiTagSuggestion {
  name: string
  count?: number
}

interface TagMenuItem {
  kind: 'existing' | 'create'
  name: string
  count?: number
}

const props = withDefaults(defineProps<{
  modelValue: string[]
  suggestions?: ReadonlyArray<string | UiTagSuggestion>
  id?: string
  placeholder?: string
  disabled?: boolean
  maxTags?: number
  maxTagLength?: number
}>(), {
  suggestions: () => [],
  placeholder: 'Add tag...',
  disabled: false,
  maxTags: 32,
  maxTagLength: 64,
})

const emit = defineEmits<{
  'update:modelValue': [value: string[]]
}>()

const listboxId = useId()
const containerRef = ref<HTMLDivElement>()
const inputRef = ref<HTMLInputElement>()
const menuRef = ref<HTMLDivElement>()
const draft = ref('')
const menuOpen = ref(false)
const highlightedIndex = ref(0)
const isComposing = ref(false)
const menuStyle = ref<CSSProperties>({})

function cleanTag(raw: string): string {
  return raw.trim().replace(/^#+/, '').trim().slice(0, props.maxTagLength)
}

const cleanedDraft = computed(() => cleanTag(draft.value))

const normalizedSuggestions = computed<UiTagSuggestion[]>(() => {
  const seen = new Set<string>()
  const out: UiTagSuggestion[] = []
  for (const item of props.suggestions) {
    const rawName = typeof item === 'string' ? item : item.name
    const name = cleanTag(rawName)
    if (!name || seen.has(name))
      continue
    seen.add(name)
    out.push(typeof item === 'string' ? { name } : { name, count: item.count })
  }
  return out
})

const selectedSet = computed(() => new Set(props.modelValue))

const filteredSuggestions = computed<UiTagSuggestion[]>(() => {
  const needle = cleanedDraft.value.toLowerCase()
  const out: UiTagSuggestion[] = []
  for (const item of normalizedSuggestions.value) {
    if (selectedSet.value.has(item.name))
      continue
    if (needle && !item.name.toLowerCase().includes(needle))
      continue
    out.push(item)
    if (out.length >= 8)
      break
  }
  return out
})

const menuItems = computed<TagMenuItem[]>(() => {
  const items: TagMenuItem[] = filteredSuggestions.value.map(item => ({
    kind: 'existing',
    name: item.name,
    count: item.count,
  }))
  const candidate = cleanedDraft.value
  if (
    candidate
    && props.modelValue.length < props.maxTags
    && !selectedSet.value.has(candidate)
    && !filteredSuggestions.value.some(item => item.name === candidate)
  ) {
    items.push({ kind: 'create', name: candidate })
  }
  return items
})

function addTags(rawItems: string[]) {
  if (props.disabled)
    return
  const next = [...props.modelValue]
  const seen = new Set(next)
  let changed = false

  for (const raw of rawItems) {
    if (next.length >= props.maxTags)
      break
    const cleaned = cleanTag(raw)
    if (!cleaned || seen.has(cleaned))
      continue
    seen.add(cleaned)
    next.push(cleaned)
    changed = true
  }

  if (changed)
    emit('update:modelValue', next)
}

function focusInput() {
  if (!props.disabled)
    inputRef.value?.focus()
}

function removeTag(index: number) {
  if (props.disabled || index < 0 || index >= props.modelValue.length)
    return
  const next = props.modelValue.filter((_, idx) => idx !== index)
  emit('update:modelValue', next)
  nextTick(() => focusInput())
}

function commitPending() {
  const raw = draft.value.trim()
  if (!raw)
    return
  const parts = raw.split(/[,，\n]+/)
  addTags(parts)
  draft.value = ''
}

function updatePosition() {
  if (!import.meta.client || !containerRef.value)
    return
  const rect = containerRef.value.getBoundingClientRect()
  const viewportW = window.innerWidth
  const viewportH = window.innerHeight
  const width = Math.min(Math.max(rect.width, 180), viewportW - 16)
  const measuredHeight = menuRef.value?.offsetHeight || Math.min(248, menuItems.value.length * 34 + 12)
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
  if (props.disabled || menuItems.value.length === 0)
    return
  menuOpen.value = true
  highlightedIndex.value = 0
  updatePosition()
  await nextTick()
  updatePosition()
}

function selectMenuItem(item: TagMenuItem) {
  addTags([item.name])
  draft.value = ''
  highlightedIndex.value = 0
  if (menuItems.value.length === 0)
    menuOpen.value = false
  else
    nextTick(() => updatePosition())
  focusInput()
}

function onInput() {
  if (!isComposing.value && /[,，]/.test(draft.value)) {
    const parts = draft.value.split(/[,，]+/)
    addTags(parts.slice(0, -1))
    draft.value = parts.at(-1) ?? ''
  }
  highlightedIndex.value = 0
  if (menuItems.value.length > 0)
    void openMenu()
  else
    menuOpen.value = false
}

function onCompositionStart() {
  isComposing.value = true
}

function onCompositionEnd() {
  isComposing.value = false
  if (/[,，]/.test(draft.value)) {
    const parts = draft.value.split(/[,，]+/)
    addTags(parts.slice(0, -1))
    draft.value = parts.at(-1) ?? ''
  }
  if (menuItems.value.length > 0)
    void openMenu()
}

function onPaste(event: ClipboardEvent) {
  const text = event.clipboardData?.getData('text')
  if (!text || !/[,，\n]/.test(text))
    return
  event.preventDefault()
  const parts = text.split(/[,，\n]+/)
  addTags(parts)
  draft.value = ''
}

function onKeydown(event: KeyboardEvent) {
  if (event.isComposing || isComposing.value)
    return

  if (event.key === 'Enter') {
    event.preventDefault()
    if (menuOpen.value && menuItems.value.length > 0) {
      const target = menuItems.value[highlightedIndex.value] ?? menuItems.value[0]
      if (target) {
        selectMenuItem(target)
        return
      }
    }
    commitPending()
    return
  }

  if (event.key === 'Backspace' && draft.value === '' && props.modelValue.length > 0) {
    event.preventDefault()
    removeTag(props.modelValue.length - 1)
    return
  }

  if (event.key === 'ArrowDown') {
    if (menuItems.value.length === 0)
      return
    event.preventDefault()
    if (!menuOpen.value) {
      void openMenu()
      return
    }
    highlightedIndex.value = (highlightedIndex.value + 1) % menuItems.value.length
    return
  }

  if (event.key === 'ArrowUp') {
    if (menuItems.value.length === 0)
      return
    event.preventDefault()
    if (!menuOpen.value) {
      void openMenu()
      return
    }
    highlightedIndex.value = (highlightedIndex.value - 1 + menuItems.value.length) % menuItems.value.length
    return
  }

  if (event.key === 'Escape' && menuOpen.value) {
    event.preventDefault()
    event.stopPropagation()
    menuOpen.value = false
  }
}

function onFocus() {
  if (menuItems.value.length > 0)
    void openMenu()
}

function onBlur() {
  commitPending()
  menuOpen.value = false
}

watch(() => menuItems.value.length, (len) => {
  if (len === 0) {
    menuOpen.value = false
    highlightedIndex.value = 0
  }
  else {
    highlightedIndex.value = Math.min(highlightedIndex.value, len - 1)
    if (menuOpen.value)
      nextTick(() => updatePosition())
  }
})

watch(() => props.disabled, (disabled) => {
  if (disabled)
    menuOpen.value = false
})

onMounted(() => {
  useEventListener(document, 'pointerdown', (event: PointerEvent) => {
    if (!menuOpen.value)
      return
    const target = event.target as Node | null
    if (!target)
      return
    if (containerRef.value?.contains(target) || menuRef.value?.contains(target))
      return
    menuOpen.value = false
  })

  useEventListener(window, 'resize', () => {
    if (menuOpen.value)
      updatePosition()
  })

  useEventListener(window, 'scroll', () => {
    if (menuOpen.value)
      updatePosition()
  }, { capture: true, passive: true })
})

defineExpose({
  commitPending,
})
</script>

<template>
  <div
    ref="containerRef"
    class="min-h-9 w-full rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50/40 dark:bg-zinc-900/40 px-2 py-1 flex flex-wrap items-center gap-1.5 font-sans transition-colors focus-within:border-zinc-500 dark:focus-within:border-zinc-400 focus-within:ring-2 focus-within:ring-zinc-500/15"
    :class="disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-text'"
    @click="focusInput"
  >
    <span
      v-for="(tag, idx) in modelValue"
      :key="tag"
      data-tag-chip
      class="inline-flex items-center gap-1 pl-1.5 pr-1 py-0.5 rounded bg-zinc-200/75 dark:bg-zinc-800/90 text-xs text-zinc-800 dark:text-zinc-200 max-w-full leading-tight"
    >
      <IconHashtag class="w-3 h-3 opacity-55 shrink-0" aria-hidden="true" />
      <span class="truncate">{{ tag }}</span>
      <button
        type="button"
        :disabled="disabled"
        :aria-label="`Remove tag ${tag}`"
        class="p-0.5 rounded border-0 bg-transparent text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 cursor-pointer flex items-center justify-center transition-colors disabled:cursor-not-allowed"
        @click.stop="removeTag(idx)"
      >
        <IconClose class="w-3 h-3" aria-hidden="true" />
      </button>
    </span>

    <input
      :id="id"
      ref="inputRef"
      v-model="draft"
      type="text"
      role="combobox"
      :aria-expanded="menuOpen && menuItems.length > 0"
      :aria-controls="listboxId"
      aria-autocomplete="list"
      autocomplete="off"
      spellcheck="false"
      data-1p-ignore
      data-lpignore="true"
      data-bwignore="true"
      :disabled="disabled || modelValue.length >= maxTags"
      :placeholder="modelValue.length ? 'Add...' : placeholder"
      class="min-w-20 flex-1 h-6.5 border-0 bg-transparent px-1 text-sm font-sans text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 outline-none"
      @input="onInput"
      @paste="onPaste"
      @keydown="onKeydown"
      @focus="onFocus"
      @blur="onBlur"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
    >
  </div>

  <ClientOnly>
    <Teleport to="body">
      <Transition name="ui-popover">
        <div
          v-if="menuOpen && menuItems.length > 0 && !disabled"
          :id="listboxId"
          ref="menuRef"
          role="listbox"
          :style="menuStyle"
          class="rounded-md border border-zinc-200 dark:border-zinc-800 bg-white/95 dark:bg-[#0c0c0e]/95 backdrop-blur-md shadow-lg shadow-black/8 dark:shadow-black/50 p-1 max-h-60 overflow-y-auto font-sans"
        >
          <button
            v-for="(item, idx) in menuItems"
            :key="`${item.kind}:${item.name}`"
            type="button"
            role="option"
            :aria-selected="idx === highlightedIndex"
            class="w-full px-2.5 py-1.5 rounded text-left text-sm flex items-center justify-between gap-2 border-0 cursor-pointer transition-colors"
            :class="idx === highlightedIndex
              ? 'bg-zinc-100 dark:bg-zinc-800/80 text-zinc-900 dark:text-zinc-100'
              : 'bg-transparent text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100/80 dark:hover:bg-zinc-800/60'"
            @mouseenter="highlightedIndex = idx"
            @mousedown.prevent="selectMenuItem(item)"
          >
            <span class="inline-flex items-center gap-1.5 min-w-0">
              <IconAdd
                v-if="item.kind === 'create'"
                class="w-3.5 h-3.5 shrink-0 text-zinc-500 dark:text-zinc-400"
                aria-hidden="true"
              />
              <IconHashtag
                v-else
                class="w-3.5 h-3.5 shrink-0 text-zinc-400 dark:text-zinc-500"
                aria-hidden="true"
              />
              <span class="truncate">
                {{ item.kind === 'create' ? `Create "${item.name}"` : item.name }}
              </span>
            </span>
            <span
              v-if="item.count != null"
              class="shrink-0 text-xs text-zinc-400 dark:text-zinc-500 tabular-nums"
            >
              {{ item.count }}
            </span>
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
