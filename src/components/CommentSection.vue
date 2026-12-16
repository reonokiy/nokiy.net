<script setup lang="ts">
import type { CSSProperties } from 'vue'
import type { CommentItem as CommentData } from '#shared/atproto'
import type { AnonymousCommentSubmission } from './comments/useComments'
import IconArrowUpRight from '~icons/ri/arrow-right-up-line'
import IconBluesky from '~icons/ri/bluesky-line'
import IconChat from '~icons/ri/chat-1-line'
import IconCheck from '~icons/ri/check-line'
import IconAlert from '~icons/ri/error-warning-line'
import IconHeart from '~icons/ri/heart-line'
import { useComments } from './comments/useComments'

const props = defineProps<{
  targetKey: string
  bskyPostUri?: string
  bskyPostCid?: string
  expectedCount?: number
}>()

const {
  activeTab,
  altchaChallengeUrl,
  anonymousEnabled,
  bskyEnabled,
  draftText,
  errorMessage,
  loading,
  replyingTo,
  signingIn,
  statusMessage,
  submitting,
  thread,
  threadError,
  viewer,
  clearReply,
  handleBskySignIn,
  handleBskySignOut,
  loadThread,
  selectReply,
  setTab,
  submitAnonymous,
  submitBskyReply,
} = useComments({
  targetKey: toRef(props, 'targetKey'),
  bskyPostUri: toRef(props, 'bskyPostUri'),
  bskyPostCid: toRef(props, 'bskyPostCid'),
})

const composerAnchorRef = ref<HTMLElement>()
const modeTabsRef = ref<HTMLElement>()
const modeIndicatorLeft = shallowRef(0)
const modeIndicatorWidth = shallowRef(0)
const modeIndicatorVisible = shallowRef(false)
const modeIndicatorAnimated = shallowRef(false)
const composerRef = ref<{
  focusTextarea: () => void
  resetChallenge: () => void
}>()

const modeIndicatorStyle = computed<CSSProperties>(() => ({
  width: `${modeIndicatorWidth.value}px`,
  transform: `translate3d(${modeIndicatorLeft.value}px, 0, 0)`,
  opacity: modeIndicatorVisible.value ? 1 : 0,
}))

function updateModeIndicator() {
  const container = modeTabsRef.value
  if (!container)
    return
  const active = container.querySelector<HTMLElement>('[aria-selected="true"]')
  if (!active || active.offsetWidth <= 0) {
    modeIndicatorVisible.value = false
    return
  }
  modeIndicatorLeft.value = active.offsetLeft
  modeIndicatorWidth.value = active.offsetWidth
  modeIndicatorVisible.value = true
}

onMounted(() => {
  updateModeIndicator()
  requestAnimationFrame(() => {
    modeIndicatorAnimated.value = true
  })
})

watch(activeTab, () => {
  updateModeIndicator()
}, { flush: 'post' })

async function handleSelectReply(comment: CommentData) {
  selectReply(comment)
  await nextTick()
  composerAnchorRef.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  composerRef.value?.focusTextarea()
}

async function handleAnonymousSubmit(payload: AnonymousCommentSubmission) {
  const ok = await submitAnonymous(payload)
  if (ok || payload.altcha)
    composerRef.value?.resetChallenge()
}

async function handleBskySubmit(text: string) {
  await submitBskyReply(text)
}
</script>

<template>
  <section
    data-markdown-ignore
    aria-label="Comments"
    class="comment-section mt-16 print:hidden"
  >
    <div
      ref="composerAnchorRef"
      class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-4"
    >
      <div class="flex items-center gap-2.5">
        <h2 class="m-0! text-base! font-sans! font-medium! leading-normal! text-[var(--fg-deep)]! inline-flex items-center gap-2">
          <IconChat class="inline-block w-[1.05em] h-[1.05em] op55" aria-hidden="true" />
          <span>Comments</span>
        </h2>
        <span
          v-if="thread && thread.likeCount > 0"
          class="text-xs op50 inline-flex items-center gap-1"
        >
          <IconHeart class="inline-block w-[1.15em] h-[1.15em] align-text-bottom" aria-hidden="true" />
          {{ thread.likeCount }}
        </span>
      </div>

      <div class="flex flex-wrap items-center gap-3">
        <div ref="modeTabsRef" role="tablist" aria-label="Comment mode" class="relative inline-flex items-center gap-3 pb-1">
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'anonymous'"
            class="p-0 text-xs bg-transparent border-0 transition-opacity cursor-pointer"
            :class="activeTab === 'anonymous'
              ? 'text-[var(--fg-deeper)] op100 font-medium'
              : 'text-[var(--fg)] op35 hover:op80'"
            @click="setTab('anonymous')"
          >
            Anonymous
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'bsky'"
            class="p-0 text-xs bg-transparent border-0 transition-opacity cursor-pointer"
            :class="activeTab === 'bsky'
              ? 'text-[var(--fg-deeper)] op100 font-medium'
              : 'text-[var(--fg)] op35 hover:op80'"
            @click="setTab('bsky')"
          >
            Bluesky
          </button>
          <span
            aria-hidden="true"
            class="pointer-events-none absolute bottom-0 left-0 h-[1.5px] rounded-full bg-[var(--fg-deeper)]"
            :class="modeIndicatorAnimated ? 'comment-tab-indicator-animated' : ''"
            :style="modeIndicatorStyle"
          />
        </div>

        <a
          v-if="thread?.bskyWebUrl"
          :href="thread.bskyWebUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="op55 hover:op100 text-xs text-inherit no-underline! border-b-0! inline-flex items-center gap-1 transition-opacity"
        >
          <IconBluesky class="inline-block w-[1.15em] h-[1.15em] align-text-bottom" aria-hidden="true" />
          <span>Thread</span>
          <IconArrowUpRight class="inline-block w-[1.05em] h-[1.05em] align-text-bottom op75" aria-hidden="true" />
        </a>
      </div>
    </div>

    <!-- Reply-to Banner -->
    <div
      v-if="replyingTo"
      class="mb-3 px-3 py-2 rounded bg-zinc-500/[0.07] text-xs sm:text-sm text-[var(--fg)] flex items-center justify-between gap-3"
    >
      <span class="truncate">
        <span class="op55">Replying to </span>
        <span class="text-[var(--fg-deep)] font-medium">{{ replyingTo.authorName }}</span>
        <span class="op50 ml-2">{{ replyingTo.text.slice(0, 56) }}</span>
      </span>
      <button
        type="button"
        class="text-xs op55 hover:op100 bg-transparent border-0 p-0 text-inherit cursor-pointer shrink-0 transition-opacity"
        @click="clearReply"
      >
        Cancel
      </button>
    </div>

    <!-- Unified Comment Composer -->
    <CommentComposer
      ref="composerRef"
      v-model:draft="draftText"
      :active-tab="activeTab"
      :anonymous-enabled="anonymousEnabled"
      :bsky-enabled="bskyEnabled"
      :altcha-challenge-url="altchaChallengeUrl"
      :viewer="viewer"
      :signing-in="signingIn"
      :submitting="submitting"
      @submit-anonymous="handleAnonymousSubmit"
      @submit-bsky="handleBskySubmit"
      @sign-in="handleBskySignIn"
      @sign-out="handleBskySignOut"
    />

    <p v-if="errorMessage" role="alert" class="font-sans text-sm text-red-600 dark:text-red-400 mb-4 mt-0! flex items-start gap-1.5">
      <IconAlert class="inline-block w-[1.15em] h-[1.15em] mt-0.5 shrink-0" aria-hidden="true" />
      <span>{{ errorMessage }}</span>
    </p>
    <p v-if="statusMessage" role="status" aria-live="polite" class="font-sans text-sm text-emerald-700 dark:text-emerald-400 mb-4 mt-0! flex items-start gap-1.5">
      <IconCheck class="inline-block w-[1.15em] h-[1.15em] mt-0.5 shrink-0" aria-hidden="true" />
      <span>{{ statusMessage }}</span>
    </p>

    <!-- Comments Tree -->
    <CommentThreadList
      :comments="thread?.comments ?? []"
      :loading="loading"
      :error="threadError"
      :expected-count="expectedCount"
      @reply="handleSelectReply"
      @retry="loadThread(true)"
    />
  </section>
</template>

<style scoped>
.comment-tab-indicator-animated {
  transition:
    transform 0.3s var(--ease-spring),
    width 0.3s var(--ease-spring),
    opacity 0.2s ease;
}

@media (prefers-reduced-motion: reduce) {
  .comment-tab-indicator-animated {
    transition: none;
  }
}
</style>
