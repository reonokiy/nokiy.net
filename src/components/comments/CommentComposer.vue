<script setup lang="ts">
import type { BskyViewerSession } from '#shared/atproto'
import type { AnonymousCommentSubmission, CommentTab } from './useComments'
import IconAlert from '~icons/ri/error-warning-line'
import IconLoader from '~icons/ri/loader-4-line'

interface AltchaWidgetElement extends HTMLElement {
  reset?: () => void
  verify?: (options?: { minDuration?: number }) => Promise<{ payload?: string } | null>
}

const props = defineProps<{
  activeTab: CommentTab
  anonymousEnabled: boolean
  bskyEnabled: boolean
  altchaChallengeUrl?: string
  viewer: BskyViewerSession | null
  signingIn: boolean
  submitting: boolean
  draft: string
}>()

const emit = defineEmits<{
  'update:draft': [value: string]
  'submitAnonymous': [payload: AnonymousCommentSubmission]
  'submitBsky': [text: string]
  'signIn': [handle: string]
  'signOut': []
}>()

const authorName = ref('')
const authorUrl = ref('')
const bskyHandle = ref('')
const altchaReady = ref(false)
const verifying = ref(false)
const verifyError = ref('')
const altchaWidgetRef = ref<AltchaWidgetElement>()
const textareaRef = ref<HTMLTextAreaElement>()

const mounted = useMounted()

const draftModel = computed({
  get: () => props.draft,
  set: (value: string) => emit('update:draft', value),
})

const needsBskyLogin = computed(() => props.activeTab === 'bsky' && !props.viewer)
const composerEnabled = computed(() =>
  props.activeTab === 'anonymous' ? props.anonymousEnabled : props.bskyEnabled,
)

let altchaLoadingPromise: Promise<void> | null = null

async function ensureAltchaLoaded(): Promise<boolean> {
  if (!mounted.value || !props.altchaChallengeUrl)
    return false
  if (altchaReady.value)
    return true
  altchaLoadingPromise ??= (async () => {
    await import('altcha')
    if (typeof customElements !== 'undefined')
      await customElements.whenDefined('altcha-widget')
    altchaReady.value = true
  })().catch(() => {
    altchaLoadingPromise = null
  })
  await altchaLoadingPromise
  return altchaReady.value
}

watch(
  [mounted, () => props.altchaChallengeUrl],
  ([isMounted, url]) => {
    if (isMounted && url)
      void ensureAltchaLoaded()
  },
  { immediate: true },
)

function resetChallenge() {
  verifyError.value = ''
  altchaWidgetRef.value?.reset?.()
}

function focusTextarea() {
  textareaRef.value?.focus()
}

function handleKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    void handleSubmit()
  }
}

async function handleSubmit() {
  if (props.activeTab === 'bsky' && !props.viewer) {
    if (!props.signingIn && props.bskyEnabled)
      emit('signIn', bskyHandle.value)
    return
  }

  if (verifying.value || props.submitting || !draftModel.value.trim())
    return

  if (props.activeTab === 'bsky') {
    emit('submitBsky', draftModel.value)
    return
  }

  if (!props.anonymousEnabled)
    return

  verifyError.value = ''

  let altchaPayload: string | undefined
  if (props.altchaChallengeUrl) {
    verifying.value = true
    try {
      const loaded = await ensureAltchaLoaded()
      await nextTick()
      if (!loaded || !altchaWidgetRef.value?.verify)
        throw new Error('Verification module failed to load, please try again')

      const result = await altchaWidgetRef.value.verify({ minDuration: 0 })
      if (!result?.payload)
        throw new Error('Verification did not complete, please try again')
      altchaPayload = result.payload
    }
    catch (err) {
      verifyError.value = err instanceof Error ? err.message : 'Verification failed, please try again'
      return
    }
    finally {
      verifying.value = false
    }
  }

  emit('submitAnonymous', {
    authorName: authorName.value,
    authorUrl: authorUrl.value,
    text: draftModel.value,
    altcha: altchaPayload,
  })
}

defineExpose({
  focusTextarea,
  resetChallenge,
})
</script>

<template>
  <div class="mb-8 card-surface card-surface-interactive p-3.5 sm:p-4">
    <p
      v-if="!composerEnabled"
      class="text-sm op55 m-0!"
    >
      {{ activeTab === 'anonymous'
        ? 'Anonymous comments are currently disabled. Switch to Bluesky to join.'
        : 'Bluesky sign-in is currently unavailable.' }}
    </p>

    <form
      v-else
      class="space-y-3"
      @submit.prevent="handleSubmit"
    >
      <textarea
        ref="textareaRef"
        v-model="draftModel"
        rows="3"
        maxlength="2000"
        :required="!needsBskyLogin"
        aria-label="Comment"
        placeholder="Write a comment..."
        class="block w-full min-h-20 bg-transparent border-0 p-0 font-sans text-sm sm:text-base leading-relaxed text-[var(--fg-deep)] placeholder:text-zinc-400 dark:placeholder:text-zinc-500 outline-none resize-none"
        @keydown="handleKeydown"
      />

      <ClientOnly>
        <altcha-widget
          v-if="altchaChallengeUrl && altchaReady"
          ref="altchaWidgetRef"
          display="invisible"
          :challenge="altchaChallengeUrl"
        />
      </ClientOnly>

      <div class="flex flex-wrap items-center justify-between gap-2.5 pt-3 border-0 border-t border-solid border-zinc-900/[0.07] dark:border-white/[0.08]">
        <div
          v-if="activeTab === 'anonymous'"
          class="flex-1 min-w-44 grid grid-cols-1 sm:grid-cols-2 gap-2 max-w-md"
        >
          <input
            v-model="authorName"
            type="text"
            maxlength="64"
            autocomplete="nickname"
            aria-label="Name"
            placeholder="Name"
            class="w-full min-w-0 rounded-md bg-white/55 dark:bg-black/25 border border-solid border-zinc-900/[0.08] dark:border-white/[0.09] hover:border-zinc-900/[0.15] dark:hover:border-white/[0.16] focus:bg-white/85 dark:focus:bg-black/40 focus:border-zinc-900/[0.22] dark:focus:border-white/[0.24] px-2.5 py-1.5 font-sans text-xs sm:text-sm text-[var(--fg-deep)] placeholder:text-zinc-400 dark:placeholder:text-zinc-500 outline-none transition-colors"
          >
          <input
            v-model="authorUrl"
            type="url"
            autocomplete="url"
            aria-label="Website"
            placeholder="Website"
            class="w-full min-w-0 rounded-md bg-white/55 dark:bg-black/25 border border-solid border-zinc-900/[0.08] dark:border-white/[0.09] hover:border-zinc-900/[0.15] dark:hover:border-white/[0.16] focus:bg-white/85 dark:focus:bg-black/40 focus:border-zinc-900/[0.22] dark:focus:border-white/[0.24] px-2.5 py-1.5 font-sans text-xs sm:text-sm text-[var(--fg-deep)] placeholder:text-zinc-400 dark:placeholder:text-zinc-500 outline-none transition-colors"
          >
        </div>

        <CommentBlueskyBar
          v-else
          v-model:handle="bskyHandle"
          :viewer="viewer"
          @sign-in="emit('signIn', $event)"
          @sign-out="emit('signOut')"
        />

        <div class="flex items-center gap-3 ml-auto shrink-0">
          <span
            v-if="draftModel.length > 0"
            class="text-xs op45 tabular-nums"
          >
            {{ draftModel.length }}/2000
          </span>

          <button
            v-if="needsBskyLogin"
            type="submit"
            :disabled="signingIn"
            class="px-3.5 py-1.5 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs sm:text-sm font-medium border-0 cursor-pointer transition-colors hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:bg-zinc-200/85 dark:disabled:bg-zinc-800 disabled:text-zinc-400 dark:disabled:text-zinc-500 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
          >
            <IconLoader
              v-if="signingIn"
              class="inline-block w-[1.1em] h-[1.1em] animate-spin"
              aria-hidden="true"
            />
            <span>{{ signingIn ? 'Connecting...' : (draftModel.trim() ? 'Sign in to post' : 'Sign in') }}</span>
          </button>

          <button
            v-else
            type="submit"
            :disabled="verifying || submitting || !draftModel.trim()"
            class="px-3.5 py-1.5 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs sm:text-sm font-medium border-0 cursor-pointer transition-colors hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:bg-zinc-200/85 dark:disabled:bg-zinc-800 disabled:text-zinc-400 dark:disabled:text-zinc-500 disabled:cursor-not-allowed inline-flex items-center gap-1.5"
          >
            <IconLoader
              v-if="verifying || submitting"
              class="inline-block w-[1.1em] h-[1.1em] animate-spin"
              aria-hidden="true"
            />
            <span>{{ verifying ? 'Verifying...' : (submitting ? 'Posting...' : 'Post') }}</span>
          </button>
        </div>
      </div>

      <p v-if="verifyError" role="alert" class="font-sans text-xs sm:text-sm text-red-600 dark:text-red-400 m-0! flex items-start gap-1.5">
        <IconAlert class="inline-block w-[1.15em] h-[1.15em] mt-0.5 shrink-0" aria-hidden="true" />
        <span>{{ verifyError }}</span>
      </p>
    </form>
  </div>
</template>
