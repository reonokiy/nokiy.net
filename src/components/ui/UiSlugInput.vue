<script setup lang="ts">
import { isValidPhotoSlug } from '#shared/atproto'

const props = withDefaults(defineProps<{
  modelValue: string
  id?: string
  prefix?: string
  placeholder?: string
  disabled?: boolean
}>(), {
  prefix: '/photos/',
  placeholder: '',
  disabled: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const inputRef = ref<HTMLInputElement>()
const isComposing = ref(false)

function sanitizeSlugDraft(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+/, '')
    .slice(0, 96)
}

function finalizeSlug(raw: string): string {
  return sanitizeSlugDraft(raw).replace(/-+$/, '')
}

const isInvalid = computed(() => {
  const val = props.modelValue.trim()
  if (!val)
    return false
  // Allow a single trailing hyphen while actively typing; flag only truly invalid/reserved slugs
  const candidate = val.replace(/-+$/, '')
  return !candidate || !isValidPhotoSlug(candidate)
})

function applySanitizedValue(input: HTMLInputElement, nextValue: string) {
  const cursor = input.selectionStart ?? input.value.length
  const beforeCursor = input.value.slice(0, cursor)
  const sanitizedBefore = sanitizeSlugDraft(beforeCursor)

  if (input.value !== nextValue)
    input.value = nextValue
  if (props.modelValue !== nextValue)
    emit('update:modelValue', nextValue)

  nextTick(() => {
    if (document.activeElement === input) {
      const nextPos = Math.min(sanitizedBefore.length, nextValue.length)
      input.setSelectionRange(nextPos, nextPos)
    }
  })
}

function onInput(event: Event) {
  const input = event.target as HTMLInputElement
  if (isComposing.value)
    return
  applySanitizedValue(input, sanitizeSlugDraft(input.value))
}

function onCompositionStart() {
  isComposing.value = true
}

function onCompositionEnd(event: CompositionEvent) {
  isComposing.value = false
  const input = event.target as HTMLInputElement
  applySanitizedValue(input, sanitizeSlugDraft(input.value))
}

function onBlur(event: FocusEvent) {
  const input = event.target as HTMLInputElement
  const cleaned = finalizeSlug(input.value)
  if (input.value !== cleaned)
    input.value = cleaned
  if (props.modelValue !== cleaned)
    emit('update:modelValue', cleaned)
}
</script>

<template>
  <div>
    <div
      class="flex items-stretch h-9 w-full rounded-md border bg-zinc-50/40 dark:bg-zinc-900/40 focus-within:ring-2 transition-colors overflow-hidden"
      :class="[
        isInvalid
          ? 'border-red-400 dark:border-red-500/80 focus-within:border-red-500 focus-within:ring-red-500/15'
          : 'border-zinc-200 dark:border-zinc-800 focus-within:border-zinc-500 dark:focus-within:border-zinc-400 focus-within:ring-zinc-500/15',
        disabled ? 'opacity-60 cursor-not-allowed' : '',
      ]"
    >
      <span
        v-if="prefix"
        class="inline-flex items-center px-3 text-xs font-sans text-zinc-400 dark:text-zinc-500 bg-zinc-500/[0.06] dark:bg-zinc-400/[0.06] select-none shrink-0"
      >
        {{ prefix }}
      </span>
      <input
        :id="id"
        ref="inputRef"
        :value="modelValue"
        type="text"
        inputmode="url"
        maxlength="96"
        pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
        autocapitalize="off"
        autocomplete="off"
        spellcheck="false"
        data-1p-ignore
        :disabled="disabled"
        :placeholder="placeholder"
        class="h-full min-w-0 flex-1 border-0 bg-transparent px-3 text-sm font-mono text-zinc-900 dark:text-zinc-100 placeholder:font-sans placeholder:text-zinc-400 dark:placeholder:text-zinc-500 outline-none"
        @input="onInput"
        @compositionstart="onCompositionStart"
        @compositionend="onCompositionEnd"
        @blur="onBlur"
      >
    </div>
    <p
      v-if="isInvalid"
      class="mt-1 mb-0! text-xs text-red-600 dark:text-red-400"
    >
      Slug is reserved or invalid (use lowercase letters, numbers, and hyphens only).
    </p>
  </div>
</template>
