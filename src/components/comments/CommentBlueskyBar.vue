<script setup lang="ts">
import type { BskyViewerSession } from '#shared/atproto'

const props = defineProps<{
  viewer: BskyViewerSession | null
  handle: string
}>()

const emit = defineEmits<{
  'update:handle': [value: string]
  'signIn': [handle: string]
  'signOut': []
}>()

const handleModel = computed({
  get: () => props.handle,
  set: (value: string) => emit('update:handle', value),
})
</script>

<template>
  <div
    v-if="!viewer"
    class="flex-1 min-w-44 max-w-xs flex items-center gap-1.5 rounded-md bg-white/55 dark:bg-black/25 border border-solid border-zinc-900/[0.08] dark:border-white/[0.09] hover:border-zinc-900/[0.15] dark:hover:border-white/[0.16] focus-within:bg-white/85 dark:focus-within:bg-black/40 focus-within:border-zinc-900/[0.22] dark:focus-within:border-white/[0.24] px-2.5 py-1.5 transition-colors"
  >
    <span class="text-xs sm:text-sm op45 select-none shrink-0" aria-hidden="true">@</span>
    <input
      v-model="handleModel"
      type="text"
      autocomplete="username"
      aria-label="Bluesky handle"
      placeholder="handle.bsky.social"
      class="flex-1 min-w-0 bg-transparent border-0 p-0 font-sans text-xs sm:text-sm text-[var(--fg-deep)] placeholder:text-zinc-400 dark:placeholder:text-zinc-500 outline-none"
      @keydown.enter.prevent="emit('signIn', handleModel)"
    >
  </div>

  <div
    v-else
    class="flex items-center gap-2.5 text-xs sm:text-sm min-w-0"
  >
    <span class="truncate text-[var(--fg)]">
      <span class="op50">Signed in as </span>
      <span class="text-[var(--fg-deep)] font-medium">@{{ viewer.handle }}</span>
    </span>
    <button
      type="button"
      class="op50 hover:op100 bg-transparent border-0 p-0 text-xs text-inherit cursor-pointer shrink-0 transition-opacity"
      @click="emit('signOut')"
    >
      Sign out
    </button>
  </div>
</template>
