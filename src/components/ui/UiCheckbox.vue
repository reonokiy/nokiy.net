<script setup lang="ts">
import IconCheck from '~icons/ri/check-line'

const props = withDefaults(defineProps<{
  modelValue: boolean
  id?: string
  disabled?: boolean
  label?: string
  description?: string
}>(), {
  disabled: false,
})

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()

const labelId = useId()

function toggle() {
  if (props.disabled)
    return
  emit('update:modelValue', !props.modelValue)
}
</script>

<template>
  <div
    class="inline-flex items-start gap-2.5 font-sans text-sm select-none"
    :class="disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'"
    @click="toggle"
  >
    <button
      :id="id"
      type="button"
      role="checkbox"
      :aria-checked="modelValue"
      :aria-labelledby="label ? labelId : undefined"
      :disabled="disabled"
      class="mt-0.5 p-0 w-4 h-4 rounded-sm shrink-0 flex items-center justify-center border transition-colors outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-500"
      :class="[
        modelValue
          ? 'bg-zinc-900 dark:bg-zinc-100 border-zinc-900 dark:border-zinc-100'
          : 'bg-transparent border-zinc-300 dark:border-zinc-700 hover:border-zinc-500 dark:hover:border-zinc-500',
        disabled ? 'cursor-not-allowed' : 'cursor-pointer',
      ]"
      @click.stop="toggle"
    >
      <IconCheck v-if="modelValue" class="w-3 h-3 text-white dark:text-zinc-950" aria-hidden="true" />
    </button>

    <span v-if="label || description" :id="labelId" class="leading-snug">
      <span v-if="label" class="block text-sm text-zinc-900 dark:text-zinc-100">{{ label }}</span>
      <span v-if="description" class="block text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">{{ description }}</span>
    </span>
  </div>
</template>
