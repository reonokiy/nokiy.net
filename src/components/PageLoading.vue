<script setup lang="ts">
export type PageLoadingVariant
  = | 'article'
    | 'list'
    | 'timeline'
    | 'notes'
    | 'gallery'
    | 'photo'
    | 'admin-list'
    | 'admin-form'
    | 'session'

const props = withDefaults(defineProps<{
  variant?: PageLoadingVariant
  label?: string
  count?: number
}>(), {
  variant: 'article',
  label: 'Loading',
})

const repeatCount = computed(() => {
  if (props.count && props.count > 0)
    return props.count
  if (props.variant === 'list' || props.variant === 'admin-list')
    return 5
  if (props.variant === 'notes')
    return 3
  return 1
})

const barClass = 'rounded bg-zinc-500/12 dark:bg-zinc-400/12 animate-pulse motion-reduce:animate-none'
const postWidths = ['w-2/3', 'w-3/5', 'w-4/5', 'w-1/2', 'w-7/12'] as const
const galleryAspects = ['aspect-[4/3]', 'aspect-[3/4]', 'aspect-[3/2]', 'aspect-[4/5]'] as const
</script>

<template>
  <div role="status" aria-live="polite" :aria-label="label">
    <span class="sr-only">{{ label }}</span>

    <!-- Mixed Timeline -->
    <div v-if="variant === 'timeline'" aria-hidden="true" class="space-y-6 pt-2 min-h-[calc(100svh-14rem)]">
      <div class="space-y-2">
        <div class="h-5 w-4/5" :class="barClass" />
        <div class="flex gap-3">
          <div class="h-3.5 w-16" :class="barClass" />
          <div class="h-3.5 w-16" :class="barClass" />
        </div>
      </div>

      <div class="space-y-2">
        <div class="h-5 w-3/5" :class="barClass" />
        <div class="flex gap-3">
          <div class="h-3.5 w-20" :class="barClass" />
          <div class="h-3.5 w-12" :class="barClass" />
        </div>
      </div>

      <div class="space-y-2">
        <div class="h-5 w-44" :class="barClass" />
        <div class="flex gap-3">
          <div class="h-3.5 w-16" :class="barClass" />
          <div class="h-3.5 w-24" :class="barClass" />
        </div>
      </div>

      <div class="space-y-2">
        <div class="h-5 w-1/2" :class="barClass" />
        <div class="h-3.5 w-24" :class="barClass" />
      </div>
    </div>

    <!-- Posts List -->
    <div v-else-if="variant === 'list'" aria-hidden="true" class="space-y-6 pt-2 min-h-[calc(100svh-14rem)]">
      <div v-for="idx in repeatCount" :key="idx" class="space-y-2">
        <div class="h-5" :class="[barClass, postWidths[(idx - 1) % postWidths.length]]" />
        <div class="flex gap-3">
          <div class="h-3.5 w-20" :class="barClass" />
          <div class="h-3.5 w-12" :class="barClass" />
        </div>
      </div>
    </div>

    <!-- Notes Stream & Single Note -->
    <div
      v-else-if="variant === 'notes'"
      aria-hidden="true"
      :class="repeatCount > 1 ? 'space-y-8 pt-2 min-h-[calc(100svh-14rem)]' : 'pt-2'"
    >
      <div
        v-for="idx in repeatCount"
        :key="idx"
        :class="repeatCount > 1 ? 'sm:grid sm:grid-cols-[4rem_minmax(0,1fr)] sm:gap-4 items-start' : 'space-y-2.5'"
      >
        <div v-if="repeatCount > 1" class="mb-2 sm:mb-0 sm:pt-1">
          <div class="h-3.5 w-11" :class="barClass" />
        </div>
        <div class="space-y-2.5">
          <div v-if="repeatCount === 1" class="h-3 w-16" :class="barClass" />
          <div class="h-4 w-full" :class="barClass" />
          <div class="h-4 w-10/12" :class="barClass" />
          <div v-if="idx % 2 === 1" class="h-4 w-2/3" :class="barClass" />
        </div>
      </div>
    </div>

    <!-- Photo Gallery Masonry -->
    <div v-else-if="variant === 'gallery'" aria-hidden="true" class="min-h-[calc(100svh-14rem)]">
      <div class="columns-1 sm:columns-2 gap-4 max-w-prose mx-auto">
        <div
          v-for="(aspectClass, idx) in galleryAspects"
          :key="idx"
          class="mb-4 break-inside-avoid rounded-sm! w-full"
          :class="[barClass, aspectClass]"
        />
      </div>
    </div>

    <!-- Photo Detail -->
    <div v-else-if="variant === 'photo'" aria-hidden="true" class="space-y-4">
      <div class="w-full aspect-[4/3] max-h-82vh rounded-sm! mb-6" :class="barClass" />
      <div class="h-5 w-1/2" :class="barClass" />
      <div class="flex flex-wrap items-center gap-3">
        <div class="h-4 w-24" :class="barClass" />
        <div class="h-4 w-28" :class="barClass" />
      </div>
      <div class="py-1 grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_13rem] gap-4 items-center">
        <div class="space-y-2.5">
          <div class="h-4 w-36" :class="barClass" />
          <div class="flex gap-3">
            <div class="h-4 w-14" :class="barClass" />
            <div class="h-4 w-12" :class="barClass" />
            <div class="h-4 w-16" :class="barClass" />
          </div>
          <div class="h-3.5 w-32" :class="barClass" />
        </div>
        <div class="h-22 w-full" :class="barClass" />
      </div>
    </div>

    <!-- Admin Photos List -->
    <div v-else-if="variant === 'admin-list'" aria-hidden="true" class="space-y-4">
      <div v-for="idx in repeatCount" :key="idx" class="py-1.5 flex items-center gap-4">
        <div class="w-20 h-14 rounded-sm shrink-0" :class="barClass" />
        <div class="min-w-0 flex-1 space-y-2">
          <div class="flex items-center justify-between gap-4">
            <div class="h-4 w-1/2" :class="barClass" />
            <div class="flex gap-3">
              <div class="h-3.5 w-10" :class="barClass" />
              <div class="h-3.5 w-10" :class="barClass" />
              <div class="h-3.5 w-12" :class="barClass" />
            </div>
          </div>
          <div class="flex gap-3">
            <div class="h-3.5 w-20" :class="barClass" />
            <div class="h-3.5 w-24" :class="barClass" />
            <div class="h-3.5 w-20" :class="barClass" />
          </div>
        </div>
      </div>
    </div>

    <!-- Admin Photo Metadata Editor -->
    <div v-else-if="variant === 'admin-form'" aria-hidden="true" class="space-y-6">
      <div class="w-full aspect-[16/10] max-h-64 rounded-sm!" :class="barClass" />
      <div class="flex flex-wrap gap-4">
        <div class="h-3.5 w-24" :class="barClass" />
        <div class="h-3.5 w-20" :class="barClass" />
        <div class="h-3.5 w-20" :class="barClass" />
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div class="sm:col-span-2 h-16" :class="barClass" />
        <div class="h-9" :class="barClass" />
        <div class="h-9" :class="barClass" />
        <div class="h-9" :class="barClass" />
        <div class="h-9" :class="barClass" />
      </div>
    </div>

    <!-- Admin Session Check -->
    <div v-else-if="variant === 'session'" aria-hidden="true" class="py-4 space-y-4">
      <div class="h-4 w-2/3" :class="barClass" />
      <div class="flex items-center gap-4">
        <div class="h-8 w-44" :class="barClass" />
        <div class="h-3.5 w-16" :class="barClass" />
      </div>
    </div>

    <!-- Article / Generic Page Body -->
    <div v-else aria-hidden="true" class="space-y-6 py-2">
      <div class="space-y-2.5">
        <div class="h-4 w-full" :class="barClass" />
        <div class="h-4 w-11/12" :class="barClass" />
        <div class="h-4 w-5/6" :class="barClass" />
        <div class="h-4 w-3/4" :class="barClass" />
      </div>

      <div class="h-6 w-2/5" :class="barClass" />

      <div class="space-y-2.5">
        <div class="h-4 w-full" :class="barClass" />
        <div class="h-4 w-10/12" :class="barClass" />
        <div class="h-4 w-11/12" :class="barClass" />
        <div class="h-4 w-2/3" :class="barClass" />
      </div>
    </div>
  </div>
</template>
