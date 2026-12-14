<script setup lang="ts">
import type { CommentItem as CommentData } from '#shared/atproto'
import IconHeart from '~icons/ri/heart-line'
import { formatCommentTime, parseCommentFacets, sanitizeHttpUrl } from './comments/rich-text'

const props = withDefaults(defineProps<{
  comment: CommentData
  depth?: number
}>(), {
  depth: 0,
})

const emit = defineEmits<{
  reply: [comment: CommentData]
}>()

const mounted = useMounted()

const segments = computed(() => parseCommentFacets(props.comment.text, props.comment.facets))
const safeAuthorUrl = computed(() => sanitizeHttpUrl(props.comment.authorUrl))
const formattedTime = computed(() => formatCommentTime(props.comment.createdAt, mounted.value))
</script>

<template>
  <div
    class="comment-node"
    :class="depth > 0 ? 'pl-3.5 border-l border-zinc-200/70 dark:border-zinc-800/70' : ''"
  >
    <div>
      <div class="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-sm">
        <a
          v-if="safeAuthorUrl"
          :href="safeAuthorUrl"
          target="_blank"
          rel="noopener noreferrer nofollow"
          class="font-medium text-[var(--fg-deep)] hover:opacity-75 no-underline! border-b-0! transition-opacity"
        >
          {{ comment.source === 'bsky' && comment.authorHandle && comment.authorName === comment.authorHandle ? `@${comment.authorHandle}` : comment.authorName }}
        </a>
        <span v-else class="font-medium text-[var(--fg-deep)]">
          {{ comment.authorName }}
        </span>

        <span
          v-if="comment.source === 'bsky' && comment.authorHandle && comment.authorName !== comment.authorHandle"
          class="text-xs op45 truncate max-w-52"
        >
          @{{ comment.authorHandle }}
        </span>

        <time
          :datetime="comment.createdAt"
          :title="comment.createdAt"
          class="text-xs op45 ml-auto shrink-0 tabular-nums"
        >
          {{ formattedTime }}
        </time>
      </div>

      <p class="mt-1.5 mb-0 text-[15px] leading-relaxed whitespace-pre-wrap break-words text-[var(--fg)]">
        <template v-for="(seg, idx) in segments" :key="idx">
          <a
            v-if="seg.href"
            :href="seg.href"
            target="_blank"
            rel="noopener noreferrer nofollow"
            class="underline decoration-zinc-400/70 hover:decoration-current border-b-0!"
          >{{ seg.text }}</a>
          <template v-else>
            {{ seg.text }}
          </template>
        </template>
      </p>

      <div class="mt-1.5 flex items-center gap-3 text-xs op45">
        <span v-if="comment.likeCount > 0" class="inline-flex items-center gap-1">
          <IconHeart class="inline-block w-[1.15em] h-[1.15em] align-text-bottom" aria-hidden="true" />
          {{ comment.likeCount }}
        </span>
        <button
          type="button"
          :aria-label="`Reply to ${comment.authorName}`"
          class="hover:op100 transition-opacity cursor-pointer bg-transparent border-0 p-0 text-inherit"
          @click="emit('reply', comment)"
        >
          Reply
        </button>
      </div>
    </div>

    <div v-if="comment.replies?.length" class="mt-4 ml-2 sm:ml-3.5 space-y-4">
      <CommentItem
        v-for="child in comment.replies"
        :key="child.uri"
        :comment="child"
        :depth="Math.min(depth + 1, 4)"
        @reply="emit('reply', $event)"
      />
    </div>
  </div>
</template>
