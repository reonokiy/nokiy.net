<script setup lang="ts">
import IconArrowLeft from '~icons/ri/arrow-left-line'

withDefaults(defineProps<{
  to: string
  label?: string
}>(), {
  label: 'Back',
})
</script>

<template>
  <NuxtLink
    :to="to"
    class="group inline-flex items-center gap-1.5 text-sm font-sans text-inherit op50 hover:op90 no-underline! border-b-0! hover:border-b-0! transition-opacity duration-200"
  >
    <IconArrowLeft
      class="w-3.5 h-3.5 shrink-0 transition-transform duration-200 group-hover:-translate-x-0.5"
      aria-hidden="true"
    />
    <span>{{ label }}</span>
  </NuxtLink>
</template>
