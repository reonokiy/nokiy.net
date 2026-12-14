import type { Ref } from 'vue'
import type {
  BskyViewerSession,
  CommentItem,
  SiteRuntimeConfig,
  ThreadPayload,
} from '#shared/atproto'
import { DEFAULT_BSKY_HANDLE, DEFAULT_MAIN_DID, DEFAULT_SITE_ORIGIN } from '#shared/atproto'
import {
  consumeCommentDraft,
  fetchBskySession,
  saveCommentDraft,
  signOutBsky,
  startBskySignIn,
} from '~/logics/bsky-auth'
import { getPayloadCachedData } from '~/logics/cache'

export type CommentTab = 'anonymous' | 'bsky'

export interface AnonymousCommentSubmission {
  authorName?: string
  authorUrl?: string
  email?: string
  text: string
  altcha?: string
}

export interface UseCommentsOptions {
  targetKey: Ref<string>
  bskyPostUri: Ref<string | undefined>
  bskyPostCid: Ref<string | undefined>
}

const FALLBACK_CONFIG: SiteRuntimeConfig = {
  siteOrigin: DEFAULT_SITE_ORIGIN,
  mainDid: DEFAULT_MAIN_DID,
  bskyHandle: DEFAULT_BSKY_HANDLE,
  oauthEnabled: true,
  anonymousCommentsEnabled: true,
}

export function useComments(options: UseCommentsOptions) {
  const route = useRoute()

  const { data: configData } = useFetch<SiteRuntimeConfig>('/api/config', {
    key: 'site-runtime-config',
    getCachedData: getPayloadCachedData,
    default: () => FALLBACK_CONFIG,
  })

  const {
    data: threadData,
    status: threadStatus,
    error: fetchError,
    refresh: refreshThread,
  } = useFetch<ThreadPayload>('/api/comments', {
    key: () => `comments:${options.targetKey.value}`,
    lazy: true,
    getCachedData: getPayloadCachedData,
    query: computed(() => ({ target: options.targetKey.value })),
    watch: [options.targetKey],
  })

  const runtimeConfig = computed(() => configData.value ?? FALLBACK_CONFIG)
  const thread = computed(() => threadData.value ?? undefined)
  const threadError = computed(() => {
    if (!fetchError.value)
      return null
    return fetchError.value.statusMessage || fetchError.value.message || 'Failed to load comments'
  })
  const loading = computed(() => threadStatus.value === 'pending')

  const bskyEnabled = computed(() => runtimeConfig.value.oauthEnabled)
  const anonymousEnabled = computed(() => runtimeConfig.value.anonymousCommentsEnabled)
  const altchaChallengeUrl = computed(() => runtimeConfig.value.altchaChallengeUrl)

  const initialTab: CommentTab = !anonymousEnabled.value && bskyEnabled.value
    ? 'bsky'
    : 'anonymous'

  const activeTab = ref<CommentTab>(initialTab)
  const draftText = ref('')
  const submitting = ref(false)
  const signingIn = ref(false)
  const errorMessage = ref('')
  const statusMessage = ref('')
  const replyingTo = ref<CommentItem | null>(null)
  const viewer = ref<BskyViewerSession | null>(null)

  async function loadThread(_force = false) {
    await refreshThread()
  }

  function setTab(tab: CommentTab) {
    if (activeTab.value === tab)
      return
    activeTab.value = tab
    errorMessage.value = ''
  }

  function selectReply(comment: CommentItem) {
    replyingTo.value = comment
    errorMessage.value = ''
    if (!viewer.value && anonymousEnabled.value && activeTab.value === 'bsky')
      activeTab.value = 'anonymous'
  }

  function clearReply() {
    replyingTo.value = null
  }

  async function handleBskySignIn(handle: string) {
    errorMessage.value = ''
    statusMessage.value = ''
    signingIn.value = true
    saveCommentDraft(options.targetKey.value, draftText.value)
    try {
      await startBskySignIn(handle, route.fullPath)
    }
    catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err)
      signingIn.value = false
    }
  }

  async function handleBskySignOut() {
    errorMessage.value = ''
    statusMessage.value = ''
    await signOutBsky()
    viewer.value = null
  }

  async function submitAnonymous(input: AnonymousCommentSubmission): Promise<boolean> {
    const text = input.text.trim()
    if (!text)
      return false

    if (!anonymousEnabled.value) {
      errorMessage.value = 'Anonymous comments are currently disabled'
      return false
    }

    if (altchaChallengeUrl.value && !input.altcha) {
      errorMessage.value = 'Verification did not complete, please try again'
      return false
    }

    submitting.value = true
    errorMessage.value = ''
    statusMessage.value = ''
    try {
      const res = await fetch('/api/comments/anonymous', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetKey: options.targetKey.value,
          parentUri: replyingTo.value?.uri,
          authorName: input.authorName?.trim() || undefined,
          authorUrl: input.authorUrl?.trim() || undefined,
          email: input.email?.trim() || undefined,
          text,
          altcha: input.altcha || undefined,
          idempotencyKey: crypto.randomUUID(),
        }),
      })
      const data = await res.json().catch(() => ({})) as { statusMessage?: string, message?: string, error?: string }
      if (!res.ok)
        throw new Error(data.statusMessage || data.error || data.message || `Failed to submit (${res.status})`)

      draftText.value = ''
      replyingTo.value = null
      statusMessage.value = 'Comment posted'
      await refreshThread()
      return true
    }
    catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err)
      return false
    }
    finally {
      submitting.value = false
    }
  }

  async function submitBskyReply(rawText: string): Promise<boolean> {
    if (!viewer.value)
      return false
    const text = rawText.trim()
    if (!text)
      return false

    submitting.value = true
    errorMessage.value = ''
    statusMessage.value = ''
    try {
      const res = await fetch('/api/comments/bsky', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetKey: options.targetKey.value,
          parentUri: replyingTo.value?.uri,
          text,
          idempotencyKey: crypto.randomUUID(),
        }),
      })
      const data = await res.json().catch(() => ({})) as { statusMessage?: string, message?: string, error?: string }
      if (res.status === 401)
        viewer.value = null
      if (!res.ok)
        throw new Error(data.message || data.statusMessage || data.error || `Failed to submit (${res.status})`)

      draftText.value = ''
      replyingTo.value = null
      statusMessage.value = 'Comment posted'
      await refreshThread()
      return true
    }
    catch (err) {
      errorMessage.value = err instanceof Error ? err.message : String(err)
      return false
    }
    finally {
      submitting.value = false
    }
  }

  onMounted(async () => {
    const restoredDraft = consumeCommentDraft(options.targetKey.value)
    if (restoredDraft && !draftText.value)
      draftText.value = restoredDraft

    viewer.value = await fetchBskySession()
    if (viewer.value && bskyEnabled.value)
      activeTab.value = 'bsky'
    else if (!runtimeConfig.value.anonymousCommentsEnabled && bskyEnabled.value)
      activeTab.value = 'bsky'
  })

  watch(options.targetKey, (nextKey) => {
    replyingTo.value = null
    errorMessage.value = ''
    statusMessage.value = ''
    draftText.value = consumeCommentDraft(nextKey)
  })

  return {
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
  }
}
