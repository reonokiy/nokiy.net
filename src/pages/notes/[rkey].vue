<script setup lang="ts">
import type { NoteDetail, NoteItem, SiteRuntimeConfig } from '#shared/atproto'
import { buildNoteTargetKey, DEFAULT_SITE_ORIGIN, toSiteDateKey } from '#shared/atproto'
import { findCachedNoteDetail, getPayloadCachedData } from '~/logics/cache'
import { clearActiveNoteThreadRkeys, setActiveNoteThreadRkeys } from '~/logics/view-transition'

interface ThreadRenderItem {
  note: NoteItem
  role: 'ancestor' | 'current' | 'reply'
  isLast: boolean
  showDate: boolean
  hideReplyQuote: boolean
}

const route = useRoute()
const router = useRouter()
const nuxtApp = useNuxtApp()
const rkey = computed(() => String(route.params.rkey || ''))

const { data: configData } = useFetch<SiteRuntimeConfig>('/api/config', {
  key: 'site-runtime-config',
  getCachedData: getPayloadCachedData,
})

const { data: fetchedNote, status, error, refresh } = await useFetch<NoteDetail>(
  () => `/api/notes/${encodeURIComponent(rkey.value)}`,
  {
    key: () => `note:${rkey.value}`,
    lazy: true,
    getCachedData: (key, app, ctx) => {
      const direct = getPayloadCachedData<NoteDetail>(key, app, ctx)
      return direct && Array.isArray(direct.ancestors) ? direct : undefined
    },
    watch: [rkey],
  },
)

const lastResolvedDetail = ref<NoteDetail | null>(null)
watch(fetchedNote, (val) => {
  if (val && Array.isArray(val.ancestors))
    lastResolvedDetail.value = val
}, { immediate: true })

function deriveFromPreviousThread(targetRkey: string): NoteDetail | null {
  const prev = lastResolvedDetail.value
  if (!prev)
    return null
  const all: NoteItem[] = [...prev.ancestors, prev, ...prev.replies]
  const target = all.find(item => item.rkey === targetRkey)
  if (!target)
    return null

  const byRkey = new Map(all.map(item => [item.rkey, item]))
  const ancestors: NoteItem[] = []
  const seen = new Set<string>([target.rkey])
  let cursor = target.replyTo
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor)
    const parent = byRkey.get(cursor)
    if (!parent)
      break
    ancestors.unshift(parent)
    cursor = parent.replyTo
  }

  const replies = all.filter(item => item.rkey !== target.rkey && !seen.has(item.rkey) && item.replyTo === target.rkey)
  return { ...target, ancestors, replies }
}

const cachedDetail = computed(() => findCachedNoteDetail(rkey.value, nuxtApp))

const note = computed<NoteDetail | null>(() => {
  if (fetchedNote.value && fetchedNote.value.rkey === rkey.value)
    return fetchedNote.value
  const fromPrev = deriveFromPreviousThread(rkey.value)
  if (fromPrev)
    return fromPrev
  const cached = cachedDetail.value
  // Avoid rendering a reply note at the top of the page before its uncached ancestors arrive (prevents severe vertical CLS).
  if (cached && (cached.hasAllAncestors || !cached.detail.replyTo))
    return cached.detail
  return null
})

const isThreadResolved = computed(() =>
  Boolean(
    (fetchedNote.value && fetchedNote.value.rkey === rkey.value)
    || deriveFromPreviousThread(rkey.value)
    || cachedDetail.value?.hasAllAncestors,
  ),
)

if (error.value && import.meta.server)
  setResponseStatus(error.value.statusCode || 404)

const isLoading = computed(() => !note.value && !error.value && (status.value === 'pending' || status.value === 'idle'))
const targetKey = computed(() => buildNoteTargetKey(rkey.value))
const siteOrigin = computed(() => configData.value?.siteOrigin || DEFAULT_SITE_ORIGIN)

const hasThread = computed(() => {
  const current = note.value
  if (!current)
    return false
  return (current.ancestors?.length ?? 0) > 0 || (current.replies?.length ?? 0) > 0
})

const highlightCurrent = computed(() =>
  Boolean(hasThread.value || note.value?.replyTo),
)

const threadItems = computed<ThreadRenderItem[]>(() => {
  const current = note.value
  if (!current)
    return []
  const ancestors = current.ancestors ?? []
  const replies = current.replies ?? []

  const combined: Array<{ note: NoteItem, role: 'ancestor' | 'current' | 'reply' }> = [
    ...ancestors.map(item => ({ note: item, role: 'ancestor' as const })),
    { note: current, role: 'current' as const },
    ...replies.map(item => ({ note: item, role: 'reply' as const })),
  ]

  return combined.map((entry, idx) => {
    const prev = idx > 0 ? combined[idx - 1]!.note : undefined
    const prevDay = prev ? toSiteDateKey(prev.createdAt) : ''
    const currDay = toSiteDateKey(entry.note.createdAt)
    const isCurrent = entry.role === 'current'
    const pendingAncestors = isCurrent && !isThreadResolved.value && Boolean(entry.note.replyTo)

    return {
      ...entry,
      isLast: idx === combined.length - 1,
      showDate: idx === 0 || currDay !== prevDay || (isCurrent && highlightCurrent.value),
      hideReplyQuote: pendingAncestors || Boolean(prev && entry.note.replyTo === prev.rkey),
    }
  })
})

function selectTag(tag: string) {
  void router.push({
    path: '/notes',
    query: { tag },
  })
}

watch(threadItems, (entries) => {
  if (import.meta.client)
    setActiveNoteThreadRkeys(entries.map(entry => entry.note.rkey))
}, { immediate: true })

onUnmounted(() => {
  clearActiveNoteThreadRkeys()
})

useHead(() => ({
  title: note.value?.excerpt
    ? `${note.value.excerpt} - Notes - Nokiy`
    : (note.value || isLoading.value ? 'Note - Nokiy' : '404 - Note not found'),
}))

useSeoMeta({
  description: () => note.value?.excerpt,
  ogTitle: () => note.value?.excerpt || 'Note - Nokiy',
  ogImage: () => {
    const first = note.value?.media.find(m => m.kind === 'image')
    return first ? `${siteOrigin.value}${first.url}` : undefined
  },
  ogUrl: () => `${siteOrigin.value}${route.path}`,
})
</script>

<template>
  <article class="prose m-auto slide-enter-content">
    <div v-if="isLoading" class="py-6">
      <PageLoading variant="notes" :count="1" label="Loading note" />
      <div data-markdown-ignore class="mt-8 print:hidden">
        <BackLink to="/notes" label="Back to notes" />
      </div>
    </div>

    <div v-else-if="!note && error && error.statusCode && error.statusCode >= 500" role="alert" class="py-12">
      <h1>Failed to load</h1>
      <p class="text-red-600 dark:text-red-400">
        {{ error.statusMessage || error.message }}
      </p>
      <div class="flex items-center gap-4">
        <button
          type="button"
          class="px-3 py-1.5 text-sm rounded-sm border border-zinc-300 dark:border-zinc-700 bg-transparent cursor-pointer text-inherit hover:border-zinc-500 transition"
          @click="refresh()"
        >
          Retry
        </button>
        <BackLink to="/notes" label="Back to notes" />
      </div>
    </div>

    <div v-else-if="!note" class="py-12">
      <h1>404</h1>
      <p class="op60">
        Note not found.
      </p>
      <BackLink to="/notes" label="Back to notes" />
    </div>

    <div v-else>
      <TransitionGroup name="note-thread-item" tag="div" class="note-thread">
        <div
          v-for="entry in threadItems"
          :key="entry.note.rkey"
          class="note-thread-row"
        >
          <div
            class="note-thread-row-inner"
            :class="entry.isLast ? '' : 'pb-6'"
          >
            <div
              :aria-current="entry.role === 'current' ? 'true' : undefined"
              class="transition-opacity duration-200"
              :class="entry.role === 'current'
                ? 'op100'
                : 'op40 hover:op100'"
            >
              <NoteCard
                :note="entry.note"
                :standalone="false"
                :active="entry.role === 'current'"
                :show-date="entry.showDate"
                :hide-reply-quote="entry.hideReplyQuote"
                :eager-media="true"
                @select-tag="selectTag"
              />
            </div>
          </div>
        </div>
      </TransitionGroup>

      <CommentSection
        :target-key="targetKey"
        :bsky-post-uri="note.bskyPostUri"
        :bsky-post-cid="note.bskyPostCid"
        :expected-count="note.commentCount"
      />

      <div data-markdown-ignore class="mt-8 flex items-center justify-between gap-4 print:hidden">
        <BackLink to="/notes" label="Back to notes" />
        <ShareButton :title="note.excerpt || 'Note - Nokiy'" :text="note.excerpt" />
      </div>
    </div>
  </article>
</template>

<style scoped>
.note-thread-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: 1fr;
}

.note-thread-row-inner {
  min-width: 0;
  min-height: 0;
}

.note-thread-item-enter-active,
.note-thread-item-leave-active {
  transition:
    grid-template-rows 0.26s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.24s cubic-bezier(0.22, 1, 0.36, 1);
}

.note-thread-item-enter-active > .note-thread-row-inner,
.note-thread-item-leave-active > .note-thread-row-inner {
  overflow: hidden;
  transition: transform 0.26s cubic-bezier(0.22, 1, 0.36, 1);
}

.note-thread-item-enter-from,
.note-thread-item-leave-to {
  grid-template-rows: 0fr;
  opacity: 0;
}

.note-thread-item-enter-from > .note-thread-row-inner {
  transform: translate3d(0, -6px, 0);
}

.note-thread-item-leave-to > .note-thread-row-inner {
  transform: translate3d(0, -4px, 0);
}
</style>
