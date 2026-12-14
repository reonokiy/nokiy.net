<script setup lang="ts">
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
const composerRef = ref<{
  focusTextarea: () => void
  resetChallenge: () => void
}>()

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

      <div class="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Comment mode" class="inline-flex items-center gap-1">
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'anonymous'"
            class="px-2 py-0.5 rounded text-xs border-0 transition cursor-pointer"
            :class="activeTab === 'anonymous'
              ? 'bg-zinc:15 text-[var(--fg-deeper)] op100 font-medium'
              : 'bg-transparent text-[var(--fg)] op50 hover:op95 hover:bg-zinc:10'"
            @click="setTab('anonymous')"
          >
            Anonymous
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'bsky'"
            class="px-2 py-0.5 rounded text-xs border-0 transition cursor-pointer"
            :class="activeTab === 'bsky'
              ? 'bg-zinc:15 text-[var(--fg-deeper)] op100 font-medium'
              : 'bg-transparent text-[var(--fg)] op50 hover:op95 hover:bg-zinc:10'"
            @click="setTab('bsky')"
          >
            Bluesky
          </button>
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
      class="mb-3 px-3 py-2 rounded-md bg-zinc-500/[0.06] dark:bg-zinc-400/[0.08] text-xs sm:text-sm text-[var(--fg)] flex items-center justify-between gap-3"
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
      @reply="handleSelectReply"
      @retry="loadThread(true)"
    />
  </section>
</template>
