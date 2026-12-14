<script setup lang="ts">
import type { CommentItem as CommentData } from '#shared/atproto'
import IconAlert from '~icons/ri/error-warning-line'

const props = defineProps<{
  comments: CommentData[]
  loading: boolean
  error: string | null
  expectedCount?: number
}>()

const emit = defineEmits<{
  reply: [comment: CommentData]
  retry: []
}>()

const skeletonCount = computed(() =>
  props.expectedCount && props.expectedCount > 0 ? Math.min(props.expectedCount, 2) : 0,
)
</script>

<template>
  <div v-if="comments.length" class="space-y-6">
    <CommentItem
      v-for="item in comments"
      :key="item.uri"
      :comment="item"
      @reply="emit('reply', $event)"
    />
  </div>

  <div
    v-else-if="error"
    role="alert"
    class="py-3 font-sans text-sm text-red-600 dark:text-red-400 flex items-center gap-3"
  >
    <span class="inline-flex items-center gap-1.5">
      <IconAlert class="inline-block w-[1.15em] h-[1.15em] shrink-0" aria-hidden="true" />
      <span>Failed to load comments: {{ error }}</span>
    </span>
    <button
      type="button"
      class="text-xs underline underline-offset-4 bg-transparent border-0 p-0 text-inherit cursor-pointer"
      @click="emit('retry')"
    >
      Retry
    </button>
  </div>

  <div v-else-if="loading && skeletonCount > 0" role="status" aria-live="polite" aria-label="Loading comments" class="space-y-6 py-2">
    <span class="sr-only">Loading comments</span>
    <div v-for="idx in skeletonCount" :key="idx" aria-hidden="true" class="space-y-2">
      <div class="flex items-center justify-between gap-4">
        <div class="h-3.5 w-24 rounded bg-zinc-500/12 dark:bg-zinc-400/12 animate-pulse motion-reduce:animate-none" />
        <div class="h-3 w-16 rounded bg-zinc-500/12 dark:bg-zinc-400/12 animate-pulse motion-reduce:animate-none" />
      </div>
      <div class="h-4 w-5/6 rounded bg-zinc-500/12 dark:bg-zinc-400/12 animate-pulse motion-reduce:animate-none" />
      <div class="h-4 w-2/3 rounded bg-zinc-500/12 dark:bg-zinc-400/12 animate-pulse motion-reduce:animate-none" />
    </div>
  </div>
</template>
